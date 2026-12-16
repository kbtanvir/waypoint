from datetime import datetime, timezone

from waypoint.engine.model import Summary
from waypoint.engine.recommend import recommend, why_winner


def s(severe=0, high=0, no_travel=0, avg=0.0, mins=100):
    return Summary((0, 0, high, severe, no_travel), severe, high, no_travel, avg, mins)


def test_no_travel_routes_never_win():
    rec = recommend([s(no_travel=10, mins=50), s(severe=50, mins=200)])
    assert rec.winner == 1 and rec.viable == [1] and rec.order == [1, 0]


def test_criteria_order():
    assert recommend([s(severe=25), s(high=200)]).winner == 1
    assert recommend([s(high=50), s(high=25, avg=2.0)]).winner == 1
    assert recommend([s(avg=0.5), s(avg=0.4, mins=500)]).winner == 1
    rec = recommend([s(mins=200), s(mins=150)])
    assert rec.winner == 1 and rec.deciding_criterion == "mins"


def test_exact_tie_keeps_route_order():
    rec = recommend([s(), s(), s()])
    assert rec.order == [0, 1, 2] and rec.winner == 0 and rec.deciding_criterion is None


def test_excluded_routes_order_by_no_travel_miles_then_criteria():
    rec = recommend([s(no_travel=50), s(no_travel=25, high=100), s(no_travel=25)])
    assert rec.winner == -1 and rec.order == [2, 1, 0] and rec.selected == 2


def test_why_line_names_the_tie_break():
    rec = recommend([s(high=50, avg=0.44), s(high=100, avg=0.84)])
    assert why_winner([s(high=50, avg=0.44), s(high=100, avg=0.84)], rec) == (
        "Route 01: 0 severe mi on both; ties broken on high miles (50 mi vs 100 mi on Route 02)."
    )
