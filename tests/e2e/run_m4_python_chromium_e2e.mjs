import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/zisun/.nvm/versions/node/v24.10.0/lib/node_modules/playwright');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m4-py-e2e-'));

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
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Python server failed to start at ${url}`);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] M4 Python E2E: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] M4 Python E2E: ${name} ${detail}`);
  }
}

const htmlPort = await getFreePort();
const reactPort = await getFreePort();
const basePath = '/admin-proxy';

const spawnDj = (port, mode, sub) =>
  spawn(
    'uv',
    ['run', '--no-project', '--with', 'django>=6.0,<7', '--with', 'babel>=2.16', '--with', 'asgiref>=3.11', '--with', 'uvicorn>=0.40', 'python', path.join(repoRoot, 'examples/django-m4/server.py')],
    {
      cwd: repoRoot,
      env: { ...process.env, PORT: String(port), PANEL_SUITE_BASE_PATH: basePath, PANEL_SUITE_MODE: mode, PANEL_SUITE_DB: path.join(tmpDir, `${sub}.sqlite`), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, `${sub}-storage`), PANEL_SUITE_FIXED_CLOCK: '1' },
      stdio: 'ignore',
    },
  );

const htmlProc = spawnDj(htmlPort, 'html', 'html');
const reactProc = spawnDj(reactPort, 'react', 'react');

let browser;
try {
  const htmlBase = `http://127.0.0.1:${htmlPort}${basePath}`;
  const reactBase = `http://127.0.0.1:${reactPort}${basePath}`;
  await Promise.all([waitForServer(`${htmlBase}/health/live`), waitForServer(`${reactBase}/health/live`)]);

  const executablePath = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath });

  for (const host of [
    { name: 'ui-html@django', base: htmlBase, csrf: 'm4-django-csrf-token' },
    { name: 'ui-react@django', base: reactBase, csrf: '' },
  ]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`${host.base}/?user=u-admin&tenant=acme-north&route=dashboard`);
    await page.waitForSelector('[data-testid="page-view"]');
    const dashText = await page.textContent('[data-testid="page-view"]');
    check(`${host.name}: Dashboard + lazy Revenue Stats widget renders`, dashText.includes('Dashboard') && dashText.includes('Revenue Stats'));

    await page.goto(`${host.base}/?user=u-viewer&tenant=acme-north&route=customers.list`);
    await page.waitForSelector('[data-testid="table-view"]');
    const taxMasked = (await page.textContent('[data-testid="cell-c-1-tax_id"]')).trim();
    const creditDisp = (await page.textContent('[data-testid="cell-c-1-credit_limit"]')).trim();
    check(`${host.name}: SCN-01 masked tax_id and formatted $1,234.57`, taxMasked === '***-001' && creditDisp === '$1,234.57', `tax=${taxMasked}, credit=${creditDisp}`);

    await page.goto(`${host.base}/?user=u-viewer&tenant=acme-north&route=orders.list`);
    await page.waitForSelector('[data-testid="cell-o-1-order_date"]');
    const orderDate = (await page.textContent('[data-testid="cell-o-1-order_date"]')).trim();
    const orderTotal = (await page.textContent('[data-testid="cell-o-1-total_amount"]')).trim();
    check(`${host.name}: SCN-04 Order list date + currency formatting`, orderDate === 'Mar 8, 2026' && orderTotal === '$119.48');

    const flow = await page.evaluate(async ({ base, csrf }) => {
      const headers = (user, tenant, locale = 'en-US') => ({
        'Content-Type': 'application/json',
        'X-Panel-User': user,
        'X-Panel-Tenant': tenant,
        'X-Panel-Locale': locale,
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      });
      async function boot(route, recordId, user, tenant, locale = 'en-US') {
        const q = new URLSearchParams({ route, user, tenant, locale });
        if (recordId) q.set('record_id', recordId);
        const r = await fetch(`${base}/panels/admin/bootstrap?${q}`, { headers: headers(user, tenant, locale) });
        return { status: r.status, body: await r.json() };
      }
      async function send(user, tenant, inst, rev, op, target, payload, idem, locale = 'en-US') {
        const r = await fetch(`${base}/panels/admin/intents`, {
          method: 'POST',
          headers: headers(user, tenant, locale),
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

      const b2 = await boot('customers.create', null, 'u-manager', 'acme-north');
      const u2 = await send('u-manager', 'acme-north', b2.body.instance_id, 1, 'field.update', 'form/country_code', { value: 'CA' });
      const c2 = await send('u-manager', 'acme-north', b2.body.instance_id, 2, 'action.call', 'page/actions/create', {
        data: { name: 'Browser Python Customer', email: 'bpy@example.test', country_code: 'CA', credit_limit: '750.50' },
      }, 'idem-e2e-py-create');

      const bAr = await boot('customers.create', null, 'u-beta-only', 'beta-south', 'ar-EG');
      const cAr = await send('u-beta-only', 'beta-south', bAr.body.instance_id, 1, 'action.call', 'page/actions/create', {
        data: { name: 'Beta Arabic', email: 'beta-ar-py@example.test', country_code: 'DE', credit_limit: '١٬٢٣٤٫٥٦' },
      }, 'idem-e2e-py-ar', 'ar-EG');

      const b8 = await boot('orders.edit', 'o-1', 'u-manager', 'acme-north');
      await send('u-manager', 'acme-north', b8.body.instance_id, 1, 'repeater.delete', 'form/order_items', { item_id: 'oi-2' });
      const r8 = await send('u-manager', 'acme-north', b8.body.instance_id, 2, 'resync', 'form', {});

      return {
        reactiveHook: u2.body.server_mutations?.[0]?.path === 'form/notes',
        createdOk: c2.status === 200 && c2.body.effects?.[1]?.payload?.route_id === 'customers.edit',
        arRoundTripOk: cAr.status === 200 && Number(cAr.body.patch?.find((p) => p.path === '/fields/form~1credit_limit')?.value) === 1234.56,
        repeaterTotalOk: r8.body.snapshot?.fields?.['form/total_amount'] === '99.9800',
      };
    }, { base: host.base, csrf: host.csrf });

    check(`${host.name}: reactive hooks, create, ar-EG round-trip & repeater work in Chromium`, Object.values(flow).every(Boolean), JSON.stringify(flow));
    check(`${host.name}: zero page/CSP runtime errors in Chromium`, pageErrors.length === 0, JSON.stringify(pageErrors));
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  htmlProc.kill('SIGTERM');
  reactProc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM4 Python Chromium E2E Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
