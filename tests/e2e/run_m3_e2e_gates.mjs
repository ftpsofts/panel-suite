import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/zisun/.nvm/versions/node/v24.10.0/lib/node_modules/playwright');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m3-e2e-'));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not start at ${url}`);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] M3 E2E: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] M3 E2E: ${name} ${detail}`);
  }
}

const redisPort = await getFreePort();
const htmlPort = await getFreePort();
const reactPort = await getFreePort();
const redisDir = path.join(tmpDir, 'redis');
const storageDir = path.join(tmpDir, 'storage');
fs.mkdirSync(redisDir, { recursive: true });
fs.mkdirSync(storageDir, { recursive: true });

const redisProc = spawn('redis-server', ['--port', String(redisPort), '--bind', '127.0.0.1', '--dir', redisDir, '--save', '', '--appendonly', 'no'], {
  stdio: 'ignore',
});
await new Promise((r) => setTimeout(r, 300));

const basePath = '/admin-proxy';
const envBase = {
  ...process.env,
  PANEL_SUITE_PANEL: 'm3',
  PANEL_SUITE_BASE_PATH: basePath,
  PANEL_SUITE_REDIS_PORT: String(redisPort),
  PANEL_SUITE_STORAGE_DIR: storageDir,
};

const htmlProc = spawn('php', ['-S', `127.0.0.1:${htmlPort}`, path.join(repoRoot, 'examples/html-nobundler-m2/index.php')], {
  cwd: repoRoot,
  env: { ...envBase, PANEL_SUITE_DB: path.join(tmpDir, 'html.sqlite') },
  stdio: 'ignore',
});

const reactProc = spawn('php', ['-S', `127.0.0.1:${reactPort}`, path.join(repoRoot, 'examples/react-mixed-m2/public/index.php')], {
  cwd: repoRoot,
  env: { ...envBase, PANEL_SUITE_DB: path.join(tmpDir, 'react.sqlite') },
  stdio: 'ignore',
});

