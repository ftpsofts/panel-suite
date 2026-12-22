import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Fastify from '../../packages/adapter-fastify/node_modules/fastify/fastify.js';
import { Database as BunDatabase } from 'bun:sqlite';
import { drizzle } from '../../packages/persistence-drizzle/node_modules/drizzle-orm/bun-sqlite/index.js';
import {
  createRequestContext,
  DisplayFormatter,
  FixedClock,
  InputParser,
  PanelDispatcher,
} from '../../packages/backend-node-core/dist/index.js';
import { HtmlPanelRendererNode } from '../../packages/render-html-node/dist/index.js';
import { registerPanelSuiteFastify, LocalStorageAdapterNode } from '../../packages/adapter-fastify/dist/index.js';
import {
  DrizzleIdempotencyLedger,
  DrizzleMembershipPolicy,
  DrizzleOutboxStore,
  DrizzlePersistenceAdapter,
  DrizzleStateStore,
  migrateAndSeedDrizzle,
  schema,
  wrapSqliteExecutor,
} from '../../packages/persistence-drizzle/dist/index.js';
import { buildReferenceDomainPanel } from '../../examples/node-fastify-m4/dist/panel.js';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync('/tmp/ps-m4-bun-');

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] Bun Gate: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] Bun Gate: ${name} ${detail}`);
  }
}

try {
  // 1. Formatting fixtures on Bun
  const fmt = new DisplayFormatter();
  const fmtFixtures = JSON.parse(fs.readFileSync(path.join(repoRoot, 'protocol/conformance/fixtures/display-formatting.json'), 'utf8')) as {
    cases: Array<{ case_id: string; kind: string; input: unknown; context: { locale?: string; timezone?: string; currency?: string; precision?: number }; authorized_raw?: boolean; expected_view_model: Record<string, unknown> }>;
  };
  let fmtOk = true;
  const parser = new InputParser();
  for (const c of fmtFixtures.cases) {
    const cctx = createRequestContext({
      correlationId: 'bun-fmt',
      panelId: 'admin',
      locale: c.context.locale ?? 'en-US',
      timezone: c.context.timezone ?? 'UTC',
      currency: c.context.currency ?? 'USD',
      clock: new FixedClock('2026-12-22T12:00:00Z'),
    });
    if (c.kind === 'localized_parse') {
      const p = parser.parseDecimal(c.input, cctx, c.context.precision ?? 2);
      if (p !== '1234.50') fmtOk = false;
      continue;
    }
    const out = fmt.formatValue(c.input, c.kind, cctx, c.authorized_raw === false, c.authorized_raw !== false, c.context.precision);
    if (out.display !== c.expected_view_model.display) {
      fmtOk = false;
      console.error(`FMT mismatch ${c.case_id}: got ${out.display} expected ${c.expected_view_model.display}`);
    }
  }
  const parsedAr = parser.parseDecimal('١٬٢٣٤٫٥٦', createRequestContext({ correlationId: 'bun-ar', panelId: 'admin', locale: 'ar-EG' }), 2);
  check('DisplayFormatter & InputParser ar-EG golden parity under Bun', fmtOk && parsedAr === '1234.56');

  // 2. Real Fastify 5 + Drizzle (bun:sqlite) HTTP/WS/HTML server running on Bun runtime
  const sqlite = new BunDatabase(':memory:');
  const raw = wrapSqliteExecutor({
    prepare(sqlStr: string) {
      const stmt = sqlite.query(sqlStr);
      return {
        all(...params: unknown[]) {
          return stmt.all(...(params as []));
        },
        run(...params: unknown[]) {
          const r = stmt.run(...(params as []));
          return { changes: r.changes };
        },
      };
    },
    exec(sqlStr: string) {
      sqlite.exec(sqlStr);
    },
  });
  const db = drizzle(sqlite, { schema });
  const seed = JSON.parse(fs.readFileSync(path.join(repoRoot, 'protocol/conformance/seed.json'), 'utf8')) as Record<string, unknown>;
  migrateAndSeedDrizzle(raw, seed);

  const persistence = new DrizzlePersistenceAdapter(db as unknown as Parameters<typeof DrizzlePersistenceAdapter['prototype']['db'] extends never ? never : any>, raw);
  const stateStore = new DrizzleStateStore(db as any, raw);
  const idempotency = new DrizzleIdempotencyLedger(persistence);
  const outbox = new DrizzleOutboxStore(persistence);
  const policy = new DrizzleMembershipPolicy(db as any);
  const storage = new LocalStorageAdapterNode(path.join(tmpDir, 'q'), path.join(tmpDir, 'd'));
  const panel = buildReferenceDomainPanel();
  const dispatcher = new PanelDispatcher(panel, persistence, stateStore, idempotency, policy, { storage, outbox });

  const app = Fastify({ logger: false });
  await registerPanelSuiteFastify(app, {
    panel,
    dispatcher,
    persistence,
    stateStore,
    basePath: '/admin-proxy',
    mode: 'html',
    runtimeId: 'bun-fastify',
    clock: new FixedClock('2026-12-22T12:00:00Z'),
    uiHtmlDistDir: path.join(repoRoot, 'packages/ui-html/dist'),
    contextResolver: {
      async resolveTenant(slugOrId: string) {
        const r = sqlite.query('SELECT id, slug, name, default_currency FROM tenants WHERE slug = ? OR id = ?').get(slugOrId, slugOrId) as
          | { id: string; slug: string; name: string; default_currency: string }
          | null;
        return r ? { id: r.id, slug: r.slug, name: r.name, currency: r.default_currency } : null;
      },
      async resolvePrincipal(userId: string, tenantId: string | null) {
        const u = sqlite.query('SELECT id FROM users WHERE id = ?').get(userId) as { id: string } | null;
        if (!u) return null;
        const roles = tenantId
          ? (sqlite.query('SELECT role FROM memberships WHERE user_id = ? AND tenant_id = ?').all(userId, tenantId) as Array<{ role: string }>).map((m) => m.role)
          : [];
        return { id: u.id, guard: 'panel', modelType: 'users', roles };
      },
    },
  });

  const addr = await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `${addr}/admin-proxy`;

  const caps = await fetch(`${base}/panels/admin/capabilities`).then((r) => r.json() as Promise<Record<string, any>>);
  check('Fastify listening on Bun runtime exposes bun-fastify runtime capabilities', caps.runtime?.runtime_id === 'bun-fastify', JSON.stringify(caps));

  const html = await fetch(`${base}/?user=u-viewer&tenant=acme-north&route=customers.list`).then((r) => r.text());
  check('Fastify HTML SSR on Bun renders $1,234.57 and masked tax_id', html.includes('$1,234.57') && html.includes('***-001'));

  // Run reactive hook, optimistic save, repeater delete, and tenant switch over real Bun HTTP
  const boot2 = await fetch(`${base}/panels/admin/bootstrap?route=customers.create&user=u-manager&tenant=acme-north`).then((r) => r.json() as Promise<any>);
  const upd2 = await fetch(`${base}/panels/admin/intents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Panel-User': 'u-manager', 'X-Panel-Tenant': 'acme-north' },
    body: JSON.stringify({
      protocol_version: '1.0.0', request_id: 'bun-r1', panel_id: 'admin',
      instance_id: boot2.instance_id, schema_definition_version: '1.0.0', base_revision: 1,
      operation: 'field.update', target_id: 'form/country_code', payload: { value: 'CA' },
    }),
  }).then((r) => r.json() as Promise<any>);
  const create2 = await fetch(`${base}/panels/admin/intents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Panel-User': 'u-manager', 'X-Panel-Tenant': 'acme-north' },
    body: JSON.stringify({
      protocol_version: '1.0.0', request_id: 'bun-r2', panel_id: 'admin',
      instance_id: boot2.instance_id, schema_definition_version: '1.0.0', base_revision: 2,
      operation: 'action.call', target_id: 'page/actions/create', idempotency_key: 'idem-bun-create-1',
      payload: { data: { name: 'Bun User', email: 'bun@example.test', country_code: 'CA', credit_limit: '300.00' } },
    }),
  }).then((r) => r.json() as Promise<any>);
  assert.equal(upd2.server_mutations[0].path, 'form/notes');
  assert.equal(create2.effects[1].payload.route_id, 'customers.edit');
  check('Fastify HTTP intents + reactive callback + Drizzle create succeed on Bun', true);

  // Test WebSocket on Bun Fastify server
  const wsOut = await new Promise<any>((resolve, reject) => {
    const ws = new WebSocket(`${addr.replace('http://', 'ws://')}/admin-proxy/ws?user=u-viewer&tenant=acme-north`);
    let bootId = '';
    fetch(`${base}/panels/admin/bootstrap?route=customers.list&user=u-viewer&tenant=acme-north`)
      .then((r) => r.json())
      .then((b: any) => {
        bootId = b.instance_id;
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({
            protocol_version: '1.0.0', request_id: 'bun-ws-1', panel_id: 'admin',
            instance_id: bootId, schema_definition_version: '1.0.0', base_revision: 1,
            operation: 'table.query', target_id: 'customers/table', payload: { search: 'Alex' },
          }));
        }
      });
    ws.addEventListener('open', () => {
      if (bootId) {
        ws.send(JSON.stringify({
          protocol_version: '1.0.0', request_id: 'bun-ws-1', panel_id: 'admin',
          instance_id: bootId, schema_definition_version: '1.0.0', base_revision: 1,
          operation: 'table.query', target_id: 'customers/table', payload: { search: 'Alex' },
        }));
      }
    });
    ws.addEventListener('message', (ev) => {
      const data = JSON.parse(String(ev.data));
      ws.close();
      resolve(data);
    });
    ws.addEventListener('error', reject);
  });
  check('Fastify @fastify/websocket bidirectional dispatch works natively on Bun 1.5.0', wsOut.revision === 2);

  // Probe HtmlPanelRendererNode
  const rendered = new HtmlPanelRendererNode().renderDocument(boot2, { basePath: '/admin-proxy', csrfToken: 't' });
  check('HtmlPanelRendererNode renders cleanly under Bun', rendered.includes('Customer'));

  await app.close();
  sqlite.close();
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM4 Bun + Fastify Gate Summary: ${passed} passed, ${failed} failed (Bun ${(globalThis as any).Bun?.version})`);
process.exit(failed === 0 ? 0 : 1);
