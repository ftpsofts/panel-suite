<p align="center">
  <img src="docs/assets/banner.jpg" alt="FTPSofts Panel Suite — Build Admin Panels for Any Stack" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/ftpsofts-logo.jpg" alt="FTPSofts — Technology. Solutions. Simplified." height="48" />
</p>

<h1 align="center">Panel Suite</h1>

<p align="center">
  Define your admin resources, permissions, and formatting once on your backend—then render them with plain server HTML or React, Vue, Svelte, or Angular.
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#choose-your-backend-stack">Backend Stacks</a> ·
  <a href="#choose-your-frontend-stack">Frontend Stacks</a> ·
  <a href="docs/developers/building-drivers-and-adapters.md">Driver &amp; Adapter SDK</a> ·
  <a href="docs/compatibility-matrix.md">Compatibility Matrix</a> ·
  <a href="https://github.com/ftpsofts/panel-suite">GitHub</a>
</p>

---

Panel Suite separates your admin panel rules from HTTP transport, database engines, and UI frameworks. You write typed resource definitions, authorization rules, and server-side formatting once inside Laravel, Symfony, Slim, WordPress, Django, Flask, or Fastify (Node.js & Bun). From that same backend definition, you can serve zero-bundler progressive HTML or swap in React, Vue 3, Svelte 5, or Angular 22 with zero business logic on the client.

Built and maintained by **Fintech Point Software Solutions (FTPSofts)** (`MIT` core and drivers; `packages/adapter-wordpress` strictly isolated under `GPL-2.0-or-later`).

## Why Teams Use Panel Suite

- **Start without infrastructure overhead:** Single-node setups run directly on SQLite or your existing SQL database—no Redis, Docker, or Node asset bundler required for HTML mode.
- **Mix UI libraries safely:** Combine native table shells with Material, shadcn/ui, Reka UI, PrimeVue, Bits UI, or custom adapters in the same form using CSS `@layer` boundaries and build-time manifest checks.
- **Predictable data handling:** All currency, dates, and masked secrets (like `***-001`) format on the backend and render verbatim in the browser. Optimistic locking (`409 REVISION_CONFLICT`), idempotency keys, and outbox recovery are built into the dispatcher.
- **Works cleanly in multi-worker & long-lived runtimes:** Tested with real isolation checks on PHP-FPM, OpenSwoole coroutines, Node.js, Bun, Python ASGI (`uvicorn`), and WSGI.

---

## Quick Start

Install `@ftpsofts/panel-suite-cli` globally once (exposes both **`psuite`** and **`panel-suite`**):

```bash
# Current release candidate (0.1.0-rc.1)
npm install -g @ftpsofts/panel-suite-cli@rc    # or: pnpm add -g @ftpsofts/panel-suite-cli@rc | bun add -g @ftpsofts/panel-suite-cli@rc

# Upcoming stable (0.1.x)
npm install -g @ftpsofts/panel-suite-cli       # or: pnpm add -g @ftpsofts/panel-suite-cli | bun add -g @ftpsofts/panel-suite-cli | yarn global add @ftpsofts/panel-suite-cli
```

Scaffold configuration, generate resources/pages/widgets, verify UI adapter mappings, and check your local environment with `psuite` (or `panel-suite`):

```bash
# 1. Initialize a new or existing project (supports --interactive or flags, and --dry-run)
psuite init . --panel=admin --route-prefix=/admin-proxy --ui-host=html --language=php

# 2. Scaffold a resource, page, and dashboard widget (never overwrites edited files without --force)
psuite make:resource Customer . --language=php
psuite make:page AuditOverview . --language=php
psuite make:widget RevenueStats . --kind=stats --language=php

# 3. Sync manifests, generate verified AGENTS.md + AI context, and verify environment health
psuite manifest:sync .
psuite ai:context . --ide=cursor --force
psuite ai:check .
psuite doctor .

# 4. Check for CLI updates (vs `psuite upgrade` for project config/manifests)
psuite update --check
```

