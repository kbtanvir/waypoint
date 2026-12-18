"""OpenRouteService: geocoding and up to three heavy-goods-vehicle routes.

The alternatives API only takes trips up to 100 km, so longer trips build their own:
the direct route, plus one forced through a via-point to each side of the midpoint: the
fastest of two offsets that does not mostly repeat a route already kept. A side with no
such variant is dropped, so a trip can honestly come back with two routes (or one)."""

from __future__ import annotations

import math
import re
import time
from collections import defaultdict
from dataclasses import dataclass

import httpx

from waypoint.engine.geo import haversine_mi
from waypoint.engine.model import Leg, LonLat, Route

from .base import Busy, NoRoute, NotFound, PartialRoutes, Place, ProviderError, RoutingError, call_timeout

BASE_URL = "https://api.heigit.org"
DIRECTIONS_PATH = "/openrouteservice/v2/directions/driving-hgv/geojson"
GEOCODE_PATH = "/pelias/v1/search"
METERS_PER_MILE = 1609.344
TIMEOUT_S = 15.0  # one call
ROUTES_BUDGET_S = 25.0  # all the directions calls of one trip; variants stop once it is spent
GEOCODE_SIZE = 5  # candidates to choose from: the service's first is not always the place named
# Kinds of place a trip can start or end at. A shop or a radio mast matched on a stray word is not one.
PLACE_LAYERS = {"locality", "localadmin", "borough", "neighbourhood", "county", "address", "street", "postalcode"}
# Error codes for "no route here": point not found, route not found, longer than the service allows.
UNROUTABLE_CODES = {2004, 2009, 2010}

ALTERNATIVES_MAX_MI = 58  # the alternatives API refuses trips over 100 km (62 mi) as the crow flies
VIA_OFFSETS = (0.10, 0.18)  # share of the straight distance; each side tries both
# A third offset (0.30) cost two more calls a trip and changed no route on any recorded trip.
MAX_SHARED = 0.8  # a variant sharing more of its length than this with a kept route is not distinct
MAX_SLOWER = 1.6  # nor is one taking more than this many times the direct route's time
NEAR_MI = 0.25  # how close two routes run to count as the same road
SPUR_MI = 0.5  # a dead-end detour to a via-point longer than this is cut out
SAME_ROAD_MI = 0.06  # the way out and the way back of a spur run this close (two carriageways)
MAX_SPUR_POINTS = 400  # how far a spur is followed
MI_PER_DEG = 69.055
BUSY = "The routing service is busy. Wait a minute and try again."
NO_ROUTE = "No truck route between these places."


class Unroutable(RoutingError):
    """The routing service could not route through the given points."""


