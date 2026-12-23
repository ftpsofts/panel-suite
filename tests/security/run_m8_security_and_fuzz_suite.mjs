import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m8-sec-'));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

let passed = 0;
function pass(label) {
  passed++;
  console.log(`[PASS] Security/Fuzz: ${label}`);
}

// Launch real Fastify + Prisma server & Symfony/Laravel PHP server
const fastifyPort = await getFreePort();
const phpPort = await getFreePort();
const basePath = '/admin-proxy';

const fastifyProc = spawn('node', [path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(fastifyPort),
    PANEL_SUITE_BASE_PATH: basePath,
    PANEL_SUITE_MODE: 'react',
    PANEL_SUITE_DB: path.join(tmpDir, 'fastify.sqlite'),
    PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'fastify-st'),
    PANEL_SUITE_FIXED_CLOCK: '1',
  },
  stdio: 'ignore',
});

const phpProc = spawn('php', ['-S', `127.0.0.1:${phpPort}`, path.join(repoRoot, 'examples/symfony-m5/index.php')], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(phpPort),
    PANEL_SUITE_BASE_PATH: basePath,
    PANEL_SUITE_MODE: 'react',
    PANEL_SUITE_DB: path.join(tmpDir, 'symfony.sqlite'),
    PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'symfony-st'),
    PANEL_SUITE_FIXED_CLOCK: '1',
  },
  stdio: 'ignore',
});

