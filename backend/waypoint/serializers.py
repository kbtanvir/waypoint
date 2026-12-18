"""Request validation and response shapes. Field names are camelCase on the wire."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers as s

from waypoint.engine.rules import LEVELS
from waypoint.zones import zone_at

PROVIDER_CHOICES = [("live", "live"), ("fake", "fake"), ("recorded", "recorded")]
LEVEL_FIELD = dict(min_value=0, max_value=4, help_text="0 Low, 1 Moderate, 2 High, 3 Severe, 4 No Travel")
LonLatField = lambda **kw: s.ListField(child=s.FloatField(), min_length=2, max_length=2, help_text="[lon, lat]", **kw)  # noqa: E731


# ---- requests ----------------------------------------------------------------------------


class TripInputSerializer(s.Serializer):
    origin = s.CharField(max_length=200)
    destination = s.CharField(max_length=200)
    departAt = s.DateTimeField(help_text="Departure, ISO 8601 with offset")
    loadLb = s.IntegerField(min_value=0, max_value=200_000)
    spacingMi = s.ChoiceField(choices=[10, 25, 50])
    demo = s.BooleanField(
        default=False,
        help_text="Replay the scripted demo storm (simulated routes and weather) instead of the live sources",
    )

    def validate(self, data: dict) -> dict:
        if data["demo"]:
            return data  # one scripted trip, whatever places are sent
        same = lambda t: " ".join(t.split()).lower()  # noqa: E731
        if same(data["origin"]) == same(data["destination"]):
            raise s.ValidationError({"destination": "Pick two different places."})
        return data

    def validate_departAt(self, value: datetime) -> datetime:
        # The latest departure depends on the forecast, and the planner names it in the origin's time.
        # Here, only dates no forecast could be near.
        now = datetime.now(timezone.utc)
        if value < now - timedelta(days=1):
            raise s.ValidationError("Pick a departure that is not in the past.")
        if value > now + timedelta(days=366):
            raise s.ValidationError("Pick a departure in the next two weeks.")
        return value


# ---- trip response -----------------------------------------------------------------------


ZONE_HELP = "IANA time zone at this point: show its clock times in this zone"


class PlaceSerializer(s.Serializer):
    label = s.CharField()
    position = LonLatField()
    zone = s.SerializerMethodField(help_text=ZONE_HELP)

    def get_zone(self, place) -> str:
        return zone_at(place.position)


class TripSerializer(s.Serializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departAt = s.DateTimeField(source="trip.depart_at")
    frameStart = s.DateTimeField(source="trip.frame_start", help_text="The departure hour; forecast hours count from here")
    loadLb = s.IntegerField(source="trip.load_lb")
    spacingMi = s.IntegerField(source="trip.spacing_mi")


class WeatherSerializer(s.Serializer):
    wind = s.FloatField(help_text="mph")
    rain = s.FloatField(help_text="in/hr")
    snow = s.FloatField(help_text="in/hr")


class FactorSerializer(s.Serializer):
    factor = s.ChoiceField(choices=["wind", "rain", "snow"])
    value = s.FloatField()
    level = s.IntegerField(**LEVEL_FIELD)


class LoadRuleSerializer(s.Serializer):
    minWind = s.FloatField(source="min_wind")
    maxWind = s.FloatField(source="max_wind")
    overLb = s.IntegerField(source="over_lb")
    level = s.IntegerField(**LEVEL_FIELD)
    text = s.CharField()


class CauseSerializer(s.Serializer):
    factor = s.ChoiceField(choices=["load", "wind", "rain", "snow"])
    value = s.FloatField()
    level = s.IntegerField(**LEVEL_FIELD)
    rule = LoadRuleSerializer(allow_null=True)


class RiskSerializer(s.Serializer):
    level = s.IntegerField(**LEVEL_FIELD)
    label = s.SerializerMethodField()
    factors = FactorSerializer(many=True)
    loadRule = LoadRuleSerializer(source="load_rule", allow_null=True)
    causes = CauseSerializer(many=True, help_text="What set the level: the load rule first, then each factor at it")

    def get_label(self, risk) -> str:
        return LEVELS[risk.level]


class CheckpointSerializer(s.Serializer):
    index = s.IntegerField()
    mile = s.IntegerField()
    miles = s.IntegerField(help_text="Length of road this checkpoint covers")
    position = LonLatField()
    etaMin = s.FloatField(source="eta_min")
    eta = s.DateTimeField()
    forecastHour = s.IntegerField(source="forecast_hour", help_text="Forecast hour nearest the ETA, from the departure hour")
    forecastAt = s.DateTimeField(source="forecast_at")
    weather = WeatherSerializer()
    risk = RiskSerializer()
    zone = s.SerializerMethodField(help_text=ZONE_HELP)

    def get_zone(self, checkpoint) -> str:
        return zone_at(checkpoint.position)


class SummarySerializer(s.Serializer):
    byLevel = s.ListField(child=s.IntegerField(), source="by_level", min_length=5, max_length=5, help_text="Miles per level")
    severeMi = s.IntegerField(source="severe_mi")
    highMi = s.IntegerField(source="high_mi")
    noTravelMi = s.IntegerField(source="no_travel_mi")
    avgRisk = s.FloatField(source="avg_risk", help_text="Mile-weighted mean level, 2 decimals")
    mins = s.IntegerField()


class WatchSerializer(s.Serializer):
    checkpointIndex = s.IntegerField(source="checkpoint_index")
    level = s.IntegerField(**LEVEL_FIELD)
    hazard = s.CharField()
    fromMile = s.IntegerField(source="from_mile")
    toMile = s.IntegerField(source="to_mile")
    fromAt = s.DateTimeField(source="from_at")
    toAt = s.DateTimeField(source="to_at")


class BriefSerializer(s.Serializer):
    status = s.ChoiceField(choices=["recommended", "best_available", "alternative", "not_recommended", "no_safe_route"])
    state = s.ChoiceField(choices=["go", "caution", "stop"])
    reason = s.CharField()
    watch = WatchSerializer(allow_null=True)


class LegSerializer(s.Serializer):
    miles = s.FloatField()
    durationMin = s.FloatField(source="duration_min")


class RouteSerializer(s.Serializer):
    id = s.CharField(source="route.id")
    name = s.CharField(source="route.name")
    via = s.CharField(source="route.via")
    miles = s.IntegerField(source="route.miles")
    durationMin = s.IntegerField(source="route.duration_min")
    geometry = s.ListField(child=LonLatField(), source="route.geometry")
    legs = LegSerializer(many=True, source="route.legs")
    checkpoints = CheckpointSerializer(many=True)
    summary = SummarySerializer()
    brief = BriefSerializer()


class RecommendationSerializer(s.Serializer):
    order = s.ListField(child=s.IntegerField(), help_text="Route indexes, best first")
    viable = s.ListField(child=s.IntegerField(), help_text="Routes with no No Travel mile, best first")
    winner = s.IntegerField(help_text="-1 when every route has No Travel")
    runnerUp = s.IntegerField(source="runner_up")
    decidingCriterion = s.ChoiceField(
        source="deciding_criterion", choices=["severe_mi", "high_mi", "avg_risk", "mins"], allow_null=True
    )
    selected = s.IntegerField(help_text="Route to show first")
    why = s.CharField(help_text="The tie-break in one line")
    excluded = s.ListField(child=s.CharField())


class MetaSerializer(s.Serializer):
    routing = s.ChoiceField(choices=PROVIDER_CHOICES)
    weather = s.ChoiceField(choices=PROVIDER_CHOICES)
    weatherFetched = s.IntegerField(help_text="Point-hours fetched from the weather source; 0 = all cached")
    partialRoutes = s.BooleanField(
        help_text="The routing service stopped (busy, failing or slow) before every route was checked",
    )


class TripResponseSerializer(s.Serializer):
    trip = TripSerializer()
    routes = RouteSerializer(many=True)
    recommendation = RecommendationSerializer()
    meta = MetaSerializer()


# ---- frames response ---------------------------------------------------------------------


@extend_schema_field({"type": "array", "items": {"type": "number"}})
class NumberArrayField(s.Field):
    """A list of numbers passed through as-is: frames hold hundreds of thousands of them."""

    def to_representation(self, value):
        return value


class GridSerializer(s.Serializer):
    west = s.FloatField()
    north = s.FloatField()
    cellLon = s.FloatField(source="cell_lon")
    cellLat = s.FloatField(source="cell_lat")
    cols = s.IntegerField()
    rows = s.IntegerField()
    near = NumberArrayField(help_text="Per cell, row 0 north: 0.9 on the corridor, 0.3 far away")
    band = NumberArrayField(help_text="Per cell: 1 in the corridor, 0 outside it")


class FrameSerializer(s.Serializer):
    hour = s.IntegerField()
    validAt = s.DateTimeField(source="valid_at")
    wind = NumberArrayField()
    rain = NumberArrayField()
    snow = NumberArrayField()
    u = NumberArrayField(help_text="mph toward the east")
    v = NumberArrayField(help_text="mph toward the south")


class FramesResponseSerializer(s.Serializer):
    grid = GridSerializer()
    start = s.DateTimeField()
    frames = FrameSerializer(many=True)
    meta = MetaSerializer()


# ---- misc --------------------------------------------------------------------------------


class HealthSerializer(s.Serializer):
    status = s.CharField()
    routing = s.ChoiceField(choices=PROVIDER_CHOICES)
    weather = s.ChoiceField(choices=PROVIDER_CHOICES)


class TripDefaultsSerializer(s.Serializer):
    origin = s.CharField()
    destination = s.CharField()
    departAt = s.DateTimeField()
    loadLb = s.IntegerField()
    spacingMi = s.IntegerField()


class ErrorSerializer(s.Serializer):
    detail = s.CharField()
    errors = s.DictField(child=s.ListField(child=s.CharField()), required=False, help_text="Per-field messages")
