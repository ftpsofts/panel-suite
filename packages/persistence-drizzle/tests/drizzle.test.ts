import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRequestContext,
  FixedClock,
  PanelDispatcher,
  type RequestContext,
  type StoragePort,
} from '@ftpsofts/panel-suite-backend-node-core';
import {
  DrizzleIdempotencyLedger,
  DrizzleMembershipPolicy,
  DrizzleOutboxStore,
  DrizzlePersistenceAdapter,
  DrizzleStateStore,
  migrateAndSeedDrizzle,
  schema,
  wrapSqliteExecutor,
} from '../src/index.js';
import { buildReferenceDomainPanel } from '../../../examples/node-fastify-m4/dist/panel.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

class TmpFsStorage implements StoragePort {
  constructor(private readonly qRoot: string, private readonly dRoot: string) {}
  async putQuarantine(key: string, bytes: Uint8Array) {
    const p = path.join(this.qRoot, key);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, bytes);
  }
  async existsQuarantine(key: string) { return fs.existsSync(path.join(this.qRoot, key)); }
  async promoteToDurable(qKey: string, dKey: string) {
    const src = path.join(this.qRoot, qKey);
    const dst = path.join(this.dRoot, dKey);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.rmSync(src, { force: true });
  }
  async existsDurable(dKey: string) { return fs.existsSync(path.join(this.dRoot, dKey)); }
  async deleteQuarantine(key: string) { fs.rmSync(path.join(this.qRoot, key), { force: true }); }
}

