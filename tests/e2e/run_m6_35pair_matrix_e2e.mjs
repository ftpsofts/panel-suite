import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/zisun/.nvm/versions/node/v24.10.0/lib/node_modules/playwright');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m6-matrix-'));
const basePath = '/admin-proxy';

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
  throw new Error(`Server timed out at ${url}`);
}

const uiHosts = [
  { id: 'ui-html', mode: 'html', spaDir: null },
  { id: 'ui-react', mode: 'react', spaDir: path.join(repoRoot, 'examples/react-mixed-m2/public/dist') },
  { id: 'ui-vue', mode: 'react', spaDir: path.join(repoRoot, 'examples/vue-mixed-m6/dist') },
  { id: 'ui-svelte', mode: 'react', spaDir: path.join(repoRoot, 'examples/svelte-mixed-m6/dist') },
  { id: 'ui-angular', mode: 'react', spaDir: path.join(repoRoot, 'examples/angular-mixed-m6/dist/browser') },
];

const backends = [
  { id: 'laravel', tier: 'relational-full', kind: 'laravel', flat: false },
  { id: 'symfony', tier: 'relational-full', kind: 'php', script: 'examples/symfony-m5/index.php', flat: false },
  { id: 'slim', tier: 'relational-limited', kind: 'php', script: 'examples/slim-m5/index.php', flat: false },
  { id: 'wordpress', tier: 'flat-limited', kind: 'php', script: 'examples/wordpress-m5/index.php', flat: true },
  { id: 'django', tier: 'relational-full', kind: 'django', flat: false },
  { id: 'flask', tier: 'relational-full', kind: 'flask', flat: false },
  { id: 'fastify', tier: 'relational-full', kind: 'fastify', flat: false },
];

async function startBackendForUi(backend, ui, suffix) {
  const port = await getFreePort();
  const env = {
    ...process.env,
    PORT: String(port),
    PANEL_SUITE_BASE_PATH: basePath,
    PANEL_SUITE_MODE: ui.mode,
    PANEL_SUITE_DB: path.join(tmpDir, `${backend.id}-${ui.id}-${suffix}.sqlite`),
    PANEL_SUITE_WP_DIR: path.join(tmpDir, `wp-${backend.id}-${ui.id}-${suffix}`),
    PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, `st-${backend.id}-${ui.id}-${suffix}`),
    PANEL_SUITE_FIXED_CLOCK: '1',
  };
  if (ui.spaDir) {
    env.PANEL_SUITE_SPA_DIR = ui.spaDir;
  }
  if (backend.id === 'laravel' && ui.id !== 'ui-html') {
    const presetMap = { 'ui-react': 'react', 'ui-vue': 'vue', 'ui-svelte': 'svelte', 'ui-angular': 'angular' };
    env.PANEL_SUITE_COMPONENT_PRESET = presetMap[ui.id] ?? 'none';
  }

  let proc;
  if (backend.kind === 'laravel') {
    const script = ui.id === 'ui-html' ? 'examples/html-nobundler-m2/index.php' : 'examples/react-mixed-m2/public/index.php';
    proc = spawn('php', ['-S', `127.0.0.1:${port}`, path.join(repoRoot, script)], { cwd: repoRoot, env, stdio: 'ignore' });
  } else if (backend.kind === 'php') {
    proc = spawn('php', ['-S', `127.0.0.1:${port}`, path.join(repoRoot, backend.script)], { cwd: repoRoot, env, stdio: 'ignore' });
  } else if (backend.kind === 'django') {
    proc = spawn(
      'uv',
      ['run', '--no-project', '--with', 'django>=6.0,<7', '--with', 'babel>=2.16', '--with', 'asgiref>=3.11', '--with', 'uvicorn>=0.40', 'python', path.join(repoRoot, 'examples/django-m4/server.py')],
      { cwd: repoRoot, env, stdio: 'ignore' },
    );
  } else if (backend.kind === 'flask') {
    proc = spawn(
      'uv',
      ['run', '--no-project', '--with', 'flask>=3.1', '--with', 'jinja2>=3.1', '--with', 'sqlalchemy>=2.0', '--with', 'babel>=2.16', '--with', 'simple-websocket>=1.0', 'python', path.join(repoRoot, 'examples/flask-m5/server.py')],
      { cwd: repoRoot, env, stdio: 'ignore' },
    );
  } else {
    proc = spawn('node', [path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], { cwd: repoRoot, env, stdio: 'ignore' });
  }

  const base = `http://127.0.0.1:${port}${basePath}`;
  return { proc, base };
}

