"""Real routing replies, recorded once and replayed: the trips the live router really builds,
under made-up weather that makes each rule decide, with no network."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest

from tests.conftest import DictCache
from waypoint.engine.geo import haversine_mi
from waypoint.engine.recommend import recommend
from waypoint.planner import InvalidTrip, Trip, build_frames, plan_trip
from waypoint.providers import ors
from waypoint.providers.base import HourWeather, NoRoute, NotFound, PartialRoutes, Place, ProviderError
from waypoint.providers.cached import CachedRouting, CachedWeather
from waypoint.providers.replay import ReplayTransport, recorded_routing

RECORDINGS = Path(__file__).resolve().parent.parent / "recordings"
NOW = datetime(2026, 12, 18, 15, tzinfo=timezone.utc)
DEPART = datetime(2026, 12, 19, 14, tzinfo=timezone.utc)

# origin, destination, routes fastest first, zones the trip passes through (origin first, destination last)
PAIRS = [
    ("Chicago, IL", "Detroit, MI", ["Direct", "Southern", "Northern"], ["America/Chicago", "America/Detroit"]),
    ("Detroit, MI", "Chicago, IL", ["Direct", "Southern", "Northern"], ["America/Detroit", "America/Chicago"]),
    ("Denver, CO", "Salt Lake City, UT", ["Northern", "Direct", "Southern"], ["America/Denver", "America/Denver"]),
    ("Seattle, WA", "Spokane, WA", ["Direct", "Northern"], ["America/Los_Angeles", "America/Los_Angeles"]),
    ("Dallas, TX", "Houston, TX", ["Direct", "Western", "Eastern"], ["America/Chicago", "America/Chicago"]),
    ("Chicago, IL", "Gary, IN", ["Western", "Central", "Eastern"], ["America/Chicago", "America/Chicago"]),
    ("New York, NY", "Los Angeles, CA", ["Direct", "Northern", "Southern"], ["America/New_York", "America/Los_Angeles"]),
]
IDS = [f"{a.split(',')[0]}-{b.split(',')[0]}" for a, b, *_ in PAIRS]


class Scripted:
    """Made-up weather: wind by checkpoint position, calm everywhere else. No horizon unless given."""

    name = "scripted"
    cache_namespace = "scripted"
    max_grid = (20, 12)
    cache_ttl = 3600

    def __init__(self, wind: dict[tuple[float, float], float] | None = None, end: datetime | None = None):
        self.wind = wind or {}
        self.end = end

    def forecast_end(self, now):
        return self.end

    def hourly(self, points, start, hours):
        return [[HourWeather(self.wind.get(_key(p), 5.0), 0.0, 0.0, 270.0)] * hours for p in points]


def _key(p) -> tuple[float, float]:
    return (round(p[0], 5), round(p[1], 5))


def routing():
    return CachedRouting(recorded_routing(RECORDINGS), DictCache())


def plan(a, b, wind=None, load=35_000, spacing=25, depart=DEPART, end=None, router=None):
    return plan_trip(Trip(a, b, depart, load, spacing), router or routing(), CachedWeather(Scripted(wind, end), DictCache()), now=NOW)


def brute(summaries):
    """The pick by hand: no No Travel mile, then fewest Severe, High, lowest average risk, time."""
    best = -1
    for i, s in enumerate(summaries):
        if s.no_travel_mi:
            continue
        if best < 0 or (s.severe_mi, s.high_mi, s.avg_risk, s.mins) < tuple(
            getattr(summaries[best], k) for k in ("severe_mi", "high_mi", "avg_risk", "mins")
        ):
            best = i
    return best


# ---- every recorded pair --------------------------------------------------------------------


@pytest.mark.parametrize("a,b,names,zones", PAIRS, ids=IDS)
@pytest.mark.parametrize("spacing", [10, 25, 50])
def test_a_recorded_trip_holds_together(a, b, names, zones, spacing):
    p = plan(a, b, spacing=spacing)
    assert [x.route.name for x in p.plans] == names
    assert [x.route.duration_min for x in p.plans] == sorted(x.route.duration_min for x in p.plans)
    assert not p.partial
    for x in p.plans:
        r, cps = x.route, x.checkpoints
        # Checkpoint miles add up to the route, from mile 0, each starting where the last ended.
        assert sum(c.miles for c in cps) == r.miles
        assert cps[0].mile == 0 and all(c.mile == q.mile + q.miles for q, c in zip(cps, cps[1:]))
        assert cps[-1].mile + cps[-1].miles == r.miles  # the last one runs to the destination
        # ETAs only go forward, and the last falls before arrival.
        assert all(q.eta_min < c.eta_min for q, c in zip(cps, cps[1:])) and cps[-1].eta_min < r.duration_min
        # The road starts and ends at the places asked for.
        assert haversine_mi(r.geometry[0], p.origin.position) < 5 and haversine_mi(r.geometry[-1], p.destination.position) < 5
    assert p.recommendation.winner == brute([x.summary for x in p.plans])


@pytest.mark.parametrize("a,b,names,zones", PAIRS, ids=IDS)
def test_clock_times_are_in_the_zone_of_each_place(a, b, names, zones):
    from waypoint.zones import zone_at

    p = plan(a, b)
    assert [zone_at(p.origin.position), zone_at(p.destination.position)] == zones
    for x in p.plans:
        assert zone_at(x.checkpoints[0].position) == zones[0]


def test_new_york_to_los_angeles_crosses_four_time_zones():
    from waypoint.zones import zone_at

    p = plan("New York, NY", "Los Angeles, CA")
    seen = []
    for c in p.plans[0].checkpoints:
        z = ZoneInfo(zone_at(c.position)).utcoffset(DEPART)
        if not seen or seen[-1] != z:
            seen.append(z)
    assert [int(z.total_seconds() // 3600) for z in seen] == [-5, -6, -7, -8]  # never back east


# ---- made-up weather: every rule decides once ---------------------------------------------------

WIND = {"low": 5, "moderate": 30, "high": 40, "severe": 50, "no_travel": 60}


def storm(p, per_route: dict[int, list[str]]):
    """Wind on checkpoints only one route passes, from the middle of each route outward."""
    count: dict[tuple, int] = {}
    for x in p.plans:
        for c in x.checkpoints:
            count[_key(c.position)] = count.get(_key(c.position), 0) + 1
    wind = {}
    for i, levels in per_route.items():
        own = [c for c in p.plans[i].checkpoints if count[_key(c.position)] == 1]
        own.sort(key=lambda c: abs(c.index - len(p.plans[i].checkpoints) / 2))
        assert len(own) >= len(levels), "not enough checkpoints on this route alone"
        for c, level in zip(own, levels):
            wind[_key(c.position)] = WIND[level]
    return wind


CASES = [
    # name, wind per route (0 Direct, 1 Southern, 2 Northern), winner, runner-up, deciding criterion
    ("No Travel excludes the fastest", {0: ["no_travel"]}, 1, 2, "mins"),
    ("Severe miles decide", {0: ["severe", "severe"], 1: ["severe"], 2: ["severe", "severe", "severe"]}, 1, 0, "severe_mi"),
    ("High miles decide", {0: ["high", "high"], 1: ["high", "high", "high"], 2: ["high"]}, 2, 0, "high_mi"),
    ("Average risk decides", {0: ["moderate", "moderate"], 1: ["moderate"], 2: ["moderate", "moderate", "moderate"]}, 1, 0, "avg_risk"),
    ("Time decides when the risk ties", {}, 0, 1, "mins"),
    ("Every route has No Travel", {0: ["no_travel", "no_travel"], 1: ["no_travel"], 2: ["no_travel", "no_travel", "no_travel"]}, -1, -1, None),
]


@pytest.mark.parametrize("name,per_route,winner,runner_up,deciding", CASES, ids=[c[0] for c in CASES])
def test_each_rule_decides_a_winner_on_real_routes(name, per_route, winner, runner_up, deciding):
    calm = plan("Chicago, IL", "Detroit, MI")
    # 20,000 lb: under both load rules, so the wind alone sets each level.
    p = plan("Chicago, IL", "Detroit, MI", wind=storm(calm, per_route), load=20_000)
    rec = p.recommendation
    assert (rec.winner, rec.runner_up, rec.deciding_criterion) == (winner, runner_up, deciding)
    assert rec.winner == brute([x.summary for x in p.plans])
    if winner < 0:
        assert rec.selected == 1  # the least No Travel
        assert all(b.state == "stop" for b in p.briefs)


def test_an_exact_tie_on_real_routes_keeps_route_order():
    # Denver to Salt Lake City: Northern and Direct both take 613 min and, in calm weather,
    # tie on every count. Route order (the service's seconds) puts Northern first.
    p = plan("Denver, CO", "Salt Lake City, UT")
    rec = p.recommendation
    assert [x.route.name for x in p.plans[:2]] == ["Northern", "Direct"]
    four = lambda s: (s.no_travel_mi, s.severe_mi, s.high_mi, s.avg_risk, s.mins)  # noqa: E731
    assert four(p.plans[0].summary) == four(p.plans[1].summary) == (0, 0, 0, 0.0, 613)
    assert (rec.winner, rec.runner_up, rec.deciding_criterion) == (0, 1, None)
    assert p.why == "Identical to Route 02 on all four criteria; listed first."


def test_the_reason_names_the_highway_as_the_road_sign_does():
    calm = plan("Denver, CO", "Salt Lake City, UT")
    direct = [x.route.name for x in calm.plans].index("Direct")
    assert calm.plans[direct].route.via == "US-287"
    p = plan("Denver, CO", "Salt Lake City, UT", wind=storm(calm, {direct: ["no_travel"]}), load=20_000)
    reason = p.briefs[p.recommendation.winner].reason
    assert reason == "Avoids the 60 mph winds on the Direct route (US-287)."


def test_a_load_rule_calls_sustained_wind_winds():
    """The forecast is sustained wind, so no reason may claim gusts, with the load rule or without."""
    calm = plan("Denver, CO", "Salt Lake City, UT")
    direct = [x.route.name for x in calm.plans].index("Direct")
    p = plan("Denver, CO", "Salt Lake City, UT", wind=storm(calm, {direct: ["severe"]}), load=35_000)
    assert p.briefs[p.recommendation.winner].reason == "Avoids the 50 mph winds on the Direct route (US-287)."
    out = p.briefs[direct].reason
    assert out.startswith("50 mph winds with 35,000 lb make it No Travel for ")


# The load rules: wind 45–54 with over 30,000 lb is No Travel; wind 35–44 with over 40,000 lb is Severe.
LOADS = [
    (0, "high", "severe"), (1, "high", "severe"), (24_999, "high", "severe"), (25_000, "high", "severe"),
    (30_000, "high", "severe"), (30_001, "high", "no_travel"), (40_000, "high", "no_travel"),
    (40_001, "severe", "no_travel"), (80_000, "severe", "no_travel"),
]


@pytest.mark.parametrize("load,at_40,at_50", LOADS, ids=[str(x[0]) for x in LOADS])
def test_the_load_boundaries_change_the_level_on_a_real_route(load, at_40, at_50):
    calm = plan("Chicago, IL", "Detroit, MI")
    direct = [c for c in calm.plans[0].checkpoints]
    mid = direct[len(direct) // 2]
    levels = {"high": 2, "severe": 3, "no_travel": 4}
    for wind, expect in ((40, at_40), (50, at_50)):
        p = plan("Chicago, IL", "Detroit, MI", wind={_key(mid.position): wind}, load=load)
        assert p.plans[0].checkpoints[mid.index].risk.level == levels[expect], (wind, load)


# ---- places ---------------------------------------------------------------------------------


def test_places_that_are_not_in_the_us_or_not_places_are_not_found():
    r = recorded_routing(RECORDINGS)
    for text in ("Toronto, ON", "zzqxv kkj"):
        with pytest.raises(NotFound, match=f"Could not find {text} in the US"):
            r._geocode(text)


def test_the_place_named_wins_over_the_services_first_guess():
    r = recorded_routing(RECORDINGS)
    assert r._geocode("Honolulu, HI").label == "Honolulu, HI, USA"  # the service ranks Kaneohe first
    assert r._geocode("chicago").label == "Chicago, IL, USA"
    assert r._geocode("  Chicago,   IL ").label == "Chicago, IL, USA"  # spaces do not change the question


def test_honolulu_has_no_truck_route_to_detroit():
    with pytest.raises(NoRoute, match="No truck route between these places."):
        plan("Honolulu, HI", "Detroit, MI")


def test_two_spellings_of_one_place_are_not_a_trip():
    with pytest.raises(InvalidTrip, match="Pick two different places.") as e:
        plan("Chicago, IL", "chicago")
    assert e.value.field == "destination"


def test_a_route_of_no_length_is_a_provider_error_not_a_crash():
    # What the service answers for one point to itself: 200, 0 m, a single coordinate.
    def handler(req):
        c = req.read() and [-87.62, 41.88]
        return httpx.Response(200, json={"features": [{"geometry": {"coordinates": [c]},
                                                       "properties": {"summary": {"distance": 0.0, "duration": 0.0}, "segments": [{}]}}]})

    r = ors.OrsRouting("k")
    r._client = httpx.Client(base_url=ors.BASE_URL, transport=httpx.MockTransport(handler))
    with pytest.raises(ProviderError):
        r.routes(Place("a", (-87.62, 41.88)), Place("b", (-87.62, 41.88)))


# ---- the forecast horizon -----------------------------------------------------------------------


def leave_by(message, depart, zone):
    """The time a refusal names, as an aware datetime in the origin's zone."""
    named = datetime.strptime(message.split("Leave by ")[1].split(" at the latest")[0].rsplit(" ", 1)[0], "%b %d, %H:%M")
    return named.replace(year=depart.year if named.month <= depart.month else depart.year - 1, tzinfo=ZoneInfo(zone))


