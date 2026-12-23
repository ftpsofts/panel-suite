from __future__ import annotations

import json
import sys

from django.core.management.base import BaseCommand


class Command(BaseCommand):
    help = "Print redacted runtime and capability diagnostics for Django + Panel Suite."

    def handle(self, *args: object, **options: object) -> None:
        report = {
            "framework": "django",
            "python_version": sys.version.split()[0],
            "redis_required": False,
        }
        self.stdout.write(json.dumps(report, indent=2))
