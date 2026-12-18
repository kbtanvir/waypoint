"""Caching in front of the providers.

Forecasts are cached by (point, hour) for the forecast's lifetime, so changing only the load
never refetches weather, a departure change only fetches the hours it has not seen, and the
next visitor to the same corridor (whose heatmap cells sit on the same lattice) fetches nothing. Geocodes and routes are
cached by their inputs.
"""

from __future__ import annotations

import hashlib
import threading
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any, Protocol

from waypoint.engine.model import LonLat, Route

from .base import HourWeather, PartialRoutes, Place, RoutingProvider, WeatherProvider

HOUR = timedelta(hours=1)
PARTIAL_TTL = 60  # seconds a partial route set stays cached
_FETCH_LOCK = threading.Lock()


class Cache(Protocol):
    def get_many(self, keys: list[str]) -> dict[str, Any]: ...

    def set_many(self, data: dict[str, Any], timeout: int | None = ...) -> Any: ...


def _pt(p: LonLat) -> str:
    return f"{p[0]:.4f},{p[1]:.4f}"


class CachedWeather:
    def __init__(self, provider: WeatherProvider, cache: Cache):
        self.provider = provider
        self.cache = cache
        self.fetched = 0  # point-hours this instance had to ask the provider for

    def _key(self, p: LonLat, at: datetime) -> str:
        return f"wx:{self.provider.cache_namespace}:{_pt(p)}:{int(at.timestamp())}"

    def at(self, requests: list[tuple[LonLat, datetime]]) -> list[HourWeather]:
        """The forecast for each (point, hour) pair. Hours are UTC, on the hour."""
        keys = [self._key(p, t) for p, t in requests]
        return [HourWeather(*v) for v in self._lookup(keys, requests)]

    def _lookup(self, keys: list[str], requests: list[tuple[LonLat, datetime]]) -> list[tuple]:
        unique = list(dict.fromkeys(keys))
        found: dict[str, Any] = dict(self.cache.get_many(unique))
        if len(found) < len(unique):
            # One fetch at a time: visitors arriving together for the same corridor wait for the
            # first one, then find its forecasts cached, instead of each spending the quota.
            with _FETCH_LOCK:
                found.update(self.cache.get_many([k for k in unique if k not in found]))
                missing: dict[str, tuple[LonLat, datetime]] = {}
                for key, (p, t) in zip(keys, requests):
                    if key not in found:
                        missing[key] = (p, t)
                if missing:
                    self.fetched += len(missing)
                    found.update(self._fetch(list(missing.values())))
        return [found[k] for k in keys]

    def _fetch(self, requests: list[tuple[LonLat, datetime]]) -> dict[str, tuple]:
        by_point: dict[LonLat, list[datetime]] = defaultdict(list)
        for p, t in requests:
            by_point[p].append(t)
        points = list(by_point)
        start = min(min(ts) for ts in by_point.values())
        end = max(max(ts) for ts in by_point.values())
        hours = int((end - start) / HOUR) + 1
        series = self.provider.hourly(points, start, hours)
        fresh = {}
        for p, values in zip(points, series):
            for h, w in enumerate(values):
                fresh[self._key(p, start + h * HOUR)] = (w.wind, w.rain, w.snow, w.wind_from_deg)
        self.cache.set_many(fresh, timeout=self.provider.cache_ttl)
        return fresh

    def series(self, points: list[LonLat], start: datetime, hours: int) -> list[list[tuple]]:
        """`hours` values per point from `start`, as (wind, rain, snow, wind_from_deg) tuples.

        The heatmap asks for tens of thousands of point-hours, so keys are built in bulk."""
        times = [start + h * HOUR for h in range(hours)]
        stamps = [int(t.timestamp()) for t in times]
        prefix = f"wx:{self.provider.cache_namespace}:"
        keys, requests = [], []
        for p in points:
            head = f"{prefix}{_pt(p)}:"
            keys.extend(f"{head}{ts}" for ts in stamps)
            requests.extend((p, t) for t in times)
        flat = self._lookup(keys, requests)
        return [flat[i * hours : (i + 1) * hours] for i in range(len(points))]


class CachedRouting:
    def __init__(self, provider: RoutingProvider, cache: Cache):
        self.provider = provider
        self.name = provider.name
        self.cache = cache

    def locate(self, origin: str, destination: str) -> tuple[Place, Place]:
        # Place names are free text: hash them so the key is safe for any cache backend.
        query = f"{origin.strip().lower()}|{destination.strip().lower()}"
        key = f"geo:{self.name}:{hashlib.sha1(query.encode()).hexdigest()}"
        hit = self.cache.get_many([key]).get(key)
        if hit is not None:
            return hit
        places = self.provider.locate(origin, destination)
        self.cache.set_many({key: places})
        return places

    def routes(self, origin: Place, destination: Place) -> list[Route]:
        key = f"routes:{self.name}:{_pt(origin.position)}|{_pt(destination.position)}"
        hit = self.cache.get_many([key]).get(key)
        if hit is not None:
            return hit
        routes = self.provider.routes(origin, destination)
        # A partial set is held only for a minute, so the next plan of this trip asks for the rest.
        if isinstance(routes, PartialRoutes):
            self.cache.set_many({key: routes}, timeout=PARTIAL_TTL)
        else:
            self.cache.set_many({key: routes})
        return routes
