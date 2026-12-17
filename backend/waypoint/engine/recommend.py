"""Route summaries, the recommendation, and the one-line reasons behind it.

Order of preference: routes with any No Travel mile are excluded first and never win.
The rest sort by fewest Severe miles, then fewest High miles, then lowest average risk,
then shortest time. An exact tie keeps route order.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from .model import Checkpoint, Plan, Route, Summary
from .rules import HIGH, round_half_up


@dataclass(frozen=True)
class Criterion:
    key: str
    label: str
    phrase: str


CRITERIA = (
    Criterion("severe_mi", "Severe", "severe miles"),
    Criterion("high_mi", "High", "high miles"),
    Criterion("avg_risk", "Avg risk", "average risk"),
    Criterion("mins", "Time", "travel time"),
)


def summarize(route: Route, checkpoints: list[Checkpoint]) -> Summary:
    by_level = [0, 0, 0, 0, 0]
    weighted = 0
    for cp in checkpoints:
        by_level[cp.risk.level] += cp.miles
        weighted += cp.risk.level * cp.miles
    return Summary(
        by_level=tuple(by_level),
        severe_mi=by_level[3],
        high_mi=by_level[2],
        no_travel_mi=by_level[4],
        avg_risk=round_half_up(weighted / route.miles, 2),
        mins=route.duration_min,
    )


def first_difference(a: Summary, b: Summary) -> int:
    """Index of the first criterion where a and b differ, or -1 if they tie on all four."""
    for i, c in enumerate(CRITERIA):
        if getattr(a, c.key) != getattr(b, c.key):
            return i
    return -1


def _sort_key(s: Summary) -> tuple:
    excluded = s.no_travel_mi > 0
    # Excluded routes go last, ordered among themselves by No Travel miles first.
    return (excluded, s.no_travel_mi if excluded else 0, *(getattr(s, c.key) for c in CRITERIA))


@dataclass(frozen=True)
class Recommendation:
    order: list[int]  # every route, best first
    viable: list[int]  # routes with no No Travel mile, best first
    winner: int  # -1 when every route has No Travel
    runner_up: int  # -1 when fewer than two routes are viable
    deciding_criterion: str | None  # criterion key that separated winner and runner-up
    selected: int  # what the UI selects first: the winner, else the least-bad route


def recommend(summaries: list[Summary]) -> Recommendation:
    # sorted() is stable, so an exact tie keeps route order.
    order = sorted(range(len(summaries)), key=lambda i: _sort_key(summaries[i]))
    viable = [i for i in order if summaries[i].no_travel_mi == 0]
    winner = viable[0] if viable else -1
    runner_up = viable[1] if len(viable) > 1 else -1
    deciding = None
    if runner_up >= 0:
        k = first_difference(summaries[winner], summaries[runner_up])
        deciding = CRITERIA[k].key if k >= 0 else None
    return Recommendation(order, viable, winner, runner_up, deciding, winner if winner >= 0 else order[0])


# ---- wording -------------------------------------------------------------------------------


def route_no(i: int) -> str:
    return f"Route {i + 1:02d}"


def fmt_int(n: float) -> str:
    return f"{round_half_up(n, 0):,.0f}"


def fmt_duration(mins: float) -> str:
    return f"{int(mins // 60)}h {int(round_half_up(mins % 60, 0)):02d}m"


def _upper_first(s: str) -> str:
    return s[:1].upper() + s[1:]


def worst_checkpoint(cps: list[Checkpoint]) -> Checkpoint | None:
    """Highest level; among equals, the strongest wind; among those, the first."""
    worst = None
    for c in cps:
        if worst is None or c.risk.level > worst.risk.level or (
            c.risk.level == worst.risk.level and c.weather.wind > worst.weather.wind
        ):
            worst = c
    return worst


def hazard(cp: Checkpoint, load_lb: float | None) -> str:
    """The cause of a checkpoint's level in words: '53 mph gusts with 35,000 lb'."""
    if not cp.risk.causes:
        return "calm weather"
    c = cp.risk.causes[0]
    if c.factor == "load":
        with_load = f" with {fmt_int(load_lb)} lb" if load_lb is not None else ""
        return f"{c.value:.0f} mph gusts{with_load}"
    return {
        "wind": f"{c.value:.0f} mph winds",
        "rain": f"{c.value:.2f} in/hr rain",
        "snow": f"{c.value:.1f} in/hr snow",
    }[c.factor]


def drive_state(s: Summary) -> str:
    """Low risk, Caution or No travel for one route."""
    if s.no_travel_mi > 0:
        return "stop"
    return "caution" if s.severe_mi > 0 or s.high_mi > 0 else "go"


def status(rec: Recommendation, summaries: list[Summary], i: int) -> str:
    if rec.winner < 0:
        return "no_safe_route"
    if i == rec.winner:
        return "best_available" if summaries[i].severe_mi else "recommended"
    return "not_recommended" if summaries[i].no_travel_mi else "alternative"


