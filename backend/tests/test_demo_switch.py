"""The per-request demo switch: a live-configured server replays the demo storm without touching the network."""

import os
from datetime import datetime, timezone

import django
import pytest

# The real settings module, configured as the hosted app runs: live routing and live weather.
# The key is a placeholder; the live providers are stubbed to fail if anything reaches them.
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
from rest_framework.test import APIRequestFactory  # noqa: E402

from waypoint import providers  # noqa: E402
from waypoint.providers.fake import FakeRouting, FakeWeather, scenario_epoch  # noqa: E402
from waypoint.views import FramesView, TripView  # noqa: E402


class Network(Exception):
    pass


def explode():
    raise Network("a live provider was called")


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """Any reach for a live provider fails the test."""
    monkeypatch.setattr(providers, "_live_routing", explode)
    monkeypatch.setattr(providers, "_live_weather", explode)
    django_cache.clear()


def body(**kw):
    return {
        "origin": "Chicago, IL",
        "destination": "Detroit, MI",
        "departAt": scenario_epoch(datetime.now(timezone.utc)).isoformat(),
        "loadLb": 35_000,
        "spacingMi": 25,
        **kw,
    }


def post(view, data):
    return view.as_view()(APIRequestFactory().post("/", data, format="json"))


def test_demo_on_a_live_server_replays_the_storm_on_the_fakes():
    r = post(TripView, body(demo=True))
    assert r.status_code == 200
    assert r.data["meta"]["routing"] == "fake" and r.data["meta"]["weather"] == "fake"
    rec = r.data["recommendation"]
    assert [x["name"] for x in r.data["routes"]] == ["Northern", "Direct", "Southern"]
    assert rec["winner"] == 1 and rec["decidingCriterion"] == "high_mi"

    f = post(FramesView, body(demo=True))
    assert f.status_code == 200 and f.data["meta"]["weather"] == "fake"


def test_without_demo_a_live_server_goes_to_the_live_providers():
    for view in (TripView, FramesView):
        with pytest.raises(Network):
            post(view, body())
        with pytest.raises(Network):
            post(view, body(demo=False))


def test_demo_defaults_to_off_and_must_be_a_boolean():
    assert providers.routing_name() == "live" and providers.weather_name() == "live"
    assert post(TripView, body(demo="storm")).status_code == 400


def test_demo_and_live_never_share_a_cache_key():
    from waypoint.providers.cached import CachedRouting, CachedWeather
    from waypoint.providers.openmeteo import OpenMeteoWeather
    from waypoint.providers.ors import OrsRouting

    now = datetime.now(timezone.utc)
    p, at = (-87.6, 41.9), now.replace(minute=0, second=0, microsecond=0)
    fake_w, live_w = CachedWeather(FakeWeather(now), django_cache), CachedWeather(OpenMeteoWeather(), django_cache)
    assert fake_w._key(p, at) != live_w._key(p, at)
    assert FakeRouting.name != OrsRouting.name  # routing keys are "geo:<name>:…" and "routes:<name>:…"
    assert CachedRouting(FakeRouting(), django_cache).name == "fake"
    # And the demo request really is served from the fake namespace.
    assert providers.routing(demo=True).name == "fake"
    assert providers.weather(demo=True).provider.cache_namespace.startswith("fake-")
