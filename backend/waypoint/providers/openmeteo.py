"""Open-Meteo hourly forecasts. No key; many points per request."""

from __future__ import annotations

import math
import time
from datetime import datetime, timedelta
from typing import Callable

import httpx

from waypoint.engine.model import LonLat

from .base import HourWeather, WeatherError, call_timeout, forecast_horizon, time_left

URL = "https://api.open-meteo.com/v1/forecast"
BATCH = 100  # points per request
TIMEOUT_S = 30.0
MM_PER_INCH = 25.4
RETRIES = 3  # after the first try, on 429 and 5xx
BACKOFF_S = 1.0  # first wait when the service names none; doubles each time
MAX_WAIT_S = 10.0  # a longer Retry-After gives up at once rather than hold the request open


class OpenMeteoWeather:
    name = "live"
    cache_namespace = "open-meteo"
    # Every grid cell is a forecast location; keep the heatmap within the free tier's budget.
    max_grid = (20, 12)
    cache_ttl = 60 * 60  # the models behind it update hourly

    @staticmethod
    def forecast_end(now: datetime) -> datetime:
        """The last hour the forecast reaches: 16 days from the start of today, UTC."""
        return forecast_horizon(now)

    def __init__(self, sleep: Callable[[float], None] = time.sleep):
        self._client = httpx.Client(timeout=TIMEOUT_S)
        self._sleep = sleep
        self.requests = 0  # calls made, retries included

    def hourly(self, points: list[LonLat], start: datetime, hours: int) -> list[list[HourWeather]]:
        out: list[list[HourWeather]] = []
        for i in range(0, len(points), BATCH):
            out.extend(self._batch(points[i : i + BATCH], start, hours))
        return out

    def _batch(self, points: list[LonLat], start: datetime, hours: int) -> list[list[HourWeather]]:
        end = start + timedelta(hours=hours - 1)
        params = {
            "latitude": ",".join(f"{p[1]:.4f}" for p in points),
            "longitude": ",".join(f"{p[0]:.4f}" for p in points),
            "hourly": "wind_speed_10m,wind_direction_10m,rain,showers,snowfall",
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timezone": "GMT",
            "start_hour": start.strftime("%Y-%m-%dT%H:%M"),
            "end_hour": end.strftime("%Y-%m-%dT%H:%M"),
        }
        r = self._get(params)
        try:
            data = r.json()
            locations = data if isinstance(data, list) else [data]
            if len(locations) != len(points):
                raise WeatherError("weather service returned the wrong number of locations")
            return [self._series(loc["hourly"], hours) for loc in locations]
        except (ValueError, TypeError, LookupError, OverflowError) as e:
            # A 200 whose body is not JSON, or not the shape asked for.
            raise WeatherError(f"weather service sent a reply that cannot be read: {e.__class__.__name__}: {e}"[:200]) from e

    def _get(self, params: dict) -> httpx.Response:
        """GET with retries: on 429 or 5xx, wait as long as Retry-After says (or back off), then try again."""
        wait = BACKOFF_S
        for attempt in range(RETRIES + 1):
            self.requests += 1
            try:
                r = self._client.get(URL, params=params, timeout=call_timeout(TIMEOUT_S, WeatherError))
            except httpx.HTTPError as e:
                if attempt == RETRIES:
                    raise WeatherError(f"weather service unreachable: {e.__class__.__name__}") from e
                r = None
            if r is not None and r.status_code == 200:
                return r
            if r is not None and r.status_code != 429 and r.status_code < 500:
                raise WeatherError(f"weather service returned {r.status_code}")
            asked = _retry_after(r) if r is not None else None
            if asked is not None and asked > MAX_WAIT_S:
                raise WeatherError(f"weather service is busy; it asks to wait {asked:.0f} s")
            if attempt == RETRIES:
                break
            pause = asked if asked is not None else wait
            if time_left(pause + 1.0, WeatherError) < pause + 1.0:
                raise WeatherError(f"weather service is busy, and the request has no time to wait {pause:.0f} s")
            self._sleep(pause)
            wait *= 2
        raise WeatherError(f"weather service returned {r.status_code if r is not None else 'no answer'} after {RETRIES + 1} tries")

    @staticmethod
    def _series(h: dict, hours: int) -> list[HourWeather]:
        n = len(h["time"])
        if n < hours:
            raise WeatherError("weather service returned fewer hours than asked for")

        def at(key: str, i: int) -> float:
            v = h[key][i]
            if v is None:
                raise WeatherError(f"weather service has no {key} for {h['time'][i]}")
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise WeatherError(f"weather service sent {str(v)[:40]!r} as {key} for {h['time'][i]}")
            return float(v)

        return [
            HourWeather(
                wind=at("wind_speed_10m", i),
                # Hourly rain and showers are inches over the hour, so already in/hr.
                rain=at("rain", i) + at("showers", i),
                snow=at("snowfall", i),
                wind_from_deg=at("wind_direction_10m", i),
            )
            for i in range(hours)
        ]


def _retry_after(r: httpx.Response) -> float | None:
    """Retry-After in seconds, when the service sends it as a number."""
    v = r.headers.get("retry-after", "").strip()
    try:
        return max(0.0, float(v))
    except ValueError:
        return None
