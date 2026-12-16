"""The live router's three-route builder, against a stand-in for the routing service."""

import json

import httpx
import pytest

from waypoint.engine.geo import haversine_mi
from waypoint.providers import ors
from waypoint.providers.base import Place

CHICAGO, DETROIT = (-87.63, 41.88), (-83.05, 42.33)
GARY, HAMMOND = (-87.35, 41.60), (-87.50, 41.62)  # under 62 mi apart


def feature(line, minutes, road="I-94", way_points=None):
    miles = sum(haversine_mi(p, q) for p, q in zip(line, line[1:]))
    seg = {"steps": [{"name": road, "distance": miles * ors.METERS_PER_MILE, "duration": minutes * 60}]}
    return {
        "geometry": {"coordinates": [list(p) for p in line]},
        "properties": {"summary": {"distance": miles * ors.METERS_PER_MILE, "duration": minutes * 60}, "segments": [seg],
                       "way_points": way_points or ([0, len(line) - 1] if len(line) == 2 else [0, 1, len(line) - 1])},
    }


def router(handler):
    r = ors.OrsRouting("test-key")
    r._client = httpx.Client(base_url=ors.BASE_URL, transport=httpx.MockTransport(handler))
    return r


def test_via_points_sit_either_side_of_the_midpoint():
    north, south = ors._via(CHICAGO, DETROIT, 1, 0.2), ors._via(CHICAGO, DETROIT, -1, 0.2)
    mid_lat = (CHICAGO[1] + DETROIT[1]) / 2
    assert north[1] > mid_lat > south[1]
    assert haversine_mi(north, south) == pytest.approx(0.4 * haversine_mi(CHICAGO, DETROIT), rel=0.05)
    assert [ors._side_name(CHICAGO, DETROIT, s) for s in (1, -1)] == ["Northern", "Southern"]
    assert [ors._side_name(DETROIT, CHICAGO, s) for s in (1, -1)] == ["Southern", "Northern"]
    dallas, denver = (-96.80, 32.78), (-104.99, 39.74)  # more north than west, once longitude is scaled
    assert [ors._side_name(dallas, denver, s) for s in (1, -1)] == ["Western", "Eastern"]


def test_shared_measures_how_much_of_a_route_repeats_another():
    line = [CHICAGO, DETROIT]
    assert ors.shared(line, line) == pytest.approx(1.0)
    apart = [(CHICAGO[0], CHICAGO[1] + 0.2), (DETROIT[0], DETROIT[1] + 0.2)]  # about 14 mi north
    assert ors.shared(apart, line) == 0
    half = [CHICAGO, ((CHICAGO[0] + DETROIT[0]) / 2, (CHICAGO[1] + DETROIT[1]) / 2), (DETROIT[0], DETROIT[1] + 0.5)]
    assert 0.3 < ors.shared(half, line) < 0.7


def test_long_trips_build_three_routes_from_via_points():
    bodies = []

    def handler(req):
        body = json.loads(req.content)
        bodies.append((req.url.path, body))
        c = [tuple(p) for p in body["coordinates"]]
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature(c, 322)]})
        north = c[1][1] > (c[0][1] + c[2][1]) / 2
        return httpx.Response(200, json={"features": [feature(c, 340 if north else 360, "US-12" if north else "I-80")]})

    r = router(handler)
    routes = r.routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    assert [x.name for x in routes] == ["Direct", "Northern", "Southern"]  # fastest first
    assert [x.via for x in routes] == ["I-94", "US-12", "I-80"]
    assert [x.duration_min for x in routes] == [322, 340, 360]
    assert r.requests == 1 + 2 * len(ors.VIA_OFFSETS)  # every offset on each side
    assert all(path == ors.DIRECTIONS_PATH for path, _ in bodies)
    assert all("alternative_routes" not in b and b["radiuses"] == [-1] * len(b["coordinates"]) for _, b in bodies)


def test_a_side_whose_variants_all_repeat_a_kept_route_is_dropped():
    tries = []

    def handler(req):
        c = [tuple(p) for p in json.loads(req.content)["coordinates"]]
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature(c, 322)]})
        if c[1][1] > (c[0][1] + c[2][1]) / 2:
            return httpx.Response(200, json={"features": [feature(c, 340)]})
        tries.append(c[1])
        if len(tries) == 1:  # one southern via-point lands somewhere with no road
            return httpx.Response(404, json={"error": {"code": 2010, "message": "Could not find routable point"}})
        return httpx.Response(200, json={"features": [feature([c[0], c[2]], 330)]})  # the same road as direct

    r = router(handler)
    routes = r.routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    assert [x.name for x in routes] == ["Direct", "Northern"]  # an honest two
    assert len(tries) == len(ors.VIA_OFFSETS)
    assert r.requests == 1 + 2 * len(ors.VIA_OFFSETS)


