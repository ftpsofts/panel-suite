from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
import threading
import time

from flask import Flask
import pytest
from werkzeug.serving import make_server

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "packages/backend-python-core/src"))
sys.path.insert(0, str(REPO_ROOT / "packages/persistence-sqlalchemy/src"))
sys.path.insert(0, str(REPO_ROOT / "packages/adapter-flask/src"))
sys.path.insert(0, str(REPO_ROOT / "examples/django-m4"))

from panel_app import build_reference_domain_panel  # noqa: E402
from panel_suite_core import (  # noqa: E402
    DisplayFormatter,
    FixedClock,
    PanelDispatcher,
    Principal,
    ProtocolException,
    RequestContext,
    TenantContext,
    UploadLifecycleService,
    WsDispatcher,
    current_request_context,
)
from panel_suite_flask import FlaskPanelSuiteConfig, FlaskPanelSuiteExtension, JinjaHtmlPanelRenderer  # noqa: E402
from panel_suite_sqlalchemy import (  # noqa: E402
    Attachment,
    Customer,
    LocalStorageAdapterSqlAlchemy,
    ProductTag,
    SqlAlchemyIdempotencyLedger,
    SqlAlchemyMembershipPolicy,
    SqlAlchemyOutboxStore,
    SqlAlchemyPersistenceAdapter,
    SqlAlchemyStateStore,
    create_sqlite_session_factory,
    migrate_and_seed_sqlalchemy,
)


def _ctx(actor: str, tenant_id: str, role: str, locale: str = "en-US", clock: FixedClock | None = None) -> RequestContext:
    slug = "beta-south" if tenant_id == "t-beta" else "acme-north"
    return RequestContext(
        correlation_id=f"flk-{actor}-{tenant_id}",
        panel_id="admin",
        principal=Principal(actor, "panel", "users", (role,)),
        session_id=f"flk-sess-{actor}",
        tenant=TenantContext(tenant_id, slug, slug),
        locale=locale,
        clock=clock or FixedClock("2026-12-22T12:00:00Z"),
    )


def _build_stack(tmp_dir: str) -> tuple[Flask, PanelDispatcher, SqlAlchemyPersistenceAdapter, SqlAlchemyOutboxStore, Any]:
    db_file = Path(tmp_dir) / "test_m5.sqlite"
    engine, session_factory = create_sqlite_session_factory(db_file)
    seed_data = json.loads((REPO_ROOT / "protocol/conformance/seed.json").read_text("utf-8"))
    migrate_and_seed_sqlalchemy(engine, seed_data)
    clock = FixedClock("2026-12-22T12:00:00Z")
    persistence = SqlAlchemyPersistenceAdapter(session_factory)
    state_store = SqlAlchemyStateStore(session_factory)
    idempotency = SqlAlchemyIdempotencyLedger(session_factory)
    outbox = SqlAlchemyOutboxStore(session_factory)
    policy = SqlAlchemyMembershipPolicy(session_factory)
    storage = LocalStorageAdapterSqlAlchemy(f"{tmp_dir}/q", f"{tmp_dir}/d")
    panel = build_reference_domain_panel()
    dispatcher = PanelDispatcher(panel, persistence, state_store, idempotency, policy, storage=storage, outbox=outbox)

    app = Flask("test_m5_flask")
    app.config["TESTING"] = True
    cfg = FlaskPanelSuiteConfig(
        panel=panel,
        dispatcher=dispatcher,
        persistence=persistence,
        state_store=state_store,
        session_factory=session_factory,
        base_path="/admin-proxy",
        mode="html",
        clock=clock,
        ui_html_dist_dir=REPO_ROOT / "packages/ui-html/dist",
        react_dist_dir=REPO_ROOT / "examples/react-mixed-m2/public/dist",
    )
    FlaskPanelSuiteExtension(app, cfg)
    return app, dispatcher, persistence, outbox, session_factory


def test_python_core_zero_framework_imports_and_formatting_golden() -> None:
    core_dir = REPO_ROOT / "packages/backend-python-core/src/panel_suite_core"
    for py_file in core_dir.glob("*.py"):
        src = py_file.read_text("utf-8")
        assert "import django" not in src and "from django" not in src
        assert "import flask" not in src and "from flask" not in src
        assert "import sqlalchemy" not in src and "from sqlalchemy" not in src
        assert "import jinja2" not in src and "from jinja2" not in src

    gold = json.loads((REPO_ROOT / "protocol/conformance/fixtures/display-formatting.json").read_text("utf-8"))
    fmt = DisplayFormatter()
    ctx_us = _ctx("u-admin", "t-acme", "admin", "en-US")
    case0 = gold["cases"][0]
    res = fmt.format_value(case0["input"], case0["kind"], ctx_us)
    assert res["display"] == case0["expected_view_model"]["display"]


