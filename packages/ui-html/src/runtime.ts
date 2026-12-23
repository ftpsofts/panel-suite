/**
 * Panel Suite HTML Progressive Enhancement Runtime (@ftpsofts/panel-suite-ui-html).
 * Zero eval(), zero innerHTML on untrusted data, preserves focus/caret/dirty-drafts/scroll
 * across server HTML fragment updates, enforces CSRF & revision CAS.
 */

export interface HtmlDraftRecord {
  value: string;
  localSeq: number;
  ackedSeq: number;
  composing: boolean;
}

export class HtmlEnhancer {
  private drafts = new Map<string, HtmlDraftRecord>();
  private reqCounter = 0;

  constructor(private readonly root: HTMLElement) {}

  public attach(): void {
    this.root.addEventListener('compositionstart', (e) => {
      const target = e.target as HTMLElement | null;
      const node = target?.getAttribute?.('data-ps-node');
      if (target && node) {
        const cur = this.drafts.get(node) ?? { value: this.readControlValue(target), localSeq: 0, ackedSeq: 0, composing: false };
        cur.composing = true;
        this.drafts.set(node, cur);
      }
    });

    this.root.addEventListener('compositionend', (e) => {
      const target = e.target as HTMLElement | null;
      const node = target?.getAttribute?.('data-ps-node');
      if (target && node) {
        const cur = this.drafts.get(node);
        if (cur) {
          cur.composing = false;
          cur.value = this.readControlValue(target);
        }
      }
    });

    this.root.addEventListener('input', (e) => {
      const target = e.target as HTMLElement | null;
      const node = target?.getAttribute?.('data-ps-node');
      if (target && node) {
        const cur = this.drafts.get(node);
        const seq = (cur?.localSeq ?? 0) + 1;
        this.drafts.set(node, {
          value: this.readControlValue(target),
          localSeq: seq,
          ackedSeq: cur?.ackedSeq ?? 0,
          composing: cur?.composing ?? false,
        });
      }
    });

    this.root.addEventListener('change', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.getAttribute('data-ps-nav-select') === 'tenant') {
        const form = target.closest('form');
        if (form) form.submit();
        return;
      }
      if (target.getAttribute('data-ps-live') === '1') {
        const node = target.getAttribute('data-ps-node') ?? '';
        void this.sendLiveFieldUpdate(node, this.readControlValue(target));
      }
    });

    this.root.addEventListener('submit', (e) => {
      const form = e.target as HTMLFormElement | null;
      if (!form) return;
      if (form.getAttribute('data-ps-form') === '1') {
        const submitter = (e as SubmitEvent).submitter as HTMLElement | null;
        if (submitter?.getAttribute('formaction')) {
          return; // allow native delete formaction submission
        }
        e.preventDefault();
        void this.submitFormIntent(form);
      }
    });

    this.root.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest?.('[data-ps-sort]') as HTMLElement | null;
      if (target) {
        const sort = target.getAttribute('data-ps-sort') ?? 'id';
        const direction = target.getAttribute('data-ps-direction') ?? 'asc';
        const searchEl = this.root.querySelector('[data-testid="table-search"]') as HTMLInputElement | null;
        void this.submitTableQuery(searchEl?.value ?? '', sort, direction);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && (document.activeElement?.tagName ?? '') !== 'INPUT' && (document.activeElement?.tagName ?? '') !== 'TEXTAREA') {
        const searchEl = this.root.querySelector('[data-testid="table-search"]') as HTMLInputElement | null;
        if (searchEl) {
          e.preventDefault();
          searchEl.focus();
        }
      } else if (e.key === 'Escape') {
        const err = this.root.querySelector('[data-testid="error-banner"]');
        if (err) err.remove();
      }
    });
  }

  private readControlValue(el: HTMLElement): string {
    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      return el.checked ? '1' : '';
    }
    if ('value' in el) {
      return String((el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value);
    }
    return '';
  }

  private meta(): Record<string, string> {
    const el = this.root.querySelector('#ps-html-root') as HTMLElement | null ?? this.root;
    return {
      panel: el.getAttribute('data-ps-panel') ?? 'admin',
      instance: el.getAttribute('data-ps-instance') ?? '',
      revision: el.getAttribute('data-ps-revision') ?? '0',
      schemaVersion: el.getAttribute('data-ps-schema-version') ?? '1.0.0',
      basePath: el.getAttribute('data-ps-base-path') ?? '',
      csrf: el.getAttribute('data-ps-csrf') ?? '',
      user: el.getAttribute('data-ps-user') ?? '',
      tenant: el.getAttribute('data-ps-tenant') ?? '',
      locale: el.getAttribute('data-ps-locale') ?? 'en-US',
    };
  }

  private headers(m: Record<string, string>): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'text/html, application/json',
      'X-Panel-User': m.user ?? '',
      'X-Panel-Tenant': m.tenant ?? '',
      'X-Panel-Locale': m.locale ?? 'en-US',
      'X-CSRF-Token': m.csrf ?? '',
      'X-Panel-Html-Fragment': '1',
    };
  }

  public async sendLiveFieldUpdate(nodeId: string, value: string): Promise<void> {
    const m = this.meta();
    const cur = this.drafts.get(nodeId) ?? { value, localSeq: 1, ackedSeq: 0, composing: false };
    this.reqCounter += 1;

    const res = await fetch(`${m.basePath}/panels/${m.panel}/intents`, {
      method: 'POST',
      headers: this.headers(m),
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: `html-${this.reqCounter}`,
        panel_id: m.panel,
        instance_id: m.instance,
        schema_definition_version: m.schemaVersion,
        base_revision: Number(m.revision),
        operation: 'field.update',
        target_id: nodeId,
        edit_seq: cur.localSeq,
        payload: { value },
      }),
    });
    const html = await res.text();
    this.applyServerFragmentHtml(html, { [nodeId]: cur.localSeq });
  }

  public async submitTableQuery(search: string, sort: string, direction: string): Promise<void> {
    const m = this.meta();
    this.reqCounter += 1;
    const res = await fetch(`${m.basePath}/panels/${m.panel}/intents`, {
      method: 'POST',
      headers: this.headers(m),
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: `html-${this.reqCounter}`,
        panel_id: m.panel,
        instance_id: m.instance,
        schema_definition_version: m.schemaVersion,
        base_revision: Number(m.revision),
        operation: 'table.query',
        target_id: 'table',
        payload: { search, sort, direction, page: 1, per_page: 15 },
      }),
    });
    const html = await res.text();
    this.applyServerFragmentHtml(html, {});
  }

  public async submitFormIntent(form: HTMLFormElement): Promise<void> {
    const m = this.meta();
    const targetId = form.getAttribute('data-ps-action') ?? 'page/actions/save';
    const data: Record<string, string> = {};
    const fd = new FormData(form);
    for (const [k, v] of fd.entries()) {
      const match = /^data\[([^\]]+)\]$/.exec(k);
      if (match && match[1]) {
        data[match[1]] = String(v);
      }
    }
    this.reqCounter += 1;
    const res = await fetch(`${m.basePath}/panels/${m.panel}/intents`, {
      method: 'POST',
      headers: this.headers(m),
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: `html-${this.reqCounter}`,
        panel_id: m.panel,
        instance_id: m.instance,
        schema_definition_version: m.schemaVersion,
        base_revision: Number(m.revision),
        operation: 'action.call',
        target_id: targetId,
        idempotency_key: `html-idem-${Date.now()}-${this.reqCounter}`,
        payload: { data },
      }),
    });
    const html = await res.text();
    const tmp = document.createElement('template');
    tmp.innerHTML = html;
    const hasErrors = Boolean(tmp.content.querySelector('.ps-field-errors, [data-testid="error-banner"]'));
    if (!hasErrors) {
      this.drafts.clear();
    }
    this.applyServerFragmentHtml(html, {});
  }

  /**
   * Reconciles server HTML fragment while preserving active focus, selection caret,
   * scroll position, and any newer unacknowledged local drafts / IME composition.
   */
  public applyServerFragmentHtml(fragmentHtml: string, ackedEditSeq: Record<string, number>): void {
    const active = document.activeElement as HTMLElement | null;
    const activeTestId = active?.getAttribute?.('data-testid') ?? null;
    const activeNode = active?.getAttribute?.('data-ps-node') ?? null;
    const selStart = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionStart : null;
    const selEnd = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionEnd : null;
    const scrollX = typeof window !== 'undefined' ? window.scrollX : 0;
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;

    const template = document.createElement('template');
    template.innerHTML = fragmentHtml;
    const nextRoot = template.content.firstElementChild;
    if (!nextRoot) return;

    // Re-apply newer unacknowledged drafts or active IME composition before swapping
    for (const [nodeId, draft] of this.drafts.entries()) {
      const ackSeq = ackedEditSeq[nodeId] ?? 0;
      if (ackSeq > draft.ackedSeq) {
        draft.ackedSeq = ackSeq;
      }
      if (draft.localSeq > draft.ackedSeq || draft.composing) {
        const esc = CSS.escape(nodeId);
        const nextCtrl = nextRoot.querySelector(`input[data-ps-node="${esc}"], select[data-ps-node="${esc}"], textarea[data-ps-node="${esc}"]`) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
        if (nextCtrl) {
          nextCtrl.value = draft.value;
        }
      }
    }

    const curRoot = this.root.querySelector('#ps-html-root');
    if (curRoot && curRoot.parentNode) {
      curRoot.parentNode.replaceChild(nextRoot, curRoot);
    } else {
      this.root.replaceChildren(nextRoot);
    }

    // Restore focus, caret, and scroll
    if (activeNode || activeTestId) {
      const selector = activeNode ? `[data-ps-node="${CSS.escape(activeNode)}"]` : `[data-testid="${CSS.escape(activeTestId!)}"]`;
      const restored = this.root.querySelector(selector) as HTMLElement | null;
      if (restored) {
        restored.focus({ preventScroll: true });
        if (
          selStart !== null &&
          selEnd !== null &&
          (restored instanceof HTMLInputElement || restored instanceof HTMLTextAreaElement)
        ) {
          try {
            restored.setSelectionRange(selStart, selEnd);
          } catch {
            // Input type may not support selectionRange (e.g. email/date)
          }
        }
      }
    }
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo(scrollX, scrollY);
    }
  }
}

export function bootHtmlEnhancer(root: HTMLElement = document.body): HtmlEnhancer {
  const enhancer = new HtmlEnhancer(root);
  enhancer.attach();
  return enhancer;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bootHtmlEnhancer(document.body));
  } else {
    bootHtmlEnhancer(document.body);
  }
}
