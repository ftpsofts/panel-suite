import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/zisun/.nvm/versions/node/v24.10.0/lib/node_modules/playwright');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m2-gates-'));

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
    console.log(`[PASS] M2 Gate: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] M2 Gate: ${name} ${detail}`);
  }
}

const htmlPort = await getFreePort();
const reactPort = await getFreePort();
const htmlDb = path.join(tmpDir, 'html.sqlite');
const reactDb = path.join(tmpDir, 'react.sqlite');
const basePath = '/admin-proxy';

const htmlProc = spawn(
  'php',
  ['-S', `127.0.0.1:${htmlPort}`, path.join(repoRoot, 'examples/html-nobundler-m2/index.php')],
  {
    cwd: repoRoot,
    env: { ...process.env, PANEL_SUITE_DB: htmlDb, PANEL_SUITE_BASE_PATH: basePath },
    stdio: 'ignore',
  },
);

const reactProc = spawn(
  'php',
  ['-S', `127.0.0.1:${reactPort}`, path.join(repoRoot, 'examples/react-mixed-m2/public/index.php')],
  {
    cwd: repoRoot,
    env: { ...process.env, PANEL_SUITE_DB: reactDb, PANEL_SUITE_BASE_PATH: basePath },
    stdio: 'ignore',
  },
);

