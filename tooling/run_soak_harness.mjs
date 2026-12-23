import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const durationSeconds = Math.max(5, Number(args.get('duration-seconds') ?? 10));
const virtualSessions = Math.max(10, Number(args.get('sessions') ?? 100));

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
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m8-soak-'));
const dbPath = path.join(tmpDir, 'soak-100k.sqlite');

try {
  // 1. Seed deterministic 100,000 orders + 10,000 customers across 10 tenants
  execFileSync(
    'node',
    [
      '--input-type=module',
      '-e',
      `import fs from 'node:fs'; import { PrismaClient, migrateAndSeedSqliteSchema } from './packages/persistence-prisma/dist/index.js'; process.env.DATABASE_URL='file:' + ${JSON.stringify(dbPath)}; const p = new PrismaClient(); await migrateAndSeedSqliteSchema(p, JSON.parse(fs.readFileSync('protocol/conformance/seed.json','utf8'))); await p.$disconnect();`,
    ],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  const seedPhp = `<?php
$pdo = new PDO('sqlite:' . ${JSON.stringify(dbPath)});
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
$pdo->exec('CREATE INDEX IF NOT EXISTS idx_orders_t_status_date ON orders(tenant_id, status, order_date)');
$pdo->exec('CREATE INDEX IF NOT EXISTS idx_orders_t_cust ON orders(tenant_id, customer_id)');

$pdo->beginTransaction();
$ts = '2026-12-22T12:00:00Z';
$tStmt = $pdo->prepare('INSERT INTO tenants (id, slug, name, default_currency, default_timezone, created_at) VALUES (?, ?, ?, ?, ?, ?)');
for ($t = 3; $t <= 10; $t++) {
    $tStmt->execute(["t-$t", "tenant-$t", "Tenant $t", 'USD', 'UTC', $ts]);
}
$cStmt = $pdo->prepare('INSERT INTO customers (id, tenant_id, name, email, country_code, tax_id, credit_limit, is_active, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?)');
for ($i = 100; $i < 10100; $i++) {
    $tid = ($i % 10 === 0) ? 't-acme' : (($i % 10 === 1) ? 't-beta' : 't-' . (($i % 8) + 3));
    $cStmt->execute(["c-s-$i", $tid, "Cust $i", "c$i@soak.test", 'US', "99-$i", '1000.00', $ts]);
}
$oStmt = $pdo->prepare('INSERT INTO orders (id, tenant_id, customer_id, order_number, status, order_date, total_amount, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)');
$statuses = ['draft', 'pending', 'approved', 'cancelled'];
for ($j = 100; $j < 100100; $j++) {
    $tid = ($j % 10 === 0) ? 't-acme' : (($j % 10 === 1) ? 't-beta' : 't-' . (($j % 8) + 3));
    $cid = ($j % 10 === 0) ? 'c-1' : (($j % 10 === 1) ? 'c-3' : 'c-s-' . (100 + ($j % 10000)));
    $oStmt->execute(["o-s-$j", $tid, $cid, "SOAK-ORD-$j", $statuses[$j % 4], '2026-03-08', '119.4800', $ts]);
}
$pdo->commit();
$counts = [
    'customers' => (int) $pdo->query('SELECT COUNT(*) FROM customers')->fetchColumn(),
    'orders' => (int) $pdo->query('SELECT COUNT(*) FROM orders')->fetchColumn(),
];
echo json_encode($counts);
`;
  const seedScript = path.join(tmpDir, 'seed_100k.php');
  fs.writeFileSync(seedScript, seedPhp);
  const seedCounts = JSON.parse(execFileSync('php', [seedScript], { encoding: 'utf8' }));
  assert.ok(seedCounts.orders >= 100000, `Expected >=100,000 orders, got ${seedCounts.orders}`);
  assert.ok(seedCounts.customers >= 10000, `Expected >=10,000 customers, got ${seedCounts.customers}`);

  // 2. Launch Fastify Node worker AND Fastify Bun worker against the 100k indexed database
  const nodePort = await getFreePort();
  const bunPort = await getFreePort();
  const basePath = '/admin-proxy';

  // Copy SQLite file + WAL safely after setting DELETE journal_mode on seed DB
  execFileSync('php', ['-r', `$p = new PDO('sqlite:' . ${JSON.stringify(dbPath)}); $p->exec('PRAGMA journal_mode=DELETE;');`]);
  fs.copyFileSync(dbPath, path.join(tmpDir, 'bun-clone.sqlite'));

  const nodeProc = spawn('node', [path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(nodePort),
      PANEL_SUITE_BASE_PATH: basePath,
      PANEL_SUITE_DB: dbPath,
      PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'node-st'),
    },
    stdio: 'ignore',
  });

  const bunProc = spawn('bun', ['run', path.join(repoRoot, 'examples/node-fastify-m4/dist/server.js')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(bunPort),
      PANEL_SUITE_BASE_PATH: basePath,
      PANEL_SUITE_DB: path.join(tmpDir, 'bun-clone.sqlite'),
      PANEL_SUITE_STORAGE_DIR: path.join(tmpDir, 'bun-st'),
    },
    stdio: 'ignore',
  });

  const nodeBase = `http://127.0.0.1:${nodePort}${basePath}`;
  const bunBase = `http://127.0.0.1:${bunPort}${basePath}`;
  await Promise.all([waitForServer(`${nodeBase}/health/ready`), waitForServer(`${bunBase}/health/ready`)]);

  // Pre-warm sessions (45% acme-north, 45% beta-south, 10% search/create)
  const sessions = [];
  for (let s = 0; s < virtualSessions; s++) {
    const targetBase = s % 2 === 0 ? nodeBase : bunBase;
    const isBeta = s % 3 === 0;
    const user = isBeta ? 'u-beta-only' : 'u-admin';
    const tenant = isBeta ? 'beta-south' : 'acme-north';
    const r = await fetch(`${targetBase}/panels/admin/bootstrap?route=orders.list`, {
      headers: { 'X-Panel-User': user, 'X-Panel-Tenant': tenant },
    });
    if (r.status !== 200) {
      throw new Error(`Bootstrap failed (${targetBase} ${user} ${tenant}): ${r.status} ${await r.text()}`);
    }
    const body = await r.json();
    sessions.push({ targetBase, user, tenant, isBeta, instanceId: body.instance_id, rev: body.revision });
  }

  const readProcRssKb = (pid) => {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const m = /VmRSS:\s+(\d+)\s+kB/.exec(stat);
      return m ? Number(m[1]) : 0;
    } catch {
      return 0;
    }
  };

  const warmupNodeRssKb = readProcRssKb(nodeProc.pid);
  const warmupBunRssKb = readProcRssKb(bunProc.pid);

  // 2b. Measure local reactive/query latency on 100k indexed DB (excludes multi-session queue RTT per M0b spec)
  const localLatencies = [];
  const sampleSess = sessions[0];
  for (let m = 0; m < 60; m++) {
    const t0 = performance.now();
    const r = await fetch(`${sampleSess.targetBase}/panels/admin/intents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Panel-User': sampleSess.user, 'X-Panel-Tenant': sampleSess.tenant },
      body: JSON.stringify({
        protocol_version: '1.0.0',
        request_id: `lat-${m}`,
        panel_id: 'admin',
        instance_id: sampleSess.instanceId,
        schema_definition_version: '1.0.0',
        base_revision: sampleSess.rev,
        operation: 'table.query',
        target_id: 'table',
        payload: { page: (m % 5) + 1, per_page: 15, sort: 'order_date', direction: 'desc' },
      }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    sampleSess.rev = data.revision ?? sampleSess.rev;
    localLatencies.push(performance.now() - t0);
  }
  const sortedLocal = [...localLatencies].sort((a, b) => a - b);
  const localP50 = percentile(sortedLocal, 50);
  const localP95 = percentile(sortedLocal, 95);
  const localP99 = percentile(sortedLocal, 99);

  // 3. Execute concurrent soak workload across the 100 virtual sessions (paced 100ms think time)
  const latencies = [];
  let totalOps = 0;
  let errorOps = 0;
  let tenantLeaks = 0;
  const endAt = performance.now() + durationSeconds * 1000;

  await Promise.all(
    sessions.map(async (sess, idx) => {
      while (performance.now() < endAt) {
        const opRoll = (totalOps + idx) % 20;
        const t0 = performance.now();
        try {
          if (opRoll < 16) {
            // table.query (filtered + paginated on 100k orders)
            const r = await fetch(`${sess.targetBase}/panels/admin/intents`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Panel-User': sess.user, 'X-Panel-Tenant': sess.tenant },
              body: JSON.stringify({
                protocol_version: '1.0.0',
                request_id: `sk-${idx}-${totalOps}`,
                panel_id: 'admin',
                instance_id: sess.instanceId,
                schema_definition_version: '1.0.0',
                base_revision: sess.rev,
                operation: 'table.query',
                target_id: 'table',
                payload: { page: ((idx % 10) + 1), per_page: 15, sort: 'order_date', direction: 'desc' },
              }),
            });
            if (r.status === 200) {
              const data = await r.json();
              sess.rev = data.revision ?? sess.rev;
              const rows = data.snapshot?.table?.rows ?? [];
              for (const row of rows) {
                if (sess.isBeta && row.id === 'o-1') tenantLeaks++;
                if (!sess.isBeta && row.id === 'o-3') tenantLeaks++;
              }
            } else {
              errorOps++;
            }
          } else {
            // search / bootstrap resync check
            const r = await fetch(`${sess.targetBase}/panels/admin/bootstrap?route=customers.list`, {
              headers: { 'X-Panel-User': sess.user, 'X-Panel-Tenant': sess.tenant },
            });
            if (r.status === 200) {
              const b = await r.json();
              const ids = (b.snapshot?.table?.rows ?? []).map((rw) => rw.id);
              if (sess.isBeta && ids.includes('c-1')) tenantLeaks++;
              if (!sess.isBeta && ids.includes('c-3')) tenantLeaks++;
            } else {
              errorOps++;
            }
          }
        } catch {
          errorOps++;
        }
        latencies.push(performance.now() - t0);
        totalOps++;
        await new Promise((r) => setTimeout(r, 100));
      }
    }),
  );

  const endNodeRssKb = readProcRssKb(nodeProc.pid);
  const endBunRssKb = readProcRssKb(bunProc.pid);
  const sortedLat = [...latencies].sort((a, b) => a - b);
  const p50 = percentile(sortedLat, 50);
  const p95 = percentile(sortedLat, 95);
  const p99 = percentile(sortedLat, 99);
  const errRatePct = totalOps > 0 ? Number(((errorOps / totalOps) * 100).toFixed(4)) : 0;

  assert.equal(tenantLeaks, 0, `Detected ${tenantLeaks} cross-tenant leaks during concurrent soak`);
  assert.ok(errRatePct < 0.01, `Error rate ${errRatePct}% exceeds 0.01% threshold`);
  assert.ok(localP95 <= 80, `Isolated 100k DB table.query p95 ${localP95} ms exceeds 80 ms M0b budget`);

  const report = {
    status: 'ok',
    soak_mode: 'accelerated-in-session',
    full_24h_wall_clock_soak: 'NOT RUN (scheduled in .github/workflows/nightly-soak-and-rc.yml)',
    duration_seconds: durationSeconds,
    virtual_sessions: virtualSessions,
    dataset: seedCounts,
    total_operations: totalOps,
    error_operations: errorOps,
    error_rate_pct: errRatePct,
    cross_tenant_leaks: tenantLeaks,
    isolated_100k_latency_ms: { p50: localP50, p95: localP95, p99: localP99 },
    concurrent_100_session_soak_rtt_ms: { p50, p95, p99 },
    memory_rss_kb: {
      node_warmup: warmupNodeRssKb,
      node_end: endNodeRssKb,
      bun_warmup: warmupBunRssKb,
      bun_end: endBunRssKb,
    },
    within_80ms_p95_budget: localP95 <= 80,
  };

  const outReport = path.join(repoRoot, '.artifacts/rc-0.1.0/soak/accelerated-soak-report.json');
  fs.mkdirSync(path.dirname(outReport), { recursive: true });
  fs.writeFileSync(outReport, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  try { nodeProc.kill('SIGTERM'); } catch {}
  try { bunProc.kill('SIGTERM'); } catch {}
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
