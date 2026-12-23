<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/flask.svg" alt="Flask" height="44" />
</p>

# Python + Flask + SQLAlchemy Stack Guide

Integrate Panel Suite into Flask (`3.1+`) with SQLAlchemy (`2.x`) transactional sessions, HMAC-signed CSRF validation, Jinja2 XSS-safe HTML rendering, `simple-websocket` support, and threaded WSGI `ContextVar` isolation.

- **Packages:** `panel-suite-backend-core`, `panel-suite-flask`, `panel-suite-sqlalchemy`
- **Persistence tier:** `relational-full` (all 15 conformance scenarios)
- **Tested runtime:** Python `3.14.6` (`werkzeug` / WSGI threaded)
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 1. Initialize the Flask Extension

See [examples/flask-m5/server.py](../../examples/flask-m5/server.py):

```python
from flask import Flask
from panel_suite_core import PanelDispatcher
from panel_suite_flask import FlaskPanelSuiteConfig, FlaskPanelSuiteExtension
from panel_suite_sqlalchemy import (
    SqlAlchemyIdempotencyLedger,
    SqlAlchemyMembershipPolicy,
    SqlAlchemyOutboxStore,
    SqlAlchemyPersistenceAdapter,
    SqlAlchemyStateStore,
    create_sqlite_session_factory,
)

engine, session_factory = create_sqlite_session_factory("panel.sqlite")
persistence = SqlAlchemyPersistenceAdapter(session_factory)
state_store = SqlAlchemyStateStore(session_factory)

dispatcher = PanelDispatcher(
    panel,
    persistence,
    state_store,
    SqlAlchemyIdempotencyLedger(session_factory),
    SqlAlchemyMembershipPolicy(session_factory),
    outbox=SqlAlchemyOutboxStore(session_factory),
)

app = Flask(__name__)
FlaskPanelSuiteExtension(
    app,
    FlaskPanelSuiteConfig(
        panel=panel,
        dispatcher=dispatcher,
        persistence=persistence,
        state_store=state_store,
        session_factory=session_factory,
        base_path="/admin-proxy",
        mode="html",
    ),
)
```

## 2. Flask Click CLI

`FlaskPanelSuiteExtension` registers `flask panel-suite doctor` on your application CLI for quick health and topology checks.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
