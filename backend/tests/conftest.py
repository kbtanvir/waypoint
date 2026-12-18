from datetime import datetime, timedelta, timezone

import pytest

from waypoint.planner import Trip
from waypoint.providers.base import forecast_horizon
from waypoint.providers.cached import CachedRouting, CachedWeather
from waypoint.providers.fake import FakeRouting, FakeWeather

# A fixed scenario epoch, so the simulated weather is the same on every run.
EPOCH = datetime(2027, 1, 5, 14, tzinfo=timezone.utc)


class DictCache(dict):
    def get_many(self, keys):
        return {k: self[k] for k in keys if k in self}

    def set_many(self, data, timeout=None):
        self.update(data)


@pytest.fixture
def cache():
    return DictCache()


@pytest.fixture
def fake_weather():
    w = FakeWeather(EPOCH - timedelta(days=1))
    w.forecast_end = lambda now: forecast_horizon(EPOCH - timedelta(days=1))  # today, for these tests
    assert w.epoch == EPOCH.astimezone(w.epoch.tzinfo)
    return w


@pytest.fixture
def providers(cache, fake_weather):
    return CachedRouting(FakeRouting(), cache), CachedWeather(fake_weather, cache)


def trip(depart_h=0, load=35_000, spacing=25):
    return Trip("Chicago", "Detroit", EPOCH + timedelta(hours=depart_h), load, spacing)
