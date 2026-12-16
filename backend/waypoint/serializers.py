"""Request validation and response shapes. Field names are camelCase on the wire."""

from __future__ import annotations

from rest_framework import serializers as s


class HealthSerializer(s.Serializer):
    status = s.CharField()
    routing = s.ChoiceField(choices=["live", "fake"])
    weather = s.ChoiceField(choices=["live", "fake"])
