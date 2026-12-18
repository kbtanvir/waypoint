"""Live trips end to end through the API, against a stand-in for the routing service: several
city pairs, the cache in front of the service, a busy service, and what reaches the log."""

import json
import logging
import math
import os
from datetime import datetime, timedelta, timezone

import django
import httpx
import pytest

os.environ.update(
    DJANGO_SETTINGS_MODULE="config.settings",
    DJANGO_SECRET_KEY="test-only",
    DJANGO_DEBUG="false",
    DJANGO_ALLOWED_HOSTS="testserver",
    PORT="0",
    ROUTING_PROVIDER="live",
    WEATHER_PROVIDER="live",
    ORS_API_KEY="placeholder",
)
django.setup()

from django.core.cache import cache as django_cache  # noqa: E402
from django.test import Client  # noqa: E402
from rest_framework.test import APIRequestFactory  # noqa: E402

from waypoint import providers, views  # noqa: E402
from waypoint.engine.geo import haversine_mi  # noqa: E402
from waypoint.providers import ors  # noqa: E402
from waypoint.providers.base import CONNECT_S, REQUEST_BUDGET_S, RoutingError, call_timeout, request_budget, time_left  # noqa: E402
from waypoint.providers.fake import FakeWeather, scenario_epoch  # noqa: E402
from waypoint.providers.openmeteo import OpenMeteoWeather  # noqa: E402
from waypoint.views import FramesView, TripView  # noqa: E402

KEY = "test-routing-key-7f3a9c"  # must never reach the log

CITIES = {
    "Philadelphia, PA": (-75.165, 39.953),
    "Pittsburgh, PA": (-79.996, 40.441),
    "Dallas, TX": (-96.797, 32.777),
    "Houston, TX": (-95.369, 29.760),
    "Baltimore, MD": (-76.612, 39.290),
    "Washington, DC": (-77.037, 38.907),
    "Buffalo, NY": (-78.878, 42.886),
    "Albany, NY": (-73.756, 42.652),
    "Kansas City, MO": (-94.578, 39.100),
    "Denver, CO": (-104.990, 39.739),
}


def line(points, step_mi=4.0):
    """A road through the given points, a vertex every few miles, and where each point sits on it."""
    out, marks = [points[0]], [0]
    for p, q in zip(points, points[1:]):
        n = max(1, math.ceil(haversine_mi(p, q) / step_mi))
        out += [(p[0] + (q[0] - p[0]) * t / n, p[1] + (q[1] - p[1]) * t / n) for t in range(1, n + 1)]
        marks.append(len(out) - 1)
    return out, marks


def feature(points, road, mph=55.0):
    geometry, marks = line(points)
    miles = sum(haversine_mi(p, q) for p, q in zip(geometry, geometry[1:]))
    meters, seconds = miles * ors.METERS_PER_MILE, miles / mph * 3600
    return {
        "geometry": {"coordinates": [list(p) for p in geometry]},
        "properties": {
            "summary": {"distance": meters, "duration": seconds},
            "segments": [{"steps": [{"name": road, "distance": meters, "duration": seconds}]}],
            "way_points": marks,
        },
    }


