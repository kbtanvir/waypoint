from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand


class Command(BaseCommand):
    help = "Run the development server on the PORT from the environment."

    def handle(self, *args, **options):
        call_command("runserver", f"127.0.0.1:{settings.PORT}")