@dataclass(frozen=True)
class Span:
    """The worst stretch of a route: contiguous High or worse around its worst checkpoint."""

    checkpoint: Checkpoint
    from_mile: int
    to_mile: int
    from_at: datetime
    to_at: datetime


def worst_span(plan: Plan, depart_at: datetime) -> Span | None:
    cps = plan.checkpoints
    w = worst_checkpoint(cps)
    if w is None or w.risk.level < HIGH:
        return None
    a = b = w.index
    while a > 0 and cps[a - 1].risk.level >= HIGH:
        a -= 1
    while b < len(cps) - 1 and cps[b + 1].risk.level >= HIGH:
        b += 1
    end_min = _end_of_stretch_min(plan, cps[b])
    return Span(w, cps[a].mile, cps[b].mile + cps[b].miles, cps[a].eta, depart_at + timedelta(minutes=end_min))


def _end_of_stretch_min(plan: Plan, cp: Checkpoint) -> float:
    if cp.index + 1 < len(plan.checkpoints):
        return plan.checkpoints[cp.index + 1].eta_min
    return float(plan.route.duration_min)


def reason_line(plans: list[Plan], rec: Recommendation, i: int, load_lb: float) -> str:
    """One line on the decision card: why this route wins, loses, or is out."""
    p, s = plans[i], plans[i].summary
    if rec.winner < 0:
        return "Every route crosses No Travel weather at its ETA. Wait for it to pass, or lighten the load."
    if s.no_travel_mi > 0:
        return _upper_first(f"{hazard(worst_checkpoint(p.checkpoints), load_lb)} make it No Travel for {s.no_travel_mi} mi.")
    if i != rec.winner:
        w = plans[rec.winner]
        k = first_difference(s, w.summary)
        lines = (
            f"More severe miles than {w.route.name} ({s.severe_mi} vs {w.summary.severe_mi}).",
            f"More high-risk miles than {w.route.name} ({s.high_mi} vs {w.summary.high_mi}).",
            f"Higher overall risk than {w.route.name}.",
            f"Same risk as {w.route.name}, {p.route.duration_min - w.route.duration_min} min slower.",
        )
        return lines[max(0, k)]
    out = [q for q in plans if q.summary.no_travel_mi > 0]
    if out:
        q = out[0]
        return f"Avoids the {hazard(worst_checkpoint(q.checkpoints), None)} on the {q.route.name} route ({q.route.via.lower()})."
    if rec.runner_up < 0:
        return "The only route clear of No Travel weather."
    r = plans[rec.runner_up]
    k = first_difference(s, r.summary)
    if k == 0:
        return f"Avoids the severe {hazard(worst_checkpoint(r.checkpoints), None)} on {r.route.name}."
    if k == 1:
        return f"Fewer high-risk miles than {r.route.name} ({s.high_mi} vs {r.summary.high_mi})."
    if k == 2:
        return f"Lower overall risk than {r.route.name}."
    if k == 3:
        return f"Same risk as {r.route.name}, {r.route.duration_min - p.route.duration_min} min faster."
    return f"Same as {r.route.name} on every count."


def _criterion_value(s: Summary, c: Criterion) -> str:
    if c.key == "mins":
        return fmt_duration(s.mins)
    if c.key == "avg_risk":
        return f"{s.avg_risk:.2f}"
    return f"{getattr(s, c.key)} mi"


def why_winner(summaries: list[Summary], rec: Recommendation) -> str:
    """The tie-break in one line, for the details drawer."""
    if rec.winner < 0:
        return "Every route crosses No Travel weather at its ETA. Depart at another time or lighten the load."
    if rec.runner_up < 0:
        return "The only route with no No Travel miles."
    w, r = summaries[rec.winner], summaries[rec.runner_up]
    k = first_difference(w, r)
    if k < 0:
        return f"Identical to {route_no(rec.runner_up)} on all four criteria; listed first."
    c = CRITERIA[k]
    vs = f"{_criterion_value(w, c)} vs {_criterion_value(r, c)} on {route_no(rec.runner_up)}"
    if k == 0:
        return f"{route_no(rec.winner)}: fewest severe miles ({vs})."
    tied = ", ".join(
        f"avg risk {w.avg_risk:.2f}" if t.key == "avg_risk" else f"{getattr(w, t.key)} {t.label.lower()} mi"
        for t in CRITERIA[:k]
    )
    return f"{route_no(rec.winner)}: {tied} on both; ties broken on {c.phrase} ({vs})."


def excluded_lines(summaries: list[Summary]) -> list[str]:
    return [f"{route_no(j)} excluded: {s.no_travel_mi} mi No Travel." for j, s in enumerate(summaries) if s.no_travel_mi > 0]

