from waypoint.engine.geo import Polyline, eta_minutes, haversine_mi
from waypoint.engine.model import Leg, Route


def route(legs, miles=100, mins=100):
    return Route("r", "R", "via", miles, mins, [(0.0, 0.0), (1.0, 0.0)], legs)


def test_haversine_one_degree_of_latitude():
    assert abs(haversine_mi((0, 0), (0, 1)) - 69.09) < 0.05


def test_point_at_is_by_distance():
    line = Polyline.of([(0.0, 0.0), (0.0, 1.0), (0.0, 3.0)])
    lon, lat = line.point_at(0.5)
    assert abs(lat - 1.5) < 1e-9
    assert line.point_at(0) == (0.0, 0.0) and line.point_at(1) == (0.0, 3.0)


def test_eta_without_legs_is_constant_speed():
    assert eta_minutes(route([]), 25) == 25


def test_eta_adds_up_leg_durations():
    # 50 slow miles (90 min) then 50 fast miles (10 min).
    r = route([Leg(50, 90), Leg(50, 10)])
    assert eta_minutes(r, 25) == 45
    assert eta_minutes(r, 50) == 90
    assert eta_minutes(r, 75) == 95


def test_eta_scales_legs_that_do_not_sum_to_the_route():
    r = route([Leg(55, 60), Leg(55, 60)], miles=100)
    assert eta_minutes(r, 50) == 60
