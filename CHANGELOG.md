# Changelog

All notable changes to **Panel Suite** (**Fintech Point Software Solutions**) are documented in this file.
Panel Suite follows [Semantic Versioning](https://semver.org/). Core protocol (`1.0.0`) guarantees additive backward compatibility within major version `1.x`.

## [0.1.0-rc.1] — 2026-12-23

### Added
- **Protocol & Conformance Baseline (M0a–M0b):** Draft 2020-12 JSON Schemas, OpenAPI 3.1.0 spec, 32-item traceability feature registry (`protocol/features/registry.json`), threat model (`docs/threat-model/`), portable SQL schema, 15 canonical conformance scenarios, display formatting / dirty-draft / upload-GC fixtures, and ADRs `0001`–`0004`.
- **PHP Core & Adapters (M1–M3, M5):** Framework-agnostic `ftpsofts/panel-suite-backend-php-core` (`php >=8.4.1`), Laravel + Eloquent, Symfony 8 + Doctrine (`ResetInterface`), Slim + PDO (`relational-limited`), WordPress 7.2 + `$wpdb` (`GPL-2.0-or-later`, `flat-limited` with Multisite isolation), Redis & Database state/lock/idempotency/outbox stores, native `render-html-php`, Twig, and OpenSwoole coroutine isolation.
- **TypeScript / Node / Bun Stack (M4):** `@ftpsofts/panel-suite-backend-node-core`, `@ftpsofts/panel-suite-adapter-fastify` (HTTP & WS), `@ftpsofts/panel-suite-persistence-prisma`, `@ftpsofts/panel-suite-persistence-drizzle` (including `bun:sqlite`), and `@ftpsofts/panel-suite-render-html-node` verified on Node `v24.24.0` and Bun `1.5.0`.
- **Python Stack (M4–M5):** `ftpsofts-panel-suite-backend-core`, `ftpsofts-panel-suite-django` (sync/async `ContextVar` + ASGI WebSocket), `ftpsofts-panel-suite-flask`, and `ftpsofts-panel-suite-sqlalchemy`.
- **Multi-Framework UI Ecosystem (M1–M2, M6):** `@ftpsofts/panel-suite-ui-core` (`DraftReconciler`, IME/caret protection, strict no-`eval()` AST), prebuilt `@ftpsofts/panel-suite-ui-html` (`<= 20 KiB` gzip), React 19 (`shadcn` + `MUI`), Vue 3 (`Native` + `Reka UI` + `PrimeVue`), Svelte 5 (`Native` + `Bits UI` + `Token`), Angular 22 (`Native` + `Angular Material` via `@ftpsofts/panel-suite-build-angular` and `ng build`), mixed-library Vite compiler (`@ftpsofts/panel-suite-vite-plugin-compiler`), and SSR across Vue/Svelte/Angular/HTML.
- **Developer Ecosystem & Plugin SDK (M7):** 13-command `panel-suite` CLI (`init`, `make:*`, `manifest:*`, `build`, `doctor`, `conformance:run`, `ai:context`, `ai:check`, `upgrade`) with interactive prompts and diff-safe overwrite protection, framework-native Artisan/Symfony/Django/Flask commands, SemVer plugin contracts, standalone templates, and external `@ftpsofts/panel-suite-plugin-rbac-ui` (`OQ-005`).
- **Release Readiness & Hardening (M8):** Automated SAST/license/SBOM tooling, protocol fuzzing/abuse suite, SQLite backup/restore and expand-contract rollback tests, reproducible accelerated soak harness, and operational runbooks.

### Licensing
- Core specs, CLI, SDK, PHP/Node/Python cores, UI packs, and Laravel/Symfony/Slim/Django/Flask/Fastify adapters: **`MIT`** (`Copyright (c) 2026 Fintech Point Software Solutions`).
- `packages/adapter-wordpress`: **`GPL-2.0-or-later`** (strictly isolated WordPress ecosystem boundary per `OQ-002`).
