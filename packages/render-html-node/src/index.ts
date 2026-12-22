export interface HtmlRenderOptions {
  basePath?: string;
  assetBaseUrl?: string;
  csrfToken?: string;
  cspNonce?: string;
  user?: string;
  tenant?: string;
  locale?: string;
  bannerHtml?: string;
}

export class HtmlPanelRendererNode {
  public static escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  public static sanitizeUrl(url: string | null | undefined): string | null {
    if (!url || /[\x00-\x20\x7F]/.test(url)) return null;
    if (url.startsWith('/') && !url.startsWith('//')) return url;
    try {
      const u = new URL(url);
      return u.protocol === 'http:' || u.protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  }

  public static sanitizeBannerHtml(html: string): string {
    // Allowlist strict safe inline formatting tags; strip scripts, event handlers, and unsafe tags
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/<(?!\/?(?:strong|b|em|i|code|p|br)\b)[^>]+>/gi, '');
  }

  public renderDocument(envelope: Record<string, unknown>, options: HtmlRenderOptions = {}): string {
    const basePath = (options.basePath ?? '').replace(/\/$/, '');
    const assetBase = (options.assetBaseUrl ?? `${basePath}/assets`).replace(/\/$/, '');
    const nonce = options.cspNonce ?? '';
    const nonceAttr = nonce ? ` nonce="${HtmlPanelRendererNode.escapeHtml(nonce)}"` : '';
    const snap = (envelope.snapshot ?? {}) as Record<string, unknown>;
    const panel = (snap.panel ?? {}) as Record<string, unknown>;
    const resource = (snap.resource ?? null) as Record<string, unknown> | null;
    const title = `${String(panel.brand_name ?? 'Panel Suite')} — ${String(resource?.plural_label ?? 'Panel')}`;
    const fragment = this.renderPanelFragment(envelope, options);

    return (
      `<!doctype html>\n<html lang="${HtmlPanelRendererNode.escapeHtml(String(panel.locale ?? 'en'))}">\n` +
      `<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n` +
      `  <title>${HtmlPanelRendererNode.escapeHtml(title)}</title>\n` +
      `  <link rel="stylesheet" href="${HtmlPanelRendererNode.escapeHtml(`${assetBase}/panel-suite-html.css`)}"${nonceAttr}>\n` +
      `</head>\n<body>\n${fragment}\n` +
      `  <script src="${HtmlPanelRendererNode.escapeHtml(`${assetBase}/panel-suite-html.min.js`)}"${nonceAttr} defer></script>\n` +
      `</body>\n</html>\n`
    );
  }