Prefer native step-by-step setup guides or monorepo (`node packages/cli/dist/bin.js`) invocation? Read [Getting Started](docs/guides/getting-started.md) and [Upgrade & Uninstall Guide](docs/guides/migration-and-upgrade.md).

---

## Choose Your Backend Stack

Every backend stack below is implemented and verified against real databases and Chromium browser runs. Select your stack to open its dedicated setup guide:

| Stack | Integration Package(s) | Persistence Tier | Runtime Support | Dedicated Guide |
| :--- | :--- | :--- | :--- | :--- |
| <img src="docs/assets/stacks/laravel.svg" alt="Laravel" width="22" align="absmiddle" /> **Laravel + Eloquent** | `ftpsofts/panel-suite-adapter-laravel`, `ftpsofts/panel-suite-persistence-eloquent` | `relational-full` | PHP-FPM 8.4, OpenSwoole | **[Laravel Guide →](docs/stacks/laravel.md)** |
| <img src="docs/assets/stacks/symfony.svg" alt="Symfony" width="22" align="absmiddle" /> **Symfony + Doctrine** | `ftpsofts/panel-suite-adapter-symfony`, `ftpsofts/panel-suite-persistence-doctrine` | `relational-full` | PHP-FPM 8.4, OpenSwoole | **[Symfony Guide →](docs/stacks/symfony.md)** |
| <img src="docs/assets/stacks/slim.svg" alt="Slim PHP" width="22" align="absmiddle" /> **Slim 4 + PDO** | `ftpsofts/panel-suite-adapter-slim`, `ftpsofts/panel-suite-persistence-pdo` | `relational-limited` | PHP-FPM 8.4, OpenSwoole | **[Slim Guide →](docs/stacks/slim.md)** |
| <img src="docs/assets/stacks/wordpress.svg" alt="WordPress" width="22" align="absmiddle" /> **WordPress (`$wpdb`)** | `panel-suite-wordpress-0.1.0-rc.1.zip` / `ftpsofts/panel-suite-adapter-wordpress` (`GPL-2.0-or-later`) | `flat-limited` | WordPress 6.7+ / 7.2+, Multisite | **[WordPress Guide →](docs/stacks/wordpress.md)** |
| <img src="docs/assets/stacks/nodejs.svg" alt="Node.js and Bun" width="22" align="absmiddle" /> **Node.js & Bun (Fastify)** | `@ftpsofts/panel-suite-adapter-fastify`, `@ftpsofts/panel-suite-persistence-prisma`, `@ftpsofts/panel-suite-persistence-drizzle` | `relational-full` | Node 24, Bun 1.5 | **[Node & Bun Guide →](docs/stacks/node-fastify.md)** |
| <img src="docs/assets/stacks/django.svg" alt="Django" width="22" align="absmiddle" /> **Python + Django** | `ftpsofts-panel-suite-django` | `relational-full` | ASGI (`uvicorn`), WSGI | **[Django Guide →](docs/stacks/django.md)** |
| <img src="docs/assets/stacks/flask.svg" alt="Flask" width="22" align="absmiddle" /> **Python + Flask** | `ftpsofts-panel-suite-flask`, `ftpsofts-panel-suite-sqlalchemy` | `relational-full` | WSGI (`werkzeug`), WebSocket | **[Flask Guide →](docs/stacks/flask.md)** |

---

## Package Registry Matrix

Every Panel Suite install combines **(1) Backend Runtime** + **(2) CLI & Frontend UI Host** (HTML zero-bundler needs no JS bundler). Current RC is `0.1.0-rc.1` (`0.1.0rc1` on PyPI):

