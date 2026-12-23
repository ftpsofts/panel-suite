from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import sys
from typing import Any
from urllib.parse import parse_qs

from flask import Blueprint, Flask, Request, Response, g, jsonify, request
from sqlalchemy.orm import Session, sessionmaker

from panel_suite_core import (
    ClockPort,
    PanelDefinition,
    PanelDispatcher,
    Principal,
    ProtocolException,
    ReadinessChecker,
    RequestContext,
    SystemClock,
    TenantContext,
    WsDispatcher,
    bind_request_context,
    current_request_context,
)
from panel_suite_sqlalchemy.models import Membership, Tenant, User

from .cli import register_flask_cli
from .renderer import JinjaHtmlPanelRenderer


@dataclass
class FlaskPanelSuiteConfig:
    panel: PanelDefinition
    dispatcher: PanelDispatcher
    persistence: Any
    state_store: Any
    session_factory: sessionmaker[Session]
    base_path: str = "/admin-proxy"
    mode: str = "html"
    runtime_id: str = "python-flask"
    csrf_secret: str = "m5-flask-csrf-secret"
    clock: ClockPort | None = None
    ui_html_dist_dir: Path | None = None
    react_dist_dir: Path | None = None


def _csrf_token_for_session(secret: str, session_id: str) -> str:
    return hmac.new(secret.encode("utf-8"), f"ps-flask|{session_id}".encode("utf-8"), hashlib.sha256).hexdigest()


def _is_csrf_valid(secret: str, session_id: str, submitted: str | None) -> bool:
    if not submitted:
        return False
    expected = _csrf_token_for_session(secret, session_id)
    return hmac.compare_digest(expected, submitted)


def build_flask_context(cfg: FlaskPanelSuiteConfig, req: Request, overrides: dict[str, str] | None = None) -> RequestContext:
    ov = overrides or {}
    user_id = ov.get("user") or str(req.headers.get("X-Panel-User") or req.args.get("user") or "")
    tenant_slug = ov.get("tenant") or str(req.headers.get("X-Panel-Tenant") or req.args.get("tenant") or "")
    locale = ov.get("locale") or str(req.headers.get("X-Panel-Locale") or req.args.get("locale") or "en-US")
    tz = str(req.headers.get("X-Panel-Timezone") or req.args.get("timezone") or "America/New_York")
    origin = str(req.headers.get("Origin") or "http://localhost")
    session_id = str(req.headers.get("X-Panel-Session") or "flask-sess")
    corr_id = str(req.headers.get("X-Correlation-Id") or f"flk-{secrets.token_hex(4)}")

    tenant_ctx: TenantContext | None = None
    principal_ctx: Principal | None = None
    with cfg.session_factory() as sess:
        if tenant_slug:
            t = sess.query(Tenant).filter((Tenant.slug == tenant_slug) | (Tenant.id == tenant_slug)).first()
            if t:
                tenant_ctx = TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency)
        if user_id:
            u = sess.query(User).filter(User.id == user_id).first()
            if u:
                roles: tuple[str, ...] = ()
                if tenant_ctx:
                    rows = sess.query(Membership.role).filter(Membership.user_id == u.id, Membership.tenant_id == tenant_ctx.id).all()
                    roles = tuple(str(r[0]) for r in rows)
                principal_ctx = Principal(id=u.id, guard="panel", model_type="users", roles=roles)

    return RequestContext(
        correlation_id=corr_id,
        panel_id=cfg.panel.id,
        principal=principal_ctx,
        session_id=session_id,
        tenant=tenant_ctx,
        locale=locale,
        timezone=tz,
        currency=tenant_ctx.currency if tenant_ctx else "USD",
        trusted_origin=origin,
        clock=cfg.clock or SystemClock(),
    )


def _error_envelope(cfg: FlaskPanelSuiteConfig, err: ProtocolException, request_id: str, instance_id: str = "unknown") -> dict[str, Any]:
    return {
        "protocol_version": PanelDispatcher.PROTOCOL_VERSION,
        "request_id": request_id,
        "instance_id": instance_id,
        "revision": 0,
        "schema_definition_version": cfg.panel.schema_definition_version,
        "sync_mode": "noop",
        "validation_errors": {},
        "server_mutations": [],
        "effects": [],
        "error": {"code": err.error_code, "message": err.message, "retryable": err.retryable},
    }


