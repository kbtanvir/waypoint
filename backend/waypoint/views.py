from __future__ import annotations

from django.conf import settings
from drf_spectacular.utils import extend_schema
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from waypoint.serializers import HealthSerializer


class HealthView(APIView):
    @extend_schema(operation_id="health", responses={200: HealthSerializer})
    def get(self, request: Request) -> Response:
        return Response(
            HealthSerializer(
                {"status": "ok", "routing": settings.ROUTING_PROVIDER, "weather": settings.WEATHER_PROVIDER}
            ).data
        )
