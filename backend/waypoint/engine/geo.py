"""Polyline geometry: lengths in miles, points along a route, checkpoint sampling and ETAs."""

from __future__ import annotations

import bisect
import math
from dataclasses import dataclass

from .model import LonLat, Route

EARTH_RADIUS_MI = 3958.7613


def haversine_mi(a: LonLat, b: LonLat) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(h)))


@dataclass(frozen=True)
class Polyline:
    points: list[LonLat]
    cum: list[float]  # cumulative miles at each point

    @classmethod
    def of(cls, points: list[LonLat]) -> Polyline:
        cum = [0.0]
        for i in range(1, len(points)):
            cum.append(cum[-1] + haversine_mi(points[i - 1], points[i]))
        return cls(points, cum)

    @property
    def length(self) -> float:
        return self.cum[-1]

    def point_at(self, frac: float) -> LonLat:
        """The point a fraction of the way along the line, by distance."""
        d = min(max(frac, 0.0), 1.0) * self.length
        hi = max(1, min(bisect.bisect_left(self.cum, d), len(self.cum) - 1))
        lo = hi - 1
        span = self.cum[hi] - self.cum[lo] or 1.0
        t = (d - self.cum[lo]) / span
        a, b = self.points[lo], self.points[hi]
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


@dataclass(frozen=True)
class Sample:
    index: int
    mile: int
    miles: int
    frac: float
    position: LonLat


def sample_checkpoints(route: Route, line: Polyline, spacing_mi: int) -> list[Sample]:
    """One checkpoint every spacing_mi from the start. Each covers the stretch up to the next;
    the last one is shorter when the route length is not a multiple of the spacing."""
    out = []
    mile, i = 0, 0
    while mile < route.miles:
        frac = mile / route.miles
        out.append(Sample(i, mile, min(spacing_mi, route.miles - mile), frac, line.point_at(frac)))
        mile += spacing_mi
        i += 1
    return out


def eta_minutes(route: Route, mile: float) -> float:
    """Minutes from departure to a road mile.

    With legs from the routing API, durations are added up leg by leg and interpolated
    inside the leg that holds the mile. Without them, speed is constant.
    """
    if not route.legs:
        return mile / route.miles * route.duration_min
    leg_total = sum(leg.miles for leg in route.legs)
    target = mile / route.miles * leg_total  # legs may not sum exactly to the rounded route miles
    done_mi = done_min = 0.0
    for leg in route.legs:
        if leg.miles > 0 and done_mi + leg.miles >= target:
            return done_min + (target - done_mi) / leg.miles * leg.duration_min
        done_mi += leg.miles
        done_min += leg.duration_min
    return done_min
