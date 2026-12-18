"""Offline providers: a fixed Chicago → Detroit scenario with deterministic simulated weather.

They need no keys and always tell the same story, so the demo and the end-to-end tests are
reproducible. Relative to the scenario epoch (tomorrow 08:00 in Chicago):

- departing at the epoch with 35,000 lb, a lakeshore wind cell puts the Northern route at
  No Travel and the Direct route wins on high miles;
- at 45,000 lb the squall on Direct becomes Severe and Southern wins;
- departing about 10 h later the cells have passed and Northern, the fastest, wins;
- departing 19-34 h later a cold front crosses the corridor and no route is safe.

The scenario is drawn in "map units" (x east, y south) and placed on the real map by a
similarity transform (scale + rotation) that pins its ends to Chicago and Detroit. The
weather is simulated in map units too, so distances along each route are preserved.
"""

from __future__ import annotations

import cmath
import math
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from waypoint.engine.model import LonLat, Route

from .base import HourWeather, Place, forecast_horizon

SCENARIO_TZ = ZoneInfo("America/Chicago")
MI_PER_DEG_LAT = 69.055

# ---- placing map units on the map -------------------------------------------------------

CHICAGO: LonLat = (-87.6298, 41.8781)
DETROIT: LonLat = (-83.0458, 42.3314)
_MAP_START, _MAP_END = complex(300, -270), complex(770, -120)  # y flipped so north is up
_COS_LAT0 = math.cos(math.radians(CHICAGO[1]))


def _miles_from_chicago(p: LonLat) -> complex:
    return complex((p[0] - CHICAGO[0]) * MI_PER_DEG_LAT * _COS_LAT0, (p[1] - CHICAGO[1]) * MI_PER_DEG_LAT)


_SCALE = _miles_from_chicago(DETROIT) / (_MAP_END - _MAP_START)  # miles per map unit, with rotation
_ROTATION = cmath.phase(_SCALE)


def to_lonlat(x: float, y: float) -> LonLat:
    m = (complex(x, -y) - _MAP_START) * _SCALE
    return (CHICAGO[0] + m.real / (MI_PER_DEG_LAT * _COS_LAT0), CHICAGO[1] + m.imag / MI_PER_DEG_LAT)


def to_map(p: LonLat) -> tuple[float, float]:
    z = _miles_from_chicago(p) / _SCALE + _MAP_START
    return (z.real, -z.imag)


# ---- routes ------------------------------------------------------------------------------


def _bezier_chain(start, curves, steps=40) -> list[tuple[float, float]]:
    pts = [start]
    p0 = start
    for p1, p2, p3 in curves:
        for i in range(1, steps + 1):
            t = i / steps
            u = 1 - t
            pts.append(
                (
                    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
                    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
                )
            )
        p0 = p3
    return pts


_ROUTES = (
    ("r1", "Northern", "Lakeshore", 262, 250,
     [((350, 255), (400, 240), (440, 225)), ((490, 205), (540, 180), (600, 160)), ((660, 140), (720, 128), (770, 120))]),
    ("r2", "Direct", "Central", 281, 268,
     [((380, 285), (450, 270), (510, 245)), ((570, 220), (630, 190), (690, 160)), ((720, 145), (750, 130), (770, 120))]),
    ("r3", "Southern", "Toledo", 298, 286,
     [((370, 320), (460, 345), (560, 320)), ((640, 300), (700, 230), (770, 120))]),
)


class FakeRouting:
    name = "fake"

    def locate(self, origin: str, destination: str) -> tuple[Place, Place]:
        # Every trip is the scenario's, and says so: the cities typed would put its storm on their roads.
        return Place("Chicago, IL", CHICAGO), Place("Detroit, MI", DETROIT)

    def routes(self, origin: Place, destination: Place) -> list[Route]:
        return [
            Route(
                id=rid, name=name, via=via, miles=miles, duration_min=mins,
                geometry=[to_lonlat(x, y) for x, y in _bezier_chain((300, 270), curves)],
                legs=[],  # constant speed, as in the scenario
            )
            for rid, name, via, miles, mins, curves in _ROUTES
        ]


# ---- weather -----------------------------------------------------------------------------


def scenario_epoch(now: datetime) -> datetime:
    """Tomorrow 08:00 in Chicago, the scenario's default departure."""
    local = now.astimezone(SCENARIO_TZ)
    return datetime.combine(local.date() + timedelta(days=1), time(8), SCENARIO_TZ)


def _clamp01(v: float) -> float:
    return 0.0 if v < 0 else 1.0 if v > 1 else v


def _smooth(v: float) -> float:
    v = _clamp01(v)
    return v * v * (3 - 2 * v)


def _during(t: float, a: float, b: float, ramp: float) -> float:
    return _smooth((t - a) / ramp) * _smooth((b - t) / ramp)


