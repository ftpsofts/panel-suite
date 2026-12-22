import {
  createRequestContext,
  DisplayFormatter,
  FixedClock,
  InputParser,
  PanelDispatcher,
  ProtocolException,
} from '../../packages/backend-node-core/src/index.ts';
import type {
  IdempotencyLedgerPort,
  IdempotencyLookup,
  PanelDefinition,
  PanelInstance,
  PersistenceCapabilities,
  PersistencePort,
  PolicyPort,
  RequestContext,
  StateStorePort,
  TablePage,
  TableQuery,
} from '../../packages/backend-node-core/src/index.ts';
import { HtmlPanelRendererNode } from '../../packages/render-html-node/src/index.ts';

class DenoMemPersistence implements PersistencePort {
  private readonly rows = new Map<string, Map<string, Record<string, unknown>>>([
    [
      'customers',
      new Map([
        ['c-1', { id: 'c-1', tenant_id: 't-acme', name: 'Alex Rivera', email: 'alex@acme.test', country_code: 'US', tax_id: 'US-99-001', credit_limit: 1234.5678, notes: null, version: 1, deleted_at: null }],
        ['c-3', { id: 'c-3', tenant_id: 't-beta', name: 'Alex Rivera', email: 'alex@beta.test', country_code: 'DE', tax_id: 'DE-77-888', credit_limit: -42.5, notes: null, version: 1, deleted_at: null }],
      ]),
    ],
  ]);

  capabilities(): PersistenceCapabilities {
    return {
      adapterName: 'deno-memory-probe',
      adapterVersion: '0.1.0',
      profile: 'relational-lite',
      operations: { offset_pagination: true },
      transactions: { acid_transactions: true },
      supports: () => true,
      hasCapabilityKey: () => true,
      toManifest: () => ({ profile: 'relational-lite' }),
    } as unknown as PersistenceCapabilities;
  }
  async transaction<T>(fn: () => Promise<T>): Promise<T> { return fn(); }
  async healthCheck(): Promise<boolean> { return true; }
  async queryRecords(ctx: RequestContext, resource: string, query: TableQuery): Promise<TablePage> {
    const all = [...(this.rows.get(resource)?.values() ?? [])].filter((r) => !ctx.tenant || r.tenant_id === ctx.tenant.id);
    const filtered = query.search ? all.filter((r) => String(r.name).toLowerCase().includes(query.search!.toLowerCase())) : all;
    return { rows: filtered, total: filtered.length, page: 1, perPage: 15 };
  }
  async findScopedRecord(ctx: RequestContext, resource: string, id: string) {
    const r = this.rows.get(resource)?.get(id);
    if (!r || (ctx.tenant && r.tenant_id !== ctx.tenant.id)) return null;
    return r;
  }
  async createRecord(ctx: RequestContext, resource: string, data: Record<string, unknown>) {
    const id = `c-${crypto.randomUUID().slice(0, 8)}`;
    const row = { ...data, id, tenant_id: ctx.tenant?.id ?? null, version: 1 };
    this.rows.get(resource)?.set(id, row);
    return row;
  }
  async updateRecordOptimistic(ctx: RequestContext, resource: string, id: string, expectedVersion: number, data: Record<string, unknown>) {
    const cur = await this.findScopedRecord(ctx, resource, id);
    if (!cur || Number(cur.version) !== expectedVersion) return null;
    const next = { ...cur, ...data, version: expectedVersion + 1 };
    this.rows.get(resource)?.set(id, next);
    return next;
  }
  async deleteRecord(ctx: RequestContext, resource: string, id: string) {
    const cur = await this.findScopedRecord(ctx, resource, id);
    if (!cur) return false;
    return this.rows.get(resource)?.delete(id) ?? false;
  }
  async existsScoped(ctx: RequestContext, resource: string, id: string) {
    return (await this.findScopedRecord(ctx, resource, id)) !== null;
  }
}

class DenoMemState implements StateStorePort {
  private readonly store = new Map<string, PanelInstance>();
  async load(id: string) { return this.store.get(id) ?? null; }
  async create(inst: PanelInstance) { this.store.set(inst.instanceId, inst); }
  async compareAndSwap(id: string, expRev: number, next: PanelInstance) {
    const cur = this.store.get(id);
    if (!cur || cur.revision !== expRev) return false;
    this.store.set(id, next);
    return true;
  }
  async delete(id: string) { this.store.delete(id); }
  async healthCheck() { return true; }
}

