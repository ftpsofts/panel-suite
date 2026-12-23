from __future__ import annotations

import json
import sys

import click


def register_flask_cli(app: object) -> None:
    """Register native `flask panel-suite ...` CLI commands on a Flask application."""

    @click.group("panel-suite")
    def panel_suite_group() -> None:
        """Panel Suite Flask diagnostics and status commands."""

    @panel_suite_group.command("doctor")
    def doctor_cmd() -> None:
        """Print redacted runtime diagnostics for Flask + SQLAlchemy."""
        report = {
            "framework": "flask",
            "python_version": sys.version.split()[0],
            "state_store_default": "database",
            "redis_required": False,
        }
        click.echo(json.dumps(report, indent=2))

    cli_obj = getattr(app, "cli", None)
    if cli_obj is not None and hasattr(cli_obj, "add_command"):
        cli_obj.add_command(panel_suite_group)
