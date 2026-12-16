"""OpenRouteService: geocoding and up to three heavy-goods-vehicle route alternatives."""

from __future__ import annotations

import math
from collections import defaultdict

import httpx

from waypoint.engine.model import Leg, LonLat, Route

from .base import NotFound, Place, ProviderError

BASE_URL = "https://api.openrouteservice.org"
METERS_PER_MILE = 1609.344
TIMEOUT = httpx.Timeout(20.0)


class OrsRouting:
    name = "live"

    def __init__(self, api_key: str):
        self._client = httpx.Client(base_url=BASE_URL, timeout=TIMEOUT, headers={"Authorization": api_key})

    def _get(self, path: str, params: dict) -> dict:
        try:
            r = self._client.get(path, params=params)
        except httpx.HTTPError as e:
            raise ProviderError(f"routing service unreachable: {e.__class__.__name__}") from e
        if r.status_code != 200:
            raise ProviderError(f"routing service returned {r.status_code}")
        return r.json()

    def _post(self, path: str, body: dict) -> dict:
        try:
            r = self._client.post(path, json=body)
        except httpx.HTTPError as e:
            raise ProviderError(f"routing service unreachable: {e.__class__.__name__}") from e
        if r.status_code != 200:
            detail = ""
            try:
                detail = r.json().get("error", {}).get("message", "")
            except ValueError:
                pass
            raise ProviderError(f"routing service returned {r.status_code}{': ' + detail if detail else ''}")
        return r.json()

    def _geocode(self, text: str) -> Place:
        data = self._get("/geocode/search", {"text": text, "size": 1, "boundary.country": "US"})
        features = data.get("features") or []
        if not features:
            raise NotFound(f"Could not find {text!r}")
        f = features[0]
        lon, lat = f["geometry"]["coordinates"]
        return Place(label=f["properties"].get("label", text), position=(lon, lat))

    def locate(self, origin: str, destination: str) -> tuple[Place, Place]:
        return self._geocode(origin), self._geocode(destination)

    def routes(self, origin: Place, destination: Place) -> list[Route]:
        body = {
            "coordinates": [list(origin.position), list(destination.position)],
            "alternative_routes": {"target_count": 3, "share_factor": 0.6, "weight_factor": 1.6},
            "instructions": True,
            "units": "m",
        }
        data = self._post("/v2/directions/driving-hgv/geojson", body)
        features = data.get("features") or []
        if not features:
            raise ProviderError("routing service returned no routes")
        raw = []
        for f in features:
            props = f["properties"]
            geometry = [(c[0], c[1]) for c in f["geometry"]["coordinates"]]
            steps = [s for seg in props.get("segments", []) for s in seg.get("steps", [])]
            raw.append((props["summary"], geometry, steps))
        raw.sort(key=lambda r: r[0]["duration"])  # fastest first
        names = _position_names([g for _, g, _ in raw], origin.position, destination.position)
        return [
            Route(
                id=f"r{i + 1}",
                name=names[i],
                via=_main_road(steps),
                miles=round(summary["distance"] / METERS_PER_MILE),
                duration_min=round(summary["duration"] / 60),
                geometry=geometry,
                legs=[Leg(s["distance"] / METERS_PER_MILE, s["duration"] / 60) for s in steps],
            )
            for i, (summary, geometry, steps) in enumerate(raw)
        ]


def _main_road(steps: list[dict]) -> str:
    """The named road the route spends the most distance on."""
    by_name: dict[str, float] = defaultdict(float)
    for s in steps:
        name = (s.get("name") or "").strip()
        if name and name != "-":
            by_name[name] += s.get("distance", 0)
    return max(by_name, key=by_name.get) if by_name else "local roads"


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
