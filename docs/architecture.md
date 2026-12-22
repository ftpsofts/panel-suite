# Panel Suite Architecture & Package Dependency Graph

## 1. Architectural Principles (Normative)

1. **Protocol-Owned Semantics:** `protocol/` owns JSON Schema 2020-12 wire envelopes, OpenAPI HTTP contracts, WebSocket message contracts, capability schemas, feature registry (`protocol/features/`), and canonical conformance fixtures (`protocol/conformance/`).
2. **Framework-Agnostic Business Cores:** `backend-php-core`, `backend-python-core`, and `backend-node-core` own panel definitions, schema compilation, validation orchestration, authorization orchestration, state transitions, canonical display formatting, and intent dispatching. Core packages **MUST NOT** import web frameworks (`laravel`, `symfony`, `django`, `flask`, `fastify`), UI libraries (`react`, `vue`, `svelte`, `angular`), ORMs, or generate HTML strings.
3. **Explicit Ports & Pluggable Adapters:** Cores interact with external concerns solely through typed ports:
   - `IdentityPort` (principal resolution, session binding, MFA challenge state)
   - `PolicyPort` (deny-by-default resource/record/field/action/download authorization)
   - `PersistencePort` (versioned capability manifest, scoped queries, transactions, savepoints, optimistic locking)
   - `StateStorePort` (instance projection, atomic revision CAS, bounded TTL/GC)
   - `LockPort` (distributed leases with monotonic fencing tokens)
   - `IdempotencyOutboxPort` (durable outcome ledger + outbox coordination)
   - `StoragePort` (upload grants, private quarantine, promote/abort, scoped signed URLs)
   - `CachePort`, `SearchPort`, `QueuePort`, `EventPort`, `ClockPort`, `TelemetryPort`
   - `TemplateRenderPort` (SSR HTML adapter only, separate from core)
4. **Immutable Per-Request Context:** Zero mutable process globals; explicit `RequestContext` flows through every boundary (`ADR-0002`).
5. **Unidirectional Dependency Graph:** Dependencies flow strictly inward toward `protocol/` and `*-core` contracts. Architecture lint rules in CI enforce zero forbidden upward or cross-layer imports.

## 2. Package Dependency Graph

```mermaid
flowchart TD
    PROTO["protocol/ (Schemas, OpenAPI, WS, Features, Conformance)"]

    subgraph BackendCores["Backend Cores (No Web/UI/ORM Imports)"]
        PHP_CORE["packages/backend-php-core"]
        PY_CORE["packages/backend-python-core"]
        NODE_CORE["packages/backend-node-core"]
    end

    subgraph PortsAdapters["Persistence, State, Transport & SSR Adapters"]
        PERSIST_PHP["packages/persistence-eloquent, doctrine, pdo, wpdb"]
        PERSIST_PY["packages/persistence-django-orm, sqlalchemy"]
        PERSIST_TS["packages/persistence-prisma, drizzle"]
        STATE["packages/state-redis, db, sqlite"]
        TRANS["packages/transport-http, ws, sse"]
        SSR_HTML["packages/render-html-blade, twig, jinja, ejs"]
    end

    subgraph FrameworkAdapters["Host Web Framework Adapters"]
        FW_PHP["packages/adapter-laravel, symfony, slim, wordpress"]
        FW_PY["packages/adapter-django, flask"]
        FW_TS["packages/adapter-fastify (+ runtime ports: node/bun)"]
    end

    subgraph FrontendEcosystem["Frontend Hosts, Component Packs & Tooling"]
        UI_CORE["packages/ui-core (Draft overlay, Patch reconciliation, Expr AST)"]
        UI_HTML["packages/ui-html (Prebuilt enhancement runtime)"]
        UI_SPA["packages/ui-react, ui-vue, ui-svelte, ui-angular"]
        COMP_PACKS["packages/components-react-shadcn, react-mui, react-native, ..."]
        BUILD["packages/build-core, vite-plugin-compiler, build-angular, cli"]
    end

    PHP_CORE --> PROTO
    PY_CORE --> PROTO
    NODE_CORE --> PROTO

    PERSIST_PHP --> PHP_CORE
    PERSIST_PY --> PY_CORE
    PERSIST_TS --> NODE_CORE

    STATE --> PROTO
    TRANS --> PROTO
    SSR_HTML --> PHP_CORE
    SSR_HTML --> PY_CORE
    SSR_HTML --> NODE_CORE

    FW_PHP --> PHP_CORE
    FW_PHP --> PERSIST_PHP
    FW_PHP --> STATE
    FW_PHP --> TRANS

    FW_PY --> PY_CORE
    FW_PY --> PERSIST_PY
    FW_PY --> STATE
    FW_PY --> TRANS

    FW_TS --> NODE_CORE
    FW_TS --> PERSIST_TS
    FW_TS --> STATE
    FW_TS --> TRANS

    UI_CORE --> PROTO
    UI_HTML --> UI_CORE
    UI_SPA --> UI_CORE
    COMP_PACKS --> UI_SPA
    BUILD --> PROTO
    BUILD --> UI_CORE
```

## 3. Layer Boundary Rules (CI-Enforced from M1+)

| Package Layer | Allowed Dependencies | Forbidden Dependencies |
| :--- | :--- | :--- |
| `protocol/` | JSON Schema / OpenAPI tooling only | Any runtime language code, framework, or UI library |
| `backend-*-core` | Language stdlib, schema validator, sanitizer, `protocol/` contracts | Web frameworks, ORMs, Redis clients, HTML templating, UI kits |
| `persistence-*` | Matching `backend-*-core` + specific ORM/driver | Other persistence adapters, UI packages, web framework routing |
| `state-*` | `protocol/` contracts + Redis/DB client | Business domain logic, UI packages |
| `render-html-*` | Matching `backend-*-core` view model DTOs + template engine | Persistence/ORM queries, direct DB access |
| `adapter-*` | Matching `backend-*-core`, `transport-*`, `state-*`, host framework | Other host web frameworks, SPA component packs |
| `ui-core` | `protocol/` schemas + RFC 6902 patcher | React, Vue, Svelte, Angular, DOM-kit libraries, `eval` |
| `ui-{html,react,vue,svelte,angular}` | `ui-core` + single target host framework | Cross-JS frameworks, backend cores |
| `components-*` | Single `ui-{host}` + explicit UI library peer deps | Backend cores, other JS host frameworks |
| `build-*`, `cli` | `protocol/` + compiler/bundler APIs | Runtime state stores, production DB credentials |

## 4. Standalone Package Installability

Per `02-Implementation-Plan.md`, every native package (`composer.json`, `pyproject.toml`, `package.json`) MUST resolve and install outside the monorepo via Packagist, PyPI, and npm without path-only monorepo shortcuts at release time.
