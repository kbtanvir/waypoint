import pytest

from waypoint.engine.rules import classify, round_weather, Weather

# The shared vectors: the same table runs in the frontend's copy of classify().
VECTORS = [
    # wind, rain, snow, load, level
    (0, 0.25, 0, 0, 2),
    (0, 0.10, 0, 0, 1),
    (0, 1.00, 0, 0, 3),
    (0, 1.01, 0, 0, 4),
    (35, 0, 0, 40_000, 2),
    (35, 0, 0, 40_001, 3),
    (45, 0, 0, 30_000, 3),
    (45, 0, 0, 30_001, 4),
    (54, 0, 0, 0, 3),
    (55, 0, 0, 0, 4),
    (0, 0, 3.0, 0, 3),
    (0, 0, 3.1, 0, 4),
]


@pytest.mark.parametrize("wind,rain,snow,load,level", VECTORS)
def test_vectors(wind, rain, snow, load, level):
    assert classify(Weather(wind, rain, snow), load).level == level


@pytest.mark.parametrize(
    "factor,value,level",
    [
        ("wind", 24, 0), ("wind", 25, 1), ("wind", 34, 1), ("wind", 35, 2), ("wind", 44, 2), ("wind", 45, 3),
        ("rain", 0.09, 0), ("rain", 0.24, 1), ("rain", 0.49, 2), ("rain", 0.50, 3),
        ("snow", 0.4, 0), ("snow", 0.5, 1), ("snow", 1.0, 2), ("snow", 2.0, 3), ("snow", 3.0, 3),
    ],
)
def test_band_lower_bounds_are_inclusive(factor, value, level):
    w = {"wind": 0, "rain": 0, "snow": 0, factor: value}
    assert classify(Weather(**w), 0).level == level


def test_rounding_happens_before_classifying():
    # 0.249 would be Moderate, but it displays as 0.25, so it is High.
    w = round_weather(10.4, 0.249, 0.45)
    assert (w.wind, w.rain, w.snow) == (10, 0.25, 0.5)
    assert classify(w, 0).level == 2


def test_rounding_is_half_up_and_clamps_negatives():
    assert round_weather(34.5, 0.125, 2.95) == Weather(35, 0.13, 3.0)
    assert round_weather(-1, -0.2, -0.01) == Weather(0, 0, 0)


def test_load_rule_is_the_first_cause_when_it_sets_the_level():
    risk = classify(Weather(46, 0, 0), 35_000)
    assert risk.level == 4
    assert risk.load_rule is not None
    assert [c.factor for c in risk.causes] == ["load"]


def test_every_factor_at_the_level_is_a_cause():
    risk = classify(Weather(36, 0.30, 1.2), 0)
    assert risk.level == 2
    assert [c.factor for c in risk.causes] == ["wind", "rain", "snow"]


def test_load_rule_and_factor_share_the_level():
    risk = classify(Weather(40, 0.6, 0), 41_000)
    assert risk.level == 3
    assert [c.factor for c in risk.causes] == ["load", "rain"]


def test_low_has_no_causes():
    assert classify(Weather(5, 0, 0), 80_000).causes == ()


def test_wind_55_is_no_travel_from_the_table_not_the_load_rule():
    risk = classify(Weather(55, 0, 0), 50_000)
    assert risk.level == 4 and risk.load_rule is None