def _csp_headers(nonce: str) -> dict[str, str]:
    return {
        "Content-Security-Policy": f"default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'nonce-{nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
    }


class FlaskPanelSuiteExtension:
    """
    Flask WSGI/HTTP + Jinja2 HTML + HMAC CSRF + ContextVar isolation + simple-websocket extension.
    """

    def __init__(self, app: Flask | None = None, cfg: FlaskPanelSuiteConfig | None = None) -> None:
        self.cfg = cfg
        if app is not None and cfg is not None:
            self.init_app(app, cfg)

    def init_app(self, app: Flask, cfg: FlaskPanelSuiteConfig) -> Blueprint:
        self.cfg = cfg
        register_flask_cli(app)
        renderer = JinjaHtmlPanelRenderer()
        ws_dispatcher = WsDispatcher(cfg.panel, cfg.dispatcher)
        base = cfg.base_path.rstrip("/")
        panel_id = cfg.panel.id
        bp = Blueprint("panel_suite", __name__)

        @bp.teardown_request
        def _cleanup_context(_exc: BaseException | None = None) -> None:
            cm = getattr(g, "_ps_ctx_cm", None)
            if cm is not None:
                try:
                    cm.__exit__(None, None, None)
                finally:
                    g._ps_ctx_cm = None

        def _enter_ctx(ctx: RequestContext) -> RequestContext:
            cm = bind_request_context(ctx)
            cm.__enter__()
            g._ps_ctx_cm = cm
            assert current_request_context() is ctx
            return ctx

        @bp.get("/health/live")
        def health_live() -> Response:
            return jsonify({"status": "ok", "runtime": cfg.runtime_id, "base_path": base})

        @bp.get("/health/ready")
        def health_ready() -> tuple[Response, int]:
            res = ReadinessChecker(cfg.persistence, cfg.state_store).check()
            return jsonify(res), int(res["http_status"])

        @bp.get(f"/panels/{panel_id}/capabilities")
        def capabilities() -> Response:
            return jsonify(cfg.dispatcher.capabilities_manifest(cfg.runtime_id, sys.version.split()[0]))

        @bp.get(f"/panels/{panel_id}/bootstrap")
        def bootstrap() -> tuple[Response, int] | Response:
            corr = str(request.headers.get("X-Correlation-Id") or "req-boot")
            try:
                ctx = _enter_ctx(build_flask_context(cfg, request))
                route_id = str(request.args.get("route") or "customers.list")
                record_id = request.args.get("record_id") or None
                caps_raw = str(request.args.get("required_capabilities") or "")
                req_caps = [c for c in caps_raw.split(",") if c]
                return jsonify(cfg.dispatcher.bootstrap(ctx, route_id, record_id, req_caps))
            except ProtocolException as exc:
                return jsonify(_error_envelope(cfg, exc, corr)), exc.http_status

        @bp.post(f"/panels/{panel_id}/intents")
        def intents() -> Response | tuple[Response, int]:
            wants_fragment = request.headers.get("X-Panel-Html-Fragment") == "1"
            ctx = _enter_ctx(build_flask_context(cfg, request))
            csrf_token = _csrf_token_for_session(cfg.csrf_secret, ctx.session_id or "flask-sess")
            if wants_fragment and not _is_csrf_valid(cfg.csrf_secret, ctx.session_id or "flask-sess", request.headers.get("X-CSRF-Token")):
                return Response('<div class="ps-alert ps-alert-error" role="alert">Invalid CSRF token.</div>', status=403, mimetype="text/html")

            decoded = request.get_json(silent=True)
            if not isinstance(decoded, dict):
                return jsonify(_error_envelope(cfg, ProtocolException("INVALID_PAYLOAD", "Malformed JSON body."), "req-invalid")), 400
            req_id = str(decoded.get("request_id") or "req-unknown")
            inst_id = str(decoded.get("instance_id") or "unknown")
            try:
                res = cfg.dispatcher.dispatch(ctx, decoded)
                if not wants_fragment:
                    return jsonify(res)
                resync = cfg.dispatcher.dispatch(
                    ctx,
                    {
                        "protocol_version": PanelDispatcher.PROTOCOL_VERSION,
                        "request_id": f"frag-{secrets.token_hex(4)}",
                        "panel_id": panel_id,
                        "instance_id": res["instance_id"],
                        "schema_definition_version": cfg.panel.schema_definition_version,
                        "base_revision": res["revision"],
                        "operation": "resync",
                        "target_id": "panel/resync",
                        "payload": {},
                    },
                )
                resync["validation_errors"] = res.get("validation_errors") or {}
                resync["effects"] = res.get("effects") or []
                html_out = renderer.render_panel_fragment(
                    resync,
                    {"base_path": base, "csrf_token": csrf_token, "user": ctx.actor_id, "tenant": ctx.tenant.slug if ctx.tenant else "", "locale": ctx.locale},
                )
                return Response(html_out, status=200, mimetype="text/html")
            except ProtocolException as exc:
                if wants_fragment:
                    return Response(
                        f'<div id="ps-html-root" class="ps-shell"><main class="ps-main"><div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>{exc.error_code}:</strong> {exc.message}</div></main></div>',
                        status=exc.http_status,
                        mimetype="text/html",
                    )
                return jsonify(_error_envelope(cfg, exc, req_id, inst_id)), exc.http_status

        @bp.get("/assets/panel-suite-html.min.js")
        def asset_html_js() -> Response:
            if not cfg.ui_html_dist_dir:
                return Response("Not found", status=404)
            return Response((cfg.ui_html_dist_dir / "panel-suite-html.min.js").read_bytes(), status=200, mimetype="application/javascript")

        @bp.get("/assets/panel-suite-html.css")
        def asset_html_css() -> Response:
            if not cfg.ui_html_dist_dir:
                return Response("Not found", status=404)
            return Response((cfg.ui_html_dist_dir / "panel-suite-html.css").read_bytes(), status=200, mimetype="text/css")

        @bp.get("/assets/<path:fname>")
        def asset_react(fname: str) -> Response:
            if not cfg.react_dist_dir or ".." in fname or "/" in fname:
                return Response("Not found", status=404)
            target = cfg.react_dist_dir / "assets" / fname
            if not target.is_file():
                return Response("Not found", status=404)
            mime = "application/javascript" if fname.endswith(".js") else ("text/css" if fname.endswith(".css") else "application/octet-stream")
            return Response(target.read_bytes(), status=200, mimetype=mime)

        @bp.get("/")
        def document() -> Response:
            nonce = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
            headers = _csp_headers(nonce)
            if cfg.mode == "react" and cfg.react_dist_dir:
                html_txt = (cfg.react_dist_dir / "index.html").read_text("utf-8")
                patched = (
                    html_txt.replace("__PS_CSP_NONCE__", nonce)
                    .replace("__PS_BASE_PATH__", base)
                    .replace("./assets/", f"{base}/assets/")
                    .replace('src="/assets/', f'src="{base}/assets/')
                    .replace('href="/assets/', f'href="{base}/assets/')
                    .replace('<script type="module"', f'<script type="module" nonce="{nonce}"')
                )
                return Response(patched, status=200, mimetype="text/html", headers=headers)

            user = str(request.args.get("user") or "u-admin")
            tenant = str(request.args.get("tenant") or "acme-north")
            locale = str(request.args.get("locale") or "en-US")
            route_id = str(request.args.get("route") or "customers.list")
            record_id = request.args.get("record_id") or None
            ctx = _enter_ctx(build_flask_context(cfg, request, {"user": user, "tenant": tenant, "locale": locale}))
            csrf_token = _csrf_token_for_session(cfg.csrf_secret, ctx.session_id or "flask-sess")
            try:
                boot = cfg.dispatcher.bootstrap(ctx, route_id, record_id)
                doc = renderer.render_document(
                    boot,
                    {"base_path": base, "csrf_token": csrf_token, "csp_nonce": nonce, "user": user, "tenant": tenant, "locale": locale},
                )
                return Response(doc, status=200, mimetype="text/html", headers=headers)
            except ProtocolException as exc:
                err_doc = renderer.render_document(
                    {
                        "protocol_version": PanelDispatcher.PROTOCOL_VERSION,
                        "request_id": ctx.correlation_id,
                        "instance_id": "err-inst",
                        "revision": 0,
                        "schema_definition_version": cfg.panel.schema_definition_version,
                        "sync_mode": "noop",
                        "snapshot": {"panel": {"id": panel_id, "brand_name": cfg.panel.brand_name, "locale": locale}, "navigation": [], "resource": None},
                        "error": {"code": exc.error_code, "message": exc.message, "retryable": exc.retryable},
                    },
                    {"base_path": base, "csrf_token": csrf_token, "csp_nonce": nonce, "user": user, "tenant": tenant, "locale": locale},
                )
                return Response(err_doc, status=exc.http_status, mimetype="text/html", headers=headers)

        @bp.post("/html/submit")
        def html_submit() -> Response:
            user = str(request.form.get("_user") or "u-admin")
            tenant = str(request.form.get("_tenant") or "acme-north")
            locale = str(request.form.get("_locale") or "en-US")
            ctx = _enter_ctx(build_flask_context(cfg, request, {"user": user, "tenant": tenant, "locale": locale}))
            if not _is_csrf_valid(cfg.csrf_secret, ctx.session_id or "flask-sess", request.form.get("_csrf")):
                return Response("Invalid CSRF token", status=403)
            inst_id = str(request.form.get("_instance_id") or "")
            rev = int(request.form.get("_revision") or 0)
            target_id = str(request.form.get("_target_id") or "page/actions/save")
            data: dict[str, Any] = {}
            for k, v in request.form.items():
                if k.startswith("data[") and k.endswith("]"):
                    data[k[5:-1]] = v
            res = cfg.dispatcher.dispatch(
                ctx,
                {
                    "protocol_version": PanelDispatcher.PROTOCOL_VERSION,
                    "request_id": f"flk-html-{secrets.token_hex(4)}",
                    "panel_id": panel_id,
                    "instance_id": inst_id,
                    "schema_definition_version": cfg.panel.schema_definition_version,
                    "base_revision": rev,
                    "operation": "action.call",
                    "target_id": target_id,
                    "idempotency_key": f"idem-flk-{secrets.token_hex(6)}",
                    "payload": {"data": data},
                },
            )
            resync = cfg.dispatcher.dispatch(
                ctx,
                {
                    "protocol_version": PanelDispatcher.PROTOCOL_VERSION,
                    "request_id": f"flk-resync-{secrets.token_hex(4)}",
                    "panel_id": panel_id,
                    "instance_id": inst_id,
                    "schema_definition_version": cfg.panel.schema_definition_version,
                    "base_revision": res["revision"],
                    "operation": "resync",
                    "target_id": "panel/resync",
                    "payload": {},
                },
            )
            resync["validation_errors"] = res.get("validation_errors") or {}
            resync["effects"] = res.get("effects") or []
            csrf_token = _csrf_token_for_session(cfg.csrf_secret, ctx.session_id or "flask-sess")
            doc = renderer.render_document(
                resync,
                {"base_path": base, "csrf_token": csrf_token, "user": user, "tenant": tenant, "locale": locale},
            )
            return Response(doc, status=200, mimetype="text/html")

        app.register_blueprint(bp, url_prefix=base or "/")
        if base:
            app.register_blueprint(bp, name="panel_suite_root", url_prefix="/")

        # Optional live WebSocket route via simple-websocket for dev/WS transport
        @app.route(f"{base}/ws", websocket=True)
        def panel_ws() -> str:
            from simple_websocket import Server  # type: ignore

            ws = Server.accept(request.environ)
            qs = parse_qs(request.query_string.decode("utf-8"))
            user = (qs.get("user") or [request.headers.get("X-Panel-User") or ""])[0]
            tenant = (qs.get("tenant") or [request.headers.get("X-Panel-Tenant") or ""])[0]
            ctx = _enter_ctx(build_flask_context(cfg, request, {"user": user, "tenant": tenant}))
            conn_id = f"flk-ws-{secrets.token_hex(4)}"
            ws_dispatcher.authenticate_connection(conn_id, ctx)
            try:
                while True:
                    raw = ws.receive()
                    if raw is None:
                        break
                    msg = json.loads(raw)
                    reply = ws_dispatcher.handle_message(conn_id, ctx, msg)
                    ws.send(json.dumps(reply))
            finally:
                ws_dispatcher.disconnect(conn_id)
            return ""

        return bp
