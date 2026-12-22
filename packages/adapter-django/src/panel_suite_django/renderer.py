from __future__ import annotations

import html
import json
import re
from typing import Any
from urllib.parse import urlencode, urlparse


class HtmlPanelRendererPython:
    @staticmethod
    def escape_html(value: Any) -> str:
        return html.escape("" if value is None else str(value), quote=True)

    @staticmethod
    def sanitize_url(url: str | None) -> str | None:
        if not url or re.search(r"[\x00-\x20\x7f]", url):
            return None
        if url.startswith("/") and not url.startswith("//"):
            return url
        parsed = urlparse(url)
        return url if parsed.scheme in ("http", "https") else None

    def render_document(self, envelope: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        opts = options or {}
        base_path = str(opts.get("base_path") or "").rstrip("/")
        asset_base = str(opts.get("asset_base_url") or f"{base_path}/assets").rstrip("/")
        nonce = str(opts.get("csp_nonce") or "")
        nonce_attr = f' nonce="{self.escape_html(nonce)}"' if nonce else ""
        snap = envelope.get("snapshot") or {}
        panel = snap.get("panel") or {}
        resource = snap.get("resource")
        title = f"{panel.get('brand_name', 'Panel Suite')} — {resource['plural_label'] if isinstance(resource, dict) else 'Panel'}"
        fragment = self.render_panel_fragment(envelope, opts)
        e = self.escape_html
        return (
            f"<!doctype html>\n<html lang=\"{e(panel.get('locale', 'en'))}\">\n"
            f"<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n"
            f"  <title>{e(title)}</title>\n"
            f"  <link rel=\"stylesheet\" href=\"{e(asset_base + '/panel-suite-html.css')}\"{nonce_attr}>\n"
            f"</head>\n<body>\n{fragment}\n"
            f"  <script src=\"{e(asset_base + '/panel-suite-html.min.js')}\"{nonce_attr} defer></script>\n"
            f"</body>\n</html>\n"
        )

    def render_panel_fragment(self, envelope: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        opts = options or {}
        e = self.escape_html
        base_path = str(opts.get("base_path") or "").rstrip("/")
        csrf = str(opts.get("csrf_token") or "")
        user = str(opts.get("user") or "")
        tenant = str(opts.get("tenant") or "")
        locale = str(opts.get("locale") or "en-US")

        instance_id = str(envelope.get("instance_id") or "")
        revision = int(envelope.get("revision") or 1)
        snap = envelope.get("snapshot") or {}
        panel = snap.get("panel") or {}
        route_id = str(snap.get("route_id") or "customers.list")
        resource = snap.get("resource")
        nav = snap.get("navigation") or []
        val_errors = envelope.get("validation_errors") or {}
        effects = envelope.get("effects") or []
        err_obj = envelope.get("error")

        parts: list[str] = [
            f"<div id=\"ps-html-root\" class=\"ps-shell\" data-ps-root=\"1\" data-ps-base-path=\"{e(base_path)}\" "
            f"data-ps-panel=\"{e(panel.get('id', 'admin'))}\" data-ps-instance=\"{e(instance_id)}\" "
            f"data-ps-revision=\"{revision}\" data-ps-route=\"{e(route_id)}\" data-ps-csrf=\"{e(csrf)}\" "
            f"data-ps-user=\"{e(user)}\" data-ps-tenant=\"{e(tenant)}\" data-ps-locale=\"{e(locale)}\">"
        ]

        parts.append("<aside class=\"ps-sidebar\" aria-label=\"Panel Navigation\"><div class=\"ps-brand\">" + e(panel.get("brand_name", "Panel Suite")) + "</div><nav><ul class=\"ps-nav-list\">")
        for item in nav:
            r_id = str(item.get("route_id") or "dashboard")
            active = " is-active" if (route_id == r_id or (r_id.endswith(".list") and route_id.startswith(r_id[:-5] + "."))) else ""
            q = urlencode({"user": user, "tenant": tenant, "locale": locale, "route": r_id})
            parts.append(f"<li><a class=\"ps-nav-link{active}\" href=\"{e(base_path + '/?' + q)}\" data-ps-nav=\"{e(r_id)}\">{e(item.get('label', r_id))}</a></li>")
        parts.append("</ul></nav></aside>")

        parts.append("<main class=\"ps-main\">")
        if err_obj:
            parts.append(f"<div class=\"ps-alert ps-alert-error\" role=\"alert\" data-testid=\"error-banner\"><strong>{e(err_obj.get('code', 'ERROR'))}:</strong> {e(err_obj.get('message', ''))}</div>")
        for eff in effects:
            if eff.get("type") == "toast":
                p = eff.get("payload") or {}
                parts.append(f"<div class=\"ps-alert ps-alert-{e(p.get('status', 'info'))}\" role=\"status\" data-testid=\"toast-banner\">{e(p.get('title', ''))}</div>")

        if isinstance(snap.get("page"), dict):
            page = snap["page"]
            parts.append(f"<section data-testid=\"page-view\"><header class=\"ps-header\"><h1>{e(page.get('label', 'Page'))}</h1></header>")
            raw_widgets = snap.get("widgets")
            w_list = list(raw_widgets.values()) if isinstance(raw_widgets, dict) else (raw_widgets if isinstance(raw_widgets, list) else [])
            if w_list:
                parts.append("<div class=\"ps-widgets-grid\">")
                for w in w_list:
                    parts.append(f"<article class=\"ps-widget-card\" data-testid=\"widget-{e(w['id'])}\"><strong>{e(w['label'])}</strong><span> ({e(w['kind'])})</span></article>")
                parts.append("</div>")
            parts.append("</section>")

        if isinstance(snap.get("table"), dict) and isinstance(resource, dict):
            tbl = snap["table"]
            cols = tbl.get("columns") or []
            rows = tbl.get("rows") or []
            q = urlencode({"user": user, "tenant": tenant, "locale": locale, "route": f"{resource['slug']}.create"})
            parts.append(f"<section data-testid=\"table-view\"><header class=\"ps-header\"><h1>{e(resource.get('plural_label', ''))}</h1><a class=\"ps-btn ps-btn-primary\" href=\"{e(base_path + '/?' + q)}\" data-testid=\"create-link\">New {e(resource.get('label', 'Record'))}</a></header>")
            parts.append("<table class=\"ps-table\"><thead><tr>")
            for c in cols:
                parts.append(f"<th scope=\"col\">{e(c['label'])}</th>")
            parts.append("<th scope=\"col\">Actions</th></tr></thead><tbody>")
            for r in rows:
                rid = str(r["id"])
                parts.append(f"<tr data-row-id=\"{e(rid)}\">")
                for c in cols:
                    cell = (r.get("cells") or {}).get(c["name"]) or {}
                    parts.append(f"<td data-testid=\"cell-{e(rid)}-{e(c['name'])}\">{e(cell.get('display', ''))}</td>")
                eq = urlencode({"user": user, "tenant": tenant, "locale": locale, "route": f"{resource['slug']}.edit", "record_id": rid})
                parts.append(f"<td><a href=\"{e(base_path + '/?' + eq)}\">Edit</a></td></tr>")
            parts.append("</tbody></table></section>")

        if isinstance(snap.get("schema"), list) and snap["schema"] and isinstance(resource, dict):
            mode = str(resource.get("mode") or "edit")
            target_id = "page/actions/create" if mode == "create" else "page/actions/save"
            fields = snap.get("fields") or {}
            parts.append(f"<section data-testid=\"form-view\"><header class=\"ps-header\"><h1>{e('Create' if mode == 'create' else 'Edit')} {e(resource.get('label', ''))}</h1></header>")
            parts.append(f"<form method=\"post\" action=\"{e(base_path + '/html/submit')}\" data-ps-form=\"1\" data-ps-action-target=\"{e(target_id)}\">")
            parts.append(f"<input type=\"hidden\" name=\"_csrf\" value=\"{e(csrf)}\"><input type=\"hidden\" name=\"_user\" value=\"{e(user)}\"><input type=\"hidden\" name=\"_tenant\" value=\"{e(tenant)}\"><input type=\"hidden\" name=\"_locale\" value=\"{e(locale)}\"><input type=\"hidden\" name=\"_instance_id\" value=\"{e(instance_id)}\"><input type=\"hidden\" name=\"_revision\" value=\"{revision}\"><input type=\"hidden\" name=\"_target_id\" value=\"{e(target_id)}\">")
            for node in snap["schema"]:
                if node.get("type") in ("repeater", "richtext"):
                    continue
                fname = str(node["name"])
                nid = str(node["node_id"])
                fval = fields.get(nid)
                if fval is None:
                    fval = ((node.get("formatted") or {}).get("raw"))
                dis = " readonly" if node.get("readonly") else ""
                parts.append(f"<div class=\"ps-field\" data-ps-node=\"{e(nid)}\"><label for=\"ps-{e(fname)}\">{e(node.get('label', fname))}</label>")
                if isinstance(node.get("options"), dict):
                    parts.append(f"<select id=\"ps-{e(fname)}\" name=\"data[{e(fname)}]\" data-ps-field=\"{e(nid)}\" data-ps-live=\"{'1' if node.get('live') else '0'}\">")
                    for ov, ol in node["options"].items():
                        sel = " selected" if str(fval) == str(ov) else ""
                        parts.append(f"<option value=\"{e(ov)}\"{sel}>{e(ol)}</option>")
                    parts.append("</select>")
                else:
                    parts.append(f"<input id=\"ps-{e(fname)}\" type=\"text\" name=\"data[{e(fname)}]\" value=\"{e(fval)}\" data-ps-field=\"{e(nid)}\"{dis}>")
                if f"data.{fname}" in val_errors:
                    parts.append(f"<div class=\"ps-error\">{e('; '.join(val_errors[f'data.{fname}']))}</div>")
                parts.append("</div>")
            parts.append("<button type=\"submit\" class=\"ps-btn ps-btn-primary\" data-testid=\"submit-btn\">Save</button></form></section>")

        parts.append("</main></div>")
        return "\n".join(parts)
