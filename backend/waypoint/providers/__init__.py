"""Provider selection. ROUTING_PROVIDER and WEATHER_PROVIDER are each `live` or `fake`; routing
can also be `recorded`, real replies replayed from recordings/ for tests.

A request may ask for the demo (`demo=True`): it then gets the fake providers whatever the
settings say. The fakes need no keys, and their cache keys are namespaced apart from live ones.
"""

from __future__ import annotations

from datetime import datetime, timezone
from functools import cache

from django.conf import settings
from django.core.cache import cache as django_cache

from .cached import CachedRouting, CachedWeather


@cache
def _live_routing():
    from .ors import OrsRouting

    return OrsRouting(settings.ORS_API_KEY)


@cache
def _recorded_routing():
    from .replay import recorded_routing

    return recorded_routing(settings.BASE_DIR / "recordings")


@cache
def _live_weather():
    from .openmeteo import OpenMeteoWeather

    return OpenMeteoWeather()


def routing_name(demo: bool = False) -> str:
    return "fake" if demo else settings.ROUTING_PROVIDER


def weather_name(demo: bool = False) -> str:
    return "fake" if demo else settings.WEATHER_PROVIDER


def routing(demo: bool = False) -> CachedRouting:
    if routing_name(demo) == "live":
        return CachedRouting(_live_routing(), django_cache)
    if routing_name(demo) == "recorded":
        return CachedRouting(_recorded_routing(), django_cache)
    from .fake import FakeRouting

    return CachedRouting(FakeRouting(), django_cache)


def weather(demo: bool = False) -> CachedWeather:
    """A fresh wrapper per request, so its `fetched` count belongs to that request."""
    if weather_name(demo) == "live":
        return CachedWeather(_live_weather(), django_cache)
    from .fake import FakeWeather

    return CachedWeather(FakeWeather(datetime.now(timezone.utc)), django_cache)
