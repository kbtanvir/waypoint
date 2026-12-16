"""Open-Meteo hourly forecasts. No key; many points per request."""

from __future__ import annotations

from datetime import datetime, timedelta

import httpx

from waypoint.engine.model import LonLat

from .base import HourWeather, ProviderError

URL = "https://api.open-meteo.com/v1/forecast"
BATCH = 100  # points per request
TIMEOUT = httpx.Timeout(30.0)
MM_PER_INCH = 25.4


class OpenMeteoWeather:
    name = "live"
    cache_namespace = "open-meteo"
    # Every grid cell is a forecast location; keep the heatmap within the free tier's budget.
    max_grid = (20, 12)

    def __init__(self):
        self._client = httpx.Client(timeout=TIMEOUT)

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
        try:
            r = self._client.get(URL, params=params)
        except httpx.HTTPError as e:
            raise ProviderError(f"weather service unreachable: {e.__class__.__name__}") from e
        if r.status_code != 200:
            raise ProviderError(f"weather service returned {r.status_code}")
        data = r.json()
        locations = data if isinstance(data, list) else [data]
        if len(locations) != len(points):
            raise ProviderError("weather service returned the wrong number of locations")
        return [self._series(loc["hourly"], hours) for loc in locations]

    @staticmethod
    def _series(h: dict, hours: int) -> list[HourWeather]:
        n = len(h["time"])
        if n < hours:
            raise ProviderError("weather service returned fewer hours than asked for")

        def at(key: str, i: int) -> float:
            v = h[key][i]
            if v is None:
                raise ProviderError(f"weather service has no {key} for {h['time'][i]}")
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