class OrsRouting:
    name = "live"

    def __init__(self, api_key: str, budget_s: float = ROUTES_BUDGET_S, clock=time.monotonic):
        self._client = httpx.Client(base_url=BASE_URL, timeout=TIMEOUT_S, headers={"Authorization": api_key})
        self.budget_s = budget_s
        self._clock = clock
        self.requests = 0  # calls made, for quota reporting
        self.remaining: dict[str, str] = {}  # the service's own remaining-quota header, per path

    def _sent(self, path: str, r: httpx.Response) -> None:
        self.requests += 1
        if "x-ratelimit-remaining" in r.headers:
            self.remaining[path] = r.headers["x-ratelimit-remaining"]

    def _get(self, path: str, params: dict) -> dict:
        try:
            r = self._client.get(path, params=params, timeout=call_timeout(TIMEOUT_S, RoutingError))
        except httpx.HTTPError as e:
            raise RoutingError(f"routing service unreachable: {e.__class__.__name__}") from e
        self._sent(path, r)
        _check(r, unroutable=False)
        return _body(r)

    def _post(self, path: str, body: dict, timeout: float = TIMEOUT_S) -> dict:
        try:
            r = self._client.post(path, json=body, timeout=call_timeout(timeout, RoutingError))
        except httpx.HTTPError as e:
            raise RoutingError(f"routing service unreachable: {e.__class__.__name__}") from e
        self._sent(path, r)
        _check(r, unroutable=True)
        return _body(r)

    def _geocode(self, text: str) -> Place:
        text = " ".join(text.split())
        data = self._get(GEOCODE_PATH, {"text": text, "size": GEOCODE_SIZE, "boundary.country": "US"})
        try:
            parsed = ((data.get("geocoding") or {}).get("query") or {}).get("parsed_text") or {}
            f = _choose(data.get("features") or [], parsed)
            if f is None:
                raise NotFound(f"Could not find {text} in the US.")
            lon, lat = f["geometry"]["coordinates"][:2]
            label = (f.get("properties") or {}).get("label") or text
            return Place(label=str(label), position=(float(lon), float(lat)))
        except (KeyError, TypeError, ValueError, AttributeError) as e:
            raise RoutingError("geocoding service returned a place it could not describe") from e

    def locate(self, origin: str, destination: str) -> tuple[Place, Place]:
        return self._geocode(origin), self._geocode(destination)

    def _directions(self, coordinates: list[LonLat], alternatives: bool = False, timeout: float = TIMEOUT_S) -> list[Raw]:
        body: dict = {
            "coordinates": [list(c) for c in coordinates],
            "radiuses": [-1] * len(coordinates),  # snap each point to the nearest road, however far
            "instructions": True,
            "units": "m",
        }
        if alternatives:
            body["alternative_routes"] = {"target_count": 3, "share_factor": 0.6, "weight_factor": 1.6}
        features = self._post(DIRECTIONS_PATH, body, timeout).get("features") or []
        if not features:
            raise RoutingError("routing service returned no routes")
        try:
            out = []
            for f in features:
                props = f["properties"]
                geometry = [(float(c[0]), float(c[1])) for c in f["geometry"]["coordinates"]]
                # One segment per stretch between points: steps run on across the via-point.
                steps = [s for seg in props.get("segments") or [] for s in seg.get("steps") or []]
                summary = {"distance": float(props["summary"]["distance"]), "duration": float(props["summary"]["duration"])}
                if len(geometry) < 2 or any(not isinstance(s, dict) for s in steps):
                    raise ValueError("too short, or a step that is not an object")
                out.append(Raw(summary, geometry, steps, props.get("way_points") or []))
            return out
        except (KeyError, TypeError, ValueError, IndexError, AttributeError) as e:
            raise RoutingError("routing service returned a route it could not describe") from e

    def routes(self, origin: Place, destination: Place) -> list[Route]:
        a, b = origin.position, destination.position
        deadline = self._clock() + self.budget_s
        if haversine_mi(a, b) <= ALTERNATIVES_MAX_MI:
            raw = self._first([a, b], alternatives=True)
            raw.sort(key=lambda r: r.summary["duration"])  # fastest first
            names = _position_names([r.geometry for r in raw], a, b)
            vias = [_main_road(r.steps) for r in raw]
            return _build(raw, names, vias)

        direct = self._first([a, b])[0]
        kept = [direct]
        names = ["Direct"]
        partial = False

        def left() -> float:
            """Seconds the next variant call may take; at least one, or it is not worth asking."""
            remaining = deadline - self._clock()
            if remaining < 1.0:
                raise _OutOfTime
            return min(TIMEOUT_S, remaining)

        try:
            for side in (1, -1):
                # Every offset on this side, then the fastest that is not a repeat of a kept route.
                # A via-point in a grid of farm roads makes a slow box; one near a highway does not.
                best: Raw | None = None
                for frac in VIA_OFFSETS:
                    try:
                        variant = self._directions([a, _via(a, b, side, frac), b], timeout=left())[0]
                    except Unroutable:
                        continue
                    if variant.summary["duration"] > MAX_SLOWER * direct.summary["duration"]:
                        continue
                    if best is not None and variant.summary["duration"] >= best.summary["duration"]:
                        continue
                    if all(shared(variant.geometry, k.geometry) <= MAX_SHARED for k in kept):
                        best = variant
                if best is not None:
                    kept.append(self._despur(a, b, best, left))  # only the one kept: spurs cost a call each
                    names.append(_side_name(a, b, side))
        except (ProviderError, _OutOfTime):
            # The direct route is in hand: a busy, failing or slow service costs the variants, not the trip.
            partial = True
        base = _road_miles(direct.steps)
        vias = [_main_road(direct.steps)] + [_distinct_road(r.steps, base) for r in kept[1:]]
        order = sorted(range(len(kept)), key=lambda i: kept[i].summary["duration"])  # fastest first
        built = _build([kept[i] for i in order], [names[i] for i in order], [vias[i] for i in order])
        return PartialRoutes(built) if partial else built

    def _first(self, coordinates: list[LonLat], alternatives: bool = False) -> list[Raw]:
        """The trip's first directions call: if the service has no route at all, nor has the trip."""
        try:
            return self._directions(coordinates, alternatives)
        except Unroutable as e:
            raise NoRoute(NO_ROUTE) from e

    def _despur(self, a: LonLat, b: LonLat, r: Raw, left) -> Raw:
        """If the via-point snapped onto a side road, the route drives out to it and back:
        route again through the point where that spur leaves the road."""
        if len(r.way_points) == 3:
            i, j = _spur(r.geometry, r.way_points[1])
            if haversine_mi(r.geometry[i], r.geometry[r.way_points[1]]) > SPUR_MI:
                r = self._directions([a, r.geometry[i], b], timeout=left())[0]
        return r


