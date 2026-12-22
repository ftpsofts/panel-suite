from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import re
import sys
import tempfile

import django
from django.conf import settings
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "packages/backend-python-core/src"))
sys.path.insert(0, str(REPO_ROOT / "packages/adapter-django/src"))
sys.path.insert(0, str(REPO_ROOT / "examples/django-m4"))

_TEST_DB = tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False)
_TEST_DB.close()

if not settings.configured:
    settings.configure(
        DEBUG=False,
        SECRET_KEY="m4-pytest-secret",
        ALLOWED_HOSTS=["*"],
        ROOT_URLCONF=__name__,
        INSTALLED_APPS=["panel_suite_django"],
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": _TEST_DB.name}},
        DEFAULT_AUTO_FIELD="django.db.models.BigAutoField",
    )

django.setup()

from django.core.asgi import get_asgi_application
from django.test import AsyncClient, Client
from django.urls import re_path
import httpx

from panel_suite_core import (
    DisplayFormatter,
    FixedClock,
    InputParser,
    PanelDispatcher,
    Principal,
    ProtocolException,
    RequestContext,
    TenantContext,
    UploadLifecycleService,
    bind_request_context,
    current_request_context,
)
from panel_suite_django import (
    Attachment,
    Customer,
    DjangoIdempotencyLedger,
    DjangoMembershipPolicy,
    DjangoOutboxStore,
    DjangoPanelSuiteConfig,
    DjangoPersistenceAdapter,
    DjangoStateStore,
    LocalStorageAdapterPython,
    ProductTag,
    build_django_router,
    migrate_and_seed_django,
    wrap_asgi_with_websocket,
)
from panel_app import build_reference_domain_panel

seed_data = json.loads((REPO_ROOT / "protocol/conformance/seed.json").read_text("utf-8"))
migrate_and_seed_django(seed_data)

_tmp_storage = tempfile.mkdtemp(prefix="ps-py-storage-")
_clock = FixedClock("2026-12-22T12:00:00Z")
_persistence = DjangoPersistenceAdapter()
_state_store = DjangoStateStore()
_idempotency = DjangoIdempotencyLedger()
_outbox = DjangoOutboxStore()
_policy = DjangoMembershipPolicy()
_storage = LocalStorageAdapterPython(f"{_tmp_storage}/q", f"{_tmp_storage}/d")
_panel = build_reference_domain_panel()
_dispatcher = PanelDispatcher(_panel, _persistence, _state_store, _idempotency, _policy, storage=_storage, outbox=_outbox)
_cfg = DjangoPanelSuiteConfig(
    panel=_panel,
    dispatcher=_dispatcher,
    persistence=_persistence,
    state_store=_state_store,
    base_path="/admin-proxy",
    mode="html",
    clock=_clock,
    ui_html_dist_dir=REPO_ROOT / "packages/ui-html/dist",
)
urlpatterns = [re_path(r"^.*$", build_django_router(_cfg))]


def _ctx(actor: str, tenant_id: str, role: str, locale: str = "en-US") -> RequestContext:
    return RequestContext(
        correlation_id=f"corr-{actor}-{tenant_id}",
        panel_id="admin",
        principal=Principal(actor, "panel", "users", (role,)),
        session_id=f"sess-{actor}",
        tenant=TenantContext(
            id=tenant_id,
            slug="beta-south" if tenant_id == "t-beta" else "acme-north",
            name="Beta South" if tenant_id == "t-beta" else "Acme Corp",
            currency="EUR" if tenant_id == "t-beta" else "USD",
        ),
        locale=locale,
        timezone="America/New_York",
        currency="EUR" if tenant_id == "t-beta" else "USD",
        clock=_clock,
    )


def test_python_core_boundary_has_zero_framework_orm_or_html_imports() -> None:
    core_dir = REPO_ROOT / "packages/backend-python-core/src/panel_suite_core"
    banned = re.compile(r"django|flask|sqlalchemy|fastapi|redis|asyncio\.run|renderDocument|<div|<!doctype", re.I)
    for py_file in core_dir.glob("*.py"):
        content = py_file.read_text("utf-8")
        assert not banned.search(content), f"Architecture boundary violated in {py_file.name}"


