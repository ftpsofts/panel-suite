import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m4-3way-diff-'));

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
  s = s.replace(/\bc-[0-9a-f]{8,}\b/g, '<GEN_CUST_ID>');
  s = s.replace(/\batt-[0-9a-f]{8,}\b/g, '<GEN_ATT_ID>');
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
    const out = {};
    for (const k of Object.keys(temp).sort()) {
      out[k] = temp[k];
    }
    return out;
  }
  if (typeof val === 'string') {
    let s = val;
    s = s.replace(/\bc-[0-9a-f]{8,}\b/g, '<GEN_CUST_ID>');
    s = s.replace(/\batt-[0-9a-f]{8,}\b/g, '<GEN_ATT_ID>');
    s = s.replace(/\binst-[0-9a-f]{8,}(?:-[0-9a-f]+)?\b/g, '<INSTANCE_ID>');
    s = s.replace(/\beff-[0-9a-f]{8,}\b/g, '<EFFECT_ID>');
    s = s.replace(/\bred-[0-9a-f]{8,}\b/g, '<EFFECT_ID>');
    s = s.replace(/\bitem-\d+-[0-9a-f]{6,}\b/g, '<GEN_REPEATER_KEY>');
    s = s.replace(/quarantine\/[^/]+\/[^/]+\/<GEN_ATT_ID>\.[^"]+/, 'quarantine/<TENANT>/<USER>/<GEN_ATT_ID>');
    return s;
  }
  return val;
}

function firstDiffPath(a, b, labelA, labelB, p = '$') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (typeof a !== typeof b || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${p}: ${labelA}=${JSON.stringify(a)} vs ${labelB}=${JSON.stringify(b)}`;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${p}.length: ${labelA}=${a.length} vs ${labelB}=${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const sub = firstDiffPath(a[i], b[i], labelA, labelB, `${p}[${i}]`);
      if (sub) return sub;
    }
    return null;
  }
  if (typeof a === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...keys].sort()) {
      const sub = firstDiffPath(a[k], b[k], labelA, labelB, `${p}.${k}`);
      if (sub) return sub;
    }
  }
  return `${p}: ${labelA}=${JSON.stringify(a)} vs ${labelB}=${JSON.stringify(b)}`;
}

async function runTrace(baseUrl, csrf) {
  const trace = [];
  const hdrs = (user, tenant, locale = 'en-US') => ({
    'Content-Type': 'application/json',
    'X-Panel-User': user,
    'X-Panel-Tenant': tenant,
    'X-Panel-Locale': locale,
    ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
  });

  async function parseJsonOrThrow(res, label, url) {
    const txt = await res.text();
    try {
      return JSON.parse(txt);
    } catch {
      throw new Error(`Non-JSON (${res.status}) at ${label} (${url}): ${txt.slice(0, 400)}`);
    }
  }

  async function boot(stepName, route, recordId, user, tenant) {
    const q = new URLSearchParams({ route, user, tenant });
    if (recordId) q.set('record_id', recordId);
    const url = `${baseUrl}/panels/admin/bootstrap?${q}`;
    const res = await fetch(url, { headers: hdrs(user, tenant) });
    const body = await parseJsonOrThrow(res, stepName, url);
    trace.push({ step: stepName, status: res.status, body });
    return body;
  }

  async function intent(stepName, user, tenant, inst, rev, op, target, payload, idem = undefined) {
    const url = `${baseUrl}/panels/admin/intents`;
    const res = await fetch(url, {
      method: 'POST',
      headers: hdrs(user, tenant),
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: `diff-${stepName}`,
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
    const body = await parseJsonOrThrow(res, stepName, url);
    trace.push({ step: stepName, status: res.status, body });
    return { status: res.status, body };
  }

  const s1 = await boot('SCN-01-boot', 'customers.list', null, 'u-viewer', 'acme-north');
  await intent('SCN-01-query', 'u-viewer', 'acme-north', s1.instance_id, 1, 'table.query', 'customers/table', { search: 'Alex Rivera', sort: 'name', direction: 'asc', page: 1, per_page: 10 });
  await intent('SCN-01-resync', 'u-viewer', 'acme-north', s1.instance_id, 2, 'resync', 'customers/table', {});

  const s2 = await boot('SCN-02-boot', 'customers.create', null, 'u-manager', 'acme-north');
  await intent('SCN-02-country', 'u-manager', 'acme-north', s2.instance_id, 1, 'field.update', 'form/country_code', { value: 'CA' });
  await intent('SCN-02-create', 'u-manager', 'acme-north', s2.instance_id, 2, 'action.call', 'page/actions/create', { data: { name: 'Nadia Okafor', email: 'nadia-3way@example.test', country_code: 'CA', credit_limit: '500.00' } }, 'idem-3way-scn02');

  const s3 = await boot('SCN-03-boot', 'customers.edit', 'c-1', 'u-admin', 'acme-north');
  await intent('SCN-03-stale', 'u-admin', 'acme-north', s3.instance_id, 999, 'action.call', 'page/actions/save', { data: { name: 'Stale' } }, 'idem-3way-scn03-s');
  await intent('SCN-03-save', 'u-admin', 'acme-north', s3.instance_id, 1, 'action.call', 'page/actions/save', { data: { name: 'Alex Rivera Jr' } }, 'idem-3way-scn03-v');

  const s4 = await boot('SCN-04-boot', 'orders.list', null, 'u-viewer', 'acme-north');
  await intent('SCN-04-query', 'u-viewer', 'acme-north', s4.instance_id, 1, 'table.query', 'orders/table', { sort: 'customer.name', direction: 'asc', page: 1, per_page: 25 });
  await intent('SCN-04-resync', 'u-viewer', 'acme-north', s4.instance_id, 2, 'resync', 'orders/table', {});

  const s5 = await boot('SCN-05-boot', 'orders.create', null, 'u-manager', 'acme-north');
  await intent('SCN-05-cross-tenant', 'u-manager', 'acme-north', s5.instance_id, 1, 'action.call', 'page/actions/create', { data: { customer_id: 'c-3', order_number: 'ORD-3WAY', status: 'draft', order_date: '2026-12-22' } }, 'idem-3way-scn05');

  const s6 = await boot('SCN-06-boot', 'orders.edit', 'o-1', 'u-manager', 'acme-north');
  await intent('SCN-06-mass-assign', 'u-manager', 'acme-north', s6.instance_id, 1, 'action.call', 'page/actions/save', { data: { status: 'pending', tenant_id: 't-beta', total_amount: '0.01' } }, 'idem-3way-scn06');

  await boot('SCN-07-view', 'orders.view', 'o-1', 'u-viewer', 'acme-north');

  const s8 = await boot('SCN-08-boot', 'orders.edit', 'o-1', 'u-manager', 'acme-north');
  await intent('SCN-08-reorder', 'u-manager', 'acme-north', s8.instance_id, 1, 'repeater.reorder', 'form/order_items#oi-1/variants', { ordered_keys: ['v-2', 'v-1'] });
  await intent('SCN-08-add', 'u-manager', 'acme-north', s8.instance_id, 2, 'repeater.add', 'form/order_items#oi-1/variants', {});
  await intent('SCN-08-del', 'u-manager', 'acme-north', s8.instance_id, 3, 'repeater.delete', 'form/order_items', { item_id: 'oi-2' });
  await intent('SCN-08-resync', 'u-manager', 'acme-north', s8.instance_id, 4, 'resync', 'form', {});

  const s9 = await boot('SCN-09-boot', 'products.list', null, 'u-viewer', 'acme-north');
  await intent('SCN-09-qb', 'u-viewer', 'acme-north', s9.instance_id, 1, 'table.query', 'products/table', { query_builder: { combinator: 'and', rules: [{ constraint: 'status', operator: 'equals', value: 'active' }, { constraint: 'unit_price', operator: 'gte', value: '20.00' }] }, sort: 'sort_order', direction: 'asc' });
  await intent('SCN-09-resync', 'u-viewer', 'acme-north', s9.instance_id, 2, 'resync', 'products/table', {});

  const s10 = await boot('SCN-10-boot', 'products.edit', 'p-1', 'u-manager', 'acme-north');
  await intent('SCN-10-attach', 'u-manager', 'acme-north', s10.instance_id, 1, 'action.call', 'relations/tags/actions/attach', { record_id: 'tag-2', pivot: { sort_order: 2 } }, 'idem-3way-scn10-a');
  await intent('SCN-10-detach', 'u-manager', 'acme-north', s10.instance_id, 2, 'action.call', 'relations/tags/actions/detach', { record_id: 'tag-1' }, 'idem-3way-scn10-d');

  const s11 = await boot('SCN-11-boot', 'orders.list', null, 'u-manager', 'acme-north');
  await intent('SCN-11-bulk', 'u-manager', 'acme-north', s11.instance_id, 1, 'action.call', 'orders/table/bulk/approve', { selected_ids: ['o-1', 'o-2'] }, 'idem-3way-scn11');

  await boot('SCN-12-widget', 'dashboard/widgets/revenue-stats', null, 'u-admin', 'acme-north');

  const s13 = await boot('SCN-13-boot', 'dashboard', null, 'u-admin', 'acme-north');
  await intent('SCN-13-search', 'u-admin', 'acme-north', s13.instance_id, 1, 'search.query', 'panel/global-search', { query: 'Alex Rivera', limit_per_resource: 5 });

  const s14 = await boot('SCN-14-boot', 'orders.edit', 'o-1', 'u-admin', 'acme-north');
  await intent('SCN-14-grant', 'u-admin', 'acme-north', s14.instance_id, 1, 'upload.grant', 'form/rich_notes_ast', { filename: '../../evil.svg', declared_size: 512, declared_mime: 'image/png' }, 'idem-3way-scn14-g');
  await intent('SCN-14-save', 'u-admin', 'acme-north', s14.instance_id, 2, 'action.call', 'page/actions/save', { data: { rich_notes_ast: { type: 'doc', content: [{ type: 'attachmentImage', attrs: { attachment_id: 'att-2' } }] } } }, 'idem-3way-scn14-s');

  const s15 = await boot('SCN-15-boot', 'dashboard', null, 'u-admin', 'acme-north');
  await intent('SCN-15-switch', 'u-admin', 'acme-north', s15.instance_id, 1, 'action.call', 'panel/tenant-menu/switch', { target_tenant_slug: 'beta-south' }, 'idem-3way-scn15');
  await intent('SCN-15-denied', 'u-admin', 'acme-north', s15.instance_id, 2, 'table.query', 'customers/table', {});

  return trace;
}

const phpPort = await getFreePort();
const nodePort = await getFreePort();
const pyPort = await getFreePort();
const basePath = '/admin-proxy';

const phpProc = spawn('php', ['-S', `127.0.0.1:${phpPort}`, path.join(repoRoot, 'examples/html-nobundler-m2/index.php')], {
  cwd: repoRoot,
  env: { ...process.env, PANEL_SUITE_PANEL: 'm3', PANEL_SUITE_BASE_PATH: basePath, PANEL_SUITE_DB: path.join(tmpDir, 'php.sqlite'), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'php-storage') },
  stdio: 'ignore',
});

const nodeProc = spawn('node', [path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], {
  cwd: repoRoot,
  env: { ...process.env, PORT: String(nodePort), PANEL_SUITE_BASE_PATH: basePath, PANEL_SUITE_MODE: 'html', PANEL_SUITE_DB: path.join(tmpDir, 'node.sqlite'), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'node-storage'), PANEL_SUITE_FIXED_CLOCK: '1' },
  stdio: 'ignore',
});

const pyProc = spawn(
  'uv',
  ['run', '--no-project', '--with', 'django>=6.0,<7', '--with', 'babel>=2.16', '--with', 'asgiref>=3.11', '--with', 'uvicorn>=0.40', 'python', path.join(repoRoot, 'examples/django-m4/server.py')],
  {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(pyPort), PANEL_SUITE_BASE_PATH: basePath, PANEL_SUITE_MODE: 'html', PANEL_SUITE_DB: path.join(tmpDir, 'py.sqlite'), PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'py-storage'), PANEL_SUITE_FIXED_CLOCK: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  },
);

let passed = 0;
let failed = 0;

try {
  const phpBase = `http://127.0.0.1:${phpPort}${basePath}`;
  const nodeBase = `http://127.0.0.1:${nodePort}${basePath}`;
  const pyBase = `http://127.0.0.1:${pyPort}${basePath}`;
  await Promise.all([waitForServer(`${phpBase}/health/live`), waitForServer(`${nodeBase}/health/live`), waitForServer(`${pyBase}/health/live`)]);

  const [phpTrace, nodeTrace, pyTrace] = await Promise.all([
    runTrace(phpBase, 'm2-html-csrf-token-static-for-test-session'),
    runTrace(nodeBase, 'm4-fastify-csrf-token'),
    runTrace(pyBase, 'm4-django-csrf-token'),
  ]);

  for (let i = 0; i < phpTrace.length; i++) {
    const pStep = phpTrace[i];
    const nStep = nodeTrace[i];
    const yStep = pyTrace[i];

    // Check Node vs Python (full identical canonical envelope including error responses!)
    const diffNP = firstDiffPath(normalize(nStep), normalize(yStep), 'NODE', 'PYTHON');
    // Check PHP vs Python (allowing compact M2 PHP wrapper error shape)
    let diffPP = null;
    if (pStep.status >= 400 && yStep.status >= 400 && pStep.body?.error && !pStep.body?.protocol_version) {
      if (pStep.status !== yStep.status || pStep.body.error.code !== yStep.body.error?.code) {
        diffPP = `HTTP/Error mismatch PHP(${pStep.status} ${pStep.body.error.code}) vs PYTHON(${yStep.status} ${yStep.body.error?.code})`;
      }
    } else {
      diffPP = firstDiffPath(normalize(pStep), normalize(yStep), 'PHP', 'PYTHON');
    }

    if (diffNP === null && diffPP === null) {
      passed++;
      console.log(`[PASS] 3-WAY DIFF (PHP == Node/Prisma == Python/Django): ${yStep.step} (HTTP ${yStep.status})`);
    } else {
      failed++;
      console.error(`[FAIL] 3-WAY DIFF: ${yStep.step} -> NP=${diffNP} | PP=${diffPP}`);
    }
  }
} finally {
  phpProc.kill('SIGTERM');
  nodeProc.kill('SIGTERM');
  pyProc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM4 3-Way Differential Summary (PHP vs Node vs Python): ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
