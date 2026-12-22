from __future__ import annotations

import base64
from dataclasses import dataclass
import json
from pathlib import Path
import secrets
import sys
from typing import Any, Callable

from asgiref.sync import sync_to_async
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt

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

from .models import Membership, Tenant, User
from .persistence import DjangoPersistenceAdapter, DjangoStateStore
from .renderer import HtmlPanelRendererPython


@dataclass
class DjangoPanelSuiteConfig:
    panel: PanelDefinition
    dispatcher: PanelDispatcher
    persistence: DjangoPersistenceAdapter
    state_store: DjangoStateStore
    base_path: str = "/admin-proxy"
    mode: str = "html"  # "html" | "react"
    runtime_id: str = "python-django"
    csrf_secret: str = "m4-django-csrf-token"
    clock: ClockPort | None = None
    ui_html_dist_dir: Path | None = None
    react_dist_dir: Path | None = None


def _build_ctx_sync(req: HttpRequest, cfg: DjangoPanelSuiteConfig, overrides: dict[str, str] | None = None) -> RequestContext:
    ov = overrides or {}
    user_id = ov.get("user") or str(req.headers.get("X-Panel-User") or req.GET.get("user") or "")
    tenant_slug = ov.get("tenant") or str(req.headers.get("X-Panel-Tenant") or req.GET.get("tenant") or "")
    locale = ov.get("locale") or str(req.headers.get("X-Panel-Locale") or req.GET.get("locale") or "en-US")
    timezone = str(req.headers.get("X-Panel-Timezone") or req.GET.get("timezone") or "America/New_York")
    origin = str(req.headers.get("Origin") or "http://localhost")
    session_id = str(req.headers.get("X-Panel-Session") or "django-sess")
    corr_id = str(req.headers.get("X-Correlation-Id") or f"dj-{secrets.token_hex(4)}")

    tenant_ctx: TenantContext | None = None
    if tenant_slug:
        t = Tenant.objects.filter(slug=tenant_slug).first() or Tenant.objects.filter(id=tenant_slug).first()
        if t:
            tenant_ctx = TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency)

    principal_ctx: Principal | None = None
    if user_id:
        u = User.objects.filter(id=user_id).first()
        if u:
            roles = (
                tuple(Membership.objects.filter(user_id=u.id, tenant_id=tenant_ctx.id).values_list("role", flat=True))
                if tenant_ctx
                else ()
            )
            principal_ctx = Principal(id=u.id, guard="panel", model_type="users", roles=roles)

    return RequestContext(
        correlation_id=corr_id,
        panel_id=cfg.panel.id,
        principal=principal_ctx,
        session_id=session_id,
        tenant=tenant_ctx,
        locale=locale,
        timezone=timezone,
        currency=tenant_ctx.currency if tenant_ctx else "USD",
        trusted_origin=origin,
        clock=cfg.clock or SystemClock(),
    )


def _error_envelope(cfg: DjangoPanelSuiteConfig, err: ProtocolException, request_id: str, instance_id: str = "unknown") -> dict[str, Any]:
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
        "error": {
            "code": err.error_code,
            "message": str(err),
            "retryable": err.retryable,
        },
    }