class DenoMemIdem implements IdempotencyLedgerPort {
  private readonly ledger = new Map<string, IdempotencyLookup>();
  async acquireOrReplay(s: string, k: string, hash: string): Promise<IdempotencyLookup> {
    const cur = this.ledger.get(`${s}:${k}`);
    if (!cur) return { status: 'reserved' };
    return cur;
  }
  async commitOutcome(s: string, k: string, rev: number, outcome: Record<string, unknown>) {
    this.ledger.set(`${s}:${k}`, { status: 'committed', domainRevision: rev, outcome });
  }
}

class DenoPolicy implements PolicyPort {
  canAccessPanel(ctx: RequestContext) { return ctx.principal !== null; }
  async canAccessTenant(ctx: RequestContext, tid: string) { return tid === 't-acme' && Boolean(ctx.principal); }
  async authorize(ctx: RequestContext, _r: string, _a: string, rec: Record<string, unknown> | null = null) {
    if (!ctx.principal || !ctx.tenant) return false;
    if (rec && rec.tenant_id !== ctx.tenant.id) return false;
    return true;
  }
  async maskedFields(ctx: RequestContext) { return ctx.principal?.roles.includes('admin') ? [] : ['tax_id']; }
  filterWritable(_c: RequestContext, _r: string, i: Record<string, unknown>, w: string[]) {
    return Object.fromEntries(w.filter((k) => k in i).map((k) => [k, i[k]]));
  }
}

Deno.test('backend-node-core + render-html-node execute natively on Deno', async () => {
  const fmt = new DisplayFormatter();
  const parser = new InputParser();
  const ctx = createRequestContext({
    correlationId: 'deno-1',
    panelId: 'admin',
    principal: { id: 'u-viewer', guard: 'panel', modelType: 'users', roles: ['viewer'] },
    tenant: { id: 't-acme', slug: 'acme-north', name: 'Acme', currency: 'USD' },
    locale: 'ar-EG',
    timezone: 'America/New_York',
    currency: 'USD',
    clock: new FixedClock('2026-12-22T12:00:00Z'),
  });
  const arFormatted = fmt.formatValue('1234.56', 'decimal', ctx, false, true);
  if (arFormatted.display !== '١٬٢٣٤٫٥٦') {
    throw new Error(`Expected ar-EG display ١٬٢٣٤٫٥٦, got ${arFormatted.display}`);
  }
  if (parser.parseDecimal('١٬٢٣٤٫٥٦', ctx, 2) !== '1234.56') {
    throw new Error('ar-EG InputParser mismatch under Deno');
  }

  const panel: PanelDefinition = {
    id: 'admin',
    brandName: 'Deno Spike Admin',
    routePrefix: '/admin',
    resources: {
      customers: {
        slug: 'customers',
        label: 'Customer',
        pluralLabel: 'Customers',
        table: 'customers',
        searchableColumns: ['name'],
        sortableColumns: ['id', 'name'],
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'tax_id', label: 'Tax ID', type: 'text', masked: true },
          { name: 'credit_limit', label: 'Credit Limit', type: 'decimal', formatKind: 'currency' },
        ],
        columns: [
          { name: 'name', label: 'Name', sortable: true },
          { name: 'tax_id', label: 'Tax ID', masked: true },
          { name: 'credit_limit', label: 'Credit Limit', formatKind: 'currency' },
        ],
      },
    },
  };

  const dispatcher = new PanelDispatcher(panel, new DenoMemPersistence(), new DenoMemState(), new DenoMemIdem(), new DenoPolicy());
  const usCtx = createRequestContext({
    correlationId: 'deno-2',
    panelId: 'admin',
    principal: { id: 'u-viewer', guard: 'panel', modelType: 'users', roles: ['viewer'] },
    tenant: { id: 't-acme', slug: 'acme-north', name: 'Acme', currency: 'USD' },
    clock: new FixedClock('2026-12-22T12:00:00Z'),
  });
  const boot = await dispatcher.bootstrap(usCtx, 'customers.list');
  const html = new HtmlPanelRendererNode().renderDocument(boot, { basePath: '/admin' });
  if (!html.includes('$1,234.57') || !html.includes('***-001')) {
    throw new Error('HTML render mismatch on Deno');
  }

  // Test stale revision rejection cleanly
  let gotConflict = false;
  try {
    await dispatcher.dispatch(usCtx, {
      protocol_version: '1.0.0', request_id: 'deno-stale', panel_id: 'admin',
      instance_id: boot.instance_id, schema_definition_version: '1.0.0', base_revision: 99,
      operation: 'table.query', target_id: 'customers/table', payload: {},
    });
  } catch (e: unknown) {
    if (e instanceof ProtocolException && e.errorCode === 'REVISION_CONFLICT') gotConflict = true;
  }
  if (!gotConflict) throw new Error('Expected REVISION_CONFLICT on Deno');
});
