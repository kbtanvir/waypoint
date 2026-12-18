"""The live router's three-route builder, against a stand-in for the routing service."""

import json

import httpx
import pytest

from waypoint.engine.geo import haversine_mi
from waypoint.providers import ors
from waypoint.providers.base import Busy, PartialRoutes, Place, ProviderError
from waypoint.providers.cached import PARTIAL_TTL, CachedRouting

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


def test_any_failure_part_way_keeps_the_direct_route():
    def handler(req):
        c = json.loads(req.content)["coordinates"]
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature([tuple(p) for p in c], 322)]})
        return httpx.Response(500, json={"error": {"message": "Internal error"}})

    routes = router(handler).routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    assert isinstance(routes, PartialRoutes) and [x.name for x in routes] == ["Direct"]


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
        return httpx.Response(200, json={"features": [{"geometry": {"coordinates": list(CHICAGO)},
                                                       "properties": {"label": "Chicago, IL, USA", "layer": "locality"}}]},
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


# ---- every reply the service can send ---------------------------------------------------------

# The error bodies seen, or plausible, from the service and the gateway in front of it.
ERROR_BODIES = [
    {"json": {"error": {"code": 2099, "message": "Unknown internal error"}}},
    {"json": {"error": "Rate limit exceeded"}},  # a string, not an object: this one used to crash
    {"json": {"error": 5}},
    {"json": {"error": None}},
    {"json": {"message": "no error key"}},
    {"json": ["a", "list"]},
    {"json": "just a string"},
    {"json": None},
    {"text": "<html><body>502 Bad Gateway</body></html>"},
    {"content": b""},
    {"content": b"\xff\xfe not utf-8"},
]


def answer(status, body):
    return lambda req: httpx.Response(status, **body)


@pytest.mark.parametrize("body", ERROR_BODIES)
@pytest.mark.parametrize("status", [400, 403, 500, 502, 503])
def test_any_error_body_becomes_a_provider_error(status, body):
    for call in (
        lambda r: r.routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT)),
        lambda r: r.locate("Chicago", "Detroit"),
    ):
        with pytest.raises(ProviderError, match=f"returned {status}") as e:
            call(router(answer(status, body)))
        assert not isinstance(e.value, Busy)


@pytest.mark.parametrize("body", ERROR_BODIES)
def test_busy_says_so_plainly_whatever_the_body(body):
    for call in (
        lambda r: r.routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT)),
        lambda r: r.routes(Place("Gary", GARY), Place("Hammond", HAMMOND)),
        lambda r: r.locate("Chicago", "Detroit"),
    ):
        with pytest.raises(Busy) as e:
            call(router(answer(429, body)))
        assert str(e.value) == "The routing service is busy. Wait a minute and try again."


def test_the_error_message_keeps_the_service_words_but_not_markup_or_length():
    r = ors.OrsRouting("test-key")
    say = lambda **body: ors._error_detail(httpx.Response(400, **body))  # noqa: E731
    assert say(json={"error": {"message": "Point is out of range"}}) == "Point is out of range"
    assert say(json={"error": "Rate  limit\nexceeded"}) == "Rate limit exceeded"
    assert say(json={"error": {"message": ["nested"]}}) == ""
    assert len(say(json={"error": "x" * 5000})) == 200
    assert say(text="<html>oops</html>") == ""
    assert r.requests == 0


BAD_ROUTE_REPLIES = [
    {"content": b"not json"},
    {"json": ["features"]},
    {"json": {"features": "nope"}},
    {"json": {"features": [{}]}},
    {"json": {"features": [{"geometry": {"coordinates": [[1, 2]]}, "properties": {"summary": {"distance": 1, "duration": 1}}}]}},
    {"json": {"features": [{"geometry": {"coordinates": [[1, 2], [3]]}, "properties": {"summary": {"distance": 1, "duration": 1}}}]}},
    {"json": {"features": [{"geometry": {"coordinates": [[1, 2], [3, 4]]}, "properties": {"summary": {"distance": "far"}}}]}},
    {"json": {"features": [{"geometry": {"coordinates": [[1, 2], [3, 4]]}, "properties": {"summary": {"distance": 1, "duration": 1},
                                                                                         "segments": [{"steps": ["walk"]}]}}]}},
]


