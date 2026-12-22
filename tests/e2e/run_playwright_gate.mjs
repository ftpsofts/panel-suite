import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/zisun/.nvm/versions/node/v24.10.0/lib/node_modules/playwright');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-pw-e2e-'));
const dbFile = path.join(tmpDir, 'e2e.sqlite');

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
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not become ready at ${url}`);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] Browser E2E: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] Browser E2E: ${name} ${detail}`);
  }
}

const port = await getFreePort();
const phpProc = spawn(
  'php',
  ['-S', `127.0.0.1:${port}`, path.join(repoRoot, 'examples/laravel-react-m1/public/index.php')],
  {
    cwd: repoRoot,
    env: { ...process.env, PANEL_SUITE_DB: dbFile, PANEL_SUITE_RUNTIME: 'php-cli-e2e' },
    stdio: 'ignore',
  },
);

let browser;
try {
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(`${baseUrl}/health/live`);

  const executablePath = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage();

  // 1. Load Customers List for u-viewer (masked tax_id, tenant t-acme only)
  await page.goto(`${baseUrl}/?user=u-viewer&tenant=acme-north&route=customers.list`);
  await page.waitForSelector('[data-testid="row-c-1"]');
  const maskedCell = await page.textContent('[data-testid="cell-c-1-tax_id"]');
  const creditCell = await page.textContent('[data-testid="cell-c-1-credit_limit"]');
  const betaRowCount = await page.locator('[data-testid="row-c-3"]').count();
  check('viewer sees Acme c-1 with masked tax_id and server-formatted $1,234.57', maskedCell === '***-001' && creditCell === '$1,234.57' && betaRowCount === 0);

  // 2. Load as u-admin, create Customer with dependent country_code -> notes reactive update
  await page.goto(`${baseUrl}/?user=u-admin&tenant=acme-north&route=customers.list`);
  await page.waitForSelector('[data-testid="btn-create"]');
  await page.click('[data-testid="btn-create"]');
  await page.waitForSelector('[data-testid="input-name"]');

  await page.fill('[data-testid="input-name"]', 'Elena Rostova');
  await page.fill('[data-testid="input-email"]', 'elena@example.test');
  await page.selectOption('[data-testid="input-country_code"]', 'CA');

  // Dependent reactive update populates notes via server Set()
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="input-notes"]');
    return el && el.value.includes('Tax Region: CA-');
  });
  check('dependent country_code live hook updates notes in browser', true);

  await page.fill('[data-testid="input-credit_limit"]', '950.00');
  await page.click('[data-testid="btn-save"]');
  await page.waitForSelector('[data-testid="toast-list"]');
  check('customer created and transitioned to edit view with toast', true);

  // 3. Test typing during delayed server patch (local draft overlay preservation)
  await page.route('**/panels/admin/intents', async (route) => {
    const reqBody = route.request().postDataJSON();
    if (reqBody?.operation === 'field.update' && reqBody?.target_id === 'form/country_code') {
      await new Promise((r) => setTimeout(r, 250));
    }
    await route.continue();
  });

  await page.selectOption('[data-testid="input-country_code"]', 'DE');
  await page.fill('[data-testid="input-name"]', 'Elena Rostova Live');
  await new Promise((r) => setTimeout(r, 400));
  const liveName = await page.inputValue('[data-testid="input-name"]');
  check('newer local typing preserved across delayed reactive patch', liveName === 'Elena Rostova Live');
  await page.unroute('**/panels/admin/intents');

  // 4. Navigate to Orders and create an Order
  await page.click('[data-testid="nav-orders"]');
  await page.waitForSelector('[data-testid="row-o-1"]');
  await page.click('[data-testid="btn-create"]');
  await page.waitForSelector('[data-testid="input-order_number"]');
  await page.selectOption('[data-testid="input-customer_id"]', 'c-1');
  await page.fill('[data-testid="input-order_number"]', 'ORD-E2E-1');
  await page.click('[data-testid="btn-save"]');
  await page.waitForSelector('[data-testid="toast-list"]');
  check('order created via browser React UI', true);

  // 5. Switch tenant to beta-south and verify isolation
  await page.selectOption('[data-testid="tenant-switcher"]', 'beta-south');
  await page.waitForSelector('[data-testid="row-c-3"]');
  const acmeRowAfterSwitch = await page.locator('[data-testid="row-c-1"]').count();
  check('tenant switcher isolates view to Beta South c-3', acmeRowAfterSwitch === 0);
} finally {
  if (browser) await browser.close();
  phpProc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`E2E_SUMMARY: passed=${passed} failed=${failed} skipped=0`);
process.exit(failed > 0 ? 1 : 0);