def test_a_departure_whose_weather_map_passes_the_forecast_says_when_to_leave():
    end = NOW.replace(hour=0) + timedelta(days=16) - timedelta(hours=1)  # as Open-Meteo's would be
    depart = end - timedelta(hours=40)  # the trip would fit, the 48-hour map would not
    with pytest.raises(InvalidTrip) as e:
        plan("Chicago, IL", "Detroit, MI", depart=depart, end=end)
    assert e.value.field == "departAt"
    msg = str(e.value)
    assert msg.startswith("Leave by ") and "the weather map needs the 48 hours after you leave." in msg
    assert "The forecast ends at Jan 2, 17:00 CST" in msg  # the real limit, in the origin's zone
    latest = leave_by(msg, depart, "America/Chicago")
    assert latest == end - timedelta(hours=48)
    assert plan("Chicago, IL", "Detroit, MI", depart=latest, end=end).plans  # leaving then fits
    with pytest.raises(InvalidTrip):
        plan("Chicago, IL", "Detroit, MI", depart=latest + timedelta(hours=1), end=end)
    # The weather map is refused the same way, and with the same words.
    with pytest.raises(InvalidTrip) as f:
        build_frames(Trip("Chicago, IL", "Detroit, MI", depart, 35_000, 25), routing(), CachedWeather(Scripted(None, end), DictCache()), now=NOW)
    assert str(f.value) == msg