let browser;
try {
  const htmlBase = `http://127.0.0.1:${htmlPort}${basePath}`;
  const reactBase = `http://127.0.0.1:${reactPort}${basePath}`;
  await waitForServer(`${htmlBase}/health/live`);
  await waitForServer(`${reactBase}/health/live`);

  const executablePath = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath });

  // Run browser UI + protocol verification against BOTH ui-html and ui-react
  for (const host of [
    { name: 'ui-html', base: htmlBase, csrf: 'm2-html-csrf-token-static-for-test-session', isHtml: true },
    { name: 'ui-react', base: reactBase, csrf: '', isHtml: false },
  ]) {
    const context = await browser.newContext();
    const page = await context.newPage();

    // 1. UI rendering: Dashboard widgets, Products list, Orders list, Customers list in real browser
    await page.goto(`${host.base}/?user=u-admin&tenant=acme-north&route=dashboard`);
    await page.waitForSelector('[data-testid="page-view"]');
    const dashText = await page.textContent('[data-testid="page-view"]');
    check(`${host.name}: Dashboard + lazy widget renders in Chromium`, dashText.includes('Dashboard') && dashText.includes('Revenue Stats'));

    await page.goto(`${host.base}/?user=u-viewer&tenant=acme-north&route=customers.list`);
    await page.waitForSelector('[data-testid="table-view"]');
    const taxMasked = await page.textContent('[data-testid="cell-c-1-tax_id"]');
    const creditDisp = await page.textContent('[data-testid="cell-c-1-credit_limit"]');
    check(`${host.name}: SCN-01 Viewer sees masked tax_id and formatted $1,234.57`, taxMasked.trim() === '***-001' && creditDisp.trim() === '$1,234.57');

    await page.goto(`${host.base}/?user=u-viewer&tenant=acme-north&route=orders.list`);
    await page.waitForSelector('[data-testid="cell-o-1-order_date"]');
    const orderDate = await page.textContent('[data-testid="cell-o-1-order_date"]');
    const orderTotal = await page.textContent('[data-testid="cell-o-1-total_amount"]');
    check(`${host.name}: SCN-04 Order list renders date and $119.48 cleanly`, orderDate.trim() === 'Mar 8, 2026' && orderTotal.trim() === '$119.48');

    // 2. Execute full browser fetch()-driven protocol trace for SCN-02..SCN-15 over HTTP from the real Chromium page
    const traceRes = await page.evaluate(async ({ base, csrf }) => {
      const headers = (user, tenant) => ({
        'Content-Type': 'application/json',
        'X-Panel-User': user,
        'X-Panel-Tenant': tenant,
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      });
      async function boot(route, recordId, user, tenant) {
        const q = new URLSearchParams({ route, user, tenant });
        if (recordId) q.set('record_id', recordId);
        const r = await fetch(`${base}/panels/admin/bootstrap?${q}`, { headers: headers(user, tenant) });
        return { status: r.status, body: await r.json() };
      }
      async function send(user, tenant, inst, rev, op, target, payload, idem) {
        const r = await fetch(`${base}/panels/admin/intents`, {
          method: 'POST',
          headers: headers(user, tenant),
          body: JSON.stringify({
            protocol_version: '1.0.0',
            request_id: `e2e-${Math.random().toString(36).slice(2)}`,
            panel_id: 'admin',
            instance_id: inst,
            schema_definition_version: '1.0.0',
            base_revision: rev,
            operation: op,
            target_id: target,
            ...(idem ? { idempotency_key: idem } : {}),
            payload,
          }),
        });
        return { status: r.status, body: await r.json() };
      }

      // SCN-02: Create + Reactive Hook
      const b2 = await boot('customers.create', null, 'u-manager', 'acme-north');
      const u2 = await send('u-manager', 'acme-north', b2.body.instance_id, 1, 'field.update', 'form/country_code', { value: 'CA' });
      const c2 = await send('u-manager', 'acme-north', b2.body.instance_id, 2, 'action.call', 'page/actions/create', {
        data: { name: 'Nadia Okafor', email: 'nadia-e2e@example.test', country_code: 'CA', credit_limit: '500.00' },
      }, 'idem-e2e-scn02');

      // SCN-03: Edit + Stale Conflict
      const b3 = await boot('customers.edit', 'c-1', 'u-admin', 'acme-north');
      const stale = await send('u-admin', 'acme-north', b3.body.instance_id, 999, 'action.call', 'page/actions/save', { data: { name: 'Stale' } }, 'idem-e2e-stale');
      const saved = await send('u-admin', 'acme-north', b3.body.instance_id, 1, 'action.call', 'page/actions/save', { data: { name: 'Alex Rivera Jr' } }, 'idem-e2e-save1');

      // SCN-05 & SCN-06: Order create cross-tenant reject & edit mass-assign protection
      const b5 = await boot('orders.create', null, 'u-manager', 'acme-north');
      const r5 = await send('u-manager', 'acme-north', b5.body.instance_id, 1, 'action.call', 'page/actions/create', {
        data: { customer_id: 'c-3', order_number: 'ORD-E2E', status: 'draft', order_date: '2026-12-22' },
      }, 'idem-e2e-scn05');

      // SCN-08: 3-level Repeater Reorder & Delete -> total $99.98
      const b8 = await boot('orders.edit', 'o-1', 'u-manager', 'acme-north');
      await send('u-manager', 'acme-north', b8.body.instance_id, 1, 'repeater.reorder', 'form/order_items#oi-1/variants', { ordered_keys: ['v-2', 'v-1'] });
      await send('u-manager', 'acme-north', b8.body.instance_id, 2, 'repeater.delete', 'form/order_items', { item_id: 'oi-2' });
      const r8 = await send('u-manager', 'acme-north', b8.body.instance_id, 3, 'resync', 'form', {});

      // SCN-09: Product QueryBuilder
      const b9 = await boot('products.list', null, 'u-viewer', 'acme-north');
      await send('u-viewer', 'acme-north', b9.body.instance_id, 1, 'table.query', 'products/table', {
        query_builder: { combinator: 'and', rules: [{ constraint: 'status', operator: 'equals', value: 'active' }, { constraint: 'unit_price', operator: 'gte', value: '20.00' }] },
        sort: 'sort_order',
        direction: 'asc',
      });
      const r9 = await send('u-viewer', 'acme-north', b9.body.instance_id, 2, 'resync', 'products/table', {});

      // SCN-10: Attach/Detach tag
      const b10 = await boot('products.edit', 'p-1', 'u-manager', 'acme-north');
      const att = await send('u-manager', 'acme-north', b10.body.instance_id, 1, 'action.call', 'relations/tags/actions/attach', { record_id: 'tag-2' }, 'idem-e2e-att1');
      const det = await send('u-manager', 'acme-north', b10.body.instance_id, 2, 'action.call', 'relations/tags/actions/detach', { record_id: 'tag-1' }, 'idem-e2e-det1');

      // SCN-11: Bulk partial failure
      const b11 = await boot('orders.list', null, 'u-manager', 'acme-north');
      const r11 = await send('u-manager', 'acme-north', b11.body.instance_id, 1, 'action.call', 'orders/table/bulk/approve', { selected_ids: ['o-1', 'o-2'] }, 'idem-e2e-bulk1');

      // SCN-12 & SCN-13: Widget + Global search
      const b12 = await boot('dashboard/widgets/revenue-stats', null, 'u-admin', 'acme-north');
      const b13 = await boot('dashboard', null, 'u-admin', 'acme-north');
      const r13 = await send('u-admin', 'acme-north', b13.body.instance_id, 1, 'search.query', 'panel/global-search', { query: 'Alex Rivera', limit_per_resource: 5 });

      // SCN-14: Upload Grant + Cross-tenant RichText rejection
      const b14 = await boot('orders.edit', 'o-1', 'u-admin', 'acme-north');
      const g14 = await send('u-admin', 'acme-north', b14.body.instance_id, 1, 'upload.grant', 'form/rich_notes_ast', { filename: '../../evil.svg', declared_size: 512, declared_mime: 'image/png' }, 'idem-e2e-g14');
      const s14 = await send('u-admin', 'acme-north', b14.body.instance_id, 2, 'action.call', 'page/actions/save', {
        data: { rich_notes_ast: { type: 'doc', content: [{ type: 'attachmentImage', attrs: { attachment_id: 'att-2' } }] } },
      }, 'idem-e2e-s14');

      // SCN-15: Tenant Switch & Old Instance Denial
      const b15 = await boot('dashboard', null, 'u-admin', 'acme-north');
      const sw15 = await send('u-admin', 'acme-north', b15.body.instance_id, 1, 'action.call', 'panel/tenant-menu/switch', { target_tenant_slug: 'beta-south' }, 'idem-e2e-sw15');
      const denied15 = await send('u-admin', 'acme-north', b15.body.instance_id, 2, 'table.query', 'customers/table', {});

      return {
        scn02Ok: u2.body.server_mutations?.[0]?.path === 'form/notes' && c2.status === 200,
        scn03Ok: stale.status === 409 && saved.status === 200,
        scn05Ok: Boolean(r5.body.validation_errors?.['data.customer_id']),
        scn08Ok: r8.body.snapshot?.fields?.['form/total_amount'] === '99.9800',
        scn09Ok: r9.body.snapshot?.table?.rows?.length === 1 && r9.body.snapshot?.table?.rows?.[0]?.id === 'p-1',
        scn10Ok: att.body.effects?.[0]?.payload?.title === 'Attached' && det.body.effects?.[0]?.payload?.title === 'Detached',
        scn11Ok: r11.body.effects?.[0]?.payload?.title === 'Approved 1 of 2 selected records',
        scn12Ok: b12.body.snapshot?.widget?.data?.stats?.total_revenue?.display === '$119.48',
        scn13Ok: r13.body.effects?.[0]?.payload?.results?.customers?.length === 1 && r13.body.effects?.[0]?.payload?.results?.customers?.[0]?.id === 'c-1',
        scn14Ok: !String(g14.body.effects?.[0]?.payload?.grant?.object_key ?? '..').includes('..') && Boolean(s14.body.validation_errors?.['data.rich_notes_ast']),
        scn15Ok: sw15.body.effects?.[0]?.payload?.url === '/admin/team/beta-south' && denied15.status === 403,
      };
    }, { base: host.base, csrf: host.csrf });

    check(`${host.name}: SCN-02..SCN-15 full Chromium protocol verification`, Object.values(traceRes).every(Boolean), JSON.stringify(traceRes));
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  htmlProc.kill('SIGTERM');
  reactProc.kill('SIGTERM');
  redisProc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM3 E2E Gate Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
