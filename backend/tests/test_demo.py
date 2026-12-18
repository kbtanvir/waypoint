"""The demo script, end to end through the planner on the offline providers."""

import pytest

from waypoint.planner import build_frames, plan_trip

from .conftest import trip

NORTHERN, DIRECT, SOUTHERN = 0, 1, 2


def run(providers, **kw):
    return plan_trip(trip(**kw), *providers)


def test_default_northern_is_out_and_direct_wins_on_high_miles(providers):
    p = run(providers)
    n, d, s = (x.summary for x in p.plans)
    assert n.no_travel_mi == 50
    assert p.recommendation.winner == DIRECT and p.recommendation.runner_up == SOUTHERN
    assert p.recommendation.deciding_criterion == "high_mi"
    assert (d.high_mi, s.high_mi) == (50, 100)
    assert [b.status for b in p.briefs] == ["not_recommended", "recommended", "alternative"]
    assert [b.state for b in p.briefs] == ["stop", "caution", "caution"]
    assert p.briefs[DIRECT].reason == "Avoids the 53 mph winds on the Northern route (Lakeshore)."
    assert p.briefs[NORTHERN].reason == "53 mph winds with 35,000 lb make it No Travel for 50 mi."
    assert p.briefs[SOUTHERN].reason == "More high-risk miles than Direct (100 vs 50)."
    assert p.why == "Route 02: 0 severe mi on both; ties broken on high miles (50 mi vs 100 mi on Route 03)."
    assert p.excluded == ["Route 01 excluded: 50 mi No Travel."]


def test_heavier_load_makes_the_squall_severe_and_southern_wins(providers):
    p = run(providers, load=45_000)
    assert p.plans[DIRECT].summary.severe_mi > 0
    assert p.recommendation.winner == SOUTHERN and p.recommendation.deciding_criterion == "severe_mi"


def test_lighter_load_turns_no_travel_severe_but_northern_still_loses(providers):
    p = run(providers, load=25_000)
    n = p.plans[NORTHERN].summary
    assert n.no_travel_mi == 0 and n.severe_mi == 50
    assert p.recommendation.winner == DIRECT


@pytest.mark.parametrize("spacing,counts", [(10, (27, 29, 30)), (25, (11, 12, 12)), (50, (6, 6, 6))])
def test_same_story_at_every_spacing(providers, spacing, counts):
    p = run(providers, spacing=spacing)
    assert tuple(len(x.checkpoints) for x in p.plans) == counts
    assert p.plans[NORTHERN].summary.no_travel_mi > 0
    assert p.recommendation.winner == DIRECT


def test_last_checkpoint_covers_the_remainder(providers):
    northern = run(providers).plans[NORTHERN]
    last = northern.checkpoints[-1]
    assert (last.mile, last.miles) == (250, 12)
    assert sum(c.miles for c in northern.checkpoints) == 262


def test_later_departure_lets_the_fastest_route_win(providers):
    p = run(providers, depart_h=10)
    assert p.recommendation.winner == NORTHERN
    assert p.recommendation.deciding_criterion == "mins"
    assert [b.state for b in p.briefs] == ["go", "go", "go"]


@pytest.mark.parametrize("hours", [19, 20, 22, 24, 26, 28, 30, 32, 34])
def test_cold_front_leaves_no_safe_route(providers, hours):
    p = run(providers, depart_h=hours)
    assert p.recommendation.winner == -1
    assert all(b.status == "no_safe_route" for b in p.briefs)
    nt = [x.summary.no_travel_mi for x in p.plans]
    sel = p.recommendation.selected
    assert sel == p.recommendation.order[0] and nt[sel] == min(nt)


def test_checkpoint_weather_is_read_at_the_hour_nearest_its_eta(providers):
    p = run(providers, depart_h=0.5)
    cp = p.plans[DIRECT].checkpoints[4]  # mile 100, 95.4 min after a 14:30 departure
    assert round(cp.eta_min, 1) == 95.4
    assert cp.forecast_hour == 2  # 14:00 + 2 h is nearer to 16:05 than 14:00 + 1 h


def test_watch_span_covers_the_worst_stretch(providers):
    p = run(providers)
    span = p.briefs[DIRECT].watch
    assert (span.from_mile, span.to_mile) == (150, 200)
    assert span.hazard == "42 mph winds" and span.level == 2
    assert p.briefs[NORTHERN].watch.level == 4


def test_load_only_change_never_refetches_weather(providers):
    first = run(providers)
    assert first.weather_fetched > 0
    assert run(providers, load=45_000).weather_fetched == 0
    assert run(providers, spacing=10).weather_fetched > 0  # new checkpoint positions


def test_frames_cover_48_hours_on_one_grid(providers):
    f = build_frames(trip(), *providers)
    n = f.grid.cols * f.grid.rows
    assert len(f.frames) == 49 and [fr.hour for fr in f.frames] == list(range(49))
    assert f.grid.cols <= 48 and f.grid.rows <= 30
    assert all(len(fr.wind) == len(fr.u) == n for fr in f.frames)
    assert max(f.grid.near) == 0.9 and min(f.grid.near) >= 0.3
    assert build_frames(trip(), *providers).weather_fetched == 0
    # The front crosses the corridor: some cell sees snow during the window.
    assert max(max(fr.snow) for fr in f.frames) >= 0.5
