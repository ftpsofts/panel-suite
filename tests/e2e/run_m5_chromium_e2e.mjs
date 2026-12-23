import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/zisun/.nvm/versions/node/v24.10.0/lib/node_modules/playwright');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m5-e2e-'));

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
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`M5 server timed out at ${url}`);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] M5 Chromium E2E: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] M5 Chromium E2E: ${name} ${detail}`);
  }
}

const basePath = '/admin-proxy';
const hostsSpec = [
  { id: 'symfony-html', kind: 'php', script: 'examples/symfony-m5/index.php', mode: 'html', driver: 'ui-html', flat: false },
  { id: 'symfony-react', kind: 'php', script: 'examples/symfony-m5/index.php', mode: 'react', driver: 'ui-react', flat: false },
  { id: 'slim-html', kind: 'php', script: 'examples/slim-m5/index.php', mode: 'html', driver: 'ui-html', flat: false },
  { id: 'slim-react', kind: 'php', script: 'examples/slim-m5/index.php', mode: 'react', driver: 'ui-react', flat: false },
  { id: 'wordpress-html', kind: 'php', script: 'examples/wordpress-m5/index.php', mode: 'html', driver: 'ui-html', flat: true },
  { id: 'wordpress-react', kind: 'php', script: 'examples/wordpress-m5/index.php', mode: 'react', driver: 'ui-react', flat: true },
  { id: 'flask-html', kind: 'py', script: 'examples/flask-m5/server.py', mode: 'html', driver: 'ui-html', flat: false },
  { id: 'flask-react', kind: 'py', script: 'examples/flask-m5/server.py', mode: 'react', driver: 'ui-react', flat: false },
];

const launched = [];
for (const spec of hostsSpec) {
  const port = await getFreePort();
  const env = {
    ...process.env,
    PORT: String(port),
    PANEL_SUITE_BASE_PATH: basePath,
    PANEL_SUITE_MODE: spec.mode,
    PANEL_SUITE_DB: path.join(tmpDir, `${spec.id}.sqlite`),
    PANEL_SUITE_WP_DIR: path.join(tmpDir, `wp-${spec.id}`),
    PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, `st-${spec.id}`),
    PANEL_SUITE_FIXED_CLOCK: '1',
  };
  const proc = spec.kind === 'php'
    ? spawn('php', ['-S', `127.0.0.1:${port}`, path.join(repoRoot, spec.script)], { cwd: repoRoot, env, stdio: 'ignore' })
    : spawn('uv', ['run', '--no-project', '--with', 'flask>=3.1', '--with', 'jinja2>=3.1', '--with', 'sqlalchemy>=2.0', '--with', 'babel>=2.16', '--with', 'simple-websocket>=1.0', 'python', path.join(repoRoot, spec.script)], { cwd: repoRoot, env, stdio: 'ignore' });
  launched.push({ ...spec, port, base: `http://127.0.0.1:${port}${basePath}`, proc });
}