class _OutOfTime(Exception):
    """The trip's time budget for directions calls is spent."""


def _choose(features: list, parsed: dict) -> dict | None:
    """The candidate that is the place asked for, or None.

    A kind of place a trip can use (not a shop or a mast matched on a stray word); in the state
    named, when one is ("Toronto, ON" names no US state, so nothing matches); and among those,
    the one whose name is the city named ("Honolulu, HI" ranks Kaneohe first)."""
    state = str(parsed.get("state") or parsed.get("admin") or "").strip().lower()
    city = str(parsed.get("city") or parsed.get("locality") or "").strip().lower()
    ok = []
    for f in features:
        p = f.get("properties") or {}
        if p.get("layer") not in PLACE_LAYERS:
            continue
        if state and state not in (str(p.get("region_a") or "").lower(), str(p.get("region") or "").lower()):
            continue
        ok.append(f)
    if not ok:
        return None
    named = [f for f in ok if str((f.get("properties") or {}).get("name") or "").lower() == city]
    return (named or ok)[0]


def _error_code(r: httpx.Response) -> int | None:
    try:
        err = r.json().get("error")
        return int(err.get("code")) if isinstance(err, dict) else None
    except (ValueError, TypeError, AttributeError):
        return None


def _check(r: httpx.Response, unroutable: bool) -> None:
    """Raise for any reply but a 200. A busy service gets words a driver can act on."""
    if r.status_code == 200:
        return
    if r.status_code == 429:
        raise Busy(BUSY)
    detail = _error_detail(r)
    message = f"routing service returned {r.status_code}{': ' + detail if detail else ''}"
    no_route = r.status_code == 404 or _error_code(r) in UNROUTABLE_CODES
    raise (Unroutable if unroutable and no_route else RoutingError)(message)


def _error_detail(r: httpx.Response) -> str:
    """The service's own error text, whatever shape the body takes: {"error": {"message": ...}},
    {"error": "..."}, a list, plain text or nothing at all."""
    try:
        data = r.json()
    except ValueError:
        return ""
    err = data.get("error") if isinstance(data, dict) else None
    if isinstance(err, dict):
        err = err.get("message")
    return " ".join(err.split())[:200] if isinstance(err, str) else ""


def _body(r: httpx.Response) -> dict:
    """A 200 reply as a JSON object, or a ProviderError."""
    try:
        data = r.json()
    except ValueError as e:
        raise RoutingError("routing service returned a reply that is not JSON") from e
    if not isinstance(data, dict):
        raise RoutingError("routing service returned a reply that is not a JSON object")
    return data


