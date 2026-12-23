<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/django.svg" alt="Django" height="44" />
</p>

# Python + Django Stack Guide

Use Panel Suite inside Django (`6.x`) with Django ORM models, CLDR localization via `babel`, Django template HTML rendering, ASGI WebSocket dispatching, and `ContextVar`-isolated sync/async boundaries.

- **Packages:** `panel-suite-backend-core`, `panel-suite-django`
- **Persistence tier:** `relational-full` (all 15 conformance scenarios)
- **Tested runtime:** Python `3.14.6` (`uvicorn` ASGI + Django ORM)
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 1. Define Resources and Mount the Router

See the complete runnable ASGI app in [examples/django-m4/server.py](../../examples/django-m4/server.py):

```python
from django.core.asgi import get_asgi_application
from django.urls import re_path
from panel_suite_core import PanelDispatcher
from panel_suite_django import (
    DjangoIdempotencyLedger,
    DjangoMembershipPolicy,
    DjangoOutboxStore,
    DjangoPanelSuiteConfig,
    DjangoPersistenceAdapter,
    DjangoStateStore,
    build_django_router,
    wrap_asgi_with_websocket,
)

persistence = DjangoPersistenceAdapter()
state_store = DjangoStateStore()
dispatcher = PanelDispatcher(
    panel,
    persistence,
    state_store,
    DjangoIdempotencyLedger(),
    DjangoMembershipPolicy(),
    outbox=DjangoOutboxStore(),
)

cfg = DjangoPanelSuiteConfig(
    panel=panel,
    dispatcher=dispatcher,
    persistence=persistence,
    state_store=state_store,
    base_path="/admin-proxy",
    mode="html",  # or "react" serving any compiled React/Vue/Svelte/Angular bundle
)

urlpatterns = [re_path(r"^.*$", build_django_router(cfg))]
application = wrap_asgi_with_websocket(get_asgi_application(), cfg)
```

## 2. Django Management Command

Add `"panel_suite_django"` to `INSTALLED_APPS` to run `python manage.py panel_suite_doctor` for redacted runtime diagnostics.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