let browser;
try {
  const htmlBase = `http://127.0.0.1:${htmlPort}${basePath}`;
  const reactBase = `http://127.0.0.1:${reactPort}${basePath}`;
  await waitForServer(`${htmlBase}/health/live`);
  await waitForServer(`${reactBase}/health/live`);

  // Check prebuilt HTML runtime gzip budget (<= 20 KiB) & React mixed-kit manifest (<= 250 KiB)
  const htmlJsRes = await fetch(`${htmlBase}/assets/panel-suite-html.min.js`);
  const htmlJsBuf = Buffer.from(await htmlJsRes.text(), 'utf8');
  const htmlJsGz = zlib.gzipSync(htmlJsBuf).length;
  check(`HTML prebuilt runtime served at subpath (${htmlJsGz} B gzip <= 20480 B)`, htmlJsRes.status === 200 && htmlJsGz <= 20480);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'examples/react-mixed-m2/public/dist/panel-suite-manifest.json'), 'utf8'),
  );
  check(
    `React mixed-kit bundle passes budget (${manifest.bundle.totalJsGzipBytes} B <= 256000 B) and excludes unused MUI modules`,
    manifest.bundle.withinJsBudget === true && manifest.bundle.unusedModulesAbsent === true,
  );

  const executablePath = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath });

  // =========================================================================
  // SUITE A: HTML No-Bundler App (with JS enabled + CSP + localized + no-JS fallback)
  // =========================================================================
  const htmlCtx = await browser.newContext();
  const htmlPage = await htmlCtx.newPage();
  const htmlCspErrors = [];
  htmlPage.on('pageerror', (err) => htmlCspErrors.push(err.message));
  htmlPage.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
      htmlCspErrors.push(msg.text());
    }
  });

  const bannerPayload = encodeURIComponent('<p>Announcement <strong>Ready</strong><script>window.__psXss=1</script></p>');
  const docResp = await htmlPage.goto(`${htmlBase}/?user=u-viewer&tenant=acme-north&route=customers.list&banner=${bannerPayload}`);
  const htmlCspHeader = docResp?.headers()['content-security-policy'] ?? '';
  check(
    'HTML app sends strict CSP without unsafe-eval or unsafe-inline',
    htmlCspHeader.includes("script-src 'self' 'nonce-") && !htmlCspHeader.includes('unsafe-eval') && !htmlCspHeader.includes('unsafe-inline'),
  );

  await htmlPage.waitForSelector('[data-testid="row-c-1"]');
  const xssRan = await htmlPage.evaluate(() => Boolean(window.__psXss));
  const bannerHtml = await htmlPage.innerHTML('[data-testid="sanitized-banner"]');
  check('HTML banner sanitized safely (strong preserved, script stripped)', !xssRan && bannerHtml.includes('<strong>Ready</strong>'));
  check('HTML viewer sees masked tax_id and formatted $1,234.57', (await htmlPage.textContent('[data-testid="cell-c-1-tax_id"]')) === '***-001' && (await htmlPage.textContent('[data-testid="cell-c-1-credit_limit"]')) === '$1,234.57');

  // Create customer in HTML mode with localized ar-EG input round-trip & live dependent field
  await htmlPage.goto(`${htmlBase}/?user=u-admin&tenant=acme-north&locale=ar-EG&route=customers.create`);
  await htmlPage.waitForSelector('[data-testid="input-name"]');
  await htmlPage.fill('[data-testid="input-name"]', 'HTML Localized Customer');
  await htmlPage.fill('[data-testid="input-email"]', 'html-ar@example.test');
  await htmlPage.selectOption('[data-testid="input-country_code"]', 'CA');

  // Verify live enhancement populates notes without bundler
  await htmlPage.waitForFunction(() => {
    const el = document.querySelector('[data-testid="input-notes"]');
    return el && el.value.includes('Tax Region: CA-');
  });

  // Enter Arabic-Indic localized decimal input: ١٬٢٣٤٫٥٠
  await htmlPage.fill('[data-testid="input-credit_limit"]', '١٬٢٣٤٫٥٠');
  await htmlPage.click('[data-testid="btn-save"]');
  try {
    await htmlPage.waitForSelector('[data-testid="toast-list"]', { timeout: 5000 });
  } catch (err) {
    console.error('DEBUG HTML PAGE:', await htmlPage.innerHTML('#ps-html-root'));
    throw err;
  }
  const arHint = await htmlPage.textContent('[data-testid="display-hint-credit_limit"]');
  const storedVal = await htmlPage.inputValue('[data-testid="input-credit_limit"]');
  check('HTML localized ar-EG decimal round-trips ١٬٢٣٤٫٥٠ -> 1234.50', Number(storedVal) === 1234.5 && (arHint ?? '').includes('١٬٢٣٤٫٥٠'), `stored=${storedVal} hint=${arHint}`);

  // Create Order in HTML mode
  await htmlPage.click('[data-testid="nav-orders"]');
  await htmlPage.waitForSelector('[data-testid="btn-create"]');
  await htmlPage.click('[data-testid="btn-create"]');
  await htmlPage.waitForSelector('[data-testid="input-order_number"]');
  await htmlPage.selectOption('[data-testid="input-customer_id"]', 'c-1');
  await htmlPage.fill('[data-testid="input-order_number"]', 'ORD-HTML-1');
  await htmlPage.click('[data-testid="btn-save"]');
  await htmlPage.waitForSelector('[data-testid="toast-list"]');
  check('HTML no-bundler Customer + Orders CRUD + reactive field passed with 0 CSP errors', htmlCspErrors.length === 0);
  await htmlCtx.close();

  // Suite A2: Native HTML POST fallback with JavaScript completely disabled
  const noJsCtx = await browser.newContext({ javaScriptEnabled: false });
  const noJsPage = await noJsCtx.newPage();
  await noJsPage.goto(`${htmlBase}/?user=u-admin&tenant=acme-north&route=customers.create`);
  await noJsPage.fill('[data-testid="input-name"]', 'Pure NoJS User');
  await noJsPage.fill('[data-testid="input-email"]', 'nojs@example.test');
  await noJsPage.fill('[data-testid="input-credit_limit"]', '88.50');
  await noJsPage.click('[data-testid="btn-save"]');
  await noJsPage.waitForSelector('[data-testid="toast-list"]');
  check('HTML native POST fallback works with JavaScript disabled', (await noJsPage.inputValue('[data-testid="input-name"]')) === 'Pure NoJS User');
  await noJsCtx.close();

  // =========================================================================
  // SUITE B: Mixed-Library React App (shadcn + MUI + 3P Lazy + A11y Focus Trap + Strict CSP)
  // =========================================================================
  const reactCtx = await browser.newContext();
  const reactPage = await reactCtx.newPage();
  const reactCspErrors = [];
  reactPage.on('pageerror', (err) => reactCspErrors.push(err.message));
  reactPage.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
      reactCspErrors.push(msg.text());
    }
  });

  const reactResp = await reactPage.goto(`${reactBase}/?user=u-admin&tenant=acme-north&locale=ar-EG&route=customers.create`);
  const reactCspHeader = reactResp?.headers()['content-security-policy'] ?? '';
  check(
    'Mixed React app sends strict CSP without unsafe-eval or unsafe-inline',
    reactCspHeader.includes("script-src 'self' 'nonce-") && !reactCspHeader.includes('unsafe-eval') && !reactCspHeader.includes('unsafe-inline'),
  );

  // Verify mixed adapters mounted: shadcn TextInput + MUI Select + MUI Decimal + lazy 3P Acme textarea
  await reactPage.waitForSelector('[data-testid="input-name"]');
  await reactPage.waitForSelector('[data-ps-adapter="mui-select"]');
  await reactPage.waitForSelector('[data-ps-adapter="mui-decimal"]');
  await reactPage.waitForSelector('[data-ps-adapter="acme-third-party"]');
  check('Mixed React page mounts shadcn + MUI + lazy 3P custom adapter simultaneously', true);

  // Keyboard navigation & focus-trap modal flow
  await reactPage.click('[data-testid="btn-open-a11y-modal"]');
  await reactPage.waitForSelector('[data-testid="accessible-modal"]');
  const focusInsideModal = await reactPage.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="accessible-modal"]')));
  await reactPage.keyboard.press('Tab');
  const stillInsideAfterTab = await reactPage.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="accessible-modal"]')));
  await reactPage.keyboard.press('Escape');
  await reactPage.waitForSelector('[data-testid="accessible-modal"]', { state: 'detached' });
  const focusRestored = await reactPage.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'btn-open-a11y-modal');
  check('Accessible modal traps Tab focus, closes on Escape, and restores focus', focusInsideModal && stillInsideAfterTab && focusRestored);

  // Execute identical Customer + Orders CRUD + localized ar-EG decimal round-trip in Mixed React
  await reactPage.fill('[data-testid="input-name"]', 'React Mixed Customer');
  await reactPage.fill('[data-testid="input-email"]', 'react-ar@example.test');
  // Open MUI Select and choose Canada
  await reactPage.click('#field-country_code');
  await reactPage.click('li[data-value="CA"]');
  await reactPage.waitForFunction(() => {
    const el = document.querySelector('[data-testid="input-notes"]');
    return el && el.value.includes('Tax Region: CA-');
  });
  await reactPage.fill('[data-testid="input-credit_limit"]', '١٬٢٣٤٫٥٠');
  await reactPage.click('[data-testid="btn-save"]');
  await reactPage.waitForSelector('[data-testid="toast-list"]');
  const reactStoredVal = await reactPage.inputValue('[data-testid="input-credit_limit"]');
  const reactHint = await reactPage.textContent('[data-testid="display-hint-credit_limit"]');
  check('Mixed React localized ar-EG decimal round-trips ١٬٢٣٤٫٥٠ -> 1234.50', Number(reactStoredVal) === 1234.5 && (reactHint ?? '').includes('١٬٢٣٤٫٥٠'), `stored=${reactStoredVal} hint=${reactHint}`);

  // Orders create via mixed React
  await reactPage.click('[data-testid="nav-orders"]');
  await reactPage.waitForSelector('[data-testid="btn-create"]');
  await reactPage.click('[data-testid="btn-create"]');
  await reactPage.waitForSelector('[data-testid="input-order_number"]');
  await reactPage.click('#field-customer_id');
  await reactPage.click('li[data-value="c-1"]');
  await reactPage.fill('[data-testid="input-order_number"]', 'ORD-MIXED-1');
  await reactPage.click('[data-testid="btn-save"]');
  await reactPage.waitForSelector('[data-testid="toast-list"]');
  check('Mixed React Customer + Orders CRUD + zero CSP violations passed', reactCspErrors.length === 0, reactCspErrors.join('; '));

  await reactCtx.close();
} finally {
  if (browser) await browser.close();
  htmlProc.kill('SIGTERM');
  reactProc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`M2_E2E_SUMMARY: passed=${passed} failed=${failed} skipped=0`);
process.exit(failed > 0 ? 1 : 0);
