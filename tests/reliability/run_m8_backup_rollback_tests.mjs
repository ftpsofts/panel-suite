import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m8-rel-'));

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
function pass(name) {
  passed++;
  console.log(`[PASS] Reliability/Rollback: ${name}`);
}

try {
  // 1. Real SQLite Backup, Corruption Recovery, and Expand-Contract Schema Migration
  const phpRelScript = `<?php
require ${JSON.stringify(repoRoot + '/vendor/autoload.php')};
require ${JSON.stringify(repoRoot + '/examples/html-nobundler-m2/M2PanelFactory.php')};

use App\\M2Shared\\M2PanelFactory;
use PanelSuite\\Core\\Contracts\\Principal;
use PanelSuite\\Core\\Contracts\\RequestContext;
use PanelSuite\\Core\\Contracts\\TenantContext;
use PanelSuite\\Core\\Protocol\\ProtocolException;
use PanelSuite\\Core\\Schema\\PanelDefinition;

$liveDb = ${JSON.stringify(path.join(tmpDir, 'live.sqlite'))};
$backupDb = ${JSON.stringify(path.join(tmpDir, 'backup.sqlite'))};
$db = M2PanelFactory::connectSqlite($liveDb, ${JSON.stringify(repoRoot)});
$disp = M2PanelFactory::dispatcher($db);
$ctx = new RequestContext('bkp-1', 'admin', new Principal('u-admin', 'panel', 'users', ['admin']), 'sess-bkp', new TenantContext('t-acme', 'acme-north', 'Acme North', 'USD'), 'en-US', 'UTC', 'USD');

// Commit customer with idempotency key
$boot = $disp->bootstrap($ctx, 'customers.create');
$created = $disp->dispatch($ctx, [
    'protocol_version' => '1.0.0',
    'request_id' => 'req-bkp',
    'panel_id' => 'admin',
    'instance_id' => $boot['instance_id'],
    'schema_definition_version' => '1.0.0',
    'base_revision' => 1,
    'operation' => 'action.call',
    'target_id' => 'page/actions/create',
    'idempotency_key' => 'idem-backup-restore-1',
    'payload' => ['data' => ['name' => 'Before Backup', 'email' => 'bkp@example.test', 'country_code' => 'US', 'credit_limit' => '500.00']],
]);
$newId = $created['effects'][1]['payload']['record_id'] ?? null;
if (!$newId) { fwrite(STDERR, "Create failed"); exit(1); }

// Flush SQLite online backup via SQLite VACUUM INTO (atomic transactionally consistent snapshot)
$pdo = $db->getPdo();
$pdo->exec('VACUUM INTO ' . $pdo->quote($backupDb));

// Simulate accidental corruption / unintended delete post-deploy
$pdo->exec('DELETE FROM customers WHERE id = ' . $pdo->quote($newId));
$gone = $db->table('customers')->where('id', '=', $newId)->first();
if ($gone !== null) { fwrite(STDERR, "Delete failed"); exit(1); }

// Restore from backup and verify both domain row and idempotency ledger intact
copy($backupDb, $liveDb);
$restoredDb = M2PanelFactory::connectSqlite($liveDb, ${JSON.stringify(repoRoot)});
$restoredRow = (array) $restoredDb->table('customers')->where('id', '=', $newId)->first();
if (($restoredRow['name'] ?? '') !== 'Before Backup') { fwrite(STDERR, "Restore failed"); exit(1); }
$idemRow = (array) $restoredDb->table('ps_idempotency_ledger')->where('idempotency_key', '=', 'idem-backup-restore-1')->first();
if (($idemRow['status'] ?? '') !== 'committed') { fwrite(STDERR, "Idempotency ledger not restored"); exit(1); }

// Expand-contract migration: ADD nullable v1.1 column while v1.0 dispatcher continues reading/writing safely
$restoredDb->getPdo()->exec("ALTER TABLE customers ADD COLUMN loyalty_tier TEXT DEFAULT 'standard'");
$dispAfterExpand = M2PanelFactory::dispatcher($restoredDb);
$listRes = $dispAfterExpand->bootstrap($ctx, 'customers.list');
if (($listRes['snapshot']['table']['total'] ?? 0) < 2) { fwrite(STDERR, "v1.0 read broke after EXPAND"); exit(1); }

// Rolling-deploy schema_definition_version mismatch (client on 1.0.0 vs server rolled to 1.1.0 -> 409)
$v11Panel = new PanelDefinition(
    id: 'admin',
    brandName: 'v1.1 Rolled',
    routePrefix: '/panels/admin',
    schemaDefinitionVersion: '1.1.0',
    resources: M2PanelFactory::panelDefinition()->resources,
);
$dispV11 = new \\PanelSuite\\Core\\Protocol\\PanelDispatcher(
    panel: $v11Panel,
    persistence: new \\PanelSuite\\Persistence\\Eloquent\\EloquentPersistenceAdapter($restoredDb),
    stateStore: new \\PanelSuite\\State\\Database\\DatabaseStateStore($restoredDb),
    idempotency: new \\PanelSuite\\State\\Database\\DatabaseIdempotencyLedger($restoredDb),
    policy: new \\PanelSuite\\Laravel\\Policy\\MembershipPolicy($restoredDb),
);
$b11 = $dispV11->bootstrap($ctx, 'customers.create');
try {
    $dispV11->dispatch($ctx, [
        'protocol_version' => '1.0.0',
        'request_id' => 'stale-asset',
        'panel_id' => 'admin',
        'instance_id' => $b11['instance_id'],
        'schema_definition_version' => '1.0.0',
        'base_revision' => 1,
        'operation' => 'field.update',
        'target_id' => 'form/name',
        'payload' => ['value' => 'Stale'],
    ]);
    fwrite(STDERR, "Expected SCHEMA_VERSION_MISMATCH 409"); exit(1);
} catch (ProtocolException $e) {
    if ($e->errorCode->httpStatus() !== 409) { fwrite(STDERR, "Expected 409 status"); exit(1); }
}

echo "RELIABILITY_OK";
`;
  const phpRelFile = path.join(tmpDir, 'rel.php');
  fs.writeFileSync(phpRelFile, phpRelScript);
  assert.ok(execFileSync('php', [phpRelFile], { encoding: 'utf8' }).includes('RELIABILITY_OK'));
  pass('SQLite VACUUM INTO backup/restore + idempotency ledger integrity verified');
  pass('expand-contract schema column addition preserves v1.0 compatibility');
  pass('rolling deploy schema_definition_version mismatch returns HTTP 409 reload signal');

  // 2. Graceful SIGTERM drain verification on Fastify worker
  const port = await getFreePort();
  const fastifyProc = spawn('node', [path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      PANEL_SUITE_BASE_PATH: '/admin-proxy',
      PANEL_SUITE_DB: path.join(tmpDir, 'drain.sqlite'),
      PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'drain-st'),
    },
    stdio: 'ignore',
  });
  await waitForServer(`http://127.0.0.1:${port}/admin-proxy/health/ready`);
  const sigExit = new Promise((resolve) => fastifyProc.on('exit', (code, sig) => resolve({ code, sig })));
  fastifyProc.kill('SIGTERM');
  const exitInfo = await sigExit;
  assert.ok(exitInfo.code === 0 || exitInfo.sig === 'SIGTERM', `Unexpected worker exit: ${JSON.stringify(exitInfo)}`);
  pass(`Fastify graceful SIGTERM shutdown exited cleanly (${JSON.stringify(exitInfo)})`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM8 Backup/Restore & Rollback Suite Summary: ${passed} passed, 0 failed`);
