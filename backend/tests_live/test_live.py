"""Live smoke test against the real routing and weather services. Opt-in, never in CI:
`pnpm test:live` (needs ORS_API_KEY in backend/.env). Spends about 10 routing calls."""

import os
from datetime import datetime, timedelta, timezone

import pytest

from waypoint.planner import FRAME_HOURS, Trip, build_frames, plan_trip
from waypoint.providers.cached import CachedRouting, CachedWeather
from waypoint.providers.openmeteo import OpenMeteoWeather
from waypoint.providers.ors import OrsRouting

pytestmark = pytest.mark.skipif(not os.environ.get("ORS_API_KEY"), reason="needs ORS_API_KEY")


class DictCache(dict):
    def get_many(self, keys):
        return {k: self[k] for k in keys if k in self}

    def set_many(self, data, timeout=None):
        self.update(data)

    def set(self, key, value, timeout=None):
        self[key] = value


@pytest.mark.parametrize("origin, destination", [("Chicago, IL", "Detroit, MI"), ("Dallas, TX", "Denver, CO")])
def test_live_trip(origin, destination):
    ors, cache = OrsRouting(os.environ["ORS_API_KEY"]), DictCache()
    routing, weather = CachedRouting(ors, cache), CachedWeather(OpenMeteoWeather(), cache)
    depart = (datetime.now(timezone.utc) + timedelta(hours=2)).replace(minute=0, second=0, microsecond=0)
    trip = Trip(origin, destination, depart, 35_000, 25)

    plan = plan_trip(trip, routing, weather)
    routes = [p.route for p in plan.plans]
    assert 2 <= len(routes) <= 3, "three routes, or an honest two"
    assert len({r.name for r in routes}) == len(routes)
    for p in plan.plans:
        r = p.route
        assert r.miles > 0 and r.duration_min > 0 and len(r.geometry) > 10
        assert sum(leg.miles for leg in r.legs) == pytest.approx(r.miles, abs=2)
        assert sum(leg.duration_min for leg in r.legs) == pytest.approx(r.duration_min, abs=2)
        assert abs(len(p.checkpoints) - r.miles / 25) <= 1
        assert all(b.mile - a.mile == 25 for a, b in zip(p.checkpoints, p.checkpoints[1:]))
        assert p.checkpoints[-1].eta > p.checkpoints[0].eta
    assert plan.weather_fetched > 0, "checkpoint weather came from Open-Meteo"
    assert plan.recommendation.winner in range(len(routes))

    frames = build_frames(trip, routing, weather)
    assert len(frames.frames) == FRAME_HOURS + 1 and len(frames.frames[0].wind) == frames.grid.cols * frames.grid.rows

    print(
        f"\n{origin} → {destination}: {len(routes)} routes "
        + ", ".join(f"{r.name} {r.miles} mi {r.duration_min} min via {r.via}" for r in routes)
        + f" · recommended {routes[plan.recommendation.winner].name}"
        + f" · routing calls {ors.requests} (quota left: {ors.remaining})"
        + f" · weather point-hours {plan.weather_fetched} + frames {frames.weather_fetched}"
    )