def test_other_errors_are_not_retried():
    def handler(req):
        c = json.loads(req.content)["coordinates"]
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature([tuple(p) for p in c], 322)]})
        return httpx.Response(429, json={"error": {"message": "Rate limit exceeded"}})

    with pytest.raises(ors.ProviderError, match="429") as e:
        router(handler).routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    assert not isinstance(e.value, ors.Unroutable)


def test_short_trips_still_use_the_alternatives_api():
    def handler(req):
        body = json.loads(req.content)
        assert body["alternative_routes"]["target_count"] == 3
        a, b = [tuple(p) for p in body["coordinates"]]
        bend = ((a[0] + b[0]) / 2, a[1] + 0.1)
        return httpx.Response(200, json={"features": [feature([a, b], 20), feature([a, bend, b], 24)]})

    routes = router(handler).routes(Place("Gary", GARY), Place("Hammond", HAMMOND))
    assert len(routes) == 2 and routes[0].duration_min == 20


def test_geocoding_uses_the_search_path():
    def handler(req):
        assert req.url.path == ors.GEOCODE_PATH and req.url.params["text"] == "Chicago, IL"
        return httpx.Response(200, json={"features": [{"geometry": {"coordinates": list(CHICAGO)}, "properties": {"label": "Chicago, IL, USA"}}]},
                              headers={"x-ratelimit-remaining": "2998"})

    r = router(handler)
    assert r._geocode("Chicago, IL").label == "Chicago, IL, USA"
    assert r.remaining == {ors.GEOCODE_PATH: "2998"}


def test_routes_are_named_for_their_highway():
    steps = [{"name": "Patterson Road", "distance": 900}, {"name": "North Stemmons Freeway, I 35E", "distance": 500},
             {"name": "US 287", "distance": 400}, {"name": "-", "distance": 5000}]
    assert ors._main_road(steps) == "I-35E"
    assert ors._main_road([{"name": "M 66", "distance": 10}, {"name": "Main Street", "distance": 99}]) == "M-66"
    assert ors._main_road([{"name": "Main Street", "distance": 99}]) == "Main Street"
    assert ors._main_road([]) == "local roads"
    assert ors._distinct_road(steps, ors._road_miles([{"name": "I 35E", "distance": 800}])) == "US-287"


def test_a_spur_out_to_the_via_point_is_routed_around():
    junction, dead_end = (-85.30, 42.10), (-85.30, 42.40)  # a side road 20 mi north of the junction
    asked = []

    def handler(req):
        c = [tuple(p) for p in json.loads(req.content)["coordinates"]]
        asked.append(c)
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature([CHICAGO, DETROIT], 322)]})
        if c[1] == junction:
            return httpx.Response(200, json={"features": [feature([CHICAGO, junction, DETROIT], 335)]})
        if c[1][1] > 42.2:  # snaps to the dead end: out along the side road and back
            line = [CHICAGO, junction, ((junction[0]), 42.25), dead_end, (junction[0], 42.25), junction, DETROIT]
            return httpx.Response(200, json={"features": [feature(line, 380, way_points=[0, 3, 6])]})
        return httpx.Response(404, json={"error": {"code": 2010}})

    routes = router(handler).routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    assert asked[1 + len(ors.VIA_OFFSETS)][1] == junction  # after the northern offsets: through where the spur leaves the road
    assert [r.duration_min for r in routes][:2] == [322, 335]
    assert ors._spur([CHICAGO, junction, dead_end, junction, DETROIT], 2) == (1, 3)
    assert ors._spur([CHICAGO, junction, DETROIT], 1) == (1, 1)


def test_a_spur_is_found_when_the_way_back_has_other_points():
    out = [(-85.30, 42.10 + 0.01 * t) for t in range(31)]  # 0.3° north, a point every 0.01°
    back = [(-85.3003, 42.3963 - 0.0137 * t) for t in range(22)]  # the other carriageway, other spacing
    line = [CHICAGO, (-85.6, 42.1)] + out + back + [(-85.0, 42.1), DETROIT]
    i, j = ors._spur(line, 2 + 30)
    assert line[i][1] < 42.13 and line[j][1] < 42.13  # both ends back at the junction, give or take a point


def test_each_side_keeps_its_fastest_distinct_variant():
    def handler(req):
        c = [tuple(p) for p in json.loads(req.content)["coordinates"]]
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature(c, 322)]})
        mid_lat = (c[0][1] + c[2][1]) / 2
        off = abs(c[1][1] - mid_lat)
        if off < 0.45:  # the nearest offset runs straight back onto the direct road
            return httpx.Response(200, json={"features": [feature([c[0], c[2]], 323)]})
        minutes = {True: 340, False: 395}[off < 0.8]  # the middle offset meets a highway, the far one a farm grid
        return httpx.Response(200, json={"features": [feature(c, minutes)]})

    routes = router(handler).routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    assert [(x.name, x.duration_min) for x in routes] == [("Direct", 322), ("Northern", 340), ("Southern", 340)]
