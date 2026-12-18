"""Settings. Every value comes from the environment; a missing key stops startup."""

import os
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent


def env(name: str) -> str:
    value = os.environ.get(name)
    if value is None or value == "":
        raise ImproperlyConfigured(f"Missing required environment variable {name}")
    return value


def env_bool(name: str) -> bool:
    value = env(name).lower()
    if value not in ("true", "false"):
        raise ImproperlyConfigured(f"{name} must be 'true' or 'false', got {value!r}")
    return value == "true"


def env_choice(name: str, choices: tuple[str, ...]) -> str:
    value = env(name)
    if value not in choices:
        raise ImproperlyConfigured(f"{name} must be one of {choices}, got {value!r}")
    return value


SECRET_KEY = env("DJANGO_SECRET_KEY")
DEBUG = env_bool("DJANGO_DEBUG")
ALLOWED_HOSTS = [h.strip() for h in env("DJANGO_ALLOWED_HOSTS").split(",") if h.strip()]
PORT = int(env("PORT"))

# `recorded` replays real routing replies saved in recordings/, for tests: no key, no network.
ROUTING_PROVIDER = env_choice("ROUTING_PROVIDER", ("live", "fake", "recorded"))
WEATHER_PROVIDER = env_choice("WEATHER_PROVIDER", ("live", "fake"))
# The key is only needed, and only read, when live routing is on.
ORS_API_KEY = env("ORS_API_KEY") if ROUTING_PROVIDER == "live" else None

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "rest_framework",
    "drf_spectacular",
    "waypoint",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "django.middleware.common.CommonMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

# No users and nothing persisted: no database.
DATABASES = {}

# Forecasts are cached by (point, hour), so a load-only change never refetches weather.
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "waypoint",
        "TIMEOUT": 60 * 60,
        "OPTIONS": {"MAX_ENTRIES": 200_000},
    }
}

# Errors reach the container log in production too. Django's default sends a crash's traceback
# only to mail_admins there, which this app has none of, so a 500 left no trace. Tracebacks
# carry no request headers and no local variables, so the routing key never lands in the log.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "loggers": {
        "django.request": {"handlers": ["console"], "level": "ERROR", "propagate": False},
        "waypoint": {"handlers": ["console"], "level": "INFO", "propagate": False},
    },
}

USE_TZ = True
TIME_ZONE = "UTC"
APPEND_SLASH = False

REST_FRAMEWORK = {
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Waypoint API",
    "DESCRIPTION": "Weather-aware truck routing: three routes, checkpoint weather at ETA, risk and a recommendation.",
    "VERSION": "0.1.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "COMPONENT_SPLIT_REQUEST": True,
    "ENUM_NAME_OVERRIDES": {"ProviderEnum": "waypoint.serializers.PROVIDER_CHOICES"},
}
