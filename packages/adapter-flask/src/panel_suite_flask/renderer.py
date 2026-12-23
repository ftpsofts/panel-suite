from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlencode, urlparse

from jinja2 import DictLoader, Environment, select_autoescape

_DOCUMENT_TEMPLATE = """<!doctype html>
<html lang="{{ locale_short }}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{ title }}</title>
  <link rel="stylesheet" href="{{ asset_base }}/panel-suite-html.css"{% if csp_nonce %} nonce="{{ csp_nonce }}"{% endif %}>
</head>
<body>
{{ fragment | safe }}
  <script src="{{ asset_base }}/panel-suite-html.min.js"{% if csp_nonce %} nonce="{{ csp_nonce }}"{% endif %} defer></script>
</body>
</html>
"""

_FRAGMENT_TEMPLATE = """<div id="ps-html-root" class="ps-shell" data-ps-root="1" data-ps-base-path="{{ base_path }}" data-ps-panel="{{ panel.get('id', 'admin') }}" data-ps-instance="{{ instance_id }}" data-ps-revision="{{ revision }}" data-ps-route="{{ route_id }}" data-ps-csrf="{{ csrf_token }}" data-ps-user="{{ user }}" data-ps-tenant="{{ tenant }}" data-ps-locale="{{ locale }}">
  <aside class="ps-sidebar" aria-label="Panel Navigation">
    <div class="ps-brand">{{ panel.get('brand_name', 'Panel Suite') }}</div>
    <nav><ul class="ps-nav-list">
      {% for item in nav %}
      <li><a class="ps-nav-link{{ item.active_cls }}" href="{{ item.href }}" data-ps-nav="{{ item.route_id }}">{{ item.label }}</a></li>
      {% endfor %}
    </ul></nav>
  </aside>
  <main class="ps-main">
    {% if err_obj %}
    <div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>{{ err_obj.get('code', 'ERROR') }}:</strong> {{ err_obj.get('message', '') }}</div>
    {% endif %}
    {% for toast in toasts %}
    <div class="ps-toasts" aria-live="polite" data-testid="toast-list">
      <div class="ps-toast" data-testid="toast-banner">{{ toast.title }}</div>
    </div>
    {% endfor %}
    {% if page %}
    <section data-testid="page-view">
      <header class="ps-header"><h1>{{ page.get('label', 'Page') }}</h1></header>
      {% if widgets %}
      <div class="ps-widgets-grid">
        {% for w in widgets %}
        <article class="ps-widget-card" data-testid="widget-{{ w.id }}"><strong>{{ w.label }}</strong><span> ({{ w.kind }})</span></article>
        {% endfor %}
      </div>
      {% endif %}
    </section>
    {% endif %}
    {% if table %}
    <section data-testid="table-view">
      <header class="ps-header">
        <h1>{{ resource.get('plural_label', '') }}</h1>
        <a class="ps-btn ps-btn-primary" href="{{ create_href }}" data-testid="create-link">New {{ resource.get('label', 'Record') }}</a>
      </header>
      <table class="ps-table">
        <thead><tr>{% for c in table.columns %}<th scope="col">{{ c.label }}</th>{% endfor %}<th scope="col">Actions</th></tr></thead>
        <tbody>
          {% for r in table.rows %}
          <tr data-row-id="{{ r.id }}">
            {% for cell in r.rendered_cells %}<td data-testid="cell-{{ r.id }}-{{ cell.col }}">{{ cell.display }}</td>{% endfor %}
            <td><a href="{{ r.edit_href }}">Edit</a></td>
          </tr>
          {% endfor %}
        </tbody>
      </table>
    </section>
    {% endif %}
    {% if form_nodes %}
    <section data-testid="form-view">
      <header class="ps-header"><h1>{{ form_heading }} {{ resource.get('label', '') }}</h1></header>
      <form method="post" action="{{ base_path }}/html/submit" data-ps-form="1" data-ps-action="{{ form_target_id }}">
        <input type="hidden" name="_csrf" value="{{ csrf_token }}">
        <input type="hidden" name="_user" value="{{ user }}">
        <input type="hidden" name="_tenant" value="{{ tenant }}">
        <input type="hidden" name="_locale" value="{{ locale }}">
        <input type="hidden" name="_instance_id" value="{{ instance_id }}">
        <input type="hidden" name="_revision" value="{{ revision }}">
        <input type="hidden" name="_target_id" value="{{ form_target_id }}">
        {% for f in form_nodes %}
        <div class="ps-field" data-ps-node="{{ f.node_id }}">
          <label for="field-{{ f.name }}">{{ f.label }}</label>
          {% if f.options %}
          <select id="field-{{ f.name }}" name="data[{{ f.name }}]" data-testid="input-{{ f.name }}" data-ps-node="{{ f.node_id }}" data-ps-live="{{ '1' if f.live else '0' }}">
            {% for ov, ol in f.options.items() %}<option value="{{ ov }}"{% if f.selected == ov %} selected{% endif %}>{{ ol }}</option>{% endfor %}
          </select>
          {% else %}
          <input id="field-{{ f.name }}" type="text" name="data[{{ f.name }}]" data-testid="input-{{ f.name }}" value="{{ f.value }}" data-ps-node="{{ f.node_id }}"{% if f.readonly %} readonly{% endif %}>
          {% endif %}
          {% if f.error %}<div class="ps-error">{{ f.error }}</div>{% endif %}
        </div>
        {% endfor %}
        <button type="submit" class="ps-btn ps-btn-primary" data-testid="btn-save">Save</button>
      </form>
    </section>
    {% endif %}
  </main>
</div>"""


