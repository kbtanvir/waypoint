"""Risk rules: the one place a checkpoint's risk level is decided.

Levels: 0 Low, 1 Moderate, 2 High, 3 Severe, 4 No Travel.

Boundary convention: every band includes its lower bound (rain 0.25 is High, wind 35 is
High). Rain and snow No Travel are written as "> 1.00" and "> 3.0" in the rules, so those
tops are strict (rain 1.00 is Severe, 1.01 is No Travel). Wind No Travel is ">= 55".
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

LEVELS = ("Low", "Moderate", "High", "Severe", "No Travel")
LOW, MODERATE, HIGH, SEVERE, NO_TRAVEL = range(5)

FACTORS = ("wind", "rain", "snow")


@dataclass(frozen=True)
class Threshold:
    label: str
    unit: str
    digits: int  # display precision; values are rounded to it before classifying
    bounds: tuple[float, float, float, float]  # lower bound of Moderate, High, Severe, No Travel
    strict_top: bool  # No Travel is "> bound" rather than ">= bound"


THRESHOLDS: dict[str, Threshold] = {
    "wind": Threshold("Wind", "mph", 0, (25, 35, 45, 55), strict_top=False),
    "rain": Threshold("Rain", "in/hr", 2, (0.10, 0.25, 0.50, 1.00), strict_top=True),
    "snow": Threshold("Snow", "in/hr", 1, (0.5, 1.0, 2.0, 3.0), strict_top=True),
}


@dataclass(frozen=True)
class LoadRule:
    """Wind in [min_wind, max_wind) with a load strictly over over_lb raises the level."""

    min_wind: float
    max_wind: float
    over_lb: float
    level: int
    text: str


LOAD_RULES = (
    LoadRule(45, 55, 30_000, NO_TRAVEL, "Wind 45–54 mph with load over 30,000 lb → No Travel"),
    LoadRule(35, 45, 40_000, SEVERE, "Wind 35–44 mph with load over 40,000 lb → Severe"),
)


@dataclass(frozen=True)
class Weather:
    wind: float  # mph
    rain: float  # in/hr
    snow: float  # in/hr

    def get(self, factor: str) -> float:
        return getattr(self, factor)


@dataclass(frozen=True)
class Factor:
    factor: str
    value: float
    level: int


@dataclass(frozen=True)
class Cause:
    """What set a checkpoint's level: a weather factor, or the load rule (factor 'load')."""

    factor: str
    value: float
    level: int
    rule: LoadRule | None = None


@dataclass(frozen=True)
class Risk:
    level: int
    factors: tuple[Factor, ...]
    load_rule: LoadRule | None
    causes: tuple[Cause, ...] = field(default_factory=tuple)


def round_half_up(value: float, digits: int) -> float:
    """Round like JavaScript's Math.round, so the server and the browser agree on every value."""
    scale = 10**digits
    return math.floor(value * scale + 0.5) / scale


def round_weather(wind: float, rain: float, snow: float) -> Weather:
    """Round to display precision (wind 0, rain 2, snow 1 decimals), clamping negatives to 0.

    Done before classifying, so the UI never shows "0.25 in/hr · Moderate".
    """
    return Weather(
        wind=round_half_up(max(0.0, wind), THRESHOLDS["wind"].digits),
        rain=round_half_up(max(0.0, rain), THRESHOLDS["rain"].digits),
        snow=round_half_up(max(0.0, snow), THRESHOLDS["snow"].digits),
    )


def band_level(factor: str, value: float) -> int:
    t = THRESHOLDS[factor]
    top = t.bounds[3]
    if (value > top) if t.strict_top else (value >= top):
        return NO_TRAVEL
    level = LOW
    for i in range(3):
        if value >= t.bounds[i]:
            level = i + 1
    return level


def classify(weather: Weather, load_lb: float) -> Risk:
    """Risk at one checkpoint: the max of each factor's band and the load rule."""
    factors = tuple(Factor(f, weather.get(f), band_level(f, weather.get(f))) for f in FACTORS)
    load_rule = next(
        (r for r in LOAD_RULES if r.min_wind <= weather.wind < r.max_wind and load_lb > r.over_lb),
        None,
    )
    level = max([load_rule.level if load_rule else LOW, *(f.level for f in factors)])
    causes: list[Cause] = []
    if load_rule and load_rule.level == level:
        causes.append(Cause("load", weather.wind, level, load_rule))
    if level > LOW:
        causes.extend(Cause(f.factor, f.value, f.level) for f in factors if f.level == level)
    return Risk(level, factors, load_rule, tuple(causes))