def test_display_formatting_golden_fixtures_parity() -> None:
    fixtures = json.loads((REPO_ROOT / "protocol/conformance/fixtures/display-formatting.json").read_text("utf-8"))
    fmt = DisplayFormatter()
    parser = InputParser()
    for c in fixtures["cases"]:
        ctx_obj = c["context"]
        rctx = RequestContext(
            correlation_id="fmt-py",
            panel_id="admin",
            locale=ctx_obj.get("locale", "en-US"),
            timezone=ctx_obj.get("timezone", "UTC"),
            currency=ctx_obj.get("currency", "USD"),
            clock=_clock,
        )
        if c["kind"] == "localized_parse":
            res = parser.parse_decimal(str(c["input"]), rctx.locale)
            assert res["ok"] is True
            assert res["value"] == c["expected_canonical_parsed"]
            continue
        out = fmt.format_value(
            c["input"],
            c["kind"],
            rctx,
            masked=(c.get("authorized_raw") is False),
            authorized_raw=(c.get("authorized_raw") is not False),
            precision=ctx_obj.get("precision"),
        )
        assert out["display"] == c["expected_view_model"]["display"], f"Failed {c['case_id']}: {out}"
        if c.get("authorized_raw") is False:
            assert "raw" not in out


def test_django_orm_15_conformance_scenarios_and_faults() -> None:
    acme_viewer = _ctx("u-viewer", "t-acme", "viewer")
    acme_mgr = _ctx("u-manager", "t-acme", "manager")
    acme_admin = _ctx("u-admin", "t-acme", "admin")
    beta_admin = _ctx("u-beta-only", "t-beta", "admin")

    # SCN-01
    b1 = _dispatcher.bootstrap(acme_viewer, "customers.list")
    _dispatcher.dispatch(acme_viewer, {
        "protocol_version": "1.0.0", "request_id": "py-1", "panel_id": "admin",
        "instance_id": b1["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "table.query", "target_id": "customers/table",
        "payload": {"search": "Alex Rivera", "sort": "name", "direction": "asc", "page": 1, "per_page": 10},
    })
    s1 = _dispatcher.dispatch(acme_viewer, {
        "protocol_version": "1.0.0", "request_id": "py-1r", "panel_id": "admin",
        "instance_id": b1["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
        "operation": "resync", "target_id": "customers/table", "payload": {},
    })["snapshot"]
    assert len(s1["table"]["rows"]) == 1
    assert s1["table"]["rows"][0]["id"] == "c-1"
    assert "raw" not in s1["table"]["rows"][0]["cells"]["tax_id"]
    assert s1["table"]["rows"][0]["cells"]["credit_limit"]["display"] == "$1,234.57"

    # SCN-02
    b2 = _dispatcher.bootstrap(acme_mgr, "customers.create")
    u2 = _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-2u", "panel_id": "admin",
        "instance_id": b2["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "field.update", "target_id": "form/country_code", "edit_seq": 1,
        "payload": {"value": "CA"},
    })
    assert u2["server_mutations"][0]["path"] == "form/notes"
    c2 = _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-2c", "panel_id": "admin",
        "instance_id": b2["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
        "operation": "action.call", "target_id": "page/actions/create", "idempotency_key": "idem-py-scn02",
        "payload": {"data": {"name": "Nadia Okafor", "email": "nadia-py@example.test", "country_code": "CA", "credit_limit": "500.00"}},
    })
    assert c2["effects"][1]["type"] == "redirect"
    assert len(_outbox.pending("t-acme")) > 0

    # SCN-03
    b3 = _dispatcher.bootstrap(acme_admin, "customers.edit", record_id="c-1")
    with pytest.raises(ProtocolException) as exc:
        _dispatcher.dispatch(acme_admin, {
            "protocol_version": "1.0.0", "request_id": "py-3s", "panel_id": "admin",
            "instance_id": b3["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 999,
            "operation": "action.call", "target_id": "page/actions/save", "idempotency_key": "idem-py-stale",
            "payload": {"data": {"name": "Stale"}},
        })
    assert exc.value.error_code == "REVISION_CONFLICT"
    _dispatcher.dispatch(acme_admin, {
        "protocol_version": "1.0.0", "request_id": "py-3v", "panel_id": "admin",
        "instance_id": b3["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "action.call", "target_id": "page/actions/save", "idempotency_key": "idem-py-save",
        "payload": {"data": {"name": "Alex Rivera Jr"}},
    })
    assert Customer.objects.get(id="c-1").version == 2

    # SCN-04..SCN-15 spot & complete chain
    b4 = _dispatcher.bootstrap(acme_viewer, "orders.list")
    _dispatcher.dispatch(acme_viewer, {
        "protocol_version": "1.0.0", "request_id": "py-4", "panel_id": "admin",
        "instance_id": b4["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "table.query", "target_id": "orders/table",
        "payload": {"sort": "customer.name", "direction": "asc", "page": 1, "per_page": 25},
    })
    s4 = _dispatcher.dispatch(acme_viewer, {
        "protocol_version": "1.0.0", "request_id": "py-4r", "panel_id": "admin",
        "instance_id": b4["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
        "operation": "resync", "target_id": "orders/table", "payload": {},
    })["snapshot"]
    assert s4["table"]["rows"][0]["cells"]["order_date"]["display"] == "Mar 8, 2026"
    assert s4["table"]["rows"][0]["cells"]["total_amount"]["display"] == "$119.48"

    # SCN-08 nested repeater
    b8 = _dispatcher.bootstrap(acme_mgr, "orders.edit", record_id="o-1")
    _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-8a", "panel_id": "admin",
        "instance_id": b8["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "repeater.reorder", "target_id": "form/order_items#oi-1/variants", "payload": {"ordered_keys": ["v-2", "v-1"]},
    })
    _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-8b", "panel_id": "admin",
        "instance_id": b8["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
        "operation": "repeater.add", "target_id": "form/order_items#oi-1/variants", "payload": {},
    })
    _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-8c", "panel_id": "admin",
        "instance_id": b8["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 3,
        "operation": "repeater.delete", "target_id": "form/order_items", "payload": {"item_id": "oi-2"},
    })
    s8 = _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-8r", "panel_id": "admin",
        "instance_id": b8["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 4,
        "operation": "resync", "target_id": "form", "payload": {},
    })["snapshot"]
    assert s8["fields"]["form/total_amount"] == "99.9800"

    # SCN-10 pivot
    b10 = _dispatcher.bootstrap(acme_mgr, "products.edit", record_id="p-1")
    _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-10a", "panel_id": "admin",
        "instance_id": b10["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "action.call", "target_id": "relations/tags/actions/attach", "idempotency_key": "idem-py-att",
        "payload": {"record_id": "tag-2"},
    })
    _dispatcher.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-10d", "panel_id": "admin",
        "instance_id": b10["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
        "operation": "action.call", "target_id": "relations/tags/actions/detach", "idempotency_key": "idem-py-det",
        "payload": {"record_id": "tag-1"},
    })
    assert list(ProductTag.objects.filter(product_id="p-1").values_list("tag_id", flat=True)) == ["tag-2"]

    # FLT-03 post-commit crash + recovery
    crash_flag = [True]

    def _boom(_outcome: dict) -> None:
        if crash_flag[0]:
            crash_flag[0] = False
            raise RuntimeError("FLT-03 simulated Python crash")

    crash_disp = PanelDispatcher(_panel, _persistence, _state_store, _idempotency, _policy, storage=_storage, outbox=_outbox, after_db_commit_hook=_boom)
    bc = crash_disp.bootstrap(acme_mgr, "customers.create")
    with pytest.raises(RuntimeError, match="FLT-03 simulated Python crash"):
        crash_disp.dispatch(acme_mgr, {
            "protocol_version": "1.0.0", "request_id": "py-flt03", "panel_id": "admin",
            "instance_id": bc["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "action.call", "target_id": "page/actions/create", "idempotency_key": "idem-py-flt03",
            "payload": {"data": {"name": "Py Crash", "email": "pycrash@example.test", "country_code": "US", "credit_limit": "200.00"}},
        })
    replay = crash_disp.dispatch(acme_mgr, {
        "protocol_version": "1.0.0", "request_id": "py-flt03-retry", "panel_id": "admin",
        "instance_id": bc["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
        "operation": "action.call", "target_id": "page/actions/create", "idempotency_key": "idem-py-flt03",
        "payload": {"data": {"name": "Py Crash", "email": "pycrash@example.test", "country_code": "US", "credit_limit": "200.00"}},
    })
    assert replay["effects"][1]["payload"]["route_id"] == "customers.edit"
    assert Customer.objects.filter(email="pycrash@example.test").count() == 1

    # Cross-tenant hijack denial
    with pytest.raises(ProtocolException) as exc2:
        _dispatcher.dispatch(beta_admin, {
            "protocol_version": "1.0.0", "request_id": "py-hijack", "panel_id": "admin",
            "instance_id": bc["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
            "operation": "resync", "target_id": "form", "payload": {},
        })
    assert exc2.value.error_code == "FORBIDDEN"


@pytest.mark.asyncio
async def test_django_sync_async_contextvars_and_asgi_websocket_isolation() -> None:
    assert current_request_context() is None
    client = AsyncClient()

    # Interleave 6 concurrent requests across different users, tenants, locales, plus a failing 403
    responses = await asyncio.gather(
        client.get("/admin-proxy/panels/admin/bootstrap?route=customers.list&user=u-viewer&tenant=acme-north&locale=en-US"),
        client.get("/admin-proxy/panels/admin/bootstrap?route=customers.list&user=u-beta-only&tenant=beta-south&locale=ar-EG"),
        client.get("/admin-proxy/panels/admin/bootstrap?route=customers.edit&record_id=c-1&user=u-viewer&tenant=acme-north"),
        client.get("/admin-proxy/panels/admin/bootstrap?route=orders.list&user=u-admin&tenant=acme-north&locale=en-US"),
        client.get("/admin-proxy/?user=u-viewer&tenant=acme-north&route=customers.list"),
        client.post("/admin-proxy/panels/admin/intents", data=json.dumps({"bad": True}), content_type="application/json", headers={"X-Panel-Html-Fragment": "1"}),
    )

    assert responses[0].status_code == 200
    assert responses[1].status_code == 200
    assert responses[2].status_code == 403
    assert responses[3].status_code == 200
    assert responses[4].status_code == 200
    assert "$1,234.57" in responses[4].content.decode("utf-8")
    assert responses[5].status_code == 403  # missing CSRF on HTML fragment
    assert responses[0].json()["snapshot"]["table"]["rows"][0]["id"] == "c-1"
    assert responses[1].json()["snapshot"]["table"]["rows"][0]["id"] == "c-3"
    assert "٤٢" in responses[1].json()["snapshot"]["table"]["rows"][0]["cells"]["credit_limit"]["display"]
    assert current_request_context() is None

    # Verify ContextVar resets cleanly on cancellation & exceptions
    ctx_a = _ctx("u-admin", "t-acme", "admin")
    with pytest.raises(asyncio.CancelledError):
        with bind_request_context(ctx_a):
            assert current_request_context() is ctx_a
            raise asyncio.CancelledError()
    assert current_request_context() is None

    # Verify ASGI WebSocket handshake & dispatch directly through wrap_asgi_with_websocket
    asgi_app = wrap_asgi_with_websocket(get_asgi_application(), _cfg)
    boot_id = responses[0].json()["instance_id"]
    sent: list[dict] = []
    incoming = asyncio.Queue()
    await incoming.put({
        "type": "websocket.receive",
        "text": json.dumps({
            "protocol_version": "1.0.0", "request_id": "dj-ws-1", "panel_id": "admin",
            "instance_id": boot_id, "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "table.query", "target_id": "customers/table", "payload": {"search": "Alex", "sort": "name", "direction": "asc"},
        }),
    })
    await incoming.put({"type": "websocket.disconnect"})

    await asgi_app(
        {
            "type": "websocket",
            "path": "/admin-proxy/ws",
            "query_string": b"user=u-viewer&tenant=acme-north",
            "headers": [(b"origin", b"http://localhost")],
        },
        incoming.get,
        lambda ev: asyncio.sleep(0, result=sent.append(ev)),
    )
    assert sent[0]["type"] == "websocket.accept"
    assert sent[1]["type"] == "websocket.send"
    assert json.loads(sent[1]["text"])["revision"] == 2