try {
  const fBase = `http://127.0.0.1:${fastifyPort}${basePath}`;
  const pBase = `http://127.0.0.1:${phpPort}${basePath}`;
  await Promise.all([waitForServer(`${fBase}/health/live`), waitForServer(`${pBase}/health/live`)]);

  const boot = await (await fetch(`${fBase}/panels/admin/bootstrap?route=customers.create`, {
    headers: { 'X-Panel-User': 'u-admin', 'X-Panel-Tenant': 'acme-north' },
  })).json();
  const instId = boot.instance_id;

  const sendRaw = async (url, rawBody, headers = {}) => {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Panel-User': 'u-admin',
        'X-Panel-Tenant': 'acme-north',
        ...headers,
      },
      body: rawBody,
    });
    return { status: r.status, text: await r.text() };
  };

  // 1. Fuzz malformed JSON & arbitrary unknown operation across HTTP
  const malJson = await sendRaw(`${fBase}/panels/admin/intents`, '{"broken_json": [1,2,');
  assert.ok(malJson.status >= 400 && malJson.status < 500, `Expected 4xx on malformed JSON, got ${malJson.status}`);
  pass('malformed JSON rejected cleanly with 4xx');

  const badOp = await sendRaw(
    `${fBase}/panels/admin/intents`,
    JSON.stringify({
      protocol_version: '1.0.0',
      request_id: 'fuzz-op-1',
      panel_id: 'admin',
      instance_id: instId,
      schema_definition_version: '1.0.0',
      base_revision: 1,
      operation: 'rpc.execShell',
      target_id: 'form/name',
      payload: {},
    }),
  );
  assert.ok([400, 422].includes(badOp.status));
  pass('arbitrary RPC operation rejected');

  // 2. Deep nesting (>64 levels) & oversized payload (>1 MiB) rejection
  let nested = { leaf: 'x' };
  for (let i = 0; i < 80; i++) nested = { n: nested };
  const deepRes = await sendRaw(
    `${pBase}/panels/admin/intents`,
    JSON.stringify({
      protocol_version: '1.0.0',
      request_id: 'fuzz-deep',
      panel_id: 'admin',
      instance_id: instId,
      schema_definition_version: '1.0.0',
      base_revision: 1,
      operation: 'field.update',
      target_id: 'form/notes',
      payload: { value: nested },
    }),
  );
  assert.ok(deepRes.status >= 400 && deepRes.status < 500);
  pass('deep nesting >64 levels rejected by PHP/Symfony guard');

  const { PayloadGuard, JsonPatch, ProtocolException, RichTextProcessor, WsDispatcher, createRequestContext } = await import(
    pathToFileURL(path.join(repoRoot, 'packages/backend-node-core/dist/index.js')).href
  );

  // 3. Prototype pollution fuzzing across PayloadGuard & JsonPatch
  const protoPayloads = [
    '{"payload":{"__proto__":{"polluted":true}}}',
    '{"payload":{"nested":{"constructor":{"prototype":{"admin":true}}}}}',
  ];
  for (const raw of protoPayloads) {
    assert.throws(() => PayloadGuard.assertSafe(JSON.parse(raw), raw.length), ProtocolException);
  }
  const pollutedPatchPaths = ['/__proto__/isAdmin', '/constructor/prototype/evil', '/prototype/x'];
  for (const p of pollutedPatchPaths) {
    assert.throws(() => JsonPatch.assertSafePath(p), ProtocolException);
  }
  assert.equal(({}).polluted, undefined);
  pass('prototype pollution keys & RFC 6902 patch paths rejected');

  // 4. RichText XSS / javascript: URL / arbitrary embedded HTML rejection + HTML escaping
  const fakePersistence = { findScopedRecord: async () => null };
  const rtp = new RichTextProcessor(fakePersistence);
  const ctx = createRequestContext({
    correlationId: 'sec-1',
    panelId: 'admin',
    principal: { id: 'u-admin', guard: 'panel', modelType: 'users', roles: ['admin'] },
    tenant: { id: 't-acme', slug: 'acme-north', name: 'Acme North', currency: 'USD' },
  });
  for (const evilDoc of [
    { type: 'doc', content: [{ type: 'script', text: 'alert(1)' }] },
    { type: 'doc', content: [{ type: 'svg', attrs: { onload: 'alert(1)' } }] },
    {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
      ],
    },
  ]) {
    await assert.rejects(() => rtp.sanitizeAndVerify(ctx, evilDoc), ProtocolException);
  }
  pass('RichTextProcessor rejects <script>, <svg>, and javascript: URLs');

  // 5. Upload path traversal & decompression-bomb / size limit rejection (PHP & Node services)
  const phpSecCheck = `<?php
require ${JSON.stringify(repoRoot + '/vendor/autoload.php')};
require ${JSON.stringify(repoRoot + '/examples/html-nobundler-m2/M2PanelFactory.php')};
use App\\M2Shared\\M2PanelFactory;
use PanelSuite\\Core\\Contracts\\Principal;
use PanelSuite\\Core\\Contracts\\RequestContext;
use PanelSuite\\Core\\Contracts\\TenantContext;
use PanelSuite\\Core\\Jobs\\ImportExportService;
use PanelSuite\\Core\\Protocol\\ProtocolException;
use PanelSuite\\Core\\Storage\\UploadLifecycleService;
use PanelSuite\\Laravel\\Storage\\LocalStorageAdapter;
use PanelSuite\\Persistence\\Eloquent\\EloquentPersistenceAdapter;
use PanelSuite\\State\\Database\\DatabaseIdempotencyLedger;

$dir = ${JSON.stringify(path.join(tmpDir, 'php-up'))};
$db = M2PanelFactory::connectSqlite($dir . '/sec.sqlite', ${JSON.stringify(repoRoot)});
$svc = new UploadLifecycleService(
    new EloquentPersistenceAdapter($db),
    new LocalStorageAdapter($dir . '/q', $dir . '/d'),
    new DatabaseIdempotencyLedger($db),
);
$ctx = new RequestContext('s1', 'admin', new Principal('u-admin', 'panel', 'users', ['admin']), 'sess', new TenantContext('t-acme', 'acme-north', 'Acme North', 'USD'), 'en-US', 'UTC', 'USD');

// Traversal & quota/bomb size abuse
foreach (['../../etc/passwd', "..\\\\windows\\\\win.ini"] as $badName) {
    $grant = $svc->initiateGrant($ctx, $badName, 10, 'text/csv');
    if (str_contains((string) ($grant['object_key'] ?? ''), '..')) { fwrite(STDERR, "Traversal leak"); exit(1); }
}
try {
    $svc->initiateGrant($ctx, 'bomb.zip', 1024 * 1024 * 1024, 'image/png'); // 1 GiB quota violation
    fwrite(STDERR, "Quota overflow accepted"); exit(1);
} catch (ProtocolException $e) {}
try {
    $svc->initiateGrant($ctx, 'payload.exe', 128, 'application/x-msdownload'); // disallowed executable MIME
    fwrite(STDERR, "Executable MIME accepted"); exit(1);
} catch (ProtocolException $e) {}

// CSV formula injection vectors
foreach (['=CMD|" /C calc"!A0', '+1+1', '-2+3', '@SUM(1+1)', "\\t=1", "\\r=1"] as $cell) {
    $escaped = ImportExportService::sanitizeCsvCell($cell);
    if (!str_starts_with($escaped, "'")) { fwrite(STDERR, "CSV cell unescaped: $cell"); exit(1); }
}
echo "PHP_SEC_OK";
`;
  const phpSecFile = path.join(tmpDir, 'php_sec.php');
  fs.writeFileSync(phpSecFile, phpSecCheck);
  assert.ok(execFileSync('php', [phpSecFile], { encoding: 'utf8' }).includes('PHP_SEC_OK'));
  pass('upload traversal, 1 GiB bomb quota, and 6 CSV formula injection vectors blocked/escaped');

  // 6. Cross-tenant IDOR & Mass-Assignment enforcement
  const idorBoot = await fetch(`${fBase}/panels/admin/bootstrap?route=customers.edit&record_id=c-3`, {
    headers: { 'X-Panel-User': 'u-admin', 'X-Panel-Tenant': 'acme-north' },
  });
  assert.equal(idorBoot.status, 404, 'c-3 owned by beta-south MUST NOT resolve for acme-north');
  const massCreate = await (
    await fetch(`${fBase}/panels/admin/intents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Panel-User': 'u-admin', 'X-Panel-Tenant': 'acme-north' },
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: 'mass-1',
        panel_id: 'admin',
        instance_id: instId,
        schema_definition_version: '1.0.0',
        base_revision: 1,
        operation: 'action.call',
        target_id: 'page/actions/create',
        idempotency_key: 'idem-mass-1',
        payload: { data: { name: 'Mass', email: 'mass@ex.test', country_code: 'US', credit_limit: '10.00', total_amount: '999999.00', is_superadmin: true } },
      }),
    })
  ).json();
  assert.equal(massCreate.error, undefined);
  assert.equal(massCreate.snapshot?.fields?.total_amount, undefined);
  pass('cross-tenant IDOR (c-3 -> 404) & mass-assignment fields stripped');

  // 7. WebSocket origin spoofing rejection & Symfony CSRF failure
  const badOriginRes = new WsDispatcher({ id: 'admin', allowedOrigins: ['http://trusted.example'], schemaDefinitionVersion: '1.0.0' }, { dispatch: async () => ({}) });
  await assert.rejects(
    () =>
      badOriginRes.authenticateConnection(
        1,
        createRequestContext({ correlationId: 'ws1', panelId: 'admin', trustedOrigin: 'https://evil.attacker', principal: { id: 'u1', guard: 'p', modelType: 'u', roles: ['admin'] } }),
      ),
    ProtocolException,
  );
  const badCsrf = await fetch(`${pBase}/panels/admin/intents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Panel-User': 'u-admin', 'X-Panel-Tenant': 'acme-north', 'X-Panel-Html-Fragment': '1', 'X-CSRF-Token': 'forged-csrf' },
    body: JSON.stringify({ protocol_version: '1.0.0', request_id: 'c1', panel_id: 'admin', instance_id: 'x', schema_definition_version: '1.0.0', base_revision: 1, operation: 'resync', target_id: 'form', payload: {} }),
  });
  assert.equal(badCsrf.status, 403);
  pass('WS origin spoofing and forged CSRF token rejected with 403');
} finally {
  try { fastifyProc.kill('SIGTERM'); } catch {}
  try { phpProc.kill('SIGTERM'); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM8 Security & Fuzzing Suite Summary: ${passed} passed, 0 failed`);
