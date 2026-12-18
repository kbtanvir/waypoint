"""Record the routing service's replies for the trips the tests replay.

Run once, by hand, with a key: `uv run --env-file .env python recordings/record.py`. It plans one
trip at a time, 25 s apart, as the live router would, and saves every exchange to
recordings/<trip>.json. No request header is saved, so the key never lands in a file.

Directions replies are trimmed before the router sees them: geometry is simplified to within
SIMPLIFY_MI (keeping every point the router asked to pass), and steps keep only their road name,
distance and time. Distances and times stay exactly as the service sent them. Because the router
works on the trimmed reply, the requests it makes next (a spur's corner, say) are the ones replay
will see, so recording and replay agree call for call."""

from __future__ import annotations

import json
import math
import os
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from waypoint.providers import ors  # noqa: E402
from waypoint.providers.base import ProviderError  # noqa: E402
from waypoint.providers.replay import request_key  # noqa: E402

HERE = Path(__file__).resolve().parent
PAUSE_S = 25.0
SIMPLIFY_MI = 0.01
MI_PER_DEG = 69.055

TRIPS = [
    ("chicago-detroit", "Chicago, IL", "Detroit, MI"),
    ("detroit-chicago", "Detroit, MI", "Chicago, IL"),
    ("denver-salt-lake-city", "Denver, CO", "Salt Lake City, UT"),
    ("seattle-spokane", "Seattle, WA", "Spokane, WA"),
    ("dallas-houston", "Dallas, TX", "Houston, TX"),
    ("chicago-gary", "Chicago, IL", "Gary, IN"),
    ("new-york-los-angeles", "New York, NY", "Los Angeles, CA"),
    ("honolulu-detroit", "Honolulu, HI", "Detroit, MI"),
    ("gary-detroit", "Gary, IN", "Detroit, MI"),  # the trip form tests change only the origin
]
# Places looked up on their own: ones that must not be found, and what the trip form tests type.
PLACES = ["Toronto, ON", "zzqxv kkj", "chicago", "Detr", "Chicago"]


def simplify(points: list[list[float]], keep: set[int], tol_mi: float) -> list[int]:
    """Indexes of a Douglas-Peucker simplification that always keeps the indexes in `keep`."""
    lat0 = math.radians(sum(p[1] for p in points) / len(points))
    flat = [(p[0] * math.cos(lat0) * MI_PER_DEG, p[1] * MI_PER_DEG) for p in points]

    def dist(i: int, a: int, b: int) -> float:
        (px, py), (ax, ay), (bx, by) = flat[i], flat[a], flat[b]
        dx, dy = bx - ax, by - ay
        if dx == dy == 0:
            return math.hypot(px - ax, py - ay)
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - ax - t * dx, py - ay - t * dy)

    kept = {0, len(points) - 1} | keep
    anchors = sorted(kept)
    stack = list(zip(anchors, anchors[1:]))
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        i = max(range(a + 1, b), key=lambda k: dist(k, a, b))
        if dist(i, a, b) > tol_mi:
            kept.add(i)
            stack += [(a, i), (i, b)]
    return sorted(kept)


def trim_directions(data: dict) -> dict:
    out = []
    for f in data.get("features") or []:
        props = f["properties"]
        coords = f["geometry"]["coordinates"]
        way = props.get("way_points") or []
        idx = simplify(coords, set(way), SIMPLIFY_MI)
        where = {old: new for new, old in enumerate(idx)}
        out.append({
            "geometry": {"type": "LineString", "coordinates": [[round(c[0], 6), round(c[1], 6)] for c in (coords[i] for i in idx)]},
            "properties": {
                "summary": props["summary"],
                "way_points": [where[w] for w in way],
                "segments": [{"steps": [{k: s[k] for k in ("name", "distance", "duration") if k in s} for s in seg.get("steps", [])]}
                             for seg in props.get("segments", [])],
            },
        })
    return {"features": out}


def trim_search(data: dict) -> dict:
    keep = ("label", "name", "layer", "match_type", "confidence", "region", "region_a", "country_a")
    return {
        "geocoding": {"query": {"parsed_text": ((data.get("geocoding") or {}).get("query") or {}).get("parsed_text")}},
        "features": [{"geometry": {"coordinates": f["geometry"]["coordinates"]},
                      "properties": {k: f["properties"][k] for k in keep if k in f["properties"]}}
                     for f in data.get("features") or []],
    }


class Recorder(httpx.BaseTransport):
    def __init__(self):
        self.inner = httpx.HTTPTransport()
        self.exchanges: list[dict] = []

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        t0 = time.monotonic()
        r = self.inner.handle_request(request)
        r.read()
        x = {"key": request_key(request), "status": r.status_code, "seconds": round(time.monotonic() - t0, 2)}
        try:
            data = json.loads(r.content)
        except ValueError:
            x["text"] = r.text[:2000]
        else:
            if r.status_code == 200 and request.url.path == ors.DIRECTIONS_PATH:
                data = trim_directions(data)
            elif r.status_code == 200 and request.url.path == ors.GEOCODE_PATH:
                data = trim_search(data)
            elif isinstance(data, dict):
                data.pop("info", None)
            x["json"] = data
        self.exchanges.append(x)
        body = {"json": x["json"]} if "json" in x else {"text": x["text"]}
        return httpx.Response(r.status_code, request=request, **body)


def router(key: str) -> tuple[ors.OrsRouting, Recorder]:
    rec = Recorder()
    r = ors.OrsRouting(key, budget_s=10_000)  # record every call the router makes, however slow
    r._client = httpx.Client(base_url=ors.BASE_URL, headers={"Authorization": key}, transport=rec, timeout=60)
    return r, rec


def save(name: str, note: str, rec: Recorder) -> None:
    # One exchange per line: diffs stay readable, and the files stay small.
    lines = ",\n".join(json.dumps(x, separators=(",", ":")) for x in rec.exchanges)
    (HERE / f"{name}.json").write_text(f'{{"note": {json.dumps(note)}, "exchanges": [\n{lines}\n]}}\n')
    print(f"{name}: {len(rec.exchanges)} calls, {sum(x['seconds'] for x in rec.exchanges):.1f} s", flush=True)


def main() -> None:
    key = os.environ["ORS_API_KEY"]
    only = set(sys.argv[1:])
    first = True
    for name, a, b in TRIPS:
        if only and name not in only:
            continue
        if not first:
            time.sleep(PAUSE_S)
        first = False
        r, rec = router(key)
        try:
            o, d = r.locate(a, b)
            routes = r.routes(o, d)
            note = f"{a} -> {b}: {', '.join(x.name for x in routes)}"
        except ProviderError as e:
            note = f"{a} -> {b}: {e.__class__.__name__}: {e}"
        save(name, note, rec)
    if not only or "places" in only:
        time.sleep(PAUSE_S)
        r, rec = router(key)
        found = []
        for text in PLACES:
            try:
                found.append(f"{text} = {r._geocode(text).label}")
            except ProviderError as e:
                found.append(f"{text}: {e}")
            time.sleep(2)
        save("places", "; ".join(found), rec)


if __name__ == "__main__":
    main()
