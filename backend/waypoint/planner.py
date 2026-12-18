"""Builds a trip: routes, checkpoint weather at each ETA, risk, and the recommendation.
Also builds the heatmap grid and its 0–48 h frames."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from zoneinfo import ZoneInfo

from waypoint.engine.geo import Polyline, eta_minutes, haversine_mi, sample_checkpoints
from waypoint.engine.model import Checkpoint, LonLat, Plan, Route
from waypoint.engine.recommend import (
    Recommendation,
    Span,
    drive_state,
    excluded_lines,
    hazard,
    reason_line,
    recommend,
    status,
    summarize,
    why_winner,
    worst_span,
)
from waypoint.engine.rules import classify, round_half_up, round_weather
from waypoint.providers.base import PartialRoutes, Place
from waypoint.zones import zone_at
from waypoint.providers.cached import HOUR, CachedRouting, CachedWeather

FRAME_HOURS = 48
SAME_PLACE_MI = 1.0  # two ends closer than this are one place: there is no trip to plan
MI_PER_DEG_LAT = 69.055
# Heatmap cell heights in degrees of latitude; a trip takes the smallest that fits its grid budget.
CELL_LADDER = (0.05, 0.06, 0.075, 0.09, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25, 0.3, 0.36, 0.4, 0.5, 0.6, 0.75, 0.9, 1.0, 1.2, 1.5, 1.8, 2.0, 2.5, 3.0, 3.6, 4.0, 5.0)


class InvalidTrip(Exception):
    """The trip cannot be planned as asked; the message is for the field named."""

    def __init__(self, field: str, message: str):
        super().__init__(message)
        self.field = field


def _locate(trip: Trip, routing: CachedRouting) -> tuple[Place, Place]:
    origin, destination = routing.locate(trip.origin, trip.destination)
    if haversine_mi(origin.position, destination.position) < SAME_PLACE_MI:
        raise InvalidTrip("destination", "Pick two different places.")
    return origin, destination


@dataclass(frozen=True)
class Trip:
    origin: str
    destination: str
    depart_at: datetime  # timezone-aware
    load_lb: float
    spacing_mi: int

    @property
    def frame_start(self) -> datetime:
        """The departure hour (departure rounded down, UTC). Forecast hours count from here."""
        utc = self.depart_at.astimezone(timezone.utc)
        return utc.replace(minute=0, second=0, microsecond=0)


@dataclass(frozen=True)
class Watch:
    """The worst stretch of a route, for the "Watch" line."""

    checkpoint_index: int
    level: int
    hazard: str
    from_mile: int
    to_mile: int
    from_at: datetime
    to_at: datetime


@dataclass(frozen=True)
class Brief:
    status: str  # recommended | best_available | alternative | not_recommended | no_safe_route
    state: str  # go | caution | stop
    reason: str
    watch: Watch | None


def _watch(span: Span | None, load_lb: float) -> Watch | None:
    if span is None:
        return None
    cp = span.checkpoint
    return Watch(cp.index, cp.risk.level, hazard(cp, load_lb), span.from_mile, span.to_mile, span.from_at, span.to_at)


@dataclass(frozen=True)
class TripPlan:
    trip: Trip
    origin: Place
    destination: Place
    plans: list[Plan]
    briefs: list[Brief]
    recommendation: Recommendation
    why: str
    excluded: list[str]
    weather_fetched: int
    partial: bool  # the routing service stopped before every route was checked


def plan_trip(trip: Trip, routing: CachedRouting, weather: CachedWeather, now: datetime | None = None) -> TripPlan:
    now = now or datetime.now(timezone.utc)
    origin, destination = _locate(trip, routing)
    _check_departure(trip, origin, weather, now)  # before any directions call is spent
    routes = routing.routes(origin, destination)
    frame_start = trip.frame_start
    fetched_before = weather.fetched

    # Sample every route first, so all checkpoint forecasts come from one batched lookup.
    pending = []
    for route in routes:
        line = Polyline.of(route.geometry)
        for s in sample_checkpoints(route, line, trip.spacing_mi):
            eta_min = eta_minutes(route, s.mile)
            eta = trip.depart_at + timedelta(minutes=eta_min)
            hour = int(round_half_up((eta - frame_start) / HOUR, 0))  # forecast hour nearest the ETA
            pending.append((route, s, eta_min, eta, hour))
    _check_forecast_reaches(trip, origin, max(hour for *_, hour in pending), weather, now)
    forecasts = weather.at([(s.position, frame_start + hour * HOUR) for _, s, _, _, hour in pending])

    by_route: dict[str, list[Checkpoint]] = {r.id: [] for r in routes}
    for (route, s, eta_min, eta, hour), raw in zip(pending, forecasts):
        w = round_weather(raw.wind, raw.rain, raw.snow)
        by_route[route.id].append(
            Checkpoint(
                s.index, s.mile, s.miles, s.position, eta_min, eta, hour, frame_start + hour * HOUR, w,
                classify(w, trip.load_lb),
            )
        )

    plans = [Plan(r, by_route[r.id], summarize(r, by_route[r.id])) for r in routes]
    summaries = [p.summary for p in plans]
    rec = recommend(summaries)
    briefs = [
        Brief(
            status=status(rec, summaries, i),
            state=drive_state(p.summary),
            reason=reason_line(plans, rec, i, trip.load_lb),
            watch=_watch(worst_span(p, trip.depart_at), trip.load_lb),
        )
        for i, p in enumerate(plans)
    ]
    return TripPlan(
        trip, origin, destination, plans, briefs, rec,
        why_winner(summaries, rec), excluded_lines(summaries), weather.fetched - fetched_before,
        isinstance(routes, PartialRoutes),
    )


def _local(at: datetime, place: Place) -> str:
    t = at.astimezone(ZoneInfo(zone_at(place.position)))
    return f"{t:%b %-d, %H:%M} {t:%Z}"


def _check_departure(trip: Trip, origin: Place, weather: CachedWeather, now: datetime) -> None:
    """The weather map runs 48 hours from the departure hour: all of them must be forecast."""
    end = weather.provider.forecast_end(now)
    if end is None or trip.frame_start + FRAME_HOURS * HOUR <= end:
        return
    raise InvalidTrip("departAt", f"Leave by {_local(end - FRAME_HOURS * HOUR, origin)} at the latest. "
                                  f"The forecast ends at {_local(end, origin)}, and the weather map needs the 48 hours after you leave.")


def _check_forecast_reaches(trip: Trip, origin: Place, last_hour: int, weather: CachedWeather, now: datetime) -> None:
    """Every checkpoint needs a forecast at its ETA: the arrival must be inside the forecast."""
    end = weather.provider.forecast_end(now)
    if end is None or trip.frame_start + last_hour * HOUR <= end:
        return
    latest = trip.depart_at - (trip.frame_start + last_hour * HOUR - end)
    raise InvalidTrip("departAt", f"The forecast does not reach your arrival. Leave by {_local(latest, origin)} at the latest.")


# ---- heatmap -----------------------------------------------------------------------------


@dataclass(frozen=True)
class Grid:
    """A regular grid over the trip area. Row 0 is the north edge; cells are about square in miles."""

    west: float
    north: float
    cell_lon: float
    cell_lat: float
    cols: int
    rows: int
    near: list[float]  # 1 on the trip corridor, falling to 0.3 away from it: field opacity
    band: list[float]  # 1 within the corridor, 0 well outside it: where particles may live

    def centers(self) -> list[LonLat]:
        # From lattice indexes, so the same cell gives the same centre (and cache key) on every trip.
        i0, j0 = round(self.west / self.cell_lon), round(self.north / self.cell_lat)
        return [
            (round((i0 + c + 0.5) * self.cell_lon, 6), round((j0 - r - 0.5) * self.cell_lat, 6))
            for r in range(self.rows)
            for c in range(self.cols)
        ]


@dataclass(frozen=True)
class Frame:
    hour: int
    valid_at: datetime
    wind: list[float]
    rain: list[float]
    snow: list[float]
    u: list[float]  # mph toward the east
    v: list[float]  # mph toward the south


@dataclass(frozen=True)
class Frames:
    grid: Grid
    start: datetime
    frames: list[Frame]
    weather_fetched: int
    partial: bool


def _smooth(v: float) -> float:
    v = 0.0 if v < 0 else 1.0 if v > 1 else v
    return v * v * (3 - 2 * v)


def build_grid(routes: list[Route], max_cols: int, max_rows: int) -> Grid:
    pts = [p for r in routes for p in r.geometry]
    lat_mid = (min(p[1] for p in pts) + max(p[1] for p in pts)) / 2
    mi_per_deg_lon = MI_PER_DEG_LAT * math.cos(math.radians(lat_mid))
    west, east = min(p[0] for p in pts), max(p[0] for p in pts)
    south, north = min(p[1] for p in pts), max(p[1] for p in pts)
    width_mi, height_mi = (east - west) * mi_per_deg_lon, (north - south) * MI_PER_DEG_LAT
    # Pad the trip's box so the weather around the corridor shows too.
    pad = 0.35 * max(width_mi, height_mi, 1.0)
    width_mi, height_mi = width_mi + 2 * pad, height_mi + 2 * pad
    # Cells sit on one global lattice (a few fixed sizes, aligned to multiples of themselves), so
    # trips through the same area ask for the same cell centres and share their cached forecasts.
    pad_lon, pad_lat = pad / mi_per_deg_lon, pad / MI_PER_DEG_LAT
    x0, x1, y0, y1 = west - pad_lon, east + pad_lon, south - pad_lat, north + pad_lat
    need = max(width_mi / (max_cols - 1), height_mi / (max_rows - 1)) / MI_PER_DEG_LAT
    for cell_lat in [c for c in CELL_LADDER if c >= need] or [CELL_LADDER[-1]]:
        quarter = cell_lat / 4  # longitude cells come in quarter steps of the latitude cell: nearly square
        cell_lon = round(max(1, round(cell_lat * MI_PER_DEG_LAT / mi_per_deg_lon / quarter)) * quarter, 9)
        i0, j0 = math.floor(x0 / cell_lon), math.ceil(y1 / cell_lat)
        cols, rows = max(2, math.ceil(x1 / cell_lon) - i0), max(2, j0 - math.floor(y0 / cell_lat))
        if cols <= max_cols and rows <= max_rows:
            break
    g_west, g_north = i0 * cell_lon, j0 * cell_lat

    # Corridor distances scale with the trip, so a long trip gets a proportionally wide corridor.
    longest = max(r.miles for r in routes)
    band_in, band_ramp = 0.065 * longest, 0.13 * longest
    near_in, near_ramp = 0.075 * longest, 0.19 * longest
    samples = [Polyline.of(r.geometry) for r in routes]
    along = [line.point_at(i / 100) for line in samples for i in range(101)]
    along_mi = [(p[0] * mi_per_deg_lon, p[1] * MI_PER_DEG_LAT) for p in along]

    near, band = [], []
    for r in range(rows):
        for c in range(cols):
            x = (g_west + (c + 0.5) * cell_lon) * mi_per_deg_lon
            y = (g_north - (r + 0.5) * cell_lat) * MI_PER_DEG_LAT
            d = math.sqrt(min((px - x) ** 2 + (py - y) ** 2 for px, py in along_mi))
            band.append(round(1 - _smooth((d - band_in) / band_ramp), 3))
            near.append(round(0.3 + 0.6 * (1 - _smooth((d - near_in) / near_ramp)), 3))
    return Grid(g_west, g_north, cell_lon, cell_lat, cols, rows, near, band)


def build_frames(trip: Trip, routing: CachedRouting, weather: CachedWeather, now: datetime | None = None) -> Frames:
    origin, destination = _locate(trip, routing)
    _check_departure(trip, origin, weather, now or datetime.now(timezone.utc))
    routes = routing.routes(origin, destination)
    max_cols, max_rows = weather.provider.max_grid
    grid = build_grid(routes, max_cols, max_rows)
    start = trip.frame_start
    fetched_before = weather.fetched
    series = weather.series(grid.centers(), start, FRAME_HOURS + 1)

    frames = []
    for h in range(FRAME_HOURS + 1):
        wind, rain, snow, u, v = [], [], [], [], []
        for cell in series:
            w, r, sn, wind_from = cell[h]
            w = round_half_up(max(0.0, w), 0)  # same rounding as round_weather(), inlined: this runs ~70k times
            toward = math.radians(wind_from + 180)
            wind.append(w)
            rain.append(round_half_up(max(0.0, r), 2))
            snow.append(round_half_up(max(0.0, sn), 1))
            u.append(round_half_up(w * math.sin(toward), 1))
            v.append(round_half_up(-w * math.cos(toward), 1))
        frames.append(Frame(h, start + h * HOUR, wind, rain, snow, u, v))
    return Frames(grid, start, frames, weather.fetched - fetched_before, isinstance(routes, PartialRoutes))
