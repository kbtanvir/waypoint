"""Live weather under load: retries against a stand-in Open-Meteo, and heatmap cells that
trips through the same area share, so the second visitor fetches nothing."""

from datetime import datetime, timezone

import httpx
import pytest

from waypoint.engine.model import Route
from waypoint.planner import build_grid
from waypoint.providers import openmeteo
from waypoint.providers.base import ProviderError
from waypoint.providers.cached import CachedWeather

START = datetime(2027, 1, 5, 14, tzinfo=timezone.utc)


def ok(req):
    n = len(req.url.params["latitude"].split(","))
    loc = {"hourly": {"time": ["t"] * 2, "wind_speed_10m": [10, 11], "wind_direction_10m": [270, 270],
                      "rain": [0, 0], "showers": [0, 0], "snowfall": [0, 0]}}
    return httpx.Response(200, json=[loc] * n if n > 1 else loc)


def weather(answers):
    """A provider whose service gives `answers` in turn (then ok), and the waits it was told to make."""
    waits, queue = [], list(answers)
    w = openmeteo.OpenMeteoWeather(sleep=waits.append)
    w._client = httpx.Client(transport=httpx.MockTransport(lambda req: queue.pop(0)(req) if queue else ok(req)))
    return w, waits


def busy(after=None):
    return lambda req: httpx.Response(429, headers={"Retry-After": str(after)} if after is not None else {})


def test_a_429_waits_as_long_as_retry_after_says_then_succeeds():
    w, waits = weather([busy(2)])
    assert w.hourly([(-87.6, 41.9)], START, 2)[0][1].wind == 11
    assert waits == [2.0] and w.requests == 2


def test_without_retry_after_it_backs_off_then_gives_up():
    w, waits = weather([busy()] * (openmeteo.RETRIES + 1))
    with pytest.raises(ProviderError, match="429 after 4 tries"):
        w.hourly([(-87.6, 41.9)], START, 2)
    assert waits == [1.0, 2.0, 4.0]


def test_a_long_retry_after_gives_up_at_once_instead_of_holding_the_request():
    w, waits = weather([busy(120)])
    with pytest.raises(ProviderError, match="wait 120 s"):
        w.hourly([(-87.6, 41.9)], START, 2)
    assert waits == [] and w.requests == 1


def test_server_errors_and_dropped_connections_are_retried_but_bad_requests_are_not():
    def drop(req):
        raise httpx.ConnectError("reset")

    w, waits = weather([lambda req: httpx.Response(503), drop])
    assert len(w.hourly([(-87.6, 41.9)], START, 2)) == 1
    assert waits == [1.0, 2.0]
    w, waits = weather([lambda req: httpx.Response(400)])
    with pytest.raises(ProviderError, match="400"):
        w.hourly([(-87.6, 41.9)], START, 2)
    assert waits == []


def line(a, b):
    return Route("r1", "Direct", "I-94", 280, 320, [a, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.1), b], [])


def test_trips_through_the_same_area_share_heatmap_cells(cache):
    chicago_detroit = build_grid([line((-87.63, 41.88), (-83.05, 42.33))], 20, 12)
    chicago_ann_arbor = build_grid([line((-87.70, 41.85), (-83.74, 42.28))], 20, 12)
    evanston_detroit = build_grid([line((-87.68, 42.05), (-83.05, 42.33))], 20, 12)
    a, b = set(chicago_detroit.centers()), set(evanston_detroit.centers())
    assert chicago_detroit.cell_lat == evanston_detroit.cell_lat  # same cell size: the lattice lines up
    assert len(a & b) / len(b) > 0.6
    # A trip short enough to get finer cells gets its own lattice, still aligned to itself.
    assert chicago_ann_arbor.cell_lat < chicago_detroit.cell_lat
    assert chicago_detroit.cols <= 20 and chicago_detroit.rows <= 12

    w, _ = weather([])
    first, second = CachedWeather(w, cache), CachedWeather(w, cache)
    first.series(chicago_detroit.centers(), START, 2)
    second.series(chicago_detroit.centers(), START, 2)
    assert first.fetched == 2 * len(a) and second.fetched == 0  # the next visitor costs nothing
    second.series(evanston_detroit.centers(), START, 2)
    assert second.fetched == 2 * len(b - a)  # only the cells the first trip did not cover


def test_visitors_arriving_together_fetch_a_corridor_once(cache):
    import threading

    grid = build_grid([line((-87.63, 41.88), (-83.05, 42.33))], 20, 12)
    w, _ = weather([])
    gate = threading.Event()
    real = w._client.get

    def slow_get(*a, **k):
        gate.wait(2)  # hold the first fetch until the others are queued behind it
        return real(*a, **k)

    w._client.get = slow_get
    visitors = [CachedWeather(w, cache) for _ in range(3)]
    threads = [threading.Thread(target=v.series, args=(grid.centers(), START, 2)) for v in visitors]
    for t in threads:
        t.start()
    gate.set()
    for t in threads:
        t.join()
    assert sorted(v.fetched for v in visitors) == [0, 0, 2 * len(grid.centers())]
