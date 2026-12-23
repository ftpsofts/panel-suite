import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { FixedClock, PanelDispatcher } from '@ftpsofts/panel-suite-backend-node-core';
import { LocalStorageAdapterNode, registerPanelSuiteFastify } from '@ftpsofts/panel-suite-adapter-fastify';
import {
  migrateAndSeedSqliteSchema,
  PrismaClient,
  PrismaIdempotencyLedger,
  PrismaMembershipPolicy,
  PrismaOutboxStore,
  PrismaPersistenceAdapter,
  PrismaStateStore,
} from '@ftpsofts/panel-suite-persistence-prisma';
import { buildReferenceDomainPanel } from './panel.js';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const port = Number(process.env.PORT ?? 3400);
const basePath = process.env.PANEL_SUITE_BASE_PATH ?? '/admin-proxy';
const mode = (process.env.PANEL_SUITE_MODE === 'react' ? 'react' : 'html') as 'react' | 'html';
const dbPath = process.env.PANEL_SUITE_DB ?? path.join(os.tmpdir(), `ps-m4-node-${process.pid}.sqlite`);
const storageDir = process.env.PANEL_SUITE_STORAGE_DIR ?? path.join(os.tmpdir(), `ps-m4-storage-${process.pid}`);

process.env.DATABASE_URL = `file:${dbPath}`;
const prisma = new PrismaClient();
const seed = JSON.parse(fs.readFileSync(path.join(repoRoot, 'protocol/conformance/seed.json'), 'utf8')) as Record<string, unknown>;
await migrateAndSeedSqliteSchema(prisma, seed);

const persistence = new PrismaPersistenceAdapter(prisma);
const stateStore = new PrismaStateStore(prisma);
const idempotency = new PrismaIdempotencyLedger(persistence);
const outbox = new PrismaOutboxStore(persistence);
const policy = new PrismaMembershipPolicy(prisma);
const storage = new LocalStorageAdapterNode(path.join(storageDir, 'q'), path.join(storageDir, 'd'));
const panel = buildReferenceDomainPanel();
const dispatcher = new PanelDispatcher(panel, persistence, stateStore, idempotency, policy, {
  storage,
  outbox,
});

const app = Fastify({ logger: false });
await registerPanelSuiteFastify(app, {
  panel,
  dispatcher,
  persistence,
  stateStore,
  basePath,
  mode,
  runtimeId: typeof (globalThis as Record<string, unknown>).Bun !== 'undefined' ? 'bun-fastify' : 'node-fastify',
  clock: process.env.PANEL_SUITE_FIXED_CLOCK === '1' ? new FixedClock('2026-12-22T12:00:00Z') : undefined,
  uiHtmlDistDir: path.join(repoRoot, 'packages/ui-html/dist'),
  reactDistDir: process.env.PANEL_SUITE_SPA_DIR || path.join(repoRoot, 'examples/react-mixed-m2/public/dist'),
  contextResolver: {
    async resolveTenant(slugOrId: string) {
      const t = await prisma.tenant.findFirst({ where: { OR: [{ slug: slugOrId }, { id: slugOrId }] } });
      return t ? { id: t.id, slug: t.slug, name: t.name, currency: t.default_currency } : null;
    },
    async resolvePrincipal(userId: string, tenantId: string | null) {
      const u = await prisma.user.findUnique({ where: { id: userId } });
      if (!u) return null;
      const roles = tenantId
        ? (await prisma.membership.findMany({ where: { user_id: userId, tenant_id: tenantId } })).map((m: { role: string }) => m.role)
        : [];
      return { id: u.id, guard: 'panel', modelType: 'users', roles };
    },
  },
});

await app.listen({ port, host: '127.0.0.1' });
console.log(`M4 Fastify+Prisma server (${mode}) listening on http://127.0.0.1:${port}${basePath}`);

const shutdown = async () => {
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
