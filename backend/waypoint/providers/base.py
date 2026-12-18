"""The two seams to the outside world: routing (with geocoding) and weather."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from waypoint.engine.model import LonLat, Route


class ProviderError(Exception):
    """An upstream service failed or returned something unusable."""


class NotFound(ProviderError):
    """A place name could not be geocoded."""


class NoRoute(ProviderError):
    """The routing service has no truck route between the two places at all."""


class Busy(ProviderError):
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
