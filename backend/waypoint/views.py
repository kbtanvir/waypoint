from __future__ import annotations

import logging
from datetime import datetime, timezone

from django.conf import settings
from drf_spectacular.utils import extend_schema
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from waypoint import providers
from waypoint.planner import InvalidTrip, Trip, build_frames, plan_trip
from waypoint.providers.base import Busy, NoRoute, NotFound, ProviderError, WeatherError, request_budget
from waypoint.providers.fake import scenario_epoch
from waypoint.serializers import (
    ErrorSerializer,
    FramesResponseSerializer,
    HealthSerializer,
    TripDefaultsSerializer,
    TripInputSerializer,
    TripResponseSerializer,
)

# 422 and 503 rather than 502 and 504: the CDN in front of the app swaps those two for its own
# plain-text page, and the driver would never see why the plan failed.
ERRORS = {400: ErrorSerializer, 404: ErrorSerializer, 422: ErrorSerializer, 503: ErrorSerializer}
log = logging.getLogger(__name__)

# What a driver reads when a service fails; the technical reason goes to the log.
ROUTING_DOWN = "The routing service isn't answering. Try again in a minute."
WEATHER_DOWN = "The weather service isn't answering. Try again in a minute."


def _plain(e: ProviderError) -> str:
    if isinstance(e, Busy):
        return str(e)
    return WEATHER_DOWN if isinstance(e, WeatherError) else ROUTING_DOWN


def _meta(weather_fetched: int, demo: bool, partial: bool = False) -> dict:
    """The sources this response actually came from: a demo request reports the fakes."""
    return {
        "routing": providers.routing_name(demo),
        "weather": providers.weather_name(demo),
        "weatherFetched": weather_fetched,
        "partialRoutes": partial,
    }


def _read_trip(request: Request) -> tuple[Trip, bool] | Response:
    req = TripInputSerializer(data=request.data)
    if not req.is_valid():
        return Response({"detail": "Invalid trip.", "errors": req.errors}, status=400)
    d = req.validated_data
    return Trip(d["origin"], d["destination"], d["departAt"], d["loadLb"], int(d["spacingMi"])), d["demo"]


def _upstream(fn):
    try:
        with request_budget():
            return fn()
    except InvalidTrip as e:
        return Response({"detail": "Invalid trip.", "errors": {e.field: [str(e)]}}, status=400)
    except NotFound as e:
        return Response({"detail": str(e)}, status=404)
    except NoRoute as e:
        return Response({"detail": str(e)}, status=422)
    except ProviderError as e:
        # A failing upstream is not a bug in this app: one line, no traceback.
        log.warning("upstream failed: %s: %s", e.__class__.__name__, e)
        return Response({"detail": _plain(e)}, status=503)


class HealthView(APIView):
    @extend_schema(operation_id="health", responses={200: HealthSerializer})
    def get(self, request: Request) -> Response:
        return Response(
            HealthSerializer(
                {"status": "ok", "routing": settings.ROUTING_PROVIDER, "weather": settings.WEATHER_PROVIDER}
            ).data
        )


class TripDefaultsView(APIView):
    @extend_schema(operation_id="tripDefaults", responses={200: TripDefaultsSerializer})
    def get(self, request: Request) -> Response:
        data = {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departAt": scenario_epoch(datetime.now(timezone.utc)),
            "loadLb": 35_000,
            "spacingMi": 25,
        }
        return Response(TripDefaultsSerializer(data).data)


class TripView(APIView):
    @extend_schema(
        operation_id="planTrip",
        request=TripInputSerializer,
        responses={200: TripResponseSerializer, **ERRORS},
    )
    def post(self, request: Request) -> Response:
        read = _read_trip(request)
        if isinstance(read, Response):
            return read
        return _upstream(lambda: self._plan(*read))

    @staticmethod
    def _plan(trip: Trip, demo: bool) -> Response:
        weather = providers.weather(demo)
        p = plan_trip(trip, providers.routing(demo), weather)
        rec = p.recommendation
        body = {
            "trip": {"origin": p.origin, "destination": p.destination, "trip": p.trip},
            "routes": [
                {"route": plan.route, "checkpoints": plan.checkpoints, "summary": plan.summary, "brief": brief}
                for plan, brief in zip(p.plans, p.briefs)
            ],
            "recommendation": {
                "order": rec.order,
                "viable": rec.viable,
                "winner": rec.winner,
                "runner_up": rec.runner_up,
                "deciding_criterion": rec.deciding_criterion,
                "selected": rec.selected,
                "why": p.why,
                "excluded": p.excluded,
            },
            "meta": _meta(p.weather_fetched, demo, p.partial),
        }
        return Response(TripResponseSerializer(body).data)


class FramesView(APIView):
    @extend_schema(
        operation_id="tripFrames",
        request=TripInputSerializer,
        responses={200: FramesResponseSerializer, **ERRORS},
    )
    def post(self, request: Request) -> Response:
        read = _read_trip(request)
        if isinstance(read, Response):
            return read
        return _upstream(lambda: self._frames(*read))

    @staticmethod
    def _frames(trip: Trip, demo: bool) -> Response:
        weather = providers.weather(demo)
        f = build_frames(trip, providers.routing(demo), weather)
        body = {"grid": f.grid, "start": f.start, "frames": f.frames, "meta": _meta(f.weather_fetched, demo, f.partial)}
        return Response(FramesResponseSerializer(body).data)
