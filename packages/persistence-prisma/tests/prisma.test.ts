import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRequestContext,
  FixedClock,
  PanelDispatcher,
  ProtocolException,
  UploadLifecycleService,
  type RequestContext,
  type StoragePort,
} from '@ftpsofts/panel-suite-backend-node-core';
import {
  migrateAndSeedSqliteSchema,
  PrismaClient,
  PrismaIdempotencyLedger,
  PrismaMembershipPolicy,
  PrismaOutboxStore,
  PrismaPersistenceAdapter,
  PrismaStateStore,
} from '../src/index.js';
import { buildReferenceDomainPanel } from '../../../examples/node-fastify-m4/dist/panel.js';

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

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('Prisma persistence + canonical 15 scenarios + real faults', () => {
  let tmpDir: string;
  let prisma: PrismaClient;
  let persistence: PrismaPersistenceAdapter;
  let stateStore: PrismaStateStore;
  let idempotency: PrismaIdempotencyLedger;
  let outbox: PrismaOutboxStore;
  let policy: PrismaMembershipPolicy;
  let storage: TmpFsStorage;
  let clock: FixedClock;
  let dispatcher: PanelDispatcher;

  const ctx = (actor: string, tenantId: string, role: string, locale = 'en-US'): RequestContext =>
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
      locale,
      timezone: 'America/New_York',
      currency: 'USD',
      clock,
    });

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-prisma-test-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    process.env.DATABASE_URL = `file:${dbPath}`;
    prisma = new PrismaClient();
    const seed = JSON.parse(fs.readFileSync(path.join(repoRoot, 'protocol/conformance/seed.json'), 'utf8')) as Record<string, unknown>;
    await migrateAndSeedSqliteSchema(prisma, seed);

    clock = new FixedClock('2026-12-22T12:00:00Z');
    persistence = new PrismaPersistenceAdapter(prisma);
    stateStore = new PrismaStateStore(prisma);
    idempotency = new PrismaIdempotencyLedger(persistence);
    outbox = new PrismaOutboxStore(persistence);
    policy = new PrismaMembershipPolicy(prisma);
    storage = new TmpFsStorage(path.join(tmpDir, 'q'), path.join(tmpDir, 'd'));
    dispatcher = new PanelDispatcher(buildReferenceDomainPanel(), persistence, stateStore, idempotency, policy, {
      storage,
      outbox,
    });
  });

  afterEach(async () => {
    await prisma.$disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('passes all 15 conformance scenarios (SCN-01..SCN-15) against real SQLite + Prisma', async () => {
    const acmeViewer = ctx('u-viewer', 't-acme', 'viewer');
    const acmeMgr = ctx('u-manager', 't-acme', 'manager');
    const acmeAdmin = ctx('u-admin', 't-acme', 'admin');

    // SCN-01
    const s1Boot = await dispatcher.bootstrap(acmeViewer, 'customers.list');
    await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'req-scn01-1', panel_id: 'admin',
      instance_id: s1Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'table.query', target_id: 'customers/table',
      payload: { search: 'Alex Rivera', sort: 'name', direction: 'asc', page: 1, per_page: 10 },
    });
    const s1Snap = (await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'req-scn01-r', panel_id: 'admin',
      instance_id: s1Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'resync', target_id: 'customers/table', payload: {},
    })).snapshot as Record<string, any>;
    expect(s1Snap.table.rows).toHaveLength(1);
    expect(s1Snap.table.rows[0].id).toBe('c-1');
    expect(s1Snap.table.rows[0].cells.tax_id.raw).toBeUndefined();
    expect(s1Snap.table.rows[0].cells.credit_limit.display).toBe('$1,234.57');

    // SCN-02
    const s2Boot = await dispatcher.bootstrap(acmeMgr, 'customers.create');
    const s2Upd = await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn02-1', panel_id: 'admin',
      instance_id: s2Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'field.update', target_id: 'form/country_code', edit_seq: 1,
      payload: { value: 'CA' },
    });
    expect((s2Upd.server_mutations as any[])[0].path).toBe('form/notes');
    const s2Create = await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn02-2', panel_id: 'admin',
      instance_id: s2Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'action.call', target_id: 'page/actions/create', idempotency_key: 'idem-scn02-create-1',
      payload: { data: { name: 'Nadia Okafor', email: 'nadia@example.test', country_code: 'CA', credit_limit: '500.00' } },
    });
    expect((s2Create.effects as any[])[1].type).toBe('redirect');
    expect((s2Create.effects as any[])[1].payload.route_id).toBe('customers.edit');
    expect((await outbox.pending('t-acme')).length).toBeGreaterThan(0);

    // SCN-03
    const s3Boot = await dispatcher.bootstrap(acmeAdmin, 'customers.edit', 'c-1');
    await expect(
      dispatcher.dispatch(acmeAdmin, {
        protocol_version: '1.0.0', request_id: 'req-scn03-stale', panel_id: 'admin',
        instance_id: s3Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 999,
        operation: 'action.call', target_id: 'page/actions/save', idempotency_key: 'idem-scn03-save-stale',
        payload: { data: { name: 'Alex Rivera Jr' } },
      }),
    ).rejects.toMatchObject({ errorCode: 'REVISION_CONFLICT' });
    await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'req-scn03-valid', panel_id: 'admin',
      instance_id: s3Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'page/actions/save', idempotency_key: 'idem-scn03-save-1',
      payload: { data: { name: 'Alex Rivera Jr' } },
    });
    const c1After = await prisma.customer.findUniqueOrThrow({ where: { id: 'c-1' } });
    expect(c1After.version).toBe(2);

    // SCN-04
    const s4Boot = await dispatcher.bootstrap(acmeViewer, 'orders.list');
    await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'req-scn04-1', panel_id: 'admin',
      instance_id: s4Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'table.query', target_id: 'orders/table',
      payload: { sort: 'customer.name', direction: 'asc', page: 1, per_page: 25 },
    });
    const s4Snap = (await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'req-scn04-r', panel_id: 'admin',
      instance_id: s4Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'resync', target_id: 'orders/table', payload: {},
    })).snapshot as Record<string, any>;
    expect(s4Snap.table.rows[0].cells.order_date.display).toBe('Mar 8, 2026');
    expect(s4Snap.table.rows[0].cells.total_amount.display).toBe('$119.48');

    // SCN-05
    const s5Boot = await dispatcher.bootstrap(acmeMgr, 'orders.create');
    const s5Res = await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn05-1', panel_id: 'admin',
      instance_id: s5Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'page/actions/create', idempotency_key: 'idem-scn05-create-1',
      payload: { data: { customer_id: 'c-3', order_number: 'ORD-1002', status: 'draft', order_date: '2026-12-22' } },
    });
    expect((s5Res.validation_errors as Record<string, unknown>)['data.customer_id']).toBeDefined();

    // SCN-06
    const s6Boot = await dispatcher.bootstrap(acmeMgr, 'orders.edit', 'o-1');
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn06-1', panel_id: 'admin',
      instance_id: s6Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'page/actions/save', idempotency_key: 'idem-scn06-save-1',
      payload: { data: { status: 'pending', tenant_id: 't-beta', total_amount: '0.01' } },
    });
    const o1After = await prisma.order.findUniqueOrThrow({ where: { id: 'o-1' } });
    expect(o1After.tenant_id).toBe('t-acme');
    expect(Number(o1After.total_amount)).toBeCloseTo(119.48, 2);

    // SCN-07
    const s7Boot = await dispatcher.bootstrap(acmeViewer, 'orders.view', 'o-1');
    const s7Schema = (s7Boot.snapshot as any).schema as Array<Record<string, any>>;
    const s7Total = s7Schema.find((n) => n.name === 'total_amount');
    expect(s7Total?.formatted.display).toBe('$119.48');

    // SCN-08
    const s8Boot = await dispatcher.bootstrap(acmeMgr, 'orders.edit', 'o-1');
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn08-1', panel_id: 'admin',
      instance_id: s8Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'repeater.reorder', target_id: 'form/order_items#oi-1/variants',
      payload: { ordered_keys: ['v-2', 'v-1'] },
    });
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn08-2', panel_id: 'admin',
      instance_id: s8Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'repeater.add', target_id: 'form/order_items#oi-1/variants', payload: {},
    });
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn08-3', panel_id: 'admin',
      instance_id: s8Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 3,
      operation: 'repeater.delete', target_id: 'form/order_items', payload: { item_id: 'oi-2' },
    });
    const s8Snap = (await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn08-r', panel_id: 'admin',
      instance_id: s8Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 4,
      operation: 'resync', target_id: 'form', payload: {},
    })).snapshot as Record<string, any>;
    expect(s8Snap.fields['form/total_amount']).toBe('99.9800');

    // SCN-09
    const s9Boot = await dispatcher.bootstrap(acmeViewer, 'products.list');
    await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'req-scn09-1', panel_id: 'admin',
      instance_id: s9Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'table.query', target_id: 'products/table',
      payload: {
        query_builder: {
          combinator: 'and',
          rules: [
            { constraint: 'status', operator: 'equals', value: 'active' },
            { constraint: 'unit_price', operator: 'gte', value: '20.00' },
          ],
        },
        sort: 'sort_order', direction: 'asc',
      },
    });
    const s9Snap = (await dispatcher.dispatch(acmeViewer, {
      protocol_version: '1.0.0', request_id: 'req-scn09-r', panel_id: 'admin',
      instance_id: s9Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'resync', target_id: 'products/table', payload: {},
    })).snapshot as Record<string, any>;
    expect(s9Snap.table.rows).toHaveLength(1);
    expect(s9Snap.table.rows[0].id).toBe('p-1');

    // SCN-10
    const s10Boot = await dispatcher.bootstrap(acmeMgr, 'products.edit', 'p-1');
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn10-1', panel_id: 'admin',
      instance_id: s10Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'relations/tags/actions/attach', idempotency_key: 'idem-scn10-attach-1',
      payload: { record_id: 'tag-2', pivot: { sort_order: 2 } },
    });
    await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn10-2', panel_id: 'admin',
      instance_id: s10Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'action.call', target_id: 'relations/tags/actions/detach', idempotency_key: 'idem-scn10-detach-1',
      payload: { record_id: 'tag-1' },
    });
    const ptRows = await prisma.productTag.findMany({ where: { product_id: 'p-1' } });
    expect(ptRows.map((r) => r.tag_id)).toEqual(['tag-2']);

    // SCN-11
    const s11Boot = await dispatcher.bootstrap(acmeMgr, 'orders.list');
    const s11Res = await dispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-scn11-1', panel_id: 'admin',
      instance_id: s11Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'orders/table/bulk/approve', idempotency_key: 'idem-scn11-bulk-1',
      payload: { selected_ids: ['o-1', 'o-2'] },
    });
    expect((s11Res.effects as any[])[0].payload.title).toBe('Approved 1 of 2 selected records');

    // SCN-12
    const s12Boot = await dispatcher.bootstrap(acmeAdmin, 'dashboard/widgets/revenue-stats');
    expect((s12Boot.snapshot as any).widget.data.stats.total_revenue.display).toBe('$119.48');

    // SCN-13
    const s13Boot = await dispatcher.bootstrap(acmeAdmin, 'dashboard');
    const s13Res = await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'req-scn13-1', panel_id: 'admin',
      instance_id: s13Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'search.query', target_id: 'panel/global-search',
      payload: { query: 'Alex Rivera', limit_per_resource: 5 },
    });
    expect((s13Res.effects as any[])[0].payload.results.customers.map((c: any) => c.id)).toEqual(['c-1']);

    // SCN-14
    const s14Boot = await dispatcher.bootstrap(acmeAdmin, 'orders.edit', 'o-1');
    const s14Grant = await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'req-scn14-1', panel_id: 'admin',
      instance_id: s14Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'upload.grant', target_id: 'form/rich_notes_ast', idempotency_key: 'idem-scn14-grant-1',
      payload: { filename: '../../evil.svg', declared_size: 512, declared_mime: 'image/png' },
    });
    expect(String((s14Grant.effects as any[])[0].payload.grant.object_key)).not.toContain('..');
    const s14Save = await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'req-scn14-2', panel_id: 'admin',
      instance_id: s14Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'action.call', target_id: 'page/actions/save', idempotency_key: 'idem-scn14-save-1',
      payload: { data: { rich_notes_ast: { type: 'doc', content: [{ type: 'attachmentImage', attrs: { attachment_id: 'att-2' } }] } } },
    });
    expect((s14Save.validation_errors as any)['data.rich_notes_ast']).toEqual(['Referenced attachment is unauthorized.']);

    // SCN-15
    const s15Boot = await dispatcher.bootstrap(acmeAdmin, 'dashboard');
    const s15Switch = await dispatcher.dispatch(acmeAdmin, {
      protocol_version: '1.0.0', request_id: 'req-scn15-1', panel_id: 'admin',
      instance_id: s15Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'panel/tenant-menu/switch', idempotency_key: 'idem-scn15-switch-1',
      payload: { target_tenant_slug: 'beta-south' },
    });
    expect((s15Switch.effects as any[])[0].payload.url).toBe('/admin/team/beta-south');
    await expect(
      dispatcher.dispatch(acmeAdmin, {
        protocol_version: '1.0.0', request_id: 'req-scn15-2', panel_id: 'admin',
        instance_id: s15Boot.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
        operation: 'table.query', target_id: 'customers/table', payload: {},
      }),
    ).rejects.toMatchObject({ errorCode: 'FORBIDDEN' });
  });

  it('recovers deterministically from FLT-03 post-commit crash, FLT-05 forged instance, and upload GC races', async () => {
    const acmeMgr = ctx('u-manager', 't-acme', 'manager');
    const betaMgr = ctx('u-beta-manager', 't-beta', 'manager');

    let crashOnce = true;
    const crashDispatcher = new PanelDispatcher(buildReferenceDomainPanel(), persistence, stateStore, idempotency, policy, {
      storage,
      outbox,
      afterDbCommitHook: async () => {
        if (crashOnce) {
          crashOnce = false;
          throw new Error('FLT-03 simulated crash after DB commit');
        }
      },
    });

    const boot = await crashDispatcher.bootstrap(acmeMgr, 'customers.create');
    await expect(
      crashDispatcher.dispatch(acmeMgr, {
        protocol_version: '1.0.0', request_id: 'req-flt03-1', panel_id: 'admin',
        instance_id: boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
        operation: 'action.call', target_id: 'page/actions/create', idempotency_key: 'idem-flt03-create',
        payload: { data: { name: 'Crash Survivor', email: 'crash@example.test', country_code: 'US', credit_limit: '250.00' } },
      }),
    ).rejects.toThrow('FLT-03 simulated crash after DB commit');

    // Retry with same idempotency_key returns stored outcome without creating a duplicate row
    const replay = await crashDispatcher.dispatch(acmeMgr, {
      protocol_version: '1.0.0', request_id: 'req-flt03-retry', panel_id: 'admin',
      instance_id: boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'action.call', target_id: 'page/actions/create', idempotency_key: 'idem-flt03-create',
      payload: { data: { name: 'Crash Survivor', email: 'crash@example.test', country_code: 'US', credit_limit: '250.00' } },
    });
    expect(replay.effects).toBeDefined();
    const createdRows = await prisma.customer.findMany({ where: { email: 'crash@example.test' } });
    expect(createdRows).toHaveLength(1);

    // FLT-05 cross-tenant instance hijack blocked
    await expect(
      dispatcher.dispatch(betaMgr, {
        protocol_version: '1.0.0', request_id: 'req-flt05', panel_id: 'admin',
        instance_id: boot.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
        operation: 'resync', target_id: 'form', payload: {},
      }),
    ).rejects.toMatchObject({ errorCode: 'FORBIDDEN' });

    // Upload lease GC expires old unattached quarantine upload
    const uploadSvc = new UploadLifecycleService(persistence, storage, idempotency);
    const g = await uploadSvc.initiateGrant(acmeMgr, 'note.png', 4, 'image/png', 60);
    const grantId = String(g.id);
    await uploadSvc.uploadToQuarantine(acmeMgr, grantId, new Uint8Array([1, 2, 3, 4]));
    await prisma.attachment.update({
      where: { id: grantId },
      data: { expires_at: '2026-12-22T11:00:00Z' },
    });
    const freshRow = await prisma.attachment.findUniqueOrThrow({ where: { id: grantId } });
    const expired = await uploadSvc.sweepExpiredQuarantine(acmeMgr, [freshRow as unknown as Record<string, unknown>]);
    expect(expired).toEqual([grantId]);
    const attAfter = await prisma.attachment.findUniqueOrThrow({ where: { id: grantId } });
    expect(attAfter.state).toBe('expired');
  });
});
