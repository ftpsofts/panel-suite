import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m4-npm-smoke-'));
const tarDir = path.join(tmpDir, 'tarballs');
const appDir = path.join(tmpDir, 'consumer-app');
fs.mkdirSync(tarDir, { recursive: true });
fs.mkdirSync(appDir, { recursive: true });

const pkgs = [
  'packages/backend-node-core',
  'packages/render-html-node',
  'packages/adapter-fastify',
  'packages/persistence-drizzle',
];

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] npm-smoke: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] npm-smoke: ${name} ${detail}`);
  }
}

try {
  const env = { ...process.env };
  const tgzPaths = {};
  for (const pkgRel of pkgs) {
    const pkgDir = path.join(repoRoot, pkgRel);
    const out = execFileSync('pnpm', ['pack', '--pack-destination', tarDir], {
      cwd: pkgDir,
      env,
      encoding: 'utf8',
    }).trim();
    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    const tgzName = out.split('\n').pop()?.trim() || '';
    const resolvedTgz = path.isAbsolute(tgzName) ? tgzName : path.join(tarDir, path.basename(tgzName));
    tgzPaths[pkgJson.name] = resolvedTgz;
    check(`packed ${pkgJson.name}`, fs.existsSync(resolvedTgz), resolvedTgz);
  }

  fs.writeFileSync(
    path.join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: 'external-panel-consumer',
        version: '1.0.0',
        type: 'module',
        private: true,
        dependencies: {
          '@ftpsofts/panel-suite-backend-node-core': `file:${tgzPaths['@ftpsofts/panel-suite-backend-node-core']}`,
          '@ftpsofts/panel-suite-render-html-node': `file:${tgzPaths['@ftpsofts/panel-suite-render-html-node']}`,
          '@ftpsofts/panel-suite-adapter-fastify': `file:${tgzPaths['@ftpsofts/panel-suite-adapter-fastify']}`,
          '@ftpsofts/panel-suite-persistence-drizzle': `file:${tgzPaths['@ftpsofts/panel-suite-persistence-drizzle']}`,
          'better-sqlite3': '^11.10.0',
          fastify: '^5.12.10',
        },
      },
      null,
      2,
    ),
  );

  // Install outside monorepo via standard npm (no workspace:* links!)
  const inst = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: appDir,
    env,
    encoding: 'utf8',
  });
  check('npm install outside monorepo succeeded', inst.status === 0, inst.stderr);

  const script = `
import fs from 'node:fs';
import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { FixedClock, PanelDispatcher } from '@ftpsofts/panel-suite-backend-node-core';
import { registerPanelSuiteFastify, LocalStorageAdapterNode } from '@ftpsofts/panel-suite-adapter-fastify';
import {
  DrizzleIdempotencyLedger,
  DrizzleMembershipPolicy,
  DrizzleOutboxStore,
  DrizzlePersistenceAdapter,
  DrizzleStateStore,
  migrateAndSeedDrizzle,
  schema,
  wrapSqliteExecutor,
} from '@ftpsofts/panel-suite-persistence-drizzle';

const sqlite = new Database(':memory:');
const raw = wrapSqliteExecutor(sqlite);
const db = drizzle(sqlite, { schema });
const seed = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(repoRoot, 'protocol/conformance/seed.json'))}, 'utf8'));
migrateAndSeedDrizzle(raw, seed);

const panel = {
  id: 'admin',
  brandName: 'External NPM Smoke',
  routePrefix: '/admin',
  resources: {
    customers: {
      slug: 'customers',
      label: 'Customer',
      pluralLabel: 'Customers',
      table: 'customers',
      searchableColumns: ['name', 'email'],
      sortableColumns: ['id', 'name'],
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
      columns: [
        { name: 'name', label: 'Name', sortable: true },
        { name: 'credit_limit', label: 'Credit', formatKind: 'currency', sortable: false },
      ],
    },
  },
};

const persistence = new DrizzlePersistenceAdapter(db, raw);
const stateStore = new DrizzleStateStore(db, raw);
const idempotency = new DrizzleIdempotencyLedger(persistence);
const outbox = new DrizzleOutboxStore(persistence);
const policy = new DrizzleMembershipPolicy(db);
const dispatcher = new PanelDispatcher(panel, persistence, stateStore, idempotency, policy, {
  outbox,
  storage: new LocalStorageAdapterNode(${JSON.stringify(path.join(tmpDir, 'q'))}, ${JSON.stringify(path.join(tmpDir, 'd'))}),
});

const app = Fastify({ logger: false });
await registerPanelSuiteFastify(app, {
  panel,
  dispatcher,
  persistence,
  stateStore,
  basePath: '/admin',
  mode: 'html',
  clock: new FixedClock('2026-12-22T12:00:00Z'),
  contextResolver: {
    async resolveTenant(slug) {
      const r = sqlite.prepare('SELECT id, slug, name, default_currency FROM tenants WHERE slug = ?').get(slug);
      return r ? { id: r.id, slug: r.slug, name: r.name, currency: r.default_currency } : null;
    },
    async resolvePrincipal(uid, tid) {
      const roles = tid ? sqlite.prepare('SELECT role FROM memberships WHERE user_id = ? AND tenant_id = ?').all(uid, tid).map((x) => x.role) : [];
      return { id: uid, guard: 'panel', modelType: 'users', roles };
    },
  },
});

const addr = await app.listen({ port: 0, host: '127.0.0.1' });
const boot = await fetch(addr + '/admin/panels/admin/bootstrap?route=customers.list&user=u-viewer&tenant=acme-north').then((r) => r.json());
const html = await fetch(addr + '/admin/?user=u-viewer&tenant=acme-north&route=customers.list').then((r) => r.text());
await app.close();
sqlite.close();
console.log(JSON.stringify({ rows: boot.snapshot.table.rows.length, hasCurrency: html.includes('$1,234.57') }));
`;
  fs.writeFileSync(path.join(appDir, 'smoke.mjs'), script);
  const run = spawnSync('node', ['smoke.mjs'], { cwd: appDir, env, encoding: 'utf8' });
  const parsed = run.status === 0 ? JSON.parse(run.stdout.trim()) : null;
  check('outside-monorepo consumer boots Fastify + Drizzle and renders $1,234.57', run.status === 0 && parsed?.rows === 2 && parsed?.hasCurrency === true, run.stderr || run.stdout);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM4 npm Pack Smoke Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
