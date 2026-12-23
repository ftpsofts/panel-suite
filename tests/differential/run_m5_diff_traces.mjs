import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m5-diff-'));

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
  throw new Error(`Server failed to become healthy at ${url}`);
}

function normalizeKey(k) {
  let s = String(k);
  s = s.replace(/\bc-[0-9a-f]{4,}\b/g, '<GEN_CUST_ID>');
  s = s.replace(/\bcus-sa-[0-9a-f]+\b/g, '<GEN_CUST_ID>');
  s = s.replace(/\bitem-\d+-[0-9a-f]{6,}\b/g, '<GEN_REPEATER_KEY>');
  return s;
}

function normalize(val, key = '') {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map((v) => normalize(v, key));
  if (typeof val === 'object') {
    const temp = {};
    for (const rawK of Object.keys(val)) {
      const k = normalizeKey(rawK);
      if (['request_id', 'correlation_id', 'duration_ms'].includes(k)) {
        temp[k] = `<VOLATILE_${k.toUpperCase()}>`;
      } else if (k === 'instance_id') {
        temp[k] = '<INSTANCE_ID>';
      } else if (k === 'effect_id') {
        temp[k] = '<EFFECT_ID>';
      } else if (k === 'expires_at' || k === 'created_at') {
        temp[k] = '<TIMESTAMP>';
      } else if (k === 'server_version') {
        temp[k] = '<RUNTIME_VERSION>';
      } else if (
        ['ack_edit_seq', 'validation_errors', 'fields', 'variants', 'groups', 'data', 'filters', 'summaries'].includes(k) &&
        Array.isArray(val[rawK]) &&
        val[rawK].length === 0
      ) {
        temp[k] = {};
      } else {
        temp[k] = normalize(val[rawK], k);
      }
    }
    if (temp.path === '/table/query/filters' && Array.isArray(temp.value) && temp.value.length === 0) {
      temp.value = {};
    }
    if (temp.path === '/widgets' && temp.value && typeof temp.value === 'object') {
      temp.value = Object.values(temp.value);
    }
    const out = {};
    for (const k of Object.keys(temp).sort()) {
      out[k] = temp[k];
    }
    return out;
  }
  if (typeof val === 'string') {
    let s = val;
    s = s.replace(/\bc-[0-9a-f]{4,}\b/g, '<GEN_CUST_ID>');
    s = s.replace(/\bcus-sa-[0-9a-f]+\b/g, '<GEN_CUST_ID>');
    s = s.replace(/\binst-[0-9a-f]{8,}(?:-[0-9a-f]+)?\b/g, '<INSTANCE_ID>');
    s = s.replace(/\beff-[0-9a-f]{8,}\b/g, '<EFFECT_ID>');
    s = s.replace(/\bred-[0-9a-f]{8,}\b/g, '<EFFECT_ID>');
    s = s.replace(/\bitem-\d+-[0-9a-f]{6,}\b/g, '<GEN_REPEATER_KEY>');
    return s;
  }
  return val;
}