def test_a_trip_longer_than_the_weather_map_must_still_arrive_inside_the_forecast():
    from waypoint.planner import _check_forecast_reaches

    end = NOW.replace(hour=0) + timedelta(days=16) - timedelta(hours=1)
    depart = end - timedelta(hours=60)  # the map fits; a 70-hour drive does not
    trip, origin = Trip("New York", "Los Angeles", depart, 35_000, 25), Place("New York, NY", (-74.01, 40.71))
    weather = CachedWeather(Scripted(None, end), DictCache())
    _check_forecast_reaches(trip, origin, 60, weather, NOW)  # arriving at the last forecast hour is fine
    with pytest.raises(InvalidTrip) as e:
        _check_forecast_reaches(trip, origin, 70, weather, NOW)
    assert str(e.value).startswith("The forecast does not reach your arrival. Leave by ")
    assert leave_by(str(e.value), depart, "America/New_York") == depart - timedelta(hours=10)


def test_open_meteo_reaches_sixteen_days_from_the_start_of_today():
    from waypoint.providers.openmeteo import OpenMeteoWeather

    assert OpenMeteoWeather.forecast_end(NOW) == datetime(2027, 1, 2, 23, tzinfo=timezone.utc)


# ---- a busy, slow or failing service part way through ---------------------------------------------


