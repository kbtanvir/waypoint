import random
from datetime import datetime, timezone

import pytest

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


# ---- recommend() against a pick made by hand ----------------------------------------------------

FOUR = ("severe_mi", "high_mi", "avg_risk", "mins")


def better(a: Summary, b: Summary, keys=FOUR) -> bool:
    """Is a strictly better than b, comparing one criterion at a time? Ties are not better."""
    for k in keys:
        x, y = getattr(a, k), getattr(b, k)
        if x != y:
            return x < y
    return False


def by_hand(sums: list[Summary]) -> tuple[list[int], list[int]]:
    """Viable routes best first, then excluded ones, by repeatedly taking the best that is left.
    A later route has to be strictly better to go ahead, so ties keep route order."""

    def rank(idx, keys):
        left, out = list(idx), []
        while left:
            best = left[0]
            for i in left[1:]:
                if better(sums[i], sums[best], keys):
                    best = i
            out.append(best)
            left.remove(best)
        return out

    viable = rank([i for i, x in enumerate(sums) if x.no_travel_mi == 0], FOUR)
    excluded = rank([i for i, x in enumerate(sums) if x.no_travel_mi > 0], ("no_travel_mi", *FOUR))
    return viable, excluded


def random_summary(rng: random.Random) -> Summary:
    # Few values per criterion, so ties are common at every step of the order.
    return s(
        severe=rng.choice((0, 0, 0, 25, 50)),
        high=rng.choice((0, 0, 25, 50)),
        no_travel=rng.choice((0, 0, 0, 0, 25, 50)),
        avg=rng.choice((0.0, 0.25, 0.25, 0.5)),
        mins=rng.choice((100, 100, 112, 130)),
    )


def test_recommend_matches_the_pick_by_hand_on_thousands_of_trips():
    rng = random.Random(18)
    ties = 0
    for _ in range(5000):
        sums = [random_summary(rng) for _ in range(rng.randint(1, 3))]
        rec = recommend(sums)
        viable, excluded = by_hand(sums)
        assert rec.viable == viable, sums
        assert rec.order == viable + excluded, sums
        assert rec.winner == (viable[0] if viable else -1), sums
        assert rec.runner_up == (viable[1] if len(viable) > 1 else -1), sums
        assert rec.selected == (rec.winner if viable else excluded[0]), sums
        if len(viable) > 1:
            w, r = sums[viable[0]], sums[viable[1]]
            first = next((k for k in FOUR if getattr(w, k) != getattr(r, k)), None)
            assert rec.deciding_criterion == first, sums
            ties += first is None or first != "severe_mi"
        else:
            assert rec.deciding_criterion is None
    assert ties > 500  # the cases really did lean on the later criteria


# Each criterion alone decides, while every criterion after it favours the loser.
ALONE = [
    ("no_travel", s(severe=500, high=500, avg=4.0, mins=900), s(no_travel=5, mins=60)),
    ("severe_mi", s(severe=25, high=500, avg=4.0, mins=900), s(severe=50, mins=60)),
    ("high_mi", s(high=25, avg=4.0, mins=900), s(high=50, mins=60)),
    ("avg_risk", s(avg=0.49, mins=900), s(avg=0.5, mins=60)),
    ("mins", s(mins=100), s(mins=101)),
]


@pytest.mark.parametrize("criterion,good,bad", ALONE, ids=[a[0] for a in ALONE])
def test_each_criterion_decides_even_when_every_later_one_points_the_other_way(criterion, good, bad):
    for sums, g in (([good, bad], 0), ([bad, good], 1)):
        rec = recommend(sums)
        assert rec.winner == g
        assert rec.deciding_criterion == (None if criterion == "no_travel" else criterion)
        assert rec.runner_up == (-1 if criterion == "no_travel" else 1 - g)