class Service:
    """The routing service: geocodes the cities above and routes along straight roads. Between
    Buffalo and Albany the southern via-points snap back onto the direct road, as on the Thruway."""

    def __init__(self):
        self.calls = 0
        self.busy_after: int | None = None  # answer 429 after this many calls
        self.fault: Exception | None = None  # raise this from inside the client

    def __call__(self, req: httpx.Request) -> httpx.Response:
        assert req.headers["authorization"] == KEY
        self.calls += 1
        if self.fault:
            raise self.fault
        if self.busy_after is not None and self.calls > self.busy_after:
            return httpx.Response(429, json={"error": "Rate limit exceeded"})
        if req.url.path == ors.GEOCODE_PATH:
            text = req.url.params["text"]
            lon, lat = CITIES[text]
            return httpx.Response(200, json={"features": [{"geometry": {"coordinates": [lon, lat]}, "properties": {"label": text, "layer": "locality"}}]})
        body = json.loads(req.content)
        c = [tuple(p) for p in body["coordinates"]]
        a, b = c[0], c[-1]
        if "alternative_routes" in body:  # a short trip: the service offers its own alternatives
            mid = ((a[0] + b[0]) / 2 - 0.08, (a[1] + b[1]) / 2 + 0.05)
            return httpx.Response(200, json={"features": [feature([a, b], "I-95"), feature([a, mid, b], "US-1", mph=45)]})
        if len(c) == 2:
            return httpx.Response(200, json={"features": [feature([a, b], "I-90")]})
        via = c[1]
        south = via[1] < (a[1] + b[1]) / 2
        if a == CITIES["Buffalo, NY"] and south:
            return httpx.Response(200, json={"features": [feature([a, b], "I-90", mph=52)]})
        return httpx.Response(200, json={"features": [feature(c, "US-20" if not south else "US-6", mph=50)]})


@pytest.fixture
def service(monkeypatch):
    s = Service()
    r = ors.OrsRouting(KEY)
    r._client = httpx.Client(base_url=ors.BASE_URL, headers={"Authorization": KEY}, transport=httpx.MockTransport(s))
    monkeypatch.setattr(providers, "_live_routing", lambda: r)
    monkeypatch.setattr(providers, "_live_weather", lambda: FakeWeather(datetime.now(timezone.utc)))
    django_cache.clear()
    yield s
    django_cache.clear()


def body(origin, destination, **kw):
    return {
        "origin": origin,
        "destination": destination,
        "departAt": scenario_epoch(datetime.now(timezone.utc)).isoformat(),
        "loadLb": 35_000,
        "spacingMi": 25,
        **kw,
    }


def post(view, data):
    return view.as_view()(APIRequestFactory().post("/", data, format="json"))


def brute_winner(routes):
    """The pick by hand: drop routes with No Travel, then fewest Severe, High, lowest average, time."""
    best = -1
    for i, r in enumerate(routes):
        s = r["summary"]
        if s["noTravelMi"] > 0:
            continue
        if best < 0:
            best = i
            continue
        b = routes[best]["summary"]
        for k in ("severeMi", "highMi", "avgRisk", "mins"):
            if s[k] != b[k]:
                if s[k] < b[k]:
                    best = i
                break
    return best


PAIRS = [
    # origin, destination, route names, zones crossed
    ("Philadelphia, PA", "Pittsburgh, PA", ["Direct", "Northern", "Southern"], {"America/New_York"}),
    ("Dallas, TX", "Houston, TX", ["Direct", "Western", "Eastern"], {"America/Chicago"}),
    ("Baltimore, MD", "Washington, DC", ["Western", "Eastern"], {"America/New_York"}),
    ("Buffalo, NY", "Albany, NY", ["Direct", "Northern"], {"America/New_York"}),
    ("Kansas City, MO", "Denver, CO", ["Direct", "Northern", "Southern"], {"America/Chicago", "America/Denver"}),
]


@pytest.mark.parametrize("origin,destination,names,zones", PAIRS, ids=[f"{p[0]}-{p[1]}" for p in PAIRS])
def test_a_live_trip_plans_end_to_end(service, origin, destination, names, zones):
    r = post(TripView, body(origin, destination))
    assert r.status_code == 200, r.data
    d = r.data
    assert d["meta"]["routing"] == "live"
    assert sorted(x["name"] for x in d["routes"]) == sorted(names)
    assert d["routes"][0]["durationMin"] == min(x["durationMin"] for x in d["routes"])  # fastest first
    assert {cp["zone"] for x in d["routes"] for cp in x["checkpoints"]} | {d["trip"]["destination"]["zone"]} == zones
    rec = d["recommendation"]
    assert rec["winner"] == brute_winner(d["routes"])
    assert sorted(rec["order"]) == list(range(len(d["routes"])))
    for x in d["routes"]:
        assert x["checkpoints"][0]["mile"] == 0 and x["checkpoints"][-1]["mile"] <= x["miles"]
        etas = [cp["etaMin"] for cp in x["checkpoints"]]
        assert etas == sorted(etas)


