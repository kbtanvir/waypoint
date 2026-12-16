"""Provider selection. ROUTING_PROVIDER and WEATHER_PROVIDER are each `live` or `fake`."""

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
def _live_weather():
    from .openmeteo import OpenMeteoWeather

    return OpenMeteoWeather()


def routing() -> CachedRouting:
    if settings.ROUTING_PROVIDER == "live":
        return CachedRouting(_live_routing(), django_cache)
    from .fake import FakeRouting

    return CachedRouting(FakeRouting(), django_cache)


def weather() -> CachedWeather:
    """A fresh wrapper per request, so its `fetched` count belongs to that request."""
    if settings.WEATHER_PROVIDER == "live":
        return CachedWeather(_live_weather(), django_cache)
    from .fake import FakeWeather

    return CachedWeather(FakeWeather(datetime.now(timezone.utc)), django_cache)