let browser;
try {
  await Promise.all(launched.map((h) => waitForServer(`${h.base}/health/live`)));
  const executablePath = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath });

  for (const h of launched) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    // 1. Customers table SSR/SPA + CSP + canonical masking & currency formatting
    const resp = await page.goto(`${h.base}/?user=u-viewer&tenant=acme-north&route=customers.list`);
    const csp = resp?.headers()?.['content-security-policy'] || '';
    check(`${h.id}: strict CSP header present without unsafe-eval`, csp.includes("object-src 'none'") && !csp.includes('unsafe-eval'), `csp=${csp}`);

    await page.waitForSelector('[data-testid="table-view"]');
    const taxText = (await page.textContent('[data-testid="cell-c-1-tax_id"]')).trim();
    const credText = (await page.textContent('[data-testid="cell-c-1-credit_limit"]')).trim();
    check(`${h.id}: renders masked ***-001 & formatted $1,234.57`, taxText === '***-001' && credText === '$1,234.57', `tax=${taxText}, credit=${credText}`);

    // 2. Orders list rendering (or explicit flat-limited CAPABILITY_UNSUPPORTED on WordPress)
    const ordResp = await page.goto(`${h.base}/?user=u-viewer&tenant=acme-north&route=orders.list`);
    if (h.flat) {
      if (h.driver === 'ui-html') {
        await page.waitForSelector('[data-testid="error-banner"]');
        const errTxt = (await page.textContent('[data-testid="error-banner"]')).trim();
        check(`${h.id}: orders.list fails loudly with CAPABILITY_UNSUPPORTED (HTTP ${ordResp?.status()})`, ordResp?.status() === 422 && errTxt.includes('CAPABILITY_UNSUPPORTED'), errTxt);
      } else {
        const bootOrd = await page.evaluate(async (base) => {
          const r = await fetch(`${base}/panels/admin/bootstrap?route=orders.list`, { headers: { 'X-Panel-User': 'u-viewer', 'X-Panel-Tenant': 'acme-north' } });
          return { status: r.status, body: await r.json() };
        }, h.base);
        check(`${h.id}: orders.list fails loudly with CAPABILITY_UNSUPPORTED (HTTP ${bootOrd.status})`, bootOrd.status === 422 && bootOrd.body?.error?.code === 'CAPABILITY_UNSUPPORTED', JSON.stringify(bootOrd));
      }
    } else {
      await page.waitForSelector('[data-testid="cell-o-1-order_date"]');
      const orderDate = (await page.textContent('[data-testid="cell-o-1-order_date"]')).trim();
      const orderTotal = (await page.textContent('[data-testid="cell-o-1-total_amount"]')).trim();
      check(`${h.id}: orders list date & currency match (Mar 8, 2026 / $119.48)`, orderDate === 'Mar 8, 2026' && orderTotal === '$119.48', `date=${orderDate} tot=${orderTotal}`);
    }

    // 3. Interactive UI create test on ui-html, plus live fetch protocol cycle on all hosts
    let domCsrf = '';
    if (h.driver === 'ui-html') {
      await page.goto(`${h.base}/?user=u-manager&tenant=acme-north&route=customers.create`);
      await page.waitForSelector('#ps-html-root');
      domCsrf = (await page.getAttribute('#ps-html-root', 'data-ps-csrf')) || '';
      await page.fill('[data-testid="input-name"]', `E2E ${h.id}`);
      await page.fill('[data-testid="input-email"]', `${h.id}@example.test`);
      await page.fill('[data-testid="input-credit_limit"]', '425.00');
      await Promise.all([
        page.waitForSelector('[data-testid="toast-list"], [data-testid="toast-banner"], [data-testid="error-banner"]'),
        page.click('[data-testid="btn-save"]'),
      ]);
      const toastTxt = await page.textContent('body');
      check(`${h.id}: real DOM form submit creates customer`, toastTxt.includes('Customer created') || toastTxt.includes(`E2E ${h.id}`), toastTxt.slice(0, 200));
    }

    const flow = await page.evaluate(async ({ base, csrf, flat }) => {
      const hdrs = (user, tenant, locale = 'en-US') => ({
        'Content-Type': 'application/json',
        'X-Panel-User': user,
        'X-Panel-Tenant': tenant,
        'X-Panel-Locale': locale,
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      });
      async function boot(route, recordId, user, tenant, locale = 'en-US') {
        const q = new URLSearchParams({ route, user, tenant, locale });
        if (recordId) q.set('record_id', recordId);
        const r = await fetch(`${base}/panels/admin/bootstrap?${q}`, { headers: hdrs(user, tenant, locale) });
        return { status: r.status, body: await r.json() };
      }
      async function send(user, tenant, inst, rev, op, target, payload, idem, locale = 'en-US') {
        const r = await fetch(`${base}/panels/admin/intents`, {
          method: 'POST',
          headers: hdrs(user, tenant, locale),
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
        data: { name: 'Browser M5 Flow', email: 'm5flow@example.test', country_code: 'CA', credit_limit: '750.50' },
      }, `idem-m5-flow-${Math.random()}`);

      let thirdCheck = false;
      if (flat) {
        // WordPress flat-limited must fail explicitly with CAPABILITY_UNSUPPORTED on relation join bootstrap
        const bo = await boot('orders.list', null, 'u-admin', 'acme-north');
        thirdCheck = bo.status === 422 && bo.body?.error?.code === 'CAPABILITY_UNSUPPORTED';
      } else {
        const b8 = await boot('orders.edit', 'o-1', 'u-manager', 'acme-north');
        await send('u-manager', 'acme-north', b8.body.instance_id, 1, 'repeater.delete', 'form/order_items', { item_id: 'oi-2' });
        const r8 = await send('u-manager', 'acme-north', b8.body.instance_id, 2, 'resync', 'form', {});
        thirdCheck = r8.body?.snapshot?.fields?.['form/total_amount'] === '99.9800';
      }

      return {
        reactiveHook: u2.body.server_mutations?.[0]?.path === 'form/notes',
        createdOk: c2.status === 200 && c2.body.effects?.[1]?.payload?.route_id === 'customers.edit',
        thirdCheck,
      };
    }, { base: h.base, csrf: domCsrf, flat: h.flat });

    check(`${h.id}: browser protocol flow (reactive + create + ${h.flat ? 'explicit flat-limited 422' : 'repeater'})`, Object.values(flow).every(Boolean), JSON.stringify(flow));
    check(`${h.id}: zero Chromium page/CSP errors`, pageErrors.length === 0, JSON.stringify(pageErrors));
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  for (const h of launched) h.proc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM5 Chromium E2E Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