@dataclass(frozen=True)
class Raw:
    """One route as the service returns it."""

    summary: dict
    geometry: list[LonLat]
    steps: list[dict]  # across every segment, so they run on past a via-point
    way_points: list[int]  # geometry index of each point asked for


def _spur(line: list[LonLat], k: int) -> tuple[int, int]:
    """Where an out-and-back spur through line[k] leaves and rejoins the route: walk back from k
    while the way out runs along the way back, then forward while the way back runs along the way out."""
    cos_lat = math.cos(math.radians(line[k][1]))
    flat = [(p[0] * cos_lat * MI_PER_DEG, p[1] * MI_PER_DEG) for p in line]

    def near(p: tuple[float, float], seg: list[tuple[float, float]]) -> bool:
        return any(_seg_dist(p, u, v) <= SAME_ROAD_MI for u, v in zip(seg, seg[1:])) if len(seg) > 1 else False

    i = k
    while i > 0 and k - i < MAX_SPUR_POINTS and near(flat[i - 1], flat[k : k + MAX_SPUR_POINTS]):
        i -= 1
    j = k
    while j < len(line) - 1 and j - k < MAX_SPUR_POINTS and near(flat[j + 1], flat[i : k + 1]):
        j += 1
    return i, j


def _seg_dist(p: tuple[float, float], u: tuple[float, float], v: tuple[float, float]) -> float:
    dx, dy = v[0] - u[0], v[1] - u[1]
    t = max(0.0, min(1.0, ((p[0] - u[0]) * dx + (p[1] - u[1]) * dy) / (dx * dx + dy * dy))) if dx or dy else 0.0
    return math.hypot(p[0] - u[0] - t * dx, p[1] - u[1] - t * dy)


def _build(raw: list[Raw], names: list[str], vias: list[str]) -> list[Route]:
    return [
        Route(
            id=f"r{i + 1}",
            name=names[i],
            via=vias[i],
            miles=round(summary["distance"] / METERS_PER_MILE),
            duration_min=round(summary["duration"] / 60),
            geometry=geometry,
            legs=[Leg(s["distance"] / METERS_PER_MILE, s["duration"] / 60) for s in steps],
        )
        for i, (summary, geometry, steps, _) in enumerate((r.summary, r.geometry, r.steps, r.way_points) for r in raw)
    ]


def _frame(a: LonLat, b: LonLat) -> tuple[float, float, float, float]:
    """A local flat frame: cos(lat) for longitudes, and the a→b direction in it."""
    cos_lat = math.cos(math.radians((a[1] + b[1]) / 2))
    dx, dy = (b[0] - a[0]) * cos_lat, b[1] - a[1]
    return cos_lat, dx, dy, math.hypot(dx, dy) or 1.0


def _via(a: LonLat, b: LonLat, side: int, frac: float) -> LonLat:
    """The midpoint of a→b, pushed sideways (side 1 = left of travel) by frac of the straight distance."""
    cos_lat, dx, dy, norm = _frame(a, b)
    nx, ny = -dy / norm, dx / norm  # left-hand normal
    k = side * frac * norm
    return ((a[0] + b[0]) / 2 + nx * k / cos_lat, (a[1] + b[1]) / 2 + ny * k)


def _side_name(a: LonLat, b: LonLat, side: int) -> str:
    """Northern/Southern for an east–west trip, Western/Eastern otherwise."""
    _, dx, dy, _ = _frame(a, b)
    if abs(dx) >= abs(dy):
        return "Northern" if (side > 0) == (dx > 0) else "Southern"
    return "Western" if (side > 0) == (dy > 0) else "Eastern"