def _blob(x, y, cx, cy, along, across, angle) -> float:
    c, s = math.cos(angle), math.sin(angle)
    dx, dy = x - cx, y - cy
    u, v = dx * c + dy * s, -dx * s + dy * c
    return math.exp(-(u * u) / (2 * along * along) - (v * v) / (2 * across * across))


def sim_weather(x: float, y: float, t: float) -> tuple[float, float, float]:
    """(wind mph, rain in/hr, snow in/hr) at a map point, t hours after the scenario epoch."""
    tex = math.sin(x * 0.029 + t * 0.35) * math.cos(y * 0.041 - t * 0.22)
    wind = 10 + 2.5 * tex + 1.5 * math.sin((x + y) * 0.011 + t * 0.18)
    rain = max(0.0, 0.04 * tex)
    snow = 0.0
    early = _during(t, -14, 14, 4)
    # Lakeshore wind cell over the Northern route, drifting east-north-east.
    wind += 42 * early * _blob(x, y, 491 + 11 * t, 203 - 4.7 * t, 80, 15, -0.40)
    # Squall line over the Direct route.
    wind += 31 * early * _blob(x, y, 556 + 9 * t, 225 - 4.1 * t, 48, 15, -0.42)
    # Rain band over the Southern route, moving east.
    rain += 0.45 * early * _blob(x, y, 470 + 25 * t, 328 - 2 * t, 88, 21, -0.08) * (0.94 + 0.06 * tex)
    # Cold front: a slanted band sweeping west to east. Snow on its cold (north) side, rain to the south.
    front = _during(t, 14, 46, 5)
    if front > 0:
        d = x - (150 + 28 * (t - 14)) - (y - 225) * 0.45
        core = front * math.exp(-(d * d) / (2 * 62 * 62)) * (0.86 + 0.14 * tex)
        cold = 1 / (1 + math.exp(-((205 - y) / 22 + (t - 30) * 0.18)))
        rain += 0.74 * core * (1 - cold)
        snow += 2.6 * core * cold
        wind += 37 * front * math.exp(-((d + 35) * (d + 35)) / (2 * 80 * 80))
    # Lake-effect snow showers behind the front.
    snow += 0.95 * _during(t, 34, 56, 4) * _blob(x, y, 640 + 6 * (t - 34), 165, 140, 45, -0.2) * (
        0.8 + 0.2 * math.sin(x * 0.05 + t)
    )
    return wind, rain, snow


def sim_wind_toward(x: float, y: float, t: float) -> float:
    """Direction the wind blows toward, radians in map units (x east, y south)."""
    a = -0.32 + 0.45 * math.sin(x * 0.0042 + y * 0.0031 + t * 0.07) + 0.25 * math.cos(y * 0.0105 - x * 0.0021 - t * 0.05)
    g = _during(t, -14, 14, 4) * _blob(x, y, 491 + 11 * t, 203 - 4.7 * t, 110, 40, -0.40)
    a = a * (1 - g) - 0.40 * g  # the wind runs along the lakeshore
    front = _during(t, 14, 46, 5)
    if front > 0:  # north-westerly behind the cold front
        d = x - (150 + 28 * (t - 14)) - (y - 225) * 0.45
        behind = front / (1 + math.exp(d / 45))
        a = a * (1 - behind) + 0.75 * behind
    return a


def _wind_from_deg(x: float, y: float, t: float) -> float:
    toward = sim_wind_toward(x, y, t)
    # Map angle (x east, y south) → math angle with north up, then rotate onto the real map.
    geo = -toward + _ROTATION
    toward_bearing = math.degrees(math.pi / 2 - geo)  # clockwise from north
    return (toward_bearing + 180) % 360


class FakeWeather:
    name = "fake"
    max_grid = (48, 30)
    cache_ttl = 24 * 60 * 60  # the scenario only changes with its epoch, which is in the namespace

    @staticmethod
    def forecast_end(now: datetime) -> datetime:
        """The simulation could run on; it stops where the live forecast does, so both refuse the same trips."""
        return forecast_horizon(now)

    def __init__(self, now: datetime):
        self.epoch = scenario_epoch(now)
        self.cache_namespace = f"fake-{self.epoch:%Y%m%d}"

    def hourly(self, points: list[LonLat], start: datetime, hours: int) -> list[list[HourWeather]]:
        t0 = (start - self.epoch).total_seconds() / 3600
        out = []
        for p in points:
            x, y = to_map(p)
            series = []
            for h in range(hours):
                wind, rain, snow = sim_weather(x, y, t0 + h)
                series.append(HourWeather(wind, rain, snow, _wind_from_deg(x, y, t0 + h)))
            out.append(series)
        return out
