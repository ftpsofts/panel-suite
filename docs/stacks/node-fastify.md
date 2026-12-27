<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/nodejs.svg" alt="Node.js and Bun" height="44" />
</p>

# Node.js & Bun (Fastify + Prisma / Drizzle) Stack Guide

Run the full TypeScript engine on Node.js (`v24+`) or Bun (`v1.5+`) with Fastify 5, bidirectional WebSockets, Prisma ORM or Drizzle ORM (`better-sqlite3` / `bun:sqlite`), and native server-side HTML rendering (`HtmlPanelRendererNode`).

- **Packages:** `@ftpsofts/panel-suite-backend-node-core`, `@ftpsofts/panel-suite-adapter-fastify`, `@ftpsofts/panel-suite-persistence-prisma`, `@ftpsofts/panel-suite-persistence-drizzle`, `@ftpsofts/panel-suite-render-html-node`
- **Persistence tier:** `relational-full` (all 15 conformance scenarios + post-commit crash recovery + transactional outbox)
- **Tested runtimes:** Node.js `v24.24.0`, Bun `1.5.0` (experimental spike on Deno `2.5.6`)
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / Frontend UI)

**1. Backend runtime packages (npm):**
```bash
# Current RC (0.1.0-rc.1) — swap persistence-prisma for persistence-drizzle if using Drizzle
pnpm add @ftpsofts/panel-suite-backend-node-core@rc @ftpsofts/panel-suite-adapter-fastify@rc @ftpsofts/panel-suite-persistence-prisma@rc @ftpsofts/panel-suite-render-html-node@rc

# Upcoming stable (0.1.x)
pnpm add @ftpsofts/panel-suite-backend-node-core @ftpsofts/panel-suite-adapter-fastify @ftpsofts/panel-suite-persistence-prisma @ftpsofts/panel-suite-render-html-node
```

**2. CLI & Frontend UI host (npm):**
```bash
npm i -g @ftpsofts/panel-suite-cli@rc      # stable: @ftpsofts/panel-suite-cli
pnpm add @ftpsofts/panel-suite-ui-html@rc  # zero-build HTML needs no bundler; or ui-react / ui-vue / ui-svelte / ui-angular
```

## 1. Define Your Panel & Wire Fastify

See [examples/node-fastify-m4/src/server.ts](../../examples/node-fastify-m4/src/server.ts) and [examples/node-fastify-m4/src/panel.ts](../../examples/node-fastify-m4/src/panel.ts):

```ts
import Fastify from 'fastify';
import { PanelDispatcher } from '@ftpsofts/panel-suite-backend-node-core';
import { registerPanelSuiteFastify } from '@ftpsofts/panel-suite-adapter-fastify';
import {
  PrismaClient,
  PrismaIdempotencyLedger,
  PrismaMembershipPolicy,
  PrismaOutboxStore,
  PrismaPersistenceAdapter,
  PrismaStateStore,
  migrateAndSeedSqliteSchema,
} from '@ftpsofts/panel-suite-persistence-prisma';

const prisma = new PrismaClient();
await migrateAndSeedSqliteSchema(prisma, seedData);

const persistence = new PrismaPersistenceAdapter(prisma);
const stateStore = new PrismaStateStore(prisma);

const dispatcher = new PanelDispatcher(
  panel,
  persistence,
  stateStore,
  new PrismaIdempotencyLedger(persistence),
  new PrismaMembershipPolicy(prisma),
  { outbox: new PrismaOutboxStore(persistence) },
);

const app = Fastify();
await registerPanelSuiteFastify(app, {
  panel,
  dispatcher,
  persistence,
  stateStore,
  basePath: '/admin-proxy',
  mode: 'html', // or 'react' pointing reactDistDir at any SPA dist folder
  contextResolver: {
    resolveTenant: async (slug) => /* lookup tenant */ null,
    resolvePrincipal: async (userId, tenantId) => /* lookup user + roles */ null,
  },
});

await app.listen({ port: 3400, host: '127.0.0.1' });
```

## 2. Using Drizzle ORM (`bun:sqlite` or Node)

Swap Prisma for `@ftpsofts/panel-suite-persistence-drizzle` (`DrizzlePersistenceAdapter`, `DrizzleStateStore`, `DrizzleIdempotencyLedger`) when targeting lightweight edge/Bun containers with zero native query-engine binaries.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