def test_a_short_trip_takes_one_call_for_its_routes(service):
    assert haversine_mi(CITIES["Baltimore, MD"], CITIES["Washington, DC"]) < ors.ALTERNATIVES_MAX_MI
    assert post(TripView, body("Baltimore, MD", "Washington, DC")).status_code == 200
    assert service.calls == 2 + 1  # two places, one directions call


def test_a_trip_crossing_a_time_zone_names_each_end_in_its_own(service):
    d = post(TripView, body("Kansas City, MO", "Denver, CO")).data
    assert d["trip"]["origin"]["zone"] == "America/Chicago" and d["trip"]["destination"]["zone"] == "America/Denver"


def test_load_time_and_spacing_never_ask_the_routing_service_again(service):
    first = body("Philadelphia, PA", "Pittsburgh, PA")
    assert post(TripView, first).status_code == 200
    calls = service.calls
    later = (datetime.fromisoformat(first["departAt"]) + timedelta(hours=5)).isoformat()
    for change in ({"loadLb": 45_000}, {"departAt": later}, {"spacingMi": 10}, {"spacingMi": 50},
                   {"origin": "  philadelphia, pa "}):
        assert post(TripView, {**first, **change}).status_code == 200, change
    assert post(FramesView, first).status_code == 200
    assert service.calls == calls  # every one of those came from the cache


def test_a_busy_service_is_a_503_with_words_for_the_driver(service):
    service.busy_after = 0
    r = post(TripView, body("Dallas, TX", "Houston, TX"))
    assert r.status_code == 503
    assert r.data == {"detail": "The routing service is busy. Wait a minute and try again."}


def test_a_service_that_turns_busy_after_the_direct_route_still_plans_the_trip(service):
    service.busy_after = 2 + 1  # both places and the direct route, then 429s
    r = post(TripView, body("Dallas, TX", "Houston, TX"))
    assert r.status_code == 200
    assert [x["name"] for x in r.data["routes"]] == ["Direct"]
    assert r.data["recommendation"]["winner"] == brute_winner(r.data["routes"])


class Grab(logging.Handler):
    def __init__(self):
        super().__init__()
        self.records: list[logging.LogRecord] = []

    def emit(self, record):
        self.records.append(record)


@pytest.fixture
def grab():
    handlers = []

    def attach(name):
        h = Grab()
        logging.getLogger(name).addHandler(h)
        handlers.append((name, h))
        return h

    yield attach
    for name, h in handlers:
        logging.getLogger(name).removeHandler(h)


def test_a_crash_is_logged_with_its_traceback_and_without_the_key(service, grab):
    service.fault = RuntimeError("the client broke")
    errors = grab("django.request")
    r = Client(raise_request_exception=False).post(
        "/api/trips", body("Dallas, TX", "Houston, TX"), content_type="application/json")
    assert r.status_code == 500
    [record] = [x for x in errors.records if x.levelno >= logging.ERROR]
    assert record.exc_info and record.exc_info[0] is RuntimeError
    # What the container log shows: the console handler the settings put on this logger.
    [console] = [h for h in logging.getLogger("django.request").handlers if type(h) is logging.StreamHandler]
    text = console.format(record)
    assert "Traceback" in text and "RuntimeError: the client broke" in text and "/api/trips" in text
    assert KEY not in text and "authorization" not in text.lower()


def test_an_upstream_failure_is_one_line_in_the_log(service, grab):
    service.busy_after = 0
    lines = grab("waypoint")
    assert post(TripView, body("Dallas, TX", "Houston, TX")).status_code == 503
    [record] = lines.records
    assert record.levelno == logging.WARNING and not record.exc_info
    assert record.getMessage() == "upstream failed: Busy: The routing service is busy. Wait a minute and try again."


