"""The two seams to the outside world: routing (with geocoding) and weather."""

from __future__ import annotations

import time
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Callable, Iterator, Protocol

import httpx

from waypoint.engine.model import LonLat, Route


class ProviderError(Exception):
    """An upstream service failed or returned something unusable."""


class RoutingError(ProviderError):
    """The routing service (or its geocoder) failed. The message is technical: it goes to the log."""


class WeatherError(ProviderError):
    """The weather service failed. The message is technical: it goes to the log."""


class NotFound(ProviderError):
    """A place name could not be geocoded."""


class NoRoute(ProviderError):
    """The routing service has no truck route between the two places at all."""


class Busy(RoutingError):
    """An upstream service is limiting how often we call it: worth trying again in a minute."""


class PartialRoutes(list):
    """The routes a trip found before the routing service turned busy, failed or ran out of time
    for the side variants. They are shown and flagged, but kept in the cache only briefly, so a
    later plan of the same trip asks again for the full set."""


@dataclass(frozen=True)
class Place:
    label: str
    position: LonLat


@dataclass(frozen=True)
class HourWeather:
    """Raw hourly forecast at one point, before rounding."""

    wind: float  # mph
    rain: float  # in/hr
    snow: float  # in/hr
    wind_from_deg: float  # direction the wind blows from, degrees clockwise from north


class RoutingProvider(Protocol):
    name: str

    def locate(self, origin: str, destination: str) -> tuple[Place, Place]:
        """Geocode both ends of the trip."""
        ...

    def routes(self, origin: Place, destination: Place) -> list[Route]:
        """Up to three alternatives, fastest first."""
        ...


class WeatherProvider(Protocol):
    name: str
    # Forecasts are cached under this key prefix. It changes when the data behind it would.
    cache_namespace: str
    # Largest heatmap grid this source can serve in one trip (cols, rows).
    max_grid: tuple[int, int]
    # How long a forecast stays good, in seconds: cached point-hours live this long.
    cache_ttl: int

    def forecast_end(self, now: datetime) -> datetime | None:
        """The last forecast hour available now (UTC), or None when there is no limit."""
        ...

    def hourly(self, points: list[LonLat], start: datetime, hours: int) -> list[list[HourWeather]]:
        """For each point, `hours` consecutive hourly values starting at `start` (UTC, on the hour)."""
        ...


# ---- one request's time ---------------------------------------------------------------------

# Seconds a request may spend waiting on the services, routing and weather together. Gunicorn kills
# a worker at 60 s; the rest is left for planning and the reply.
REQUEST_BUDGET_S = 45.0
CONNECT_S = 5.0
_deadline: ContextVar[tuple[float, Callable[[], float]] | None] = ContextVar("deadline", default=None)


@contextmanager
def request_budget(seconds: float = REQUEST_BUDGET_S, clock: Callable[[], float] = time.monotonic) -> Iterator[None]:
    """Every service call inside shares this many seconds; outside one, calls are bounded only by their own timeouts."""
    token = _deadline.set((clock() + seconds, clock))
    try:
        yield
    finally:
        _deadline.reset(token)


def time_left(cap: float, error: type[ProviderError]) -> float:
    """How long the next call may take: at most `cap`, and no more than the request has left.
    Raises `error` when under a second is left: not worth asking."""
    d = _deadline.get()
    if d is None:
        return cap
    end, clock = d
    left = end - clock()
    if left < 1.0:
        raise error("the request's time budget is spent")
    return min(cap, left)


def call_timeout(cap: float, error: type[ProviderError]) -> httpx.Timeout:
    """The same, for httpx, which times connecting and reading apart: connecting gets a short limit
    of its own, so it can add no more than CONNECT_S to the time the call was given."""
    left = time_left(cap, error)
    return httpx.Timeout(left, connect=min(CONNECT_S, left))


# ---- the forecast's reach ---------------------------------------------------------------------

FORECAST_DAYS = 16


def forecast_horizon(now: datetime) -> datetime:
    """The last forecast hour: 16 days from the start of today, UTC."""
    return now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=FORECAST_DAYS) - timedelta(hours=1)
