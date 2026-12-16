from django.urls import path

from waypoint.views import FramesView, HealthView, TripDefaultsView, TripView

urlpatterns = [
    path("health", HealthView.as_view(), name="health"),
    path("trips", TripView.as_view(), name="trips"),
    path("trips/defaults", TripDefaultsView.as_view(), name="trip-defaults"),
    path("trips/frames", FramesView.as_view(), name="trip-frames"),
]
