from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile

from flask import Flask
from werkzeug.serving import make_server

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "packages/backend-python-core/src"))
sys.path.insert(0, str(REPO_ROOT / "packages/persistence-sqlalchemy/src"))
sys.path.insert(0, str(REPO_ROOT / "packages/adapter-flask/src"))
sys.path.insert(0, str(REPO_ROOT / "examples/django-m4"))

from panel_app import build_reference_domain_panel  # noqa: E402
from panel_suite_core import FixedClock, PanelDispatcher, SystemClock  # noqa: E402
from panel_suite_flask import FlaskPanelSuiteConfig, FlaskPanelSuiteExtension  # noqa: E402
from panel_suite_sqlalchemy import (  # noqa: E402
    LocalStorageAdapterSqlAlchemy,
    SqlAlchemyIdempotencyLedger,
    SqlAlchemyMembershipPolicy,
    SqlAlchemyOutboxStore,
    SqlAlchemyPersistenceAdapter,
    SqlAlchemyStateStore,
    create_sqlite_session_factory,
    migrate_and_seed_sqlalchemy,
)


def create_app() -> Flask:
    db_path = os.environ.get("PANEL_SUITE_DB") or str(Path(tempfile.gettempdir()) / f"ps-m5-flask-{os.getpid()}.sqlite")
    base_path = os.environ.get("PANEL_SUITE_BASE_PATH") or "/admin-proxy"
    mode = "react" if os.environ.get("PANEL_SUITE_MODE") == "react" else "html"
    storage_dir = os.environ.get("PANEL_SUITE_STORAGE_DIR") or str(Path(tempfile.gettempdir()) / f"ps-m5-flask-storage-{os.getpid()}")
    clock = FixedClock("2026-12-22T12:00:00Z") if os.environ.get("PANEL_SUITE_FIXED_CLOCK") == "1" else SystemClock()

    engine, session_factory = create_sqlite_session_factory(db_path)
    seed_data = json.loads((REPO_ROOT / "protocol/conformance/seed.json").read_text("utf-8"))
    migrate_and_seed_sqlalchemy(engine, seed_data)

    persistence = SqlAlchemyPersistenceAdapter(session_factory)
    state_store = SqlAlchemyStateStore(session_factory)
    idempotency = SqlAlchemyIdempotencyLedger(session_factory)
    outbox = SqlAlchemyOutboxStore(session_factory)
    policy = SqlAlchemyMembershipPolicy(session_factory)
    storage = LocalStorageAdapterSqlAlchemy(f"{storage_dir}/q", f"{storage_dir}/d")
    panel = build_reference_domain_panel()
    dispatcher = PanelDispatcher(panel, persistence, state_store, idempotency, policy, storage=storage, outbox=outbox)

    app = Flask("panel_suite_m5_flask")
    cfg = FlaskPanelSuiteConfig(
        panel=panel,
        dispatcher=dispatcher,
        persistence=persistence,
        state_store=state_store,
        session_factory=session_factory,
        base_path=base_path,
        mode=mode,
        runtime_id="python-flask",
        clock=clock,
        ui_html_dist_dir=REPO_ROOT / "packages/ui-html/dist",
        react_dist_dir=Path(os.environ.get("PANEL_SUITE_SPA_DIR") or (REPO_ROOT / "examples/react-mixed-m2/public/dist")),
    )
    FlaskPanelSuiteExtension(app, cfg)
    return app


app = create_app()


if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8019"))
    srv = make_server(host, port, app, threaded=True)
    srv.serve_forever()