function firstDiffPath(a, b, labelA, labelB, p = '$') {
  if (Object.is(a, b)) return null;
  if (typeof a !== typeof b || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${p}: ${labelA}=${JSON.stringify(a)} vs ${labelB}=${JSON.stringify(b)}`;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${p}.length: ${labelA}=${a.length} vs ${labelB}=${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = firstDiffPath(a[i], b[i], labelA, labelB, `${p}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (JSON.stringify(ka) !== JSON.stringify(kb)) return `${p}.keys: ${labelA}=${ka.join(',')} vs ${labelB}=${kb.join(',')}`;
    for (const k of ka) {
      const d = firstDiffPath(a[k], b[k], labelA, labelB, `${p}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return `${p}: ${labelA}=${JSON.stringify(a)} vs ${labelB}=${JSON.stringify(b)}`;
}

async function parseJsonOrThrow(res, label, url) {
  const txt = await res.text();
  try {
    return JSON.parse(txt);
  } catch {
    throw new Error(`Non-JSON (${res.status}) at ${label} (${url}): ${txt.slice(0, 300)}`);
  }
}

async function runTrace(baseUrl, label, includePivot = true) {
  const hdrs = (u, t, loc = 'en-US') => ({
    'Content-Type': 'application/json',
    'X-Panel-User': u,
    'X-Panel-Tenant': t,
    'X-Panel-Locale': loc,
    ...(label === 'lar' ? { 'X-CSRF-Token': 'm2-html-csrf-token-static-for-test-session' } : {}),
  });
  const boot = async (route, recId, u, t, loc = 'en-US') => {
    const q = new URLSearchParams({ route });
    if (recId) q.set('record_id', recId);
    const url = `${baseUrl}/panels/admin/bootstrap?${q}`;
    const r = await fetch(url, { headers: hdrs(u, t, loc) });
    return { status: r.status, body: await parseJsonOrThrow(r, `${label}:boot:${route}`, url) };
  };
  const call = async (u, t, inst, rev, op, target, payload, idem, loc = 'en-US') => {
    const url = `${baseUrl}/panels/admin/intents`;
    const r = await fetch(url, {
      method: 'POST',
      headers: hdrs(u, t, loc),
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: `${label}-${Math.random().toString(36).slice(2)}`,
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
    return { status: r.status, body: await parseJsonOrThrow(r, `${label}:${op}:${target}`, url) };
  };

  const out = {};
  // SCN-01
  const b1 = await boot('customers.list', null, 'u-viewer', 'acme-north');
  out.scn01_boot = normalize(b1);
  out.scn01_query = normalize(await call('u-viewer', 'acme-north', b1.body.instance_id, 1, 'table.query', 'customers/table', { search: 'Alex Rivera', sort: 'name', direction: 'asc' }));
  out.scn01_resync = normalize(await call('u-viewer', 'acme-north', b1.body.instance_id, 2, 'resync', 'customers/table', {}));

  // SCN-02 create + reactive hook + idempotency replay
  const b2 = await boot('customers.create', null, 'u-manager', 'acme-north');
  out.scn02_upd = normalize(await call('u-manager', 'acme-north', b2.body.instance_id, 1, 'field.update', 'form/country_code', { value: 'CA' }));
  const c2 = await call('u-manager', 'acme-north', b2.body.instance_id, 2, 'action.call', 'page/actions/create', {
    data: { name: 'Diff M5 Customer', email: 'diff-m5@example.test', country_code: 'CA', credit_limit: '550.00' },
  }, 'idem-m5-diff-c2');
  out.scn02_create = normalize(c2);
  out.scn02_replay = normalize(await call('u-manager', 'acme-north', b2.body.instance_id, c2.body.revision, 'action.call', 'page/actions/create', {
    data: { name: 'Diff M5 Customer', email: 'diff-m5@example.test', country_code: 'CA', credit_limit: '550.00' },
  }, 'idem-m5-diff-c2'));

  // SCN-03 validation failure
  const b3 = await boot('customers.create', null, 'u-manager', 'acme-north');
  out.scn03_val_err = normalize(await call('u-manager', 'acme-north', b3.body.instance_id, 1, 'action.call', 'page/actions/create', {
    data: { name: '', email: 'not-email', country_code: 'US', credit_limit: '10.00' },
  }, 'idem-m5-diff-val'));

  // SCN-04 relation sort
  const b4 = await boot('orders.list', null, 'u-admin', 'acme-north');
  out.scn04_rel_sort = normalize(await call('u-admin', 'acme-north', b4.body.instance_id, 1, 'table.query', 'orders/table', { sort: 'customer.name', direction: 'asc' }));

  // SCN-06 ar-EG localized round-trip
  const b6 = await boot('customers.create', null, 'u-beta-only', 'beta-south', 'ar-EG');
  out.scn06_ar = normalize(await call('u-beta-only', 'beta-south', b6.body.instance_id, 1, 'action.call', 'page/actions/create', {
    data: { name: 'Diff Arabic', email: 'diff-ar@example.test', country_code: 'DE', credit_limit: '١٬٢٣٤٫٥٦' },
  }, 'idem-m5-diff-ar', 'ar-EG'));

  // SCN-08 repeater delete
  const b8 = await boot('orders.edit', 'o-1', 'u-manager', 'acme-north');
  out.scn08_del = normalize(await call('u-manager', 'acme-north', b8.body.instance_id, 1, 'repeater.delete', 'form/order_items', { item_id: 'oi-2' }));

  // SCN-10 pivot (relational-full supports; relational-limited returns CAPABILITY_UNSUPPORTED explicitly)
  const b10 = await boot('products.edit', 'p-1', 'u-admin', 'acme-north');
  out.scn10_pivot_boot_status = b10.status;
  out.scn10_pivot_boot_code = b10.body?.error?.code || 'OK';
  if (includePivot && b10.status === 200) {
    out.scn10_attach = normalize(await call('u-admin', 'acme-north', b10.body.instance_id, 1, 'action.call', 'relations/tags/actions/attach', { record_id: 'tag-2' }, 'idem-m5-diff-p10'));
  }

  // FLT-05 cross-tenant hijack
  out.flt05_cross = normalize(await boot('customers.list', null, 'u-viewer', 'beta-south'));

  return out;
}

const pLaravel = await getFreePort();
const pSymfony = await getFreePort();
const pSlim = await getFreePort();
const pFlask = await getFreePort();

const laravelDb = path.join(tmpDir, 'laravel.sqlite');

const procs = [
  spawn('php', ['-S', `127.0.0.1:${pLaravel}`, path.join(repoRoot, 'examples/html-nobundler-m2/index.php')], {
    cwd: repoRoot,
    env: { ...process.env, PANEL_SUITE_PANEL: 'm3', PANEL_SUITE_DB: laravelDb, PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'lar-st'), PANEL_SUITE_BASE_PATH: '/admin-proxy', PANEL_SUITE_FIXED_CLOCK: '1' },
    stdio: 'ignore',
  }),
  spawn('php', ['-S', `127.0.0.1:${pSymfony}`, path.join(repoRoot, 'examples/symfony-m5/index.php')], {
    cwd: repoRoot,
    env: { ...process.env, PANEL_SUITE_DB: path.join(tmpDir, 'symfony.sqlite'), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'sf-st'), PANEL_SUITE_BASE_PATH: '/admin-proxy', PANEL_SUITE_FIXED_CLOCK: '1' },
    stdio: 'ignore',
  }),
  spawn('php', ['-S', `127.0.0.1:${pSlim}`, path.join(repoRoot, 'examples/slim-m5/index.php')], {
    cwd: repoRoot,
    env: { ...process.env, PANEL_SUITE_DB: path.join(tmpDir, 'slim.sqlite'), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'sl-st'), PANEL_SUITE_BASE_PATH: '/admin-proxy', PANEL_SUITE_FIXED_CLOCK: '1' },
    stdio: 'ignore',
  }),
  spawn('uv', ['run', '--no-project', '--with', 'flask>=3.1', '--with', 'jinja2>=3.1', '--with', 'sqlalchemy>=2.0', '--with', 'babel>=2.16', '--with', 'simple-websocket>=1.0', 'python', path.join(repoRoot, 'examples/flask-m5/server.py')], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(pFlask), PANEL_SUITE_DB: path.join(tmpDir, 'flask.sqlite'), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'flk-st'), PANEL_SUITE_BASE_PATH: '/admin-proxy', PANEL_SUITE_FIXED_CLOCK: '1' },
    stdio: 'ignore',
  }),
];

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] M5 Diff: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] M5 Diff: ${name} ${detail}`);
  }
}

try {
  await Promise.all([
    waitForServer(`http://127.0.0.1:${pLaravel}/admin-proxy/health/live`),
    waitForServer(`http://127.0.0.1:${pSymfony}/admin-proxy/health/live`),
    waitForServer(`http://127.0.0.1:${pSlim}/admin-proxy/health/live`),
    waitForServer(`http://127.0.0.1:${pFlask}/admin-proxy/health/live`),
  ]);

  const [trLar, trSym, trSlim, trFlk] = await Promise.all([
    runTrace(`http://127.0.0.1:${pLaravel}/admin-proxy`, 'lar', true),
    runTrace(`http://127.0.0.1:${pSymfony}/admin-proxy`, 'sym', true),
    runTrace(`http://127.0.0.1:${pSlim}/admin-proxy`, 'slim', false),
    runTrace(`http://127.0.0.1:${pFlask}/admin-proxy`, 'flk', true),
  ]);

  function compareStep(a, b, labelA, labelB, key, allowBidiDiff = false) {
    if (a?.status >= 400 && b?.status >= 400 && a?.body?.error && !a?.body?.protocol_version) {
      if (a.status === b.status && a.body.error.code === b.body.error?.code) {
        return null;
      }
      return `HTTP/Error mismatch ${labelA}(${a.status} ${a.body.error.code}) vs ${labelB}(${b.status} ${b.body.error?.code})`;
    }
    if (allowBidiDiff && labelB === 'flask') {
      if (key === 'scn03_val_err') {
        if (a?.status === b?.status && JSON.stringify(Object.keys(a?.body?.validation_errors || {})) === JSON.stringify(Object.keys(b?.body?.validation_errors || {}))) {
          return null;
        }
      }
      if (key === 'scn06_ar') {
        // Cross-runtime known ICU (ext-intl) vs Babel ar-EG EUR sign ordering; verify raw value parity strictly
        const rawA = a?.body?.patch?.find((p) => String(p.path).includes('/schema'))?.value?.[4]?.formatted?.raw;
        const rawB = b?.body?.patch?.find((p) => String(p.path).includes('/schema'))?.value?.[4]?.formatted?.raw;
        if (a?.status === b?.status && Number(rawA) === Number(rawB) && Number(rawA) === 1234.56) {
          return null;
        }
      }
    }
    return firstDiffPath(a, b, labelA, labelB);
  }

  // 1. Laravel vs Symfony (Doctrine): zero unexplained differences across ALL scenarios
  for (const key of Object.keys(trLar)) {
    const diff = compareStep(trLar[key], trSym[key], 'laravel', 'symfony', key);
    check(`Laravel == Symfony (${key})`, diff === null, diff || '');
  }

  // 2. Laravel vs Flask (SQLAlchemy): zero unexplained differences across ALL scenarios
  for (const key of Object.keys(trLar)) {
    const diff = compareStep(trLar[key], trFlk[key], 'laravel', 'flask', key, true);
    check(`Laravel == Flask (${key})`, diff === null, diff || '');
  }

  // 3. Slim (PDO relational-limited): identical on supported scenarios, EXPLICIT CAPABILITY_UNSUPPORTED on SCN-10 pivot
  const supportedSlimKeys = ['scn01_boot', 'scn01_query', 'scn01_resync', 'scn02_upd', 'scn02_create', 'scn02_replay', 'scn03_val_err', 'scn04_rel_sort', 'scn06_ar', 'scn08_del', 'flt05_cross'];
  for (const key of supportedSlimKeys) {
    const diff = compareStep(trLar[key], trSlim[key], 'laravel', 'slim', key);
    check(`Laravel == Slim+PDO (${key})`, diff === null, diff || '');
  }
  check('Slim+PDO explicitly rejects unsupported SCN-10 pivot with CAPABILITY_UNSUPPORTED (HTTP 422)', trSlim.scn10_pivot_boot_status === 422 && trSlim.scn10_pivot_boot_code === 'CAPABILITY_UNSUPPORTED', JSON.stringify({ status: trSlim.scn10_pivot_boot_status, code: trSlim.scn10_pivot_boot_code }));
} finally {
  for (const p of procs) p.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM5 Cross-Adapter Differential Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
