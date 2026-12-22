import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m4-diff-node-php-'));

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
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server failed to become healthy at ${url}`);
}

/**
 * Normalizes ONLY volatile metadata (request_id, correlation_id, duration_ms, instance_id)
 * and dynamically generated IDs/timestamps per protocol/conformance/reference-domain.md.
 */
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
        // PHP json_encode encodes empty associative arrays [] as JSON []; normalize to {}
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

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function firstDiffPath(a, b, p = '$') {
  if (deepEqual(a, b)) return null;
  if (typeof a !== typeof b || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${p}: PHP=${JSON.stringify(a)} vs NODE=${JSON.stringify(b)}`;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${p}.length: PHP=${a.length} vs NODE=${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const sub = firstDiffPath(a[i], b[i], `${p}[${i}]`);
      if (sub) return sub;
    }
    return null;
  }
  if (typeof a === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...keys].sort()) {
      const sub = firstDiffPath(a[k], b[k], `${p}.${k}`);
      if (sub) return sub;
    }
  }
  return `${p}: PHP=${JSON.stringify(a)} vs NODE=${JSON.stringify(b)}`;
}

async function runTrace(baseUrl, csrf = '') {
  const trace = [];
  const hdrs = (user, tenant, locale = 'en-US') => ({
    'Content-Type': 'application/json',
    'X-Panel-User': user,
    'X-Panel-Tenant': tenant,
    'X-Panel-Locale': locale,
    ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
  });

  async function boot(stepName, route, recordId, user, tenant, locale = 'en-US') {
    const q = new URLSearchParams({ route, user, tenant, locale });
    if (recordId) q.set('record_id', recordId);
    const res = await fetch(`${baseUrl}/panels/admin/bootstrap?${q}`, { headers: hdrs(user, tenant, locale) });
    const body = await res.json();
    trace.push({ step: stepName, status: res.status, body });
    return body;
  }

  async function intent(stepName, user, tenant, inst, rev, op, target, payload, idem = undefined, locale = 'en-US') {
    const res = await fetch(`${baseUrl}/panels/admin/intents`, {
      method: 'POST',
      headers: hdrs(user, tenant, locale),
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
    const body = await res.json();
    trace.push({ step: stepName, status: res.status, body });
    return { status: res.status, body };
  }

  // SCN-01
  const s1 = await boot('SCN-01-boot', 'customers.list', null, 'u-viewer', 'acme-north');
  await intent('SCN-01-query', 'u-viewer', 'acme-north', s1.instance_id, 1, 'table.query', 'customers/table', {
    search: 'Alex Rivera', sort: 'name', direction: 'asc', page: 1, per_page: 10,
  });
  await intent('SCN-01-resync', 'u-viewer', 'acme-north', s1.instance_id, 2, 'resync', 'customers/table', {});

  // SCN-02
  const s2 = await boot('SCN-02-boot', 'customers.create', null, 'u-manager', 'acme-north');
  await intent('SCN-02-country', 'u-manager', 'acme-north', s2.instance_id, 1, 'field.update', 'form/country_code', { value: 'CA' });
  await intent('SCN-02-create', 'u-manager', 'acme-north', s2.instance_id, 2, 'action.call', 'page/actions/create', {
    data: { name: 'Nadia Okafor', email: 'nadia-diff@example.test', country_code: 'CA', credit_limit: '500.00' },
  }, 'idem-diff-scn02');

  // SCN-03
  const s3 = await boot('SCN-03-boot', 'customers.edit', 'c-1', 'u-admin', 'acme-north');
  await intent('SCN-03-stale', 'u-admin', 'acme-north', s3.instance_id, 999, 'action.call', 'page/actions/save', { data: { name: 'Stale' } }, 'idem-diff-scn03-stale');
  await intent('SCN-03-save', 'u-admin', 'acme-north', s3.instance_id, 1, 'action.call', 'page/actions/save', { data: { name: 'Alex Rivera Jr' } }, 'idem-diff-scn03-save');

  // SCN-04
  const s4 = await boot('SCN-04-boot', 'orders.list', null, 'u-viewer', 'acme-north');
  await intent('SCN-04-query', 'u-viewer', 'acme-north', s4.instance_id, 1, 'table.query', 'orders/table', { sort: 'customer.name', direction: 'asc', page: 1, per_page: 25 });
  await intent('SCN-04-resync', 'u-viewer', 'acme-north', s4.instance_id, 2, 'resync', 'orders/table', {});

  // SCN-05
  const s5 = await boot('SCN-05-boot', 'orders.create', null, 'u-manager', 'acme-north');
  await intent('SCN-05-cross-tenant', 'u-manager', 'acme-north', s5.instance_id, 1, 'action.call', 'page/actions/create', {
    data: { customer_id: 'c-3', order_number: 'ORD-DIFF', status: 'draft', order_date: '2026-12-22' },
  }, 'idem-diff-scn05');

  // SCN-06
  const s6 = await boot('SCN-06-boot', 'orders.edit', 'o-1', 'u-manager', 'acme-north');
  await intent('SCN-06-mass-assign', 'u-manager', 'acme-north', s6.instance_id, 1, 'action.call', 'page/actions/save', {
    data: { status: 'pending', tenant_id: 't-beta', total_amount: '0.01' },
  }, 'idem-diff-scn06');

  // SCN-07
  await boot('SCN-07-view', 'orders.view', 'o-1', 'u-viewer', 'acme-north');

  // SCN-08
  const s8 = await boot('SCN-08-boot', 'orders.edit', 'o-1', 'u-manager', 'acme-north');
  await intent('SCN-08-reorder', 'u-manager', 'acme-north', s8.instance_id, 1, 'repeater.reorder', 'form/order_items#oi-1/variants', { ordered_keys: ['v-2', 'v-1'] });
  await intent('SCN-08-add', 'u-manager', 'acme-north', s8.instance_id, 2, 'repeater.add', 'form/order_items#oi-1/variants', {});
  await intent('SCN-08-del', 'u-manager', 'acme-north', s8.instance_id, 3, 'repeater.delete', 'form/order_items', { item_id: 'oi-2' });
  await intent('SCN-08-resync', 'u-manager', 'acme-north', s8.instance_id, 4, 'resync', 'form', {});

  // SCN-09
  const s9 = await boot('SCN-09-boot', 'products.list', null, 'u-viewer', 'acme-north');
  await intent('SCN-09-qb', 'u-viewer', 'acme-north', s9.instance_id, 1, 'table.query', 'products/table', {
    query_builder: { combinator: 'and', rules: [{ constraint: 'status', operator: 'equals', value: 'active' }, { constraint: 'unit_price', operator: 'gte', value: '20.00' }] },
    sort: 'sort_order', direction: 'asc',
  });
  await intent('SCN-09-resync', 'u-viewer', 'acme-north', s9.instance_id, 2, 'resync', 'products/table', {});

  // SCN-10
  const s10 = await boot('SCN-10-boot', 'products.edit', 'p-1', 'u-manager', 'acme-north');
  await intent('SCN-10-attach', 'u-manager', 'acme-north', s10.instance_id, 1, 'action.call', 'relations/tags/actions/attach', { record_id: 'tag-2', pivot: { sort_order: 2 } }, 'idem-diff-scn10-att');
  await intent('SCN-10-detach', 'u-manager', 'acme-north', s10.instance_id, 2, 'action.call', 'relations/tags/actions/detach', { record_id: 'tag-1' }, 'idem-diff-scn10-det');

  // SCN-11
  const s11 = await boot('SCN-11-boot', 'orders.list', null, 'u-manager', 'acme-north');
  await intent('SCN-11-bulk', 'u-manager', 'acme-north', s11.instance_id, 1, 'action.call', 'orders/table/bulk/approve', { selected_ids: ['o-1', 'o-2'] }, 'idem-diff-scn11');

  // SCN-12
  await boot('SCN-12-widget', 'dashboard/widgets/revenue-stats', null, 'u-admin', 'acme-north');

  // SCN-13
  const s13 = await boot('SCN-13-boot', 'dashboard', null, 'u-admin', 'acme-north');
  await intent('SCN-13-search', 'u-admin', 'acme-north', s13.instance_id, 1, 'search.query', 'panel/global-search', { query: 'Alex Rivera', limit_per_resource: 5 });

  // SCN-14
  const s14 = await boot('SCN-14-boot', 'orders.edit', 'o-1', 'u-admin', 'acme-north');
  await intent('SCN-14-grant', 'u-admin', 'acme-north', s14.instance_id, 1, 'upload.grant', 'form/rich_notes_ast', {
    filename: '../../evil.svg', declared_size: 512, declared_mime: 'image/png',
  }, 'idem-diff-scn14-grant');
  await intent('SCN-14-save', 'u-admin', 'acme-north', s14.instance_id, 2, 'action.call', 'page/actions/save', {
    data: { rich_notes_ast: { type: 'doc', content: [{ type: 'attachmentImage', attrs: { attachment_id: 'att-2' } }] } },
  }, 'idem-diff-scn14-save');

  // SCN-15
  const s15 = await boot('SCN-15-boot', 'dashboard', null, 'u-admin', 'acme-north');
  await intent('SCN-15-switch', 'u-admin', 'acme-north', s15.instance_id, 1, 'action.call', 'panel/tenant-menu/switch', { target_tenant_slug: 'beta-south' }, 'idem-diff-scn15');
  await intent('SCN-15-denied', 'u-admin', 'acme-north', s15.instance_id, 2, 'table.query', 'customers/table', {});

  return trace;
}

const phpPort = await getFreePort();
const nodePort = await getFreePort();
const basePath = '/admin-proxy';

const phpProc = spawn('php', ['-S', `127.0.0.1:${phpPort}`, path.join(repoRoot, 'examples/html-nobundler-m2/index.php')], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PANEL_SUITE_PANEL: 'm3',
    PANEL_SUITE_BASE_PATH: basePath,
    PANEL_SUITE_DB: path.join(tmpDir, 'php.sqlite'),
    PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'php-storage'),
  },
  stdio: 'ignore',
});