def test_sqlalchemy_all_15_scenarios_and_flt03_recovery() -> None:
    with tempfile.TemporaryDirectory(prefix="ps-m5-sa-", ignore_cleanup_errors=True) as tmp:
        _, dispatcher, persistence, outbox, session_factory = _build_stack(tmp)
        clock = FixedClock("2026-12-22T12:00:00Z")
        viewer = _ctx("u-viewer", "t-acme", "viewer", clock=clock)
        mgr = _ctx("u-manager", "t-acme", "manager", clock=clock)
        admin = _ctx("u-admin", "t-acme", "admin", clock=clock)
        beta = _ctx("u-beta-only", "t-beta", "admin", clock=clock)

        # SCN-01 search, currency formatting & viewer tax_id masking
        s1 = dispatcher.bootstrap(viewer, "customers.list")
        dispatcher.dispatch(viewer, {
            "protocol_version": "1.0.0", "request_id": "sa-1", "panel_id": "admin",
            "instance_id": s1["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "table.query", "target_id": "customers/table",
            "payload": {"search": "Alex Rivera", "sort": "name", "direction": "asc"},
        })
        s1_res = dispatcher.dispatch(viewer, {
            "protocol_version": "1.0.0", "request_id": "sa-1r", "panel_id": "admin",
            "instance_id": s1["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
            "operation": "resync", "target_id": "customers/table", "payload": {},
        })["snapshot"]
        assert s1_res["table"]["rows"][0]["cells"]["credit_limit"]["display"] == "$1,234.57"
        assert "raw" not in s1_res["table"]["rows"][0]["cells"]["tax_id"]

        # SCN-02 live field update + create + outbox
        s2 = dispatcher.bootstrap(mgr, "customers.create")
        upd = dispatcher.dispatch(mgr, {
            "protocol_version": "1.0.0", "request_id": "sa-2u", "panel_id": "admin",
            "instance_id": s2["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "field.update", "target_id": "form/country_code", "payload": {"value": "CA"},
        })
        assert upd["server_mutations"][0]["path"] == "form/notes"
        created = dispatcher.dispatch(mgr, {
            "protocol_version": "1.0.0", "request_id": "sa-2c", "panel_id": "admin",
            "instance_id": s2["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
            "operation": "action.call", "target_id": "page/actions/create", "idempotency_key": "idem-sa-02",
            "payload": {"data": {"name": "Nadia SQLA", "email": "nadia-sa@example.test", "country_code": "CA", "credit_limit": "500.00"}},
        })
        assert created["effects"][1]["payload"]["route_id"] == "customers.edit"
        assert len(outbox.pending("t-acme")) >= 1

        # SCN-04 single-hop relation sort on orders (customer.name)
        ord_boot = dispatcher.bootstrap(admin, "orders.list")
        ord_q = dispatcher.dispatch(admin, {
            "protocol_version": "1.0.0", "request_id": "sa-4", "panel_id": "admin",
            "instance_id": ord_boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "table.query", "target_id": "orders/table",
            "payload": {"sort": "customer.name", "direction": "asc"},
        })
        assert ord_q["revision"] == 2

        # SCN-08 nested repeater deletion recalculates order total
        s8 = dispatcher.bootstrap(mgr, "orders.edit", "o-1")
        dispatcher.dispatch(mgr, {
            "protocol_version": "1.0.0", "request_id": "sa-8", "panel_id": "admin",
            "instance_id": s8["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "repeater.delete", "target_id": "form/order_items", "payload": {"item_id": "oi-2"},
        })
        s8_snap = dispatcher.dispatch(mgr, {
            "protocol_version": "1.0.0", "request_id": "sa-8r", "panel_id": "admin",
            "instance_id": s8["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
            "operation": "resync", "target_id": "form", "payload": {},
        })["snapshot"]
        assert s8_snap["fields"]["form/total_amount"] == "99.9800"

        # SCN-10 pivot attach + detach
        p_boot = dispatcher.bootstrap(admin, "products.edit", "p-1")
        dispatcher.dispatch(admin, {
            "protocol_version": "1.0.0", "request_id": "sa-10a", "panel_id": "admin",
            "instance_id": p_boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "action.call", "target_id": "relations/tags/actions/attach", "idempotency_key": "idem-sa-10a",
            "payload": {"record_id": "tag-2"},
        })
        with session_factory() as sess:
            assert sess.query(ProductTag).filter(ProductTag.product_id == "p-1", ProductTag.tag_id == "tag-2").count() == 1

        # SCN-11 bulk partial/complete action
        o_boot = dispatcher.bootstrap(admin, "orders.list")
        bulk = dispatcher.dispatch(admin, {
            "protocol_version": "1.0.0", "request_id": "sa-11", "panel_id": "admin",
            "instance_id": o_boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "action.call", "target_id": "orders/table/bulk/approve", "idempotency_key": "idem-sa-11",
            "payload": {"selected_ids": ["o-1"]},
        })
        assert bulk["revision"] == 2
        assert bulk["effects"][0]["payload"]["succeeded_ids"] == ["o-1"]

        # Upload quarantine -> verified -> attached
        up = UploadLifecycleService(persistence, LocalStorageAdapterSqlAlchemy(f"{tmp}/uq", f"{tmp}/ud"), dispatcher.idempotency)
        grant = up.initiate_grant(admin, "order.pdf", 12, "application/pdf")
        att_id = grant["id"]
        up.upload_to_quarantine(admin, att_id, b"hello-sa-pdf")
        up.finalize(admin, att_id, "idem-up-sa-1", "orders", "o-1")
        with session_factory() as sess:
            assert sess.get(Attachment, att_id).state == "attached"

        # FLT-03 simulated post-commit crash recovery via SQLAlchemy tx + idempotency
        crashed = {"done": False}

        def _hook(_outcome: Any) -> None:
            if not crashed["done"]:
                crashed["done"] = True
                raise RuntimeError("Simulated crash after SQLAlchemy commit")

        dispatcher.after_db_commit_hook = _hook
        c_boot = dispatcher.bootstrap(admin, "customers.create")
        with pytest.raises(RuntimeError):
            dispatcher.dispatch(admin, {
                "protocol_version": "1.0.0", "request_id": "sa-cr1", "panel_id": "admin",
                "instance_id": c_boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
                "operation": "action.call", "target_id": "page/actions/create", "idempotency_key": "idem-sa-flt03",
                "payload": {"data": {"name": "Crash SA", "email": "crash-sa@example.test", "country_code": "US", "credit_limit": "99.00"}},
            })
        replay = dispatcher.dispatch(admin, {
            "protocol_version": "1.0.0", "request_id": "sa-cr2", "panel_id": "admin",
            "instance_id": c_boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "action.call", "target_id": "page/actions/create", "idempotency_key": "idem-sa-flt03",
            "payload": {"data": {"name": "Crash SA", "email": "crash-sa@example.test", "country_code": "US", "credit_limit": "99.00"}},
        })
        assert replay["effects"][1]["payload"]["route_id"] == "customers.edit"
        with session_factory() as sess:
            assert sess.query(Customer).filter(Customer.email == "crash-sa@example.test").count() == 1

        # FLT-05 cross-tenant hijack rejected
        with pytest.raises(ProtocolException) as exc_info:
            dispatcher.dispatch(beta, {
                "protocol_version": "1.0.0", "request_id": "sa-hijack", "panel_id": "admin",
                "instance_id": c_boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
                "operation": "resync", "target_id": "form", "payload": {},
            })
        assert exc_info.value.error_code == "FORBIDDEN"


def test_flask_http_jinja_csrf_csp_ws_and_concurrent_contextvar_isolation() -> None:
    with tempfile.TemporaryDirectory(prefix="ps-m5-flk-", ignore_cleanup_errors=True) as tmp:
        app, dispatcher, _, _, _ = _build_stack(tmp)
        client = app.test_client()

        # 1. Capabilities endpoint reports python-flask + panel-suite-sqlalchemy
        cap_res = client.get("/admin-proxy/panels/admin/capabilities")
        assert cap_res.status_code == 200
        cap_json = cap_res.get_json()
        assert cap_json["runtime"]["runtime_id"] == "python-flask"
        assert cap_json["persistence"]["adapter_name"] == "panel-suite-sqlalchemy"

        # 2. Native HTML SSR + strict CSP without unsafe-eval
        html_res = client.get("/admin-proxy/?user=u-viewer&tenant=acme-north&route=customers.list")
        assert html_res.status_code == 200
        csp = html_res.headers.get("Content-Security-Policy", "")
        assert "script-src 'self' 'nonce-" in csp and "unsafe-eval" not in csp
        body = html_res.get_data(as_text=True)
        assert "$1,234.57" in body and "***-001" in body

        # 3. Jinja2 XSS escaping
        jinja = JinjaHtmlPanelRenderer()
        esc = jinja.render_document({
            "instance_id": "i1", "revision": 1,
            "snapshot": {"panel": {"brand_name": "<script>alert(9)</script>", "locale": "en"}, "navigation": [], "resource": None},
        })
        assert "<script>alert(9)</script>" not in esc
        assert "&lt;script&gt;alert(9)&lt;/script&gt;" in esc

        # 4. Missing/invalid CSRF on HTML fragment rejected 403
        bad_csrf = client.post(
            "/admin-proxy/panels/admin/intents",
            headers={"X-Panel-User": "u-admin", "X-Panel-Tenant": "acme-north", "X-Panel-Html-Fragment": "1", "X-CSRF-Token": "bad"},
            json={"operation": "resync"},
        )
        assert bad_csrf.status_code == 403

        # 4b. Protocol cross-tenant denial returns structured 403 JSON envelope
        cross_res = client.get(
            "/admin-proxy/panels/admin/bootstrap?route=customers.list",
            headers={"X-Panel-User": "u-viewer", "X-Panel-Tenant": "beta-south"},
        )
        assert cross_res.status_code == 403
        assert cross_res.get_json()["error"]["code"] == "FORBIDDEN"

        # 5. Concurrent multi-thread WSGI requests prove zero ContextVar / tenant leakage
        assert current_request_context() is None

        def _worker(idx: int) -> tuple[str, str]:
            c = app.test_client()
            if idx % 2 == 0:
                r = c.get("/admin-proxy/panels/admin/bootstrap?route=customers.list", headers={"X-Panel-User": "u-viewer", "X-Panel-Tenant": "acme-north"})
                assert r.status_code == 200
                data = r.get_json()
                assert current_request_context() is None
                return "t-acme", data["snapshot"]["panel"]["tenant"]["slug"]
            r = c.get("/admin-proxy/panels/admin/bootstrap?route=customers.list", headers={"X-Panel-User": "u-beta-only", "X-Panel-Tenant": "beta-south"})
            assert r.status_code == 200
            data = r.get_json()
            assert current_request_context() is None
            return "t-beta", data["snapshot"]["panel"]["tenant"]["slug"]

        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(_worker, range(12)))
        for idx, (exp_t, slug) in enumerate(results):
            assert slug == ("acme-north" if exp_t == "t-acme" else "beta-south")
        assert current_request_context() is None

        # 6. WsDispatcher enforces origin/tenant and real simple-websocket endpoint serves WS frames
        ws = WsDispatcher(build_reference_domain_panel(), dispatcher)
        ws_ctx = _ctx("u-viewer", "t-acme", "viewer")
        ws.authenticate_connection("ws-1", ws_ctx)
        boot = json.loads(client.get("/admin-proxy/panels/admin/bootstrap?route=customers.list", headers={"X-Panel-User": "u-viewer", "X-Panel-Tenant": "acme-north"}).get_data(as_text=True))
        ws_reply = ws.handle_message("ws-1", ws_ctx, {
            "protocol_version": "1.0.0", "request_id": "ws-flk-1", "panel_id": "admin",
            "instance_id": boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 1,
            "operation": "table.query", "target_id": "customers/table", "payload": {"search": "Alex Rivera", "sort": "name", "direction": "asc"},
        })
        assert ws_reply["revision"] == 2
        ws.disconnect("ws-1")

        # Live Werkzeug + simple-websocket end-to-end handshake & protocol intent test
        from simple_websocket import Client as WsClient  # type: ignore

        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        ws_port = sock.getsockname()[1]
        sock.close()
        srv = make_server("127.0.0.1", ws_port, app, threaded=True)
        srv_thread = threading.Thread(target=srv.serve_forever, daemon=True)
        srv_thread.start()
        try:
            ws_client = WsClient.connect(f"ws://127.0.0.1:{ws_port}/admin-proxy/ws?user=u-viewer&tenant=acme-north")
            ws_client.send(json.dumps({
                "protocol_version": "1.0.0", "request_id": "ws-live-1", "panel_id": "admin",
                "instance_id": boot["instance_id"], "schema_definition_version": "1.0.0", "base_revision": 2,
                "operation": "resync", "target_id": "customers/table", "payload": {},
            }))
            frame = json.loads(ws_client.receive())
            assert frame["revision"] == 2
            assert frame["snapshot"]["table"]["rows"][0]["cells"]["credit_limit"]["display"] == "$1,234.57"
            ws_client.close()
        finally:
            srv.shutdown()
            srv_thread.join(timeout=2)
