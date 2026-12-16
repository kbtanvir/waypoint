from waypoint.zones import zone_at


def test_cities_resolve_to_their_own_zone():
    assert zone_at((-87.6298, 41.8781)) == "America/Chicago"
    assert zone_at((-83.0458, 42.3314)) == "America/Detroit"


def test_a_corridor_crosses_from_central_to_eastern():
    assert zone_at((-87.35, 41.6)) == "America/Chicago"  # Gary, Indiana keeps Central time
    assert zone_at((-85.6, 42.3)) == "America/Detroit"  # Kalamazoo


def test_open_water_still_has_a_zone():
    assert zone_at((-30.0, 40.0)).startswith("Etc/GMT")