# ---- a service that fails: plain words for the driver, the reason in the log ----------------------


def weather_that(monkeypatch, handler, sleep=lambda s: None):
    w = OpenMeteoWeather(sleep=sleep)
    w._client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(providers, "_live_weather", lambda: w)


def test_an_unreachable_routing_service_is_plain_words_and_the_reason_is_logged(service, grab):
    service.fault = httpx.ConnectError("refused")
    lines = grab("waypoint")
    r = post(TripView, body("Dallas, TX", "Houston, TX"))
    assert (r.status_code, r.data) == (503, {"detail": "The routing service isn't answering. Try again in a minute."})
    assert "ConnectError" in lines.records[0].getMessage()


@pytest.mark.parametrize("view", [TripView, FramesView])
@pytest.mark.parametrize("fault", [500, 429, "down"])
def test_a_failing_weather_service_is_plain_words_and_the_reason_is_logged(service, grab, monkeypatch, view, fault):
    def handler(req):
        if fault == "down":
            raise httpx.ConnectError("refused")
        return httpx.Response(fault)

    weather_that(monkeypatch, handler)
    lines = grab("waypoint")
    r = post(view, body("Dallas, TX", "Houston, TX"))
    assert (r.status_code, r.data) == (503, {"detail": "The weather service isn't answering. Try again in a minute."})
    assert ("ConnectError" if fault == "down" else str(fault)) in lines.records[0].getMessage()


SERIES = ("wind_speed_10m", "wind_direction_10m", "rain", "showers", "snowfall")


def good_weather(req) -> list[dict]:
    """A calm, complete reply: every place and hour asked for."""
    q = req.url.params
    start, end = (datetime.fromisoformat(q[k]) for k in ("start_hour", "end_hour"))
    n = int((end - start) / timedelta(hours=1)) + 1
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(n)]
    return [{"hourly": {"time": list(times), **{k: [1.0] * n for k in SERIES}}} for _ in q["latitude"].split(",")]


def with_value(value):
    def change(locations):
        locations[-1]["hourly"]["rain"][0] = value
        return locations

    return change


def without(*path):
    def change(locations):
        at = locations[-1]
        for key in path[:-1]:
            at = at[key]
        del at[path[-1]]
        return locations

    return change


@pytest.mark.parametrize("view", [TripView, FramesView])
def test_the_complete_weather_reply_the_bad_ones_are_made_from_is_accepted(service, monkeypatch, view):
    weather_that(monkeypatch, lambda req: httpx.Response(200, json=good_weather(req)))
    assert post(view, body("Dallas, TX", "Houston, TX")).status_code == 200


@pytest.mark.parametrize("view", [TripView, FramesView])
@pytest.mark.parametrize("bad", [
    pytest.param("<html>Service unavailable</html>", id="html"),
    pytest.param("", id="empty"),
    pytest.param(lambda locs: {"x": 1}, id="one-unknown-object"),
    pytest.param(lambda locs: [{"x": 1} for _ in locs], id="unknown-objects"),
    pytest.param(lambda locs: [None for _ in locs], id="nulls"),
    pytest.param(lambda locs: None, id="null"),
    pytest.param(lambda locs: [{"hourly": None} for _ in locs], id="hourly-null"),
    pytest.param(without("hourly"), id="no-hourly"),
    pytest.param(without("hourly", "time"), id="no-time"),
    pytest.param(without("hourly", "rain"), id="no-series"),
    pytest.param(without("hourly", "rain", -1), id="series-shorter-than-time"),
    pytest.param(with_value(None), id="value-null"),
    pytest.param(with_value("heavy"), id="value-words"),
    pytest.param(with_value([1.0]), id="value-list"),
    pytest.param(with_value(float("nan")), id="value-nan"),
    pytest.param(with_value(10**400), id="value-too-long"),
])
def test_an_unreadable_weather_reply_is_plain_words_and_the_reason_is_logged(service, grab, monkeypatch, view, bad):
    def handler(req):
        text = bad if isinstance(bad, str) else json.dumps(bad(good_weather(req)))
        return httpx.Response(200, text=text)

    weather_that(monkeypatch, handler)
    lines = grab("waypoint")
    r = post(view, body("Dallas, TX", "Houston, TX"))
    assert (r.status_code, r.data) == (503, {"detail": "The weather service isn't answering. Try again in a minute."})
    [record] = lines.records
    assert record.getMessage().startswith("upstream failed: WeatherError: weather service ")