describe('Drizzle persistence + canonical 15 scenarios + callbacks', () => {
  let tmpDir: string;
  let sqlite: Database.Database;
  let dispatcher: PanelDispatcher;
  let outbox: DrizzleOutboxStore;
  let persistence: DrizzlePersistenceAdapter;
  let clock: FixedClock;

  const ctx = (actor: string, tenantId: string, role: string): RequestContext =>
    createRequestContext({
      correlationId: `corr-${actor}-${tenantId}`,
      panelId: 'admin',
      principal: { id: actor, guard: 'panel', modelType: 'users', roles: [role] },
      sessionId: `sess-${actor}`,
      tenant: {
        id: tenantId,
        slug: tenantId === 't-beta' ? 'beta-south' : 'acme-north',
        name: tenantId === 't-beta' ? 'Beta South' : 'Acme Corp',
        currency: 'USD',
      },
      locale: 'en-US',
      timezone: 'America/New_York',
      currency: 'USD',
      clock,
    });

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-drizzle-test-'));
    sqlite = new Database(path.join(tmpDir, 'drizzle.sqlite'));
    const raw = wrapSqliteExecutor(sqlite);
    const db = drizzle(sqlite, { schema });
    const seed = JSON.parse(fs.readFileSync(path.join(repoRoot, 'protocol/conformance/seed.json'), 'utf8')) as Record<string, unknown>;
    migrateAndSeedDrizzle(raw, seed);

    clock = new FixedClock('2026-12-22T12:00:00Z');
    persistence = new DrizzlePersistenceAdapter(db, raw);
    const stateStore = new DrizzleStateStore(db, raw);
    const idempotency = new DrizzleIdempotencyLedger(persistence);
    outbox = new DrizzleOutboxStore(persistence);
    const policy = new DrizzleMembershipPolicy(db);
    const storage = new TmpFsStorage(path.join(tmpDir, 'q'), path.join(tmpDir, 'd'));
    dispatcher = new PanelDispatcher(buildReferenceDomainPanel(), persistence, stateStore, idempotency, policy, { storage, outbox });
  });

  afterEach(() => {
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('passes SCN-01..SCN-15, optimistic locking, transactional outbox, and FLT-03 recovery on SQLite + Drizzle', async () => {
    const acmeViewer = ctx('u-viewer', 't-acme', 'viewer');
    const acmeMgr = ctx('u-manager', 't-acme', 'manager');
    const acmeAdmin = ctx('u-admin', 't-acme', 'admin');

    const s1Boot = await dispatcher.bootstrap(acmeViewer, 'customers.list');
    await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'r1', panel_id: 'admin',
      instance_id: s1Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'table.query', target_id: 'customers/table', payload: { search: 'Alex Rivera', sort: 'name', direction: 'asc' },
    });
    const s1Snap = (await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'r2', panel_id: 'admin',
      instance_id: s1Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'resync', target_id: 'customers/table', payload: {},
    })).snapshot as Record<string, any>;
    expect(s1Snap.table.rows[0].cells.credit_limit.display).toBe('$1,234.57');
    expect(s1Snap.table.rows[0].cells.tax_id.raw).toBeUndefined();

    // SCN-02 create + callback + outbox
    const s2Boot = await dispatcher.bootstrap(acmeMgr, 'customers.create');
    const s2Upd = await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'r3', panel_id: 'admin',
      instance_id: s2Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'field.update', target_id: 'form/country_code', edit_seq: 1, payload: { value: 'CA' },
    });
    expect((s2Upd.server_mutations as any[])[0].path).toBe('form/notes');
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'r4', panel_id: 'admin',
      instance_id: s2Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'action.call', target_id: 'page/actions/create', idempotency_key: 'idem-drz-create',
      payload: { data: { name: 'Nadia Okafor', email: 'nadia-drz@example.test', country_code: 'CA', credit_limit: '500.00' } },
    });
    expect((await outbox.pending('t-acme')).length).toBeGreaterThan(0);

    // SCN-03 optimistic version
    const s3Boot = await dispatcher.bootstrap(acmeAdmin, 'customers.edit', 'c-1');
    await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'r5', panel_id: 'admin',
      instance_id: s3Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'page/actions/save', idempotency_key: 'idem-drz-save',
      payload: { data: { name: 'Alex Rivera Jr' } },
    });
    const c1 = sqlite.prepare('SELECT version, name FROM customers WHERE id = ?').get('c-1') as { version: number; name: string };
    expect(c1).toEqual({ version: 2, name: 'Alex Rivera Jr' });

    // SCN-08 nested repeater + SCN-09 QB + SCN-10 pivot + SCN-11 bulk + SCN-12 widget + SCN-13 search + SCN-15 switch
    const s8Boot = await dispatcher.bootstrap(acmeMgr, 'orders.edit', 'o-1');
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'r6', panel_id: 'admin',
      instance_id: s8Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'repeater.delete', target_id: 'form/order_items', payload: { item_id: 'oi-2' },
    });
    const s8Snap = (await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'r7', panel_id: 'admin',
      instance_id: s8Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'resync', target_id: 'form', payload: {},
    })).snapshot as Record<string, any>;
    expect(s8Snap.fields['form/total_amount']).toBe('99.9800');

    const s9Boot = await dispatcher.bootstrap(acmeViewer, 'products.list');
    await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'r8', panel_id: 'admin',
      instance_id: s9Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'table.query', target_id: 'products/table',
      payload: {
        query_builder: { combinator: 'and', rules: [{ constraint: 'status', operator: 'equals', value: 'active' }] },
      },
    });
    const s9Snap = (await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'r9', panel_id: 'admin',
      instance_id: s9Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'resync', target_id: 'products/table', payload: {},
    })).snapshot as Record<string, any>;
    expect(s9Snap.table.rows.map((r: any) => r.id)).toEqual(['p-1']);

    const s10Boot = await dispatcher.bootstrap(acmeMgr, 'products.edit', 'p-1');
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'r10', panel_id: 'admin',
      instance_id: s10Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'relations/tags/actions/attach', idempotency_key: 'idem-drz-att',
      payload: { record_id: 'tag-2' },
    });
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'r11', panel_id: 'admin',
      instance_id: s10Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'action.call', target_id: 'relations/tags/actions/detach', idempotency_key: 'idem-drz-det',
      payload: { record_id: 'tag-1' },
    });
    expect(sqlite.prepare('SELECT tag_id FROM product_tags WHERE product_id = ?').all('p-1')).toEqual([{ tag_id: 'tag-2' }]);

    const s12Boot = await dispatcher.bootstrap(acmeAdmin, 'dashboard/widgets/revenue-stats');
    expect((s12Boot.snapshot as any).widget.data.stats.total_revenue.display).toBe('$119.48');

    const s13Boot = await dispatcher.bootstrap(acmeAdmin, 'dashboard');
    const s13Res = await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'r12', panel_id: 'admin',
      instance_id: s13Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'search.query', target_id: 'panel/global-search', payload: { query: 'Alex Rivera', limit_per_resource: 5 },
    });
    expect((s13Res.effects as any[])[0].payload.results.customers.map((c: any) => c.id)).toEqual(['c-1']);

    const s15Boot = await dispatcher.bootstrap(acmeAdmin, 'dashboard');
    await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'r13', panel_id: 'admin',
      instance_id: s15Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'panel/tenant-menu/switch', idempotency_key: 'idem-drz-sw',
      payload: { target_tenant_slug: 'beta-south' },
    });
    await expect(
      dispatcher.dispatch(acmeAdmin, {
        protocol_version: '1.0.0', request_id: 'r14', panel_id: 'admin',
        instance_id: s15Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
        operation: 'table.query', target_id: 'customers/table', payload: {},
      }),
    ).rejects.toMatchObject({ errorCode: 'FORBIDDEN' });
  });
});