  public renderPanelFragment(envelope: Record<string, unknown>, options: HtmlRenderOptions = {}): string {
    const basePath = (options.basePath ?? '').replace(/\/$/, '');
    const csrfToken = options.csrfToken ?? '';
    const snap = (envelope.snapshot ?? {}) as Record<string, unknown>;
    const panel = (snap.panel ?? {}) as Record<string, unknown>;
    const actor = (panel.actor ?? {}) as Record<string, unknown>;
    const tenant = (panel.tenant ?? {}) as Record<string, unknown>;
    const user = options.user ?? String(actor.id ?? 'u-admin');
    const tenantSlug = options.tenant ?? String(tenant.slug ?? 'acme-north');
    const locale = options.locale ?? String(panel.locale ?? 'en-US');

    const panelId = String(panel.id ?? 'admin');
    const instanceId = String(envelope.instance_id ?? '');
    const revision = Number(envelope.revision ?? 0);
    const schemaVersion = String(envelope.schema_definition_version ?? '1.0.0');
    const validationErrors = (envelope.validation_errors ?? {}) as Record<string, string[]>;
    const effects = (Array.isArray(envelope.effects) ? envelope.effects : []) as Array<Record<string, unknown>>;
    const error = (envelope.error ?? null) as Record<string, unknown> | null;
    const queryPrefix = `user=${encodeURIComponent(user)}&tenant=${encodeURIComponent(tenantSlug)}&locale=${encodeURIComponent(locale)}`;

    let html =
      `<div id="ps-html-root" class="ps-shell"` +
      ` data-ps-panel="${HtmlPanelRendererNode.escapeHtml(panelId)}"` +
      ` data-ps-instance="${HtmlPanelRendererNode.escapeHtml(instanceId)}"` +
      ` data-ps-revision="${revision}"` +
      ` data-ps-schema-version="${HtmlPanelRendererNode.escapeHtml(schemaVersion)}"` +
      ` data-ps-base-path="${HtmlPanelRendererNode.escapeHtml(basePath)}"` +
      ` data-ps-csrf="${HtmlPanelRendererNode.escapeHtml(csrfToken)}"` +
      ` data-ps-user="${HtmlPanelRendererNode.escapeHtml(user)}"` +
      ` data-ps-tenant="${HtmlPanelRendererNode.escapeHtml(tenantSlug)}"` +
      ` data-ps-locale="${HtmlPanelRendererNode.escapeHtml(locale)}">`;

    html += `<aside class="ps-sidebar" aria-label="Primary navigation">`;
    html += `<div class="ps-brand" data-testid="panel-brand">${HtmlPanelRendererNode.escapeHtml(String(panel.brand_name ?? 'Panel Suite'))}</div>`;

    html += `<form method="GET" action="${HtmlPanelRendererNode.escapeHtml(`${basePath}/`)}" class="ps-tenant-switcher">`;
    html += `<input type="hidden" name="user" value="${HtmlPanelRendererNode.escapeHtml(user)}">`;
    html += `<input type="hidden" name="locale" value="${HtmlPanelRendererNode.escapeHtml(locale)}">`;
    html += `<input type="hidden" name="route" value="customers.list">`;
    html += `<label for="ps-tenant-select">Tenant</label>`;
    html += `<select id="ps-tenant-select" name="tenant" data-testid="tenant-switcher" data-ps-nav-select="tenant">`;
    for (const [slug, label] of [['acme-north', 'Acme North'], ['beta-south', 'Beta South']] as const) {
      html += `<option value="${slug}"${slug === tenantSlug ? ' selected' : ''}>${label}</option>`;
    }
    html += `</select><noscript><button type="submit">Switch</button></noscript></form>`;

    html += `<nav class="ps-nav">`;
    for (const item of (Array.isArray(snap.navigation) ? snap.navigation : []) as Array<Record<string, unknown>>) {
      const slug = String(item.slug ?? '');
      const label = String(item.label ?? '');
      const routeId = String(item.route_id ?? '');
      const active = Boolean(item.active);
      const href = `${basePath}/?${queryPrefix}&route=${encodeURIComponent(routeId)}`;
      html += `<a href="${HtmlPanelRendererNode.escapeHtml(href)}" class="${active ? 'ps-nav-item ps-nav-active' : 'ps-nav-item'}" data-testid="nav-${HtmlPanelRendererNode.escapeHtml(slug)}"${active ? ' aria-current="page"' : ''}>${HtmlPanelRendererNode.escapeHtml(label)}</a>`;
    }
    html += `</nav></aside><main class="ps-main" tabindex="-1">`;

    if (options.bannerHtml) {
      html += `<div class="ps-banner" data-testid="sanitized-banner">${HtmlPanelRendererNode.sanitizeBannerHtml(options.bannerHtml)}</div>`;
    }
    if (error) {
      html += `<div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>${HtmlPanelRendererNode.escapeHtml(String(error.code ?? 'ERROR'))}:</strong> ${HtmlPanelRendererNode.escapeHtml(String(error.message ?? 'Request failed'))}</div>`;
    }
    const toasts = effects.filter((e) => e.type === 'toast');
    if (toasts.length > 0) {
      html += `<div class="ps-toasts" aria-live="polite" data-testid="toast-list">`;
      for (const t of toasts) {
        html += `<div class="ps-toast" data-ps-key="${HtmlPanelRendererNode.escapeHtml(String(t.effect_id ?? ''))}">${HtmlPanelRendererNode.escapeHtml(String((t.payload as Record<string, unknown>)?.title ?? 'Done'))}</div>`;
      }
      html += `</div>`;
    }

    const resource = (snap.resource ?? null) as Record<string, unknown> | null;
    if (!resource) {
      const pageObj = (snap.page ?? {}) as Record<string, unknown>;
      const widgetObj = (snap.widget ?? null) as Record<string, unknown> | null;
      const pageLabel = String(pageObj.label ?? widgetObj?.label ?? 'Dashboard');
      html += `<section class="ps-card" data-testid="page-view"><h2>${HtmlPanelRendererNode.escapeHtml(pageLabel)}</h2>`;
      if (widgetObj) {
        html += `<div data-testid="widget-${HtmlPanelRendererNode.escapeHtml(String(widgetObj.id ?? 'widget'))}">${HtmlPanelRendererNode.escapeHtml(JSON.stringify(widgetObj.data ?? {}))}</div>`;
      }
      const widgets = (snap.widgets ?? {}) as Record<string, Record<string, unknown>>;
      for (const w of Object.values(widgets)) {
        html += `<div data-testid="widget-${HtmlPanelRendererNode.escapeHtml(String(w.id ?? 'widget'))}"><strong>${HtmlPanelRendererNode.escapeHtml(String(w.label ?? ''))}</strong> ${HtmlPanelRendererNode.escapeHtml(JSON.stringify(w.data ?? {}))}</div>`;
      }
      html += `</section>`;
    } else if (resource.mode === 'list' && snap.table) {
      html += this.renderTable(snap, resource, basePath, queryPrefix);
    } else {
      html += this.renderForm(snap, resource, basePath, queryPrefix, csrfToken, instanceId, revision, validationErrors, user, tenantSlug, locale);
    }

    html += `</main></div>`;
    return html;
  }

