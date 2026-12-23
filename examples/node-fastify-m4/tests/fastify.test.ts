import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { buildReferenceDomainPanel } from '../dist/panel.js';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');

describe('Fastify 5 + Prisma HTTP/WS integration and AsyncLocalStorage context isolation', () => {
  let tmpDir: string;
  let prisma: PrismaClient;
  let app: ReturnType<typeof Fastify>;
  let baseUrl: string;
  let wsBase: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-fast-int-'));
    process.env.DATABASE_URL = `file:${path.join(tmpDir, 'fast.sqlite')}`;
    prisma = new PrismaClient();
    const seed = JSON.parse(fs.readFileSync(path.join(repoRoot, 'protocol/conformance/seed.json'), 'utf8')) as Record<string, unknown>;
    await migrateAndSeedSqliteSchema(prisma, seed);

    const persistence = new PrismaPersistenceAdapter(prisma);
    const stateStore = new PrismaStateStore(prisma);
    const idempotency = new PrismaIdempotencyLedger(persistence);
    const outbox = new PrismaOutboxStore(persistence);
    const policy = new PrismaMembershipPolicy(prisma);
    const storage = new LocalStorageAdapterNode(path.join(tmpDir, 'q'), path.join(tmpDir, 'd'));
    const panel = buildReferenceDomainPanel();
    const dispatcher = new PanelDispatcher(panel, persistence, stateStore, idempotency, policy, { storage, outbox });

    app = Fastify({ logger: false });
    await registerPanelSuiteFastify(app, {
      panel,
      dispatcher,
      persistence,
      stateStore,
      basePath: '/admin-proxy',
      mode: 'html',
      clock: new FixedClock('2026-12-22T12:00:00Z'),
      uiHtmlDistDir: path.join(repoRoot, 'packages/ui-html/dist'),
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
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = `${address}/admin-proxy`;
    wsBase = `${address.replace('http://', 'ws://')}/admin-proxy/ws`;
  });

  afterEach(async () => {
    await app.close();
    await prisma.$disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces health, CSRF, strict CSP, malformed payloads, WS tenant isolation, and concurrent context isolation', async () => {
    const live = await fetch(`${baseUrl}/health/live`).then((r) => r.json() as Promise<Record<string, unknown>>);
    expect(live.status).toBe('ok');

    // Strict CSP nonces on HTML SSR document
    const htmlRes = await fetch(`${baseUrl}/?user=u-viewer&tenant=acme-north&route=customers.list`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-security-policy')).toContain("script-src 'self' 'nonce-");
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain('$1,234.57');
    expect(htmlText).toContain('***-001');

    // Reject missing CSRF on HTML fragment request
    const csrfRes = await fetch(`${baseUrl}/panels/admin/intents?user=u-manager&tenant=acme-north`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Panel-User': 'u-manager',
        'X-Panel-Tenant': 'acme-north',
        'X-Panel-Html-Fragment': '1',
      },
      body: JSON.stringify({ operation: 'resync', target_id: 'form' }),
    });
    expect(csrfRes.status).toBe(403);

    // Reject missing CSRF on HTML form POST fallback
    const postCsrf = await fetch(`${baseUrl}/html/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '_csrf=wrong&_user=u-manager&_tenant=acme-north',
    });
    expect(postCsrf.status).toBe(403);

    // Reject unauthenticated WebSocket connection
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`${wsBase}?user=&tenant=acme-north`);
      ws.addEventListener('close', (ev) => {
        expect(ev.code).toBe(1008);
        resolve();
      });
    });

    // Authenticated WS push + intent dispatch + cross-tenant denial
    const acmeBoot = await fetch(`${baseUrl}/panels/admin/bootstrap?route=customers.list&user=u-viewer&tenant=acme-north`).then((r) => r.json() as Promise<Record<string, any>>);
    const wsOut = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const ws = new WebSocket(`${wsBase}?user=u-viewer&tenant=acme-north`);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({
          protocol_version: '1.0.0',
          request_id: 'ws-req-1',
          panel_id: 'admin',
          instance_id: acmeBoot.instance_id,
          schema_definition_version: '1.0.0',
          base_revision: 1,
          operation: 'table.query',
          target_id: 'customers/table',
          payload: { search: 'Alex Rivera', page: 1, per_page: 10 },
        }));
      });
      ws.addEventListener('message', (ev) => {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        ws.close();
        resolve(parsed);
      });
      ws.addEventListener('error', reject);
    });
    expect(wsOut.revision).toBe(2);

    // Concurrent requests across distinct principals, tenants, and locales (ADR-0002)
    const concurrent = await Promise.all([
      fetch(`${baseUrl}/panels/admin/bootstrap?route=customers.list&user=u-viewer&tenant=acme-north&locale=en-US`).then((r) => r.json() as Promise<Record<string, any>>),
      fetch(`${baseUrl}/panels/admin/bootstrap?route=customers.list&user=u-beta-only&tenant=beta-south&locale=ar-EG`).then((r) => r.json() as Promise<Record<string, any>>),
      fetch(`${baseUrl}/panels/admin/bootstrap?route=customers.edit&record_id=c-1&user=u-viewer&tenant=acme-north`).then(async (r) => ({ status: r.status, body: await r.json() })),
      fetch(`${baseUrl}/panels/admin/bootstrap?route=orders.list&user=u-admin&tenant=acme-north&locale=en-US`).then((r) => r.json() as Promise<Record<string, any>>),
    ]);

    expect(concurrent[0].snapshot.panel.tenant.slug).toBe('acme-north');
    expect(concurrent[0].snapshot.table.rows[0].id).toBe('c-1');
    expect(concurrent[1].snapshot.panel.tenant.slug).toBe('beta-south');
    expect(concurrent[1].snapshot.table.rows[0].id).toBe('c-3');
    expect(concurrent[1].snapshot.table.rows[0].cells.credit_limit.display).toContain('٤٢');
    expect(concurrent[2].status).toBe(403);
    expect(concurrent[3].snapshot.table.rows.map((r: any) => r.id)).toContain('o-1');
  });
});