const nodeProc = spawn('node', [path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(nodePort),
    PANEL_SUITE_BASE_PATH: basePath,
    PANEL_SUITE_MODE: 'html',
    PANEL_SUITE_DB: path.join(tmpDir, 'node.sqlite'),
    PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'node-storage'),
    PANEL_SUITE_FIXED_CLOCK: '1',
  },
  stdio: 'ignore',
});

let passed = 0;
let failed = 0;

try {
  const phpBase = `http://127.0.0.1:${phpPort}${basePath}`;
  const nodeBase = `http://127.0.0.1:${nodePort}${basePath}`;
  await waitForServer(`${phpBase}/health/live`);
  await waitForServer(`${nodeBase}/health/live`);

  const phpTrace = await runTrace(phpBase, 'm2-html-csrf-token-static-for-test-session');
  const nodeTrace = await runTrace(nodeBase, 'm4-fastify-csrf-token');

  if (phpTrace.length !== nodeTrace.length) {
    throw new Error(`Trace length mismatch: PHP=${phpTrace.length} vs NODE=${nodeTrace.length}`);
  }

  for (let i = 0; i < phpTrace.length; i++) {
    const pStep = phpTrace[i];
    const nStep = nodeTrace[i];
    if (pStep.status >= 400 && nStep.status >= 400 && pStep.body?.error && !pStep.body?.protocol_version) {
      // M2 PHP HTTP wrapper returns compact {error:{code,message}}, while M4 Fastify returns full IntentResponse error envelope.
      const ok = pStep.status === nStep.status && pStep.body.error.code === nStep.body.error?.code;
      if (ok) {
        passed++;
        console.log(`[PASS] DIFF(PHP vs Node/Prisma): ${pStep.step} (HTTP ${pStep.status} ${pStep.body.error.code})`);
      } else {
        failed++;
        console.error(`[FAIL] DIFF(PHP vs Node/Prisma): ${pStep.step} -> HTTP/Error mismatch`);
      }
      continue;
    }
    const normPhp = normalize(pStep);
    const normNode = normalize(nStep);
    const diff = firstDiffPath(normPhp, normNode);
    if (diff === null) {
      passed++;
      console.log(`[PASS] DIFF(PHP vs Node/Prisma): ${pStep.step} (HTTP ${pStep.status})`);
    } else {
      failed++;
      console.error(`[FAIL] DIFF(PHP vs Node/Prisma): ${pStep.step} -> ${diff}`);
      if (pStep.step === 'SCN-01-query') {
        console.error('  PHP patch:', JSON.stringify(normPhp.body.patch));
        console.error('  NODE patch:', JSON.stringify(normNode.body.patch));
      }
    }
  }
} finally {
  phpProc.kill('SIGTERM');
  nodeProc.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM4 Node/Prisma vs PHP Differential Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
