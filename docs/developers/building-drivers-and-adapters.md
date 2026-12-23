<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
</p>

# Building Drivers, Adapters, and Plugins

This guide explains how Panel Suite stays cleanly decoupled across languages, ORMs, state stores, and UI libraries—and how you can build and verify your own driver or plugin without changing a single line of core code.

---

## 1. Visual Architecture Overview

Every admin panel built with Panel Suite follows one three-layer boundary: UI hosts render what backends authorize, the framework-free core runs business rules and patches, and adapters talk to your HTTP router, database, or cache.

<p align="center">
  <img src="../assets/diagrams/driver-architecture.svg" alt="Panel Suite 3-Layer Driver and Adapter Architecture" width="100%" />
</p>

### How an Intent Travels Safely

When a user types into a reactive field or clicks Save, Panel Suite protects active typing, enforces tenant & field permissions before touching storage, commits domain writes alongside idempotency + outbox records in one database transaction, and projects formatted `{raw, display}` values back to the UI.

<p align="center">
  <img src="../assets/diagrams/protocol-flow.svg" alt="Panel Suite Intent Lifecycle and Crash Recovery Flow" width="100%" />
</p>

```mermaid
flowchart LR
  UI["UI Host (HTML / React / Vue / Svelte / Angular)"]
  Core["PanelDispatcher (PHP / TypeScript / Python)"]
  Auth["PolicyPort (Deny by Default)"]
  DB["PersistencePort (Transactional DB + Idempotency + Outbox)"]
  State["StateStorePort (Database or Redis)"]

  UI -->|"base_revision + idempotency_key"| Core
  Core --> Auth
  Core -->|"Atomic ACID commit"| DB
  Core -->|"Revision CAS update"| State
  Core -->|"RFC 6902 patch + {raw, display}"| UI
```

---

## 2. Which Extension Contract Should You Implement

| What you want to add | Contract to implement | Working template / reference |
| :--- | :--- | :--- |
| **Database / ORM / API storage driver** | `PersistencePort` + explicit `PersistenceCapabilities` | [templates/minimal-persistence-driver](../../templates/minimal-persistence-driver/src/index.mjs) |
| **Custom UI library or control pack** | `definePanelUI` (`PanelShell`, `TableView`, `FormContainer`, `FieldControl`) | [templates/minimal-ui-pack](../../templates/minimal-ui-pack/src/index.mjs), [examples/third-party-component-template](../../examples/third-party-component-template/package.json) |
| **Session state / locking store** | `StateStorePort` + `IdempotencyLedgerPort` + `LockPort` | [packages/state-database](../../packages/state-database/src/DatabaseStateStore.php), [packages/state-redis](../../packages/state-redis/src/RedisStateStore.php) |
| **Reusable panel module (resources, pages, widgets)** | `PanelPluginContract` + `PluginManifest` (`1.0.0`) | [packages/plugin-rbac-ui](../../packages/plugin-rbac-ui/package.json) (`OQ-005` showcase) |

---

## 3. Building a Custom Persistence Driver (`PersistencePort`)

If your database or REST/document store supports SQL joins (`relational-full`), simple SQL (`relational-limited`), or single-collection lookups (`flat-limited`), declare those operations honestly in `capabilities()`. Core checks capabilities at boot and rejects unsupported queries loudly (`422 CAPABILITY_UNSUPPORTED`) instead of silently dropping filters or scanning full tables in memory.

### Minimal Working Persistence Driver

Start cleanly with the CLI generator or inspect [templates/minimal-persistence-driver/src/index.mjs](../../templates/minimal-persistence-driver/src/index.mjs):

```bash
node packages/cli/dist/bin.js make:driver InventoryStore . --kind=persistence-adapter
```