def build_django_router(cfg: DjangoPanelSuiteConfig) -> Callable[[HttpRequest], Any]:
    """
    Creates an ASGI-compatible async Django request handler proving sync DB ORM operations
    via sync_to_async alongside ContextVar per-coroutine request isolation (ADR-0002).
    """
    base = cfg.base_path.rstrip("/")
    renderer = HtmlPanelRendererPython()
    readiness = ReadinessChecker(cfg.persistence, cfg.state_store)

    @csrf_exempt
    async def handle_request(request: HttpRequest) -> HttpResponse:
        raw_path = request.path
        rel = raw_path[len(base):] if (base and raw_path.startswith(base)) else raw_path
        if rel == "":
            rel = "/"
        method = request.method.upper()

        if method == "GET" and rel == "/health/live":
            return JsonResponse({"status": "ok", "runtime": cfg.runtime_id, "base_path": base})

        if method == "GET" and rel == "/health/ready":
            res = await sync_to_async(readiness.check, thread_sensitive=True)()
            return JsonResponse(res, status=res["http_status"])

        if method == "GET" and rel == f"/panels/{cfg.panel.id}/capabilities":
            return JsonResponse(cfg.dispatcher.capabilities_manifest(cfg.runtime_id, f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"))

        if method == "GET" and rel == f"/panels/{cfg.panel.id}/bootstrap":
            req_id = str(request.headers.get("X-Correlation-Id") or "req-boot")
            try:
                ctx = await sync_to_async(_build_ctx_sync, thread_sensitive=True)(request, cfg)
                route_id = str(request.GET.get("route") or "customers.list")
                record_id = request.GET.get("record_id") or None
                req_caps = request.GET.get("required_capabilities", "").split(",") if request.GET.get("required_capabilities") else None
                with bind_request_context(ctx):
                    assert current_request_context() is ctx
                    out = await sync_to_async(cfg.dispatcher.bootstrap, thread_sensitive=True)(ctx, route_id, record_id, req_caps)
                return JsonResponse(out)
            except ProtocolException as exc:
                return JsonResponse(_error_envelope(cfg, exc, req_id), status=exc.http_status)
            except Exception as exc:
                return JsonResponse(_error_envelope(cfg, ProtocolException("INTERNAL_ERROR", str(exc)), req_id), status=500)

        if method == "POST" and rel == f"/panels/{cfg.panel.id}/intents":
            wants_fragment = request.headers.get("X-Panel-Html-Fragment") == "1"
            if wants_fragment and request.headers.get("X-CSRF-Token") != cfg.csrf_secret:
                return HttpResponse('<div class="ps-alert ps-alert-error" role="alert">Invalid CSRF token.</div>', status=403, content_type="text/html; charset=utf-8")
            try:
                body = json.loads(request.body.decode("utf-8") or "null")
            except Exception:
                body = None
            if not isinstance(body, dict):
                return JsonResponse(_error_envelope(cfg, ProtocolException("INVALID_PAYLOAD", "Malformed JSON request body."), "req-invalid"), status=400)
            req_id = str(body.get("request_id") or "req-unknown")
            inst_id = str(body.get("instance_id") or "unknown")
            try:
                ctx = await sync_to_async(_build_ctx_sync, thread_sensitive=True)(request, cfg)
                with bind_request_context(ctx):
                    assert current_request_context() is ctx
                    res = await sync_to_async(cfg.dispatcher.dispatch, thread_sensitive=True)(ctx, body)
                    if not wants_fragment:
                        return JsonResponse(res)
                    resync = await sync_to_async(cfg.dispatcher.dispatch, thread_sensitive=True)(
                        ctx,
                        {
                            "protocol_version": "1.0.0",
                            "request_id": f"frag-{secrets.token_hex(4)}",
                            "panel_id": cfg.panel.id,
                            "instance_id": res["instance_id"],
                            "schema_definition_version": res.get("schema_definition_version", "1.0.0"),
                            "base_revision": res["revision"],
                            "operation": "resync",
                            "target_id": "panel/resync",
                            "payload": {},
                        },
                    )
                    resync["validation_errors"] = res.get("validation_errors") or {}
                    resync["effects"] = res.get("effects") or []
                    html_frag = renderer.render_panel_fragment(resync, {
                        "base_path": base,
                        "csrf_token": cfg.csrf_secret,
                        "user": ctx.principal.id if ctx.principal else "",
                        "tenant": ctx.tenant.slug if ctx.tenant else "",
                        "locale": ctx.locale,
                    })
                    return HttpResponse(html_frag, content_type="text/html; charset=utf-8")
            except ProtocolException as exc:
                if wants_fragment:
                    err_html = f'<div id="ps-html-root" class="ps-shell"><main class="ps-main"><div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>{HtmlPanelRendererPython.escape_html(exc.error_code)}:</strong> {HtmlPanelRendererPython.escape_html(str(exc))}</div></main></div>'
                    return HttpResponse(err_html, status=exc.http_status, content_type="text/html; charset=utf-8")
                return JsonResponse(_error_envelope(cfg, exc, req_id, inst_id), status=exc.http_status)

        if method == "GET" and rel == "/assets/panel-suite-html.min.js" and cfg.ui_html_dist_dir:
            return HttpResponse((cfg.ui_html_dist_dir / "panel-suite-html.min.js").read_bytes(), content_type="application/javascript; charset=utf-8")
        if method == "GET" and rel == "/assets/panel-suite-html.css" and cfg.ui_html_dist_dir:
            return HttpResponse((cfg.ui_html_dist_dir / "panel-suite-html.css").read_bytes(), content_type="text/css; charset=utf-8")

        if method == "GET" and rel.startswith("/assets/") and cfg.react_dist_dir:
            fname = rel[len("/assets/"):]
            if ".." in fname or "/" in fname:
                return HttpResponse("Not found", status=404)
            target = cfg.react_dist_dir / "assets" / fname
            if not target.is_file():
                return HttpResponse("Not found", status=404)
            mime = "application/javascript; charset=utf-8" if fname.endswith(".js") else "text/css; charset=utf-8" if fname.endswith(".css") else "application/octet-stream"
            return HttpResponse(target.read_bytes(), content_type=mime)

        if method == "GET" and rel == "/" and cfg.mode == "react" and cfg.react_dist_dir:
            nonce = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
            html_str = (cfg.react_dist_dir / "index.html").read_text("utf-8")
            patched = (
                html_str.replace("__PS_CSP_NONCE__", nonce)
                .replace("__PS_BASE_PATH__", base)
                .replace("./assets/", f"{base}/assets/")
                .replace('src="/assets/', f'src="{base}/assets/')
                .replace('href="/assets/', f'href="{base}/assets/')
                .replace('<script type="module"', f'<script type="module" nonce="{nonce}"')
            )
            resp = HttpResponse(patched, content_type="text/html; charset=utf-8")
            resp["Content-Security-Policy"] = f"default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'nonce-{nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
            resp["X-Content-Type-Options"] = "nosniff"
            return resp

        if method == "GET" and rel == "/" and cfg.mode == "html":
            user = str(request.GET.get("user") or "u-admin")
            tenant = str(request.GET.get("tenant") or "acme-north")
            locale = str(request.GET.get("locale") or "en-US")
            route_id = str(request.GET.get("route") or "customers.list")
            record_id = request.GET.get("record_id") or None
            nonce = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
            ctx = await sync_to_async(_build_ctx_sync, thread_sensitive=True)(request, cfg, {"user": user, "tenant": tenant, "locale": locale})
            try:
                with bind_request_context(ctx):
                    boot = await sync_to_async(cfg.dispatcher.bootstrap, thread_sensitive=True)(ctx, route_id, record_id)
                doc = renderer.render_document(boot, {"base_path": base, "csrf_token": cfg.csrf_secret, "csp_nonce": nonce, "user": user, "tenant": tenant, "locale": locale})
                resp = HttpResponse(doc, content_type="text/html; charset=utf-8")
            except ProtocolException as exc:
                doc = renderer.render_document(
                    {
                        "protocol_version": "1.0.0",
                        "request_id": ctx.correlation_id,
                        "instance_id": "err-inst",
                        "revision": 0,
                        "schema_definition_version": "1.0.0",
                        "sync_mode": "noop",
                        "snapshot": {"panel": {"id": cfg.panel.id, "brand_name": cfg.panel.brand_name, "actor": {"id": user}, "tenant": {"slug": tenant}, "locale": locale}, "navigation": [], "resource": None},
                        "validation_errors": {},
                        "server_mutations": [],
                        "effects": [],
                        "error": {"code": exc.error_code, "message": str(exc), "retryable": exc.retryable},
                    },
                    {"base_path": base, "csrf_token": cfg.csrf_secret, "csp_nonce": nonce, "user": user, "tenant": tenant, "locale": locale},
                )
                resp = HttpResponse(doc, status=exc.http_status, content_type="text/html; charset=utf-8")
            resp["Content-Security-Policy"] = f"default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'nonce-{nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
            resp["X-Content-Type-Options"] = "nosniff"
            return resp

        if method == "POST" and rel == "/html/submit":
            if str(request.POST.get("_csrf") or "") != cfg.csrf_secret:
                return HttpResponse("Invalid CSRF token", status=403)
            user = str(request.POST.get("_user") or "u-admin")
            tenant = str(request.POST.get("_tenant") or "acme-north")
            locale = str(request.POST.get("_locale") or "en-US")
            inst_id = str(request.POST.get("_instance_id") or "")
            rev = int(request.POST.get("_revision") or 0)
            target_id = str(request.POST.get("_target_id") or "page/actions/save")
            data: dict[str, Any] = {}
            for k, v in request.POST.items():
                if k.startswith("data[") and k.endswith("]"):
                    data[k[5:-1]] = v
            ctx = await sync_to_async(_build_ctx_sync, thread_sensitive=True)(request, cfg, {"user": user, "tenant": tenant, "locale": locale})
            with bind_request_context(ctx):
                res = await sync_to_async(cfg.dispatcher.dispatch, thread_sensitive=True)(ctx, {
                    "protocol_version": "1.0.0",
                    "request_id": f"html-post-{secrets.token_hex(4)}",
                    "panel_id": cfg.panel.id,
                    "instance_id": inst_id,
                    "schema_definition_version": cfg.panel.schema_definition_version,
                    "base_revision": rev,
                    "operation": "action.call",
                    "target_id": target_id,
                    "idempotency_key": f"idem-html-{secrets.token_hex(6)}",
                    "payload": {"data": data},
                })
                resync = await sync_to_async(cfg.dispatcher.dispatch, thread_sensitive=True)(ctx, {
                    "protocol_version": "1.0.0",
                    "request_id": f"html-resync-{secrets.token_hex(4)}",
                    "panel_id": cfg.panel.id,
                    "instance_id": inst_id,
                    "schema_definition_version": cfg.panel.schema_definition_version,
                    "base_revision": res["revision"],
                    "operation": "resync",
                    "target_id": "panel/resync",
                    "payload": {},
                })
                resync["validation_errors"] = res.get("validation_errors") or {}
                resync["effects"] = res.get("effects") or []
            return HttpResponse(renderer.render_document(resync, {"base_path": base, "csrf_token": cfg.csrf_secret, "user": user, "tenant": tenant, "locale": locale}), content_type="text/html; charset=utf-8")

        return HttpResponse("Not found", status=404)

    return handle_request


def wrap_asgi_with_websocket(http_asgi_app: Any, cfg: DjangoPanelSuiteConfig) -> Any:
    """Wraps Django's ASGI app to handle WebSocket protocol frames directly alongside async HTTP."""
    base = cfg.base_path.rstrip("/")
    ws_dispatcher = WsDispatcher(cfg.panel, cfg.dispatcher)

    async def asgi_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "websocket":
            await http_asgi_app(scope, receive, send)
            return

        path = scope.get("path", "/")
        rel = path[len(base):] if (base and path.startswith(base)) else path
        if rel != "/ws":
            await send({"type": "websocket.close", "code": 1008})
            return

        from urllib.parse import parse_qs

        qs = parse_qs((scope.get("query_string") or b"").decode("utf-8"))
        headers = {k.decode("latin1").lower(): v.decode("latin1") for k, v in (scope.get("headers") or [])}
        user_id = (qs.get("user") or [headers.get("x-panel-user", "")])[0]
        tenant_slug = (qs.get("tenant") or [headers.get("x-panel-tenant", "")])[0]
        locale = (qs.get("locale") or [headers.get("x-panel-locale", "en-US")])[0]
        origin = headers.get("origin", "http://localhost")
        conn_id = f"ws-{secrets.token_hex(6)}"

        def _resolve() -> RequestContext:
            t = Tenant.objects.filter(slug=tenant_slug).first() if tenant_slug else None
            t_ctx = TenantContext(id=t.id, slug=t.slug, name=t.name, currency=t.default_currency) if t else None
            u = User.objects.filter(id=user_id).first() if user_id else None
            p_ctx = None
            if u:
                roles = tuple(Membership.objects.filter(user_id=u.id, tenant_id=t_ctx.id).values_list("role", flat=True)) if t_ctx else ()
                p_ctx = Principal(id=u.id, guard="panel", model_type="users", roles=roles)
            return RequestContext(
                correlation_id=f"ws-{secrets.token_hex(4)}",
                panel_id=cfg.panel.id,
                principal=p_ctx,
                session_id="django-ws-sess",
                tenant=t_ctx,
                locale=locale,
                timezone="America/New_York",
                currency=t_ctx.currency if t_ctx else "USD",
                trusted_origin=origin,
                clock=cfg.clock or SystemClock(),
            )

        ctx = await sync_to_async(_resolve, thread_sensitive=True)()
        await send({"type": "websocket.accept"})
        try:
            await sync_to_async(ws_dispatcher.authenticate_connection, thread_sensitive=True)(conn_id, ctx)
        except ProtocolException as exc:
            await send({"type": "websocket.send", "text": json.dumps({"error": {"code": exc.error_code, "message": str(exc)}})})
            await send({"type": "websocket.close", "code": 1008})
            return

        try:
            with bind_request_context(ctx):
                while True:
                    event = await receive()
                    if event["type"] == "websocket.disconnect":
                        break
                    if event["type"] == "websocket.receive":
                        text = event.get("text") or (event.get("bytes") or b"").decode("utf-8")
                        try:
                            msg = json.loads(text)
                            out = await sync_to_async(ws_dispatcher.handle_message, thread_sensitive=True)(conn_id, ctx, msg)
                            await send({"type": "websocket.send", "text": json.dumps(out)})
                        except ProtocolException as exc:
                            await send({"type": "websocket.send", "text": json.dumps({"error": {"code": exc.error_code, "message": str(exc), "retryable": exc.retryable}})})
        finally:
            ws_dispatcher.disconnect(conn_id)

    return asgi_app