def shared(a: list[LonLat], b: list[LonLat]) -> float:
    """The share of route a's length that runs within NEAR_MI of route b."""
    cell = 0.01  # degrees; the grid only narrows the search, distances decide
    grid: dict[tuple[int, int], list[LonLat]] = defaultdict(list)
    for p in _densify(b, NEAR_MI):
        grid[(int(p[0] // cell), int(p[1] // cell))].append(p)

    def near(p: LonLat) -> bool:
        cx, cy = int(p[0] // cell), int(p[1] // cell)
        return any(
            haversine_mi(p, q) <= NEAR_MI
            for i in (-1, 0, 1) for j in (-1, 0, 1) for q in grid.get((cx + i, cy + j), ())
        )

    total = close = 0.0
    pts = _densify(a, 0.5)
    for p, q in zip(pts, pts[1:]):
        d = haversine_mi(p, q)
        total += d
        if near(((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)):
            close += d
    return close / total if total else 1.0


def _densify(line: list[LonLat], step_mi: float) -> list[LonLat]:
    out = line[:1]
    for p, q in zip(line, line[1:]):
        n = max(1, math.ceil(haversine_mi(p, q) / step_mi))
        out += [(p[0] + (q[0] - p[0]) * t / n, p[1] + (q[1] - p[1]) * t / n) for t in range(1, n + 1)]
    return out


_HIGHWAY = re.compile(r"^(I|US) ?-?(\d+[A-Z]?)$")
_ROUTE_NO = re.compile(r"^([A-Z]{1,3}) ?-?(\d+[A-Z]?)$")


def _road_miles(steps: list[dict]) -> dict[str, float]:
    """Distance per road. A step can name several ("North Stemmons Freeway, I 35E"): each gets it."""
    by_name: dict[str, float] = defaultdict(float)
    for s in steps:
        for name in (s.get("name") or "").split(","):
            name = name.strip()
            if name and name != "-":
                by_name[name] += s.get("distance", 0)
    return by_name


def _pick(by_name: dict[str, float]) -> str:
    """The longest Interstate or US highway, else the longest numbered route, else the longest road."""
    for pattern in (_HIGHWAY, _ROUTE_NO, None):
        pool = {k: v for k, v in by_name.items() if pattern is None or pattern.match(k)}
        if pool:
            best = max(pool, key=pool.get)
            m = _ROUTE_NO.match(best)
            return f"{m.group(1)}-{m.group(2)}" if m else best
    return "local roads"


def _distinct_road(steps: list[dict], base: dict[str, float]) -> str:
    """The road this route uses most beyond what the direct route already does."""
    extra = {k: v - base.get(k, 0) for k, v in _road_miles(steps).items()}
    return _pick({k: v for k, v in extra.items() if v > 0}) if any(v > 0 for v in extra.values()) else _main_road(steps)


def _main_road(steps: list[dict]) -> str:
    """The highway the route spends the most distance on."""
    return _pick(_road_miles(steps))


def _position_names(geometries: list[list[LonLat]], a: LonLat, b: LonLat) -> list[str]:
    """Name routes by which side of the straight origin–destination line they bulge to:
    Northern / Central / Southern for an east–west trip, Western / Central / Eastern otherwise."""
    if len(geometries) == 1:
        return ["Direct"]
    cos_lat = math.cos(math.radians((a[1] + b[1]) / 2))
    dx, dy = (b[0] - a[0]) * cos_lat, b[1] - a[1]
    norm = math.hypot(dx, dy) or 1.0
    east_west = abs(dx) >= abs(dy)

    def side(g: list[LonLat]) -> float:
        # Mean offset to the left of the line, then oriented so positive is north (or west).
        off = sum(((p[0] - a[0]) * cos_lat * -dy + (p[1] - a[1]) * dx) / norm for p in g) / len(g)
        if east_west:
            return off if dx > 0 else -off
        return off if dy > 0 else -off

    ranked = sorted(range(len(geometries)), key=lambda i: side(geometries[i]), reverse=True)
    labels = (["Northern", "Central", "Southern"] if east_west else ["Western", "Central", "Eastern"])
    if len(geometries) == 2:
        labels = [labels[0], labels[2]]
    names = [""] * len(geometries)
    for rank, i in enumerate(ranked):
        names[i] = labels[rank]
    return names