| Stack | Registry | Layer 1 — Backend Package(s) | RC Install | Stable (`0.1.x`) Install | Layer 2 — CLI / UI Host (`npm`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Laravel** | Packagist | `ftpsofts/panel-suite-adapter-laravel` (+ `persistence-eloquent`, `state-database`, `render-html-php`, `backend-php-core`) | `composer require ftpsofts/panel-suite-adapter-laravel:^0.1.0-rc.1` | `composer require ftpsofts/panel-suite-adapter-laravel:^0.1` | `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |
| **Symfony** | Packagist | `ftpsofts/panel-suite-adapter-symfony`, `ftpsofts/panel-suite-persistence-doctrine` | `composer require ftpsofts/panel-suite-adapter-symfony:^0.1.0-rc.1 ftpsofts/panel-suite-persistence-doctrine:^0.1.0-rc.1` | `composer require ftpsofts/panel-suite-adapter-symfony:^0.1 ftpsofts/panel-suite-persistence-doctrine:^0.1` | `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |
| **Slim 4** | Packagist | `ftpsofts/panel-suite-adapter-slim`, `ftpsofts/panel-suite-persistence-pdo` | `composer require ftpsofts/panel-suite-adapter-slim:^0.1.0-rc.1 ftpsofts/panel-suite-persistence-pdo:^0.1.0-rc.1` | `composer require ftpsofts/panel-suite-adapter-slim:^0.1 ftpsofts/panel-suite-persistence-pdo:^0.1` | `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |
| **WordPress** | Release ZIP / Packagist | `panel-suite-wordpress-0.1.0-rc.1.zip` (`GPL-2.0-or-later`) / `ftpsofts/panel-suite-adapter-wordpress` | Upload ZIP from GitHub Release (or `composer require ftpsofts/panel-suite-adapter-wordpress:^0.1.0-rc.1`) | `composer require ftpsofts/panel-suite-adapter-wordpress:^0.1` | Optional `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |
| **Django** | PyPI | `ftpsofts-panel-suite-django` (+ `ftpsofts-panel-suite-backend-core`) | `pip install --pre ftpsofts-panel-suite-django==0.1.0rc1` | `pip install "ftpsofts-panel-suite-django>=0.1,<0.2"` | `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |
| **Flask** | PyPI | `ftpsofts-panel-suite-flask`, `ftpsofts-panel-suite-sqlalchemy` (+ `backend-core`) | `pip install --pre ftpsofts-panel-suite-flask==0.1.0rc1 ftpsofts-panel-suite-sqlalchemy==0.1.0rc1` | `pip install "ftpsofts-panel-suite-flask>=0.1,<0.2" "ftpsofts-panel-suite-sqlalchemy>=0.1,<0.2"` | `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |
| **Node / Bun (Fastify)** | npm | `@ftpsofts/panel-suite-adapter-fastify` (+ `persistence-prisma` or `persistence-drizzle`, `render-html-node`, `backend-node-core`) | `pnpm add @ftpsofts/panel-suite-adapter-fastify@rc` | `pnpm add @ftpsofts/panel-suite-adapter-fastify` | `@ftpsofts/panel-suite-cli` + `@ftpsofts/panel-suite-ui-{html,react,vue,svelte,angular}` |

---

## Choose Your Frontend Stack

Every backend can serve any of these five UI drivers out of the box—all tested together across the 35-pair (`7 × 5`) compatibility matrix under strict CSP (`no unsafe-eval`):

| UI Driver | Included Packs / Libraries | Build Pipeline | SSR Support | Dedicated Guide |
| :--- | :--- | :--- | :--- | :--- |
| <img src="docs/assets/stacks/html5.svg" alt="HTML No-Bundler" width="22" align="absmiddle" /> **HTML No-Bundler** | `@ftpsofts/panel-suite-ui-html` (`<= 20 KiB` gzip) | Zero consumer bundler | Native server HTML | **[HTML Guide →](docs/stacks/html-nobundler.md)** |
| <img src="docs/assets/stacks/react.svg" alt="React 19" width="22" align="absmiddle" /> **React 19** | shadcn/ui + MUI + Custom lazy adapters | Vite compiler plugin | SPA / Hydratable | **[React Guide →](docs/stacks/react.md)** |
| <img src="docs/assets/stacks/vue.svg" alt="Vue 3" width="22" align="absmiddle" /> **Vue 3** | Native + Reka UI + PrimeVue + Custom | Vite compiler plugin | `renderVuePanelToString` | **[Vue 3 Guide →](docs/stacks/vue.md)** |
| <img src="docs/assets/stacks/svelte.svg" alt="Svelte 5" width="22" align="absmiddle" /> **Svelte 5** | Native + Bits UI + Token + Custom | Vite compiler plugin | `svelte/server` | **[Svelte 5 Guide →](docs/stacks/svelte.md)** |
| <img src="docs/assets/stacks/angular.svg" alt="Angular 22" width="22" align="absmiddle" /> **Angular 22** | Native + Angular Material + Custom | Native `ng build` (`build-angular`) | `@angular/platform-server` | **[Angular 22 Guide →](docs/stacks/angular.md)** |

---

## Building Drivers, Adapters, and Plugins

Extending Panel Suite requires zero core modifications. Use our visual guide and runnable templates to connect a custom database, build a third-party UI component pack, or ship reusable panel plugins (like the optional [@ftpsofts/panel-suite-plugin-rbac-ui](packages/plugin-rbac-ui/package.json) Roles & Permissions UI showcase):

<p align="center">
  <a href="docs/developers/building-drivers-and-adapters.md">
    <img src="docs/assets/diagrams/driver-architecture.svg" alt="Visual Overview of Panel Suite Driver & Adapter Contracts" width="88%" />
  </a>
</p>

- **[Driver & Adapter Developer Guide →](docs/developers/building-drivers-and-adapters.md)** — Visual flowcharts, `PersistencePort`, `StateStorePort`, `definePanelUI`, and `PanelPluginContract` walkthroughs.
- **[Minimal Persistence Driver Template →](templates/minimal-persistence-driver/src/index.mjs)** — Standalone flat-limited driver runnable outside the monorepo.
- **[Minimal UI Pack & Third-Party Component Templates →](templates/minimal-ui-pack/src/index.mjs)** — Standalone HTML pack and React [custom field template](examples/third-party-component-template/package.json).
- **Test any external package directly:** `psuite conformance:run --driver=<path-to-driver>` (or `node packages/cli/dist/bin.js conformance:run --driver=<path-to-driver>` from this repo).

---

## Documentation, Operations & Governance

| Area | Resources |
| :--- | :--- |
| **CLI & AI Tooling** | [CLI Implementation](packages/cli/src/cli.ts) · [AI Context Rules (`AGENTS.md`)](AGENTS.md) · [Getting Started](docs/guides/getting-started.md) |
| **Production Operations** | [Incident Response](docs/runbooks/incident-response-and-security-patch-policy.md) · [Upgrade & Rollback](docs/runbooks/upgrade-and-rollback.md) · [State-Store Recovery](docs/runbooks/state-store-outage-and-recovery.md) · [WCAG 2.2 AA Checklist](docs/runbooks/accessibility-wcag22-aa-audit-checklist.md) |
| **Release & Compatibility** | [Compatibility Matrix](docs/compatibility-matrix.md) · [Changelog (`0.1.0-rc.1`)](CHANGELOG.md) · [Benchmarks & Budgets](docs/delivery/benchmarks-and-budgets.md) |
| **Security & Architecture** | [Architecture ADRs](docs/adr/) · [Threat Model](docs/threat-model/) · [Security Policy](SECURITY.md) |
| **Community & Licensing** | [Contributing](CONTRIBUTING.md) · [Governance](GOVERNANCE.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Support](SUPPORT.md) · [Licensing (`MIT` + WP `GPL-2.0-or-later`)](LICENSING.md) |

---

<p align="center">
  Copyright © 2026 <strong>Fintech Point Software Solutions (FTPSofts)</strong> · Core &amp; Extensions licensed under <a href="LICENSE">MIT</a> · WordPress adapter licensed under <a href="packages/adapter-wordpress/LICENSE">GPL-2.0-or-later</a>
</p>
