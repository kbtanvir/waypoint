"""The IANA time zone at a point, from an offline boundary table: no network, no key.

Clock times are shown in the zone of the place they describe, so the API names the zone
of every place and checkpoint.
"""

from functools import lru_cache

from tzfpy import get_tz

from waypoint.engine.model import LonLat


@lru_cache(maxsize=8192)
def _zone(lon: float, lat: float) -> str:
    zone = get_tz(lon, lat)  # open water gets an Etc/GMT±N zone, so every point has one
    if not zone:
        raise ValueError(f"no time zone at {lon}, {lat}")
    return zone


def zone_at(position: LonLat) -> str:
    lon, lat = position
    return _zone(round(lon, 3), round(lat, 3))
