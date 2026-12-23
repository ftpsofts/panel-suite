from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile

import django
from django.conf import settings
from django.core.asgi import get_asgi_application
from django.urls import re_path
import uvicorn

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "packages/backend-python-core/src"))
sys.path.insert(0, str(REPO_ROOT / "packages/adapter-django/src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

DB_PATH = os.environ.get("PANEL_SUITE_DB", str(Path(tempfile.gettempdir()) / f"ps-m4-django-{os.getpid()}.sqlite"))
STORAGE_DIR = Path(os.environ.get("PANEL_SUITE_STORAGE_DIR", str(Path(tempfile.gettempdir()) / f"ps-m4-dj-storage-{os.getpid()}")))
BASE_PATH = os.environ.get("PANEL_SUITE_BASE_PATH", "/admin-proxy").rstrip("/")
MODE = "react" if os.environ.get("PANEL_SUITE_MODE") == "react" else "html"
PORT = int(os.environ.get("PORT", "3500"))
FIXED_CLOCK = os.environ.get("PANEL_SUITE_FIXED_CLOCK") == "1"

if not settings.configured:
    settings.configure(
        DEBUG=False,
        SECRET_KEY="m4-django-reference-secret",
        ALLOWED_HOSTS=["*"],
        ROOT_URLCONF=__name__,
        INSTALLED_APPS=["panel_suite_django"],
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": DB_PATH}},
        DEFAULT_AUTO_FIELD="django.db.models.BigAutoField",
    )

django.setup()

from panel_suite_core import FixedClock, PanelDispatcher
from panel_suite_django import (
    DjangoIdempotencyLedger,
    DjangoMembershipPolicy,
    DjangoOutboxStore,
    DjangoPanelSuiteConfig,
    DjangoPersistenceAdapter,
    DjangoStateStore,
    LocalStorageAdapterPython,
    build_django_router,
    migrate_and_seed_django,
    wrap_asgi_with_websocket,
)
from panel_app import build_reference_domain_panel

seed = json.loads((REPO_ROOT / "protocol/conformance/seed.json").read_text("utf-8"))
migrate_and_seed_django(seed)

persistence = DjangoPersistenceAdapter()
state_store = DjangoStateStore()
idempotency = DjangoIdempotencyLedger()
outbox = DjangoOutboxStore()
policy = DjangoMembershipPolicy()
storage = LocalStorageAdapterPython(str(STORAGE_DIR / "q"), str(STORAGE_DIR / "d"))
panel = build_reference_domain_panel()
dispatcher = PanelDispatcher(panel, persistence, state_store, idempotency, policy, storage=storage, outbox=outbox)

cfg = DjangoPanelSuiteConfig(
    panel=panel,
    dispatcher=dispatcher,
    persistence=persistence,
    state_store=state_store,
    base_path=BASE_PATH,
    mode=MODE,
    clock=FixedClock("2026-12-22T12:00:00Z") if FIXED_CLOCK else None,
    ui_html_dist_dir=REPO_ROOT / "packages/ui-html/dist",
    react_dist_dir=Path(os.environ.get("PANEL_SUITE_SPA_DIR") or (REPO_ROOT / "examples/react-mixed-m2/public/dist")),
)

router_view = build_django_router(cfg)
urlpatterns = [re_path(r"^.*$", router_view)]
application = wrap_asgi_with_websocket(get_asgi_application(), cfg)

if __name__ == "__main__":
    print(f"M4 Django ASGI server ({MODE}) listening on http://127.0.0.1:{PORT}{BASE_PATH}", flush=True)
    uvicorn.run(application, host="127.0.0.1", port=PORT, log_level="warning")