def replay_then(fail_after: int, reply):
    """The recorded replies, until `fail_after` calls; then `reply` (a status and body, or an exception)."""
    t = ReplayTransport(RECORDINGS)
    calls = []

    def handler(req):
        calls.append(req)
        if len(calls) > fail_after:
            if isinstance(reply, Exception):
                raise reply
            return httpx.Response(reply[0], json=reply[1])
        return t.handle_request(req)

    r = ors.OrsRouting("k")
    r._client = httpx.Client(base_url=ors.BASE_URL, transport=httpx.MockTransport(handler))
    return r, calls


@pytest.mark.parametrize("reply", [
    (429, {"error": "Rate limit exceeded"}),
    (500, {"error": {"message": "Internal error"}}),
    (503, "upstream connect error"),
    httpx.ReadTimeout("timed out"),
], ids=["busy", "500", "503", "timeout"])
def test_any_failure_after_the_direct_route_keeps_what_was_found(reply):
    r, calls = replay_then(3, reply)  # two places, the direct route, then trouble
    o, d = r.locate("Chicago, IL", "Detroit, MI")
    routes = r.routes(o, d)
    assert isinstance(routes, PartialRoutes) and [x.name for x in routes] == ["Direct"]


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def test_the_variants_stop_when_the_time_budget_is_spent():
    t = ReplayTransport(RECORDINGS)
    clock, timeouts = Clock(), []

    def handler(req):
        if req.url.path == ors.DIRECTIONS_PATH:
            timeouts.append(req.extensions["timeout"]["read"])
            clock.t += 10.0  # every directions call takes ten seconds
        return t.handle_request(req)

    r = ors.OrsRouting("k", budget_s=25.0, clock=clock)
    r._client = httpx.Client(base_url=ors.BASE_URL, transport=httpx.MockTransport(handler))
    o, d = r.locate("Chicago, IL", "Detroit, MI")
    routes = r.routes(o, d)
    assert isinstance(routes, PartialRoutes)
    # The direct call (15 s), one variant (15 s), one more with the 5 s left, then no more.
    assert timeouts == [15.0, 15.0, 5.0]
    assert ors.TIMEOUT_S == 15.0 and ors.ROUTES_BUDGET_S == 25.0


def test_a_partial_set_says_so_fresh_and_from_the_cache():
    r, _ = replay_then(3, (429, {"error": "Rate limit exceeded"}))
    cache = DictCache()
    first = plan("Chicago, IL", "Detroit, MI", router=CachedRouting(r, cache))
    again = plan("Chicago, IL", "Detroit, MI", router=CachedRouting(r, cache))
    assert first.partial and again.partial and [x.route.name for x in again.plans] == ["Direct"]
    whole = plan("Chicago, IL", "Detroit, MI", router=CachedRouting(recorded_routing(RECORDINGS), DictCache()))
    assert not whole.partial and len(whole.plans) == 3