# ---- one request's time ----------------------------------------------------------------------------


def test_routing_and_weather_together_finish_inside_the_request_budget(service, monkeypatch):
    """Every call hangs for as long as it is allowed to: the reply is still the plain 503, in time."""
    now = [0.0]
    asked = []

    def slow_routing(req):
        now[0] += 6.0  # slow, but it answers
        return service(req)

    def hung_weather(req):
        asked.append(req.extensions["timeout"]["read"])
        now[0] += asked[-1]
        raise httpx.ReadTimeout("slow")

    r = ors.OrsRouting(KEY, clock=lambda: now[0])
    r._client = httpx.Client(base_url=ors.BASE_URL, headers={"Authorization": KEY}, transport=httpx.MockTransport(slow_routing))
    monkeypatch.setattr(providers, "_live_routing", lambda: r)
    weather_that(monkeypatch, hung_weather, sleep=lambda s: now.__setitem__(0, now[0] + s))
    monkeypatch.setattr(views, "request_budget", lambda: request_budget(clock=lambda: now[0]))

    res = post(TripView, body("Kansas City, MO", "Denver, CO"))
    assert (res.status_code, res.data) == (503, {"detail": "The weather service isn't answering. Try again in a minute."})
    assert asked  # routing left the weather some time
    assert now[0] <= REQUEST_BUDGET_S
    assert REQUEST_BUDGET_S + CONNECT_S <= 50  # gunicorn stops a worker at 60 s; the rest is for planning


def test_outside_a_request_a_call_keeps_its_own_timeout():
    assert time_left(15.0, RoutingError) == 15.0
    with request_budget(10.0, clock=lambda: 0.0):
        assert time_left(15.0, RoutingError) == 10.0
    assert time_left(15.0, RoutingError) == 15.0


# ---- departures past the forecast, and the demo's own places ---------------------------------------


@pytest.mark.parametrize("view", [TripView, FramesView])
def test_a_departure_past_the_limit_names_it_before_any_route_is_asked_for(service, view):
    now = datetime.now(timezone.utc)
    r = post(view, body("Dallas, TX", "Houston, TX", departAt=(now + timedelta(days=15)).isoformat()))
    assert r.status_code == 400
    [message] = r.data["errors"]["departAt"]
    assert message.startswith("Leave by ") and " C" in message  # Dallas's own time, CST or CDT
    assert service.calls == 2  # the two place lookups


def test_a_departure_no_calendar_can_hold_is_a_400(service):
    r = post(TripView, body("Dallas, TX", "Houston, TX", departAt="9999-12-31T23:59:00Z"))
    assert r.status_code == 400 and "departAt" in r.data["errors"]
    assert service.calls == 0


@pytest.mark.parametrize("origin,destination", [("Seattle, WA", "Spokane, WA"), ("Gary, IN", "gary,  in")])
def test_the_demo_is_its_own_trip_whatever_places_are_sent(service, origin, destination):
    r = post(TripView, body(origin, destination, demo=True))
    assert r.status_code == 200
    assert [r.data["trip"][k]["label"] for k in ("origin", "destination")] == ["Chicago, IL", "Detroit, MI"]
    assert service.calls == 0


def test_connecting_has_a_short_limit_of_its_own():
    t = call_timeout(15.0, RoutingError)
    assert (t.connect, t.read) == (CONNECT_S, 15.0)
    with request_budget(3.0, clock=lambda: 0.0):
        t = call_timeout(15.0, RoutingError)
        assert (t.connect, t.read) == (3.0, 3.0)