  private renderTable(snap: Record<string, unknown>, resource: Record<string, unknown>, basePath: string, queryPrefix: string): string {
    const slug = String(resource.slug ?? 'customers');
    const canCreate = Boolean(resource.can_create);
    const table = (snap.table ?? {}) as Record<string, unknown>;
    const columns = (Array.isArray(table.columns) ? table.columns : []) as Array<Record<string, unknown>>;
    const rows = (Array.isArray(table.rows) ? table.rows : []) as Array<Record<string, unknown>>;
    const query = (table.query ?? {}) as Record<string, unknown>;
    const search = String(query.search ?? '');
    const sort = String(query.sort ?? 'id');
    const dir = String(query.direction ?? 'asc');
    const total = Number(table.total ?? 0);

    let html = `<section class="ps-card" data-testid="table-view"><div class="ps-toolbar">`;
    html += `<form method="GET" action="${HtmlPanelRendererNode.escapeHtml(`${basePath}/`)}" class="ps-search-form" data-ps-search-form="1">`;
    html += `<input type="search" name="search" aria-label="Search records" data-testid="table-search" data-ps-key="table-search" value="${HtmlPanelRendererNode.escapeHtml(search)}" placeholder="Search...">`;
    html += `<button type="submit" class="ps-btn-secondary">Search</button></form>`;
    if (canCreate) {
      html += `<a href="${HtmlPanelRendererNode.escapeHtml(`${basePath}/?${queryPrefix}&route=${encodeURIComponent(`${slug}.create`)}`)}" class="ps-btn-primary" data-testid="btn-create">New Record</a>`;
    }
    html += `</div><table class="ps-table"><thead><tr>`;
    for (const col of columns) {
      const colName = String(col.name ?? '');
      const colLabel = String(col.label ?? '');
      const nextDir = sort === colName && dir === 'asc' ? 'desc' : 'asc';
      const arrow = sort === colName ? (dir === 'asc' ? ' ↑' : ' ↓') : '';
      html += col.sortable
        ? `<th><button type="button" class="ps-sort-btn" data-ps-sort="${HtmlPanelRendererNode.escapeHtml(colName)}" data-ps-direction="${nextDir}">${HtmlPanelRendererNode.escapeHtml(colLabel + arrow)}</button></th>`
        : `<th>${HtmlPanelRendererNode.escapeHtml(colLabel)}</th>`;
    }
    html += `<th>Actions</th></tr></thead><tbody>`;
    if (rows.length === 0) {
      html += `<tr><td colspan="${columns.length + 1}" data-testid="empty-state">No records found.</td></tr>`;
    } else {
      for (const row of rows) {
        const rowId = String(row.id ?? '');
        const cells = (row.cells ?? {}) as Record<string, Record<string, unknown>>;
        html += `<tr data-testid="row-${HtmlPanelRendererNode.escapeHtml(rowId)}" data-ps-key="row-${HtmlPanelRendererNode.escapeHtml(rowId)}">`;
        for (const col of columns) {
          const colName = String(col.name ?? '');
          const display = String(cells[colName]?.display ?? '');
          html += `<td data-testid="cell-${HtmlPanelRendererNode.escapeHtml(`${rowId}-${colName}`)}">${HtmlPanelRendererNode.escapeHtml(display)}</td>`;
        }
        html += `<td class="ps-row-actions">`;
        if (row.can_edit) {
          html += `<a href="${HtmlPanelRendererNode.escapeHtml(`${basePath}/?${queryPrefix}&route=${encodeURIComponent(`${slug}.edit`)}&record_id=${encodeURIComponent(rowId)}`)}" class="ps-btn-secondary" data-testid="edit-${HtmlPanelRendererNode.escapeHtml(rowId)}">Edit</a>`;
        }
        html += `</td></tr>`;
      }
    }
    html += `</tbody></table><div class="ps-table-footer" data-testid="table-total">Total: ${total}</div></section>`;
    return html;
  }