Every `PersistencePort` driver implements these core guarantees:
1. **`capabilities()`:** Return `tier` (`relational-full`, `relational-limited`, or `flat-limited`) plus boolean flags under `operations` and `transactions`.
2. **`queryRecords(ctx, resource, query)`:** Filter by `ctx.tenant` **before** pagination, sorting, or counting; throw `CapabilityUnsupportedError` if a caller asks for joins/aggregates your backend does not support.
3. **`updateRecordOptimistic(ctx, resource, id, expectedVersion, data)`:** Update only when both tenant scope and `version === expectedVersion` match, returning `null` on conflict so core emits HTTP `409 REVISION_CONFLICT`.
4. **`transaction(fn)` & `healthCheck()`:** Wrap mutations safely and report storage readiness cleanly.

---

## 4. Building a UI Component Pack or Field Adapter

UI hosts never evaluate server strings with `eval()` or `new Function()`. You register components explicitly at build time:

- **Static / native packs:** Provide `PanelShell`, `TableView`, `FormContainer`, and `FieldControl` through `definePanelUI` (`@ftpsofts/panel-suite-ui-react`, `@ftpsofts/panel-suite-ui-vue`, `@ftpsofts/panel-suite-ui-svelte`, or `@ftpsofts/panel-suite-ui-angular`). Missing a required slot throws immediately at startup or build time.
- **Third-party field overrides (lazy or static):** Export your control component and declare it in `staticAdapters` or `allowedDynamicAdapters` inside Vite (`@ftpsofts/panel-suite-vite-plugin-compiler`) or Angular (`@ftpsofts/panel-suite-build-angular`).
- **Canonical formatting rule:** Always display `field.formatted.display` verbatim—never reformat currency, dates, or masked secrets with browser `Intl` APIs.

See [examples/third-party-component-template](../../examples/third-party-component-template/src/index.tsx) for a standalone React field pack ready to customize.

---

## 5. Building an Installable Panel Plugin (`PanelPluginContract`)

Plugins extend an application with resources, pages, dashboard widgets, lifecycle hooks, or component overrides without touching core packages.

1. Ship a `plugin.manifest.json` matching [plugin-manifest.schema.json](../../protocol/schemas/plugin-manifest.schema.json):

```json
{
  "schema_version": "1.0.0",
  "id": "@acme/panel-audit-log",
  "version": "0.1.0",
  "kind": "panel-plugin",
  "license": "MIT",
  "panel_suite_range": "^0.1.0",
  "protocol_range": "^1.0.0",
  "entry_points": {
    "node": "./dist/index.js"
  },
  "dependencies": {},
  "peer_dependencies": {
    "@ftpsofts/panel-suite-backend-node-core": "^0.1.0"
  }
}
```

2. Implement `register(ctx)` and `teardown()`:
   - Core checks `panel_suite_range` and `protocol_range` using SemVer before loading.
   - Core sorts plugin dependencies topologically and rejects dependency cycles, duplicate plugin IDs, or resource/page/component collisions at startup.
   - See [packages/plugin-rbac-ui](../../packages/plugin-rbac-ui/src/index.ts) (TypeScript + [PHP](../../packages/plugin-rbac-ui/php/RbacUiPlugin.php)) for a full Role & Permission Management showcase (`OQ-005`).

---

## 6. Test Your Driver Outside the Monorepo

Run the standalone conformance harness against any external driver, UI pack, or plugin directory—no monorepo test wiring needed:

```bash
node packages/cli/dist/bin.js conformance:run --driver=templates/minimal-persistence-driver
node packages/cli/dist/bin.js conformance:run --driver=templates/minimal-ui-pack
node packages/cli/dist/bin.js conformance:run --driver=packages/plugin-rbac-ui
```

If a `flat-limited` persistence driver properly rejects unsupported join queries with `CAPABILITY_UNSUPPORTED`, `conformance:run` records that check as passed and logs unsupported relational scenarios explicitly rather than skipping them silently.

---

## Related Documentation

- [Main README](../../README.md) · [Getting Started Guide](../guides/getting-started.md) · [Plugin SDK Guide](../guides/plugin-sdk.md)
- [Core Engineering ADRs](../adr/) · [Compatibility Matrix](../compatibility-matrix.md) · [Licensing Policy](../../LICENSING.md)