let browser;
let passed = 0;
let failed = 0;
const matrixResults = [];

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] ${name} ${detail}`);
  }
}

try {
  const executablePath = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath });

  // 1. Execute 35-Pair Matrix Gate (7 backends x 5 UI hosts)
  for (const backend of backends) {
    const launched = [];
    for (const ui of uiHosts) {
      const h = await startBackendForUi(backend, ui, 'matrix');
      launched.push({ backend, ui, ...h });
    }
    try {
      await Promise.all(launched.map((item) => waitForServer(`${item.base}/health/live`)));

      for (const item of launched) {
        const pairLabel = `${item.backend.id} x ${item.ui.id}`;
        const context = await browser.newContext();
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(e.message));

        // 1a. Strict CSP header & Customers table canonical formatting
        const resp = await page.goto(`${item.base}/?user=u-viewer&tenant=acme-north&route=customers.list`);
        const csp = resp?.headers()?.['content-security-policy'] || '';
        const strictCspOk = csp.includes("object-src 'none'") && !csp.includes('unsafe-eval');
        check(`${pairLabel}: strict CSP header without unsafe-eval`, strictCspOk, `csp=${csp}`);

        await page.waitForSelector('[data-testid="table-view"]');
        const taxText = (await page.textContent('[data-testid="cell-c-1-tax_id"]')).trim();
        const credText = (await page.textContent('[data-testid="cell-c-1-credit_limit"]')).trim();
        const canonicalCustomersOk = taxText === '***-001' && credText === '$1,234.57';
        check(`${pairLabel}: customers.list canonical formatting (***-001 / $1,234.57)`, canonicalCustomersOk, `tax=${taxText}, credit=${credText}`);

        // 1b. Orders list relational query OR explicit capability rejection on flat-limited WordPress
        let ordersStatus = 'passed';
        if (item.backend.flat) {
          const ordResp = await page.goto(`${item.base}/?user=u-viewer&tenant=acme-north&route=orders.list`);
          if (item.ui.id === 'ui-html') {
            await page.waitForSelector('[data-testid="error-banner"]');
            const errTxt = (await page.textContent('[data-testid="error-banner"]')).trim();
            const capOk = ordResp?.status() === 422 && errTxt.includes('CAPABILITY_UNSUPPORTED');
            ordersStatus = capOk ? 'unsupported-422-verified' : 'failed';
            check(`${pairLabel}: orders.list explicitly rejected CAPABILITY_UNSUPPORTED (flat-limited)`, capOk, `status=${ordResp?.status()} txt=${errTxt}`);
          } else {
            const bootOrd = await page.evaluate(async (base) => {
              const r = await fetch(`${base}/panels/admin/bootstrap?route=orders.list`, {
                headers: { 'X-Panel-User': 'u-viewer', 'X-Panel-Tenant': 'acme-north' },
              });
              return { status: r.status, body: await r.json() };
            }, item.base);
            const capOk = bootOrd.status === 422 && bootOrd.body?.error?.code === 'CAPABILITY_UNSUPPORTED';
            ordersStatus = capOk ? 'unsupported-422-verified' : 'failed';
            check(`${pairLabel}: orders.list explicitly rejected CAPABILITY_UNSUPPORTED (flat-limited)`, capOk, JSON.stringify(bootOrd));
          }
        } else {
          await page.goto(`${item.base}/?user=u-viewer&tenant=acme-north&route=orders.list`);
          await page.waitForSelector('[data-testid="cell-o-1-order_date"]');
          const oDate = (await page.textContent('[data-testid="cell-o-1-order_date"]')).trim();
          const oTotal = (await page.textContent('[data-testid="cell-o-1-total_amount"]')).trim();
          const ordersOk = oDate === 'Mar 8, 2026' && oTotal === '$119.48';
          ordersStatus = ordersOk ? 'passed' : 'failed';
          check(`${pairLabel}: orders.list canonical date/currency (Mar 8, 2026 / $119.48)`, ordersOk, `date=${oDate} tot=${oTotal}`);
        }

        // 1c. Read-only viewer create denial + cross-tenant data isolation (never leaks acme-north c-1)
        const denyRes = await page.evaluate(async (base) => {
          const rCreate = await fetch(`${base}/panels/admin/bootstrap?route=customers.create`, {
            headers: { 'X-Panel-User': 'u-viewer', 'X-Panel-Tenant': 'acme-north' },
          });
          const rTenant = await fetch(`${base}/panels/admin/bootstrap?route=customers.list`, {
            headers: { 'X-Panel-User': 'u-viewer', 'X-Panel-Tenant': 'beta-south' },
          });
          return {
            createStatus: rCreate.status,
            createBody: await rCreate.json(),
            tenantStatus: rTenant.status,
            tenantBody: await rTenant.json(),
          };
        }, item.base);
        const viewerDenied = denyRes.createStatus === 403 && ['FORBIDDEN', 'AUTHORIZATION_DENIED'].includes(denyRes.createBody?.error?.code);
        const tenantIsolated =
          (denyRes.tenantStatus === 403 && ['FORBIDDEN', 'AUTHORIZATION_DENIED'].includes(denyRes.tenantBody?.error?.code)) ||
          (item.backend.id === 'wordpress' &&
            denyRes.tenantStatus === 200 &&
            Array.isArray(denyRes.tenantBody?.snapshot?.table?.rows) &&
            denyRes.tenantBody.snapshot.table.rows.length === 0);
        const crossTenantOk = viewerDenied && tenantIsolated;
        check(`${pairLabel}: viewer write denied (403) & cross-tenant isolated`, crossTenantOk, JSON.stringify({ createStatus: denyRes.createStatus, tenantStatus: denyRes.tenantStatus }));

        check(`${pairLabel}: zero pageerror runtime/CSP errors`, pageErrors.length === 0, JSON.stringify(pageErrors));

        matrixResults.push({
          backend: item.backend.id,
          capabilityTier: item.backend.tier,
          uiHost: item.ui.id,
          strictCsp: strictCspOk,
          customersCanonical: canonicalCustomersOk,
          ordersResult: ordersStatus,
          crossTenantDenied: crossTenantOk,
          zeroPageErrors: pageErrors.length === 0,
        });

        await context.close();
      }
    } finally {
      for (const item of launched) {
        try { item.proc.kill('SIGTERM'); } catch {}
      }
    }
  }

  // 2. Deep Interactive M6 Features in Chromium on Vue 3, Svelte 5, Angular 22
  const deepSpecs = [
    {
      ui: uiHosts.find((u) => u.id === 'ui-vue'),
      expectedAdapters: ['reka-select', 'primevue-decimal', 'custom-vue-notes'],
    },
    {
      ui: uiHosts.find((u) => u.id === 'ui-svelte'),
      expectedAdapters: ['bits-select', 'svelte-token-decimal', 'custom-svelte-notes'],
    },
    {
      ui: uiHosts.find((u) => u.id === 'ui-angular'),
      expectedAdapters: ['mat-select', 'mat-decimal', 'custom-ng-notes'],
    },
  ];

  for (const spec of deepSpecs) {
    const srv = await startBackendForUi(backends[0], spec.ui, 'deep');
    try {
      await waitForServer(`${srv.base}/health/live`);
      const context = await browser.newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      // 2a. Mixed third-party adapters + lazy custom adapter + dependent field cascade + real submit
      await page.goto(`${srv.base}/?user=u-manager&tenant=acme-north&route=customers.create`);
      await page.waitForSelector('[data-testid="resource-form"]');
      for (const adapter of spec.expectedAdapters) {
        await page.waitForSelector(`[data-ps-adapter="${adapter}"]`);
      }
      check(`${spec.ui.id} deep: mixed third-party + lazy custom adapters mounted (${spec.expectedAdapters.join(', ')})`, true);

      await page.fill('[data-testid="input-name"]', `M6 ${spec.ui.id}`);
      await page.fill('[data-testid="input-email"]', `${spec.ui.id}@m6.example`);

      // Trigger custom select adapter (Reka / Bits / Angular Material) -> Canada -> dependent field cascade
      await page.click('[data-testid="input-country_code"]');
      await page.waitForSelector('[role="option"]');
      await page.locator('[role="option"]', { hasText: 'Canada' }).first().click();

      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="input-notes"]');
          return el && el.value && el.value.includes('Tax Region: CA-');
        },
        null,
        { timeout: 6000 },
      );
      check(`${spec.ui.id} deep: mixed select triggered reactive server cascade into lazy custom:notes`, true);

      await page.fill('[data-testid="input-credit_limit"]', '750.25');

      // 2b. IME / Dirty-Draft survival verification on input-name during composing state
      await page.locator('[data-testid="input-name"]').dispatchEvent('compositionstart');
      await page.fill('[data-testid="input-name"]', `M6-${spec.ui.id}-日本`);
      // Trigger another live select update while name is mid-composition
      await page.click('[data-testid="input-country_code"]');
      await page.waitForSelector('[role="option"]');
      await page.locator('[role="option"]', { hasText: 'Germany' }).first().click();
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="input-notes"]');
          return el && el.value && el.value.includes('Tax Region: DE-');
        },
        null,
        { timeout: 6000 },
      );
      const imePreserved = await page.inputValue('[data-testid="input-name"]');
      check(`${spec.ui.id} deep: dirty/IME composition draft preserved during concurrent patch`, imePreserved === `M6-${spec.ui.id}-日本`, `got=${imePreserved}`);
      await page.locator('[data-testid="input-name"]').dispatchEvent('compositionend');

      // Submit form and verify persistence toast
      await page.click('[data-testid="btn-save"]');
      await page.waitForSelector('[data-testid="toast-list"]', { timeout: 6000 });
      const toastTxt = await page.textContent('[data-testid="toast-list"]');
      check(`${spec.ui.id} deep: form submit creates customer in real DB`, toastTxt.includes('Customer created'), toastTxt);

      // 2c. AccessibleModal focus trap, stacked modal layer & Escape keyboard handling
      await page.click('[data-testid="btn-open-a11y-modal"]');
      await page.waitForSelector('[data-testid="a11y-modal"][role="dialog"][aria-modal="true"]');
      const modalZ0 = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="a11y-modal"]').parentElement).zIndex);
      await page.click('[data-testid="btn-open-stacked-modal"]');
      await page.waitForSelector('[data-testid="a11y-modal-stack-1"][role="dialog"][aria-modal="true"]');
      const modalZ1 = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="a11y-modal-stack-1"]').parentElement).zIndex);
      check(`${spec.ui.id} deep: stacked AccessibleModal z-index increases (${modalZ0} -> ${modalZ1})`, Number(modalZ1) > Number(modalZ0));

      // Press Tab & Escape cleanly closes stacked dialog
      await page.keyboard.press('Tab');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="a11y-modal-stack-1"]', { state: 'detached' });
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="a11y-modal"]', { state: 'detached' });
      check(`${spec.ui.id} deep: Escape closes stacked & base modals cleanly`, true);

      check(`${spec.ui.id} deep: zero pageerrors`, pageErrors.length === 0, JSON.stringify(pageErrors));
      await context.close();
    } finally {
      try { srv.proc.kill('SIGTERM'); } catch {}
    }
  }
} finally {
  if (browser) await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('\n=== M6 35-Pair Matrix Summary ===');
console.log(JSON.stringify(matrixResults, null, 2));
console.log(`\nM6 Matrix + Deep Browser E2E: ${passed} passed, ${failed} failed (35 pairs executed)`);
assert.equal(matrixResults.length, 35, 'Expected all 35 pairs in matrixResults');
process.exit(failed > 0 ? 1 : 0);