  private renderForm(
    snap: Record<string, unknown>,
    resource: Record<string, unknown>,
    basePath: string,
    queryPrefix: string,
    csrfToken: string,
    instanceId: string,
    revision: number,
    validationErrors: Record<string, string[]>,
    user: string,
    tenantSlug: string,
    locale: string,
  ): string {
    const slug = String(resource.slug ?? 'customers');
    const label = String(resource.label ?? 'Record');
    const mode = String(resource.mode ?? 'create');
    const recordId = typeof resource.record_id === 'string' ? resource.record_id : '';
    const canDelete = Boolean(resource.can_delete);
    const fields = (snap.fields ?? {}) as Record<string, unknown>;
    const schema = (Array.isArray(snap.schema) ? snap.schema : []) as Array<Record<string, unknown>>;
    const heading = mode === 'create' ? `Create ${label}` : mode === 'view' ? `View ${label}` : `Edit ${label}`;
    const actionTarget = mode === 'create' ? 'page/actions/create' : 'page/actions/save';

    let html =
      `<form method="POST" action="${HtmlPanelRendererNode.escapeHtml(`${basePath}/html/submit`)}" class="ps-card ps-form" data-testid="resource-form" data-ps-form="1" data-ps-action="${actionTarget}">` +
      `<input type="hidden" name="_csrf" value="${HtmlPanelRendererNode.escapeHtml(csrfToken)}">` +
      `<input type="hidden" name="_instance_id" value="${HtmlPanelRendererNode.escapeHtml(instanceId)}">` +
      `<input type="hidden" name="_revision" value="${revision}">` +
      `<input type="hidden" name="_target_id" value="${actionTarget}">` +
      `<input type="hidden" name="_user" value="${HtmlPanelRendererNode.escapeHtml(user)}">` +
      `<input type="hidden" name="_tenant" value="${HtmlPanelRendererNode.escapeHtml(tenantSlug)}">` +
      `<input type="hidden" name="_locale" value="${HtmlPanelRendererNode.escapeHtml(locale)}">` +
      (recordId ? `<input type="hidden" name="_record_id" value="${HtmlPanelRendererNode.escapeHtml(recordId)}">` : '') +
      `<h2>${HtmlPanelRendererNode.escapeHtml(heading)}</h2><div class="ps-form-fields">`;

    for (const node of schema) {
      const nodeId = String(node.node_id ?? '');
      const name = String(node.name ?? '');
      const fLabel = String(node.label ?? name);
      const type = String(node.type ?? 'text');
      const required = Boolean(node.required);
      const readonly = Boolean(node.readonly);
      const live = Boolean(node.live);
      const masked = Boolean(node.masked);
      const options = (node.options ?? {}) as Record<string, string>;
      const formatted = (node.formatted ?? {}) as Record<string, unknown>;
      const val = fields[nodeId] ?? formatted.raw ?? '';
      const strVal = val !== null && val !== undefined && typeof val !== 'object' ? String(val) : '';
      const inputId = `field-${name}`;
      const liveAttr = live ? ' data-ps-live="1"' : '';
      const roAttr = readonly ? ' readonly disabled' : '';

      html += `<div class="ps-field" data-testid="field-wrap-${HtmlPanelRendererNode.escapeHtml(name)}" data-ps-wrap="${HtmlPanelRendererNode.escapeHtml(nodeId)}">`;
      html += `<label for="${HtmlPanelRendererNode.escapeHtml(inputId)}">${HtmlPanelRendererNode.escapeHtml(fLabel)}${required ? ' <span aria-hidden="true">*</span>' : ''}</label>`;

      if (masked) {
        html += `<div id="${HtmlPanelRendererNode.escapeHtml(inputId)}" class="ps-masked-val" data-testid="masked-${HtmlPanelRendererNode.escapeHtml(name)}">${HtmlPanelRendererNode.escapeHtml(String(formatted.display ?? ''))}</div>`;
      } else if (type === 'select') {
        html += `<select id="${HtmlPanelRendererNode.escapeHtml(inputId)}" name="data[${HtmlPanelRendererNode.escapeHtml(name)}]" data-testid="input-${HtmlPanelRendererNode.escapeHtml(name)}" data-ps-node="${HtmlPanelRendererNode.escapeHtml(nodeId)}"${liveAttr}${readonly ? ' disabled' : ''}><option value="">Select...</option>`;
        for (const [optVal, optLabel] of Object.entries(options)) {
          html += `<option value="${HtmlPanelRendererNode.escapeHtml(optVal)}"${optVal === strVal ? ' selected' : ''}>${HtmlPanelRendererNode.escapeHtml(optLabel)}</option>`;
        }
        html += `</select>`;
      } else if (type === 'textarea') {
        html += `<textarea id="${HtmlPanelRendererNode.escapeHtml(inputId)}" name="data[${HtmlPanelRendererNode.escapeHtml(name)}]" data-testid="input-${HtmlPanelRendererNode.escapeHtml(name)}" data-ps-node="${HtmlPanelRendererNode.escapeHtml(nodeId)}"${liveAttr}${roAttr}>${HtmlPanelRendererNode.escapeHtml(strVal)}</textarea>`;
      } else {
        const inputType = type === 'email' ? 'email' : type === 'date' ? 'date' : 'text';
        html += `<input id="${HtmlPanelRendererNode.escapeHtml(inputId)}" type="${inputType}" name="data[${HtmlPanelRendererNode.escapeHtml(name)}]" data-testid="input-${HtmlPanelRendererNode.escapeHtml(name)}" data-ps-node="${HtmlPanelRendererNode.escapeHtml(nodeId)}" value="${HtmlPanelRendererNode.escapeHtml(strVal)}"${liveAttr}${roAttr}>`;
      }

      if (type === 'decimal' && formatted.display) {
        html += `<div class="ps-helper" data-testid="display-hint-${HtmlPanelRendererNode.escapeHtml(name)}">Formatted: ${HtmlPanelRendererNode.escapeHtml(String(formatted.display))}</div>`;
      }
      const errs = validationErrors[`data.${name}`] ?? [];
      if (errs.length > 0) {
        html += `<div class="ps-field-errors" role="alert" data-testid="error-${HtmlPanelRendererNode.escapeHtml(name)}">${errs.map((e) => `<div>${HtmlPanelRendererNode.escapeHtml(e)}</div>`).join('')}</div>`;
      }
      html += `</div>`;
    }

    html += `</div><div class="ps-form-actions">`;
    if (mode !== 'view') html += `<button type="submit" class="ps-btn-primary" data-testid="btn-save">${mode === 'create' ? 'Create' : 'Save Changes'}</button>`;
    html += `<a href="${HtmlPanelRendererNode.escapeHtml(`${basePath}/?${queryPrefix}&route=${encodeURIComponent(`${slug}.list`)}`)}" class="ps-btn-secondary" data-testid="btn-cancel">Back</a>`;
    if (mode === 'edit' && canDelete) html += `<button type="submit" formaction="${HtmlPanelRendererNode.escapeHtml(`${basePath}/html/delete`)}" class="ps-btn-danger" data-testid="btn-delete">Delete</button>`;
    html += `</div></form>`;
    return html;
  }
}
