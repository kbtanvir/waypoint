"""The trip data model. Plain dataclasses; nothing is persisted."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .rules import Risk, Weather

LonLat = tuple[float, float]


@dataclass(frozen=True)
class Leg:
    miles: float
    duration_min: float


@dataclass(frozen=True)
class Route:
    id: str
    name: str
    via: str
    miles: int
    duration_min: int
    geometry: list[LonLat]
    # Consecutive stretches with their own duration, for real ETAs. Empty means constant speed.
    legs: list[Leg]


@dataclass(frozen=True)
class Checkpoint:
    index: int
    mile: int  # index * spacing
    miles: int  # length of road this checkpoint covers: min(spacing, route.miles - mile)
    position: LonLat
    eta_min: float
    eta: datetime
    forecast_hour: int  # hour nearest the ETA, counted from the departure hour
    forecast_at: datetime  # the forecast hour itself
    weather: Weather  # at the ETA, rounded to display precision
    risk: Risk


@dataclass(frozen=True)
class Summary:
    by_level: tuple[int, int, int, int, int]  # miles per level
    severe_mi: int
    high_mi: int
    no_travel_mi: int
    avg_risk: float  # mile-weighted mean level, 0 = all Low, 4 = all No Travel
    mins: int


@dataclass(frozen=True)
class Plan:
    route: Route
    checkpoints: list[Checkpoint]
    summary: Summary