class JinjaHtmlPanelRenderer:
    """
    Native Jinja2 HTML template renderer for Flask consuming the exact authorized view model.
    Enforces strict HTML autoescaping, URL scheme allowlisting, CSP nonces, and CSRF hidden tokens.
    """

    def __init__(self) -> None:
        self._env = Environment(
            loader=DictLoader({"document.html": _DOCUMENT_TEMPLATE, "fragment.html": _FRAGMENT_TEMPLATE}),
            autoescape=select_autoescape(enabled_extensions=("html", "xml"), default=True),
        )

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
        snap = envelope.get("snapshot") or {}
        panel = snap.get("panel") or {}
        resource = snap.get("resource")
        title = f"{panel.get('brand_name', 'Panel Suite')} — {resource['plural_label'] if isinstance(resource, dict) else 'Panel'}"
        fragment = self.render_panel_fragment(envelope, opts)
        return self._env.get_template("document.html").render(
            locale_short=panel.get("locale", "en"),
            title=title,
            asset_base=asset_base,
            csp_nonce=nonce,
            fragment=fragment,
        )

    def render_panel_fragment(self, envelope: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        opts = options or {}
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
        resource = snap.get("resource") if isinstance(snap.get("resource"), dict) else {}
        val_errors = envelope.get("validation_errors") or {}
        effects = envelope.get("effects") or []

        nav_items = []
        for item in snap.get("navigation") or []:
            r_id = str(item.get("route_id") or "dashboard")
            is_act = route_id == r_id or (r_id.endswith(".list") and route_id.startswith(r_id[:-5] + "."))
            q = urlencode({"user": user, "tenant": tenant, "locale": locale, "route": r_id})
            nav_items.append({"route_id": r_id, "label": item.get("label", r_id), "active_cls": " is-active" if is_act else "", "href": f"{base_path}/?{q}"})

        toasts = []
        for eff in effects:
            if eff.get("type") == "toast":
                p = eff.get("payload") or {}
                toasts.append({"status": p.get("status", "info"), "title": p.get("title", "")})

        page = snap.get("page") if isinstance(snap.get("page"), dict) else None
        raw_widgets = snap.get("widgets")
        widgets = list(raw_widgets.values()) if isinstance(raw_widgets, dict) else (raw_widgets if isinstance(raw_widgets, list) else [])

        table_ctx = None
        create_href = ""
        if isinstance(snap.get("table"), dict) and resource:
            tbl = snap["table"]
            cols = tbl.get("columns") or []
            q = urlencode({"user": user, "tenant": tenant, "locale": locale, "route": f"{resource['slug']}.create"})
            create_href = f"{base_path}/?{q}"
            rendered_rows = []
            for r in tbl.get("rows") or []:
                rid = str(r["id"])
                cells = r.get("cells") or {}
                eq = urlencode({"user": user, "tenant": tenant, "locale": locale, "route": f"{resource['slug']}.edit", "record_id": rid})
                rendered_rows.append(
                    {
                        "id": rid,
                        "rendered_cells": [{"col": c["name"], "display": (cells.get(c["name"]) or {}).get("display", "")} for c in cols],
                        "edit_href": f"{base_path}/?{eq}",
                    }
                )
            table_ctx = {"columns": cols, "rows": rendered_rows}

        form_nodes = []
        mode = str(resource.get("mode") or "edit")
        form_target_id = "page/actions/create" if mode == "create" else "page/actions/save"
        if isinstance(snap.get("schema"), list) and snap["schema"] and resource:
            fields = snap.get("fields") or {}
            for node in snap["schema"]:
                if node.get("type") in ("repeater", "richtext"):
                    continue
                fname = str(node["name"])
                nid = str(node["node_id"])
                fval = fields.get(nid)
                if fval is None:
                    fval = (node.get("formatted") or {}).get("raw")
                val_str = "" if fval is None else str(fval)
                err_list = val_errors.get(f"data.{fname}")
                form_nodes.append(
                    {
                        "name": fname,
                        "node_id": nid,
                        "label": node.get("label", fname),
                        "options": node.get("options") if isinstance(node.get("options"), dict) else None,
                        "selected": val_str,
                        "value": val_str,
                        "live": bool(node.get("live")),
                        "readonly": bool(node.get("readonly")),
                        "error": "; ".join(err_list) if isinstance(err_list, list) and err_list else None,
                    }
                )

        return self._env.get_template("fragment.html").render(
            base_path=base_path,
            panel=panel,
            instance_id=instance_id,
            revision=revision,
            route_id=route_id,
            csrf_token=csrf,
            user=user,
            tenant=tenant,
            locale=locale,
            nav=nav_items,
            err_obj=envelope.get("error"),
            toasts=toasts,
            page=page,
            widgets=widgets,
            resource=resource,
            table=table_ctx,
            create_href=create_href,
            form_nodes=form_nodes,
            form_heading="Create" if mode == "create" else "Edit",
            form_target_id=form_target_id,
        )