@pytest.mark.parametrize("body", BAD_ROUTE_REPLIES)
@pytest.mark.parametrize("ends", [(CHICAGO, DETROIT), (GARY, HAMMOND)], ids=["built", "alternatives"])
def test_a_200_with_a_route_that_makes_no_sense_is_a_provider_error(body, ends):
    with pytest.raises(ProviderError):
        router(answer(200, body)).routes(Place("A", ends[0]), Place("B", ends[1]))


@pytest.mark.parametrize("body", [
    {"content": b"not json"},
    {"json": []},
    {"json": {"features": [{"geometry": None}]}},
    {"json": {"features": [{"geometry": {"coordinates": ["a", "b"]}}]}},
    {"json": {"features": [{"geometry": {"coordinates": [1]}}]}},
])
def test_a_200_with_a_place_that_makes_no_sense_is_a_provider_error(body):
    with pytest.raises(ProviderError):
        router(answer(200, body)).locate("Chicago", "Detroit")


# ---- a busy service part way through a trip ---------------------------------------------------


def three_way(busy_after: int):
    """Direct, then variants north and south; the service turns busy after `busy_after` calls."""
    calls = []

    def handler(req):
        calls.append(1)
        if len(calls) > busy_after:
            return httpx.Response(429, json={"error": "Rate limit exceeded"})
        c = [tuple(p) for p in json.loads(req.content)["coordinates"]]
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature(c, 322)]})
        north = c[1][1] > (c[0][1] + c[2][1]) / 2
        return httpx.Response(200, json={"features": [feature(c, 340 if north else 360, "US-12" if north else "I-80")]})

    return handler


def test_busy_after_the_direct_route_returns_the_routes_already_found():
    trip = (Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    only_direct = router(three_way(busy_after=1)).routes(*trip)
    assert isinstance(only_direct, PartialRoutes) and [x.name for x in only_direct] == ["Direct"]
    # Every northern offset answered; the service turned busy on the south side.
    two = router(three_way(busy_after=1 + len(ors.VIA_OFFSETS))).routes(*trip)
    assert isinstance(two, PartialRoutes) and [x.name for x in two] == ["Direct", "Northern"]
    whole = router(three_way(busy_after=99)).routes(*trip)
    assert not isinstance(whole, PartialRoutes) and [x.name for x in whole] == ["Direct", "Northern", "Southern"]


def test_busy_on_the_direct_route_fails_the_trip_with_the_plain_message():
    with pytest.raises(Busy, match="Wait a minute"):
        router(three_way(busy_after=0)).routes(Place("Chicago", CHICAGO), Place("Detroit", DETROIT))


class TimedCache(dict):
    """A cache that remembers the timeout each key was stored with."""

    def __init__(self):
        super().__init__()
        self.timeouts = {}

    def get_many(self, keys):
        return {k: self[k] for k in keys if k in self}

    def set_many(self, data, timeout="default"):
        self.update(data)
        self.timeouts.update({k: timeout for k in data})


def test_a_partial_set_is_cached_for_a_minute_and_a_whole_one_for_the_usual_time():
    trip = (Place("Chicago", CHICAGO), Place("Detroit", DETROIT))
    partial, whole = TimedCache(), TimedCache()
    CachedRouting(router(three_way(busy_after=1)), partial).routes(*trip)
    CachedRouting(router(three_way(busy_after=99)), whole).routes(*trip)
    assert list(partial.timeouts.values()) == [PARTIAL_TTL] == [60]
    assert list(whole.timeouts.values()) == ["default"]  # the cache's own lifetime, never None (forever)
