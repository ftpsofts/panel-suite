# Verified Dependency, Runtime, Framework, and Package Naming Matrix

All upstream dependency versions and package-registry availability checks below were queried directly against authoritative registries (Packagist, npm, PyPI, WordPress API, GitHub Releases) and the local toolchain on **2026-12-22**. No runtime combination is marked `certified` at M0a; certification requires executing the real-runtime harness in M1–M8.

## 1. Local Audit Host Toolchain

| Tool | Observed Version / Availability | Notes |
| :--- | :--- | :--- |
| `git` | `2.53.0` | Installed |
| `php` | `8.4.29` (upgraded from `8.4.26` with `php-fpm8.4`) | Installed (`cli` + `fpm-fcgi` + `openswoole 26.2.0`) |
| `composer` | `2.8.12` | Installed |
| `node` | `v24.24.0` (upgraded from `v24.10.0` via `nvm` for Angular 22) | Installed |
| `npm` | `11.19.1` | Installed |
| `pnpm` | `12.30.1` (under nvm bin) | Installed |
| `bun` | `1.5.0` | Installed |
| `deno` | `2.5.6` | Installed |
| `python3` | `3.14.4` | Installed |
| `uv` | `0.12.19` | Installed |

## 2. Backend Runtimes, Frameworks, and Persistence Matrix

### 2.1 PHP Ecosystem

| Component | Verified Upstream Version | Upstream Requirement / License | Target Status | Target Milestone |
| :--- | :--- | :--- | :--- | :--- |
| **Local Host Audit (`M6`, 2026-12-23)** | `php 8.4.29`, `php-fpm8.4`, `openswoole 26.2.0`, `wp 2.12.0` (`WP 7.2`), `composer 2.8.12`, `node v24.24.0`, `pnpm 12.30.1`, `bun 1.5.0`, `deno 2.5.6`, `python 3.14.6` (`uv 0.12.19`), `/usr/bin/google-chrome` | `rr`, `frankenphp`, `ext-swoole` not installed (`NOT RUN` below) |
| PHP Runtime (baseline) | `8.4.29` (local) / `>=8.4.1` | PHP License 3.01 | `verified` (GA) | M1–M5 |
| Laravel (`laravel/framework`) | `v13.48.0` | PHP `^8.3`, MIT | `verified` (GA) | M1–M5 |
| Laravel Octane (`laravel/octane`) | `v2.28.0` | PHP `^8.2.0`, MIT | `verified` (GA) | M1–M5 |
| OpenSwoole (`openswoole/core` / `ext-openswoole`) | `26.2.0` (local) / `26.11.1` | PHP `>=8.3`, Apache-2.0 | `verified` (GA: Laravel, Symfony `ResetInterface`, Slim PSR-15 coroutine isolation) | M1–M5 |
| Swoole (`swoole/swoole-src`) | `v6.3.2` | PHP extension, Apache-2.0 | `NOT RUN` (ext-swoole binary absent on host) | M5+ |
| Spiral RoadRunner (`spiral/roadrunner`) | `v2025.1.15` | Binary + PSR-7/Laravel worker, MIT | `NOT RUN` (`rr` binary absent on host) | M5+ |
| FrankenPHP (`php/frankenphp`) | `v1.14.2` | Worker/classic SAPI, MIT | `NOT RUN` (`frankenphp` binary absent on host) | M5+ |
| Symfony (`symfony/framework-bundle`, `security-core`, `security-csrf`, `twig/twig`) | `v8.2.2` / `v8.2.0` / `v3.32.1` | PHP `>=8.4.1`, MIT | `verified` (M5 GA: HttpKernel, Voter RBAC, CSRF, Twig XSS-safe HTML, OpenSwoole `ResetInterface`, WS bridge) | M5 |
| Doctrine ORM (`doctrine/orm`, `doctrine/dbal`) | `3.8.0` / `4.6.0` | PHP `^8.1`, MIT | `verified` (M5 GA, `relational-full`: all 15 scenarios + FLT-03 crash recovery + PHP 8.4 native lazy objects) | M5 |
| Slim (`slim/slim`, `slim/psr7`) + Pure PDO (`ftpsofts/panel-suite-persistence-pdo`) | `4.16.3` / `1.9.0` | PHP `~7.4 .. ~8.6`, MIT | `verified` (M5 GA, `relational-limited`: PSR-7/15 context isolation, CSRF, OpenSwoole; explicit `422 CAPABILITY_UNSUPPORTED` on pivot/relation-aggregates/reorder; `SCN-10` reported unsupported) | M5 |
| WordPress (`wordpress` core + `sqlite-database-integration`) | `7.2` + `1.8.0` | PHP `>=7.4`, **`GPL-2.0-or-later`** | `verified` (M5 GA, `flat-limited`: `$wpdb`/`WP_Query`, WP Capabilities RBAC + `nonce!=authz` negative test, real Multisite Blog 1/2 isolation + `switch_to_blog` exception restore, plugin conflict isolation; explicit `422 CAPABILITY_UNSUPPORTED` on joins/`SCN-04`/`SCN-10`) | M5 |
| Symfony HTML Sanitizer (`symfony/html-sanitizer`) | `v8.2.2` | PHP `>=8.4.1`, MIT | `planned` | M2 |
| Opis JSON Schema (`opis/json-schema`) | `2.6.3` | PHP `^7.4 \|\| ^8.0`, Apache-2.0 | `planned` | M1 |
| League CSV (`league/csv`) | `9.31.1` | PHP `^8.3.0`, MIT | `planned` | M3 |
| OpenSpout (`openspout/openspout`) | `v5.16.0` | PHP `~8.4 .. ~8.6`, MIT | `planned` | M3 |
| Predis (`predis/predis`) | `v3.8.2` | PHP `^7.2 \|\| ^8.0`, MIT | `planned` | M3 |
| Pest (`pestphp/pest`) / PHPUnit | `v5.5.0` / `13.5.4` | PHP `^8.4`, MIT / BSD-3-Clause | `planned` (dev/test) | M1 |
| PHPStan (`phpstan/phpstan`) / Pint | `2.4.1` / `v1.33.0` | PHP `^7.4\|^8.0` / `^8.3.0`, MIT | `planned` (CI) | M1 |

> [!IMPORTANT]
> Because `symfony/framework-bundle` (`v8.2.2`), `symfony/html-sanitizer` (`v8.2.2`), `openspout/openspout` (`v5.16.0`), `phpunit/phpunit` (`13.5.4`), and `pestphp/pest` (`v5.5.0`) all require **PHP `>=8.4`** (`>=8.4.1` for Symfony 8.2 / PHPUnit 13.5), Panel Suite's PHP baseline floor MUST be **`>=8.4.1`** rather than PHP 8.2.

### 2.2 TypeScript / Node.js / Bun / Deno Ecosystem

| Component | Verified Upstream Version | Upstream Requirement / License | Target Status | Target Milestone |
| :--- | :--- | :--- | :--- | :--- |
| Node.js | `v24.10.0` (local) | LTS/Current | `verified` (M4 GA) | M1 (UI/build), M4 (backend) |
| Bun (`oven-sh/bun`) | `bun-v1.5.0` (local `1.5.0`) | MIT | `verified` (M4 GA: Fastify 5 HTTP/WS + Drizzle `bun:sqlite` + Prisma native query engine) | M4 |
| Deno (`denoland/deno`) | `2.5.6` (local spike; `v2.9.9` upstream) | MIT | `spike-verified` (`backend-node-core` + `render-html-node` pass `deno test` via `--sloppy-imports` / built `dist/index.js`; raw `.ts` fails `deno check` without `--sloppy-imports` due to NodeNext `.js` extensions; `npm:fastify@5.12.10` runs HTTP with `Server.setTimeout()` Node-compat warning; Prisma/`better-sqlite3` native NAPI remains Node-first) | M4+ |
| Fastify (`fastify`) | `5.12.10` | MIT | `verified` (M4 GA on Node & Bun) | M4 |
| TypeScript (`typescript`) | `5.9.3` (local) / `7.1.2` | Node `>=16.20.0`, Apache-2.0 | `verified` (M4) | M1 |
| Prisma (`prisma` / `@prisma/client`) | `6.19.3` (pinned stable for Node `v24.10.0`) | Apache-2.0 | `verified` (M4 GA) | M4 |
| Drizzle ORM (`drizzle-orm`) | `0.45.4` | Apache-2.0 | `verified` (2nd Node adapter, M4 GA) | M4 |
| Zod (`zod`) / Ajv (`ajv`, `ajv-formats`) | `4.6.7` / `8.20.0`, `3.0.1` | MIT | `planned` | M1 |
| ioredis (`ioredis`) | `6.2.0` | Node `>=20.0.0`, MIT | `planned` | M3 |
| Vitest / Playwright | `4.1.12` / `1.66.1` | Node `^22.12 \|\| >=24` / `>=20`, MIT / Apache-2.0 | `verified` | M1 |

> [!WARNING]
> Local `node` is `v24.10.0`, whereas `@angular/core 22.3.4`, `@angular/cli 22.3.2`, and `prisma 8.0.0-rc.45` declare `^24.15.0` / `^24.11.0` respectively! M4 pins stable `prisma@6.19.3` and `typescript@5.9.3` cleanly for Node `v24.10.0`; CI and developer docs MUST pin Node `>=24.15.0` before Angular M6 work.

### 2.3 Python Ecosystem

| Component | Verified Upstream Version | Upstream Requirement / License | Target Status | Target Milestone |
| :--- | :--- | :--- | :--- | :--- |
| Python | `3.14.6` (`uv` managed) / `3.14.4` (local) | PSF-2.0 | `verified` (M4 GA, `>=3.12`) | M4 |
| Django (`django`) | `6.1.x` (`>=6.0,<7`) | Python `>=3.12`, BSD-3-Clause | `verified` (M4 GA: ORM + sync/async ASGI + `ContextVar` isolation) | M4 |
| Flask (`flask`, `jinja2`, `simple-websocket`) | `3.1.3` / `>=3.1` / `>=1.0` | Python `>=3.9`, MIT | `verified` (M5 GA: Blueprint, HMAC CSRF, Jinja2 XSS-safe HTML, multi-thread `ContextVar` isolation, WS bridge) | M5 |
| SQLAlchemy (`sqlalchemy`) | `2.1.10` | Python `>=3.11`, MIT | `verified` (M5 GA, `relational-full`: all 15 scenarios + FLT-03 recovery + savepoints) | M5 |
| Babel (`babel`) | `>=2.16.0` | BSD-3-Clause (CLDR formatting/parsing parity) | `verified` | M4–M5 |
| Uvicorn / Werkzeug WSGI threaded / ASGI (`asgiref`) | `>=0.40` / Flask `3.1.3` / `>=3.11` | Python `>=3.11`, BSD/MIT | `verified` (M4 ASGI + M5 WSGI threaded; standalone `gunicorn`/`uwsgi` `NOT RUN`) | M4/M5 |
| redis-py (`redis`) / httpx / jsonschema / pytest | `8.2.1` / `>=0.28` / `4.26.0` / `9.2.0` | Python `>=3.11` / `>=3.10`, MIT / BSD-3-Clause | `verified` (`httpx`, `pytest`) | M4 |

### 2.4 Frontend Host Frameworks & Build Tooling

| Component | Verified Upstream Version | Upstream Requirement / License | Target Status | Target Milestone |
| :--- | :--- | :--- | :--- | :--- |
| Native HTML + prebuilt enhancement | N/A (zero consumer bundler) | Browser ES2022+, MIT | `verified` (M2/M6 GA; zero bundler) | M2 |
| React (`react`, `react-dom`) | `19.3.1` | MIT | `verified` (M1/M2/M6 GA; shadcn + MUI `mui` + custom) | M1/M2 |
| Vue (`vue`) + `reka-ui` + `primevue` | `3.5.48` / `2.12.0` / `5.0.6` | MIT | `verified` (M6 GA; mixed Native + Reka UI + PrimeVue + lazy Custom, Vite compiler, SSR `renderVuePanelToString`, JS `96,031 B` / CSS `659 B` gzip) | M6 |
| Svelte (`svelte`) + `bits-ui` | `5.63.0` / `2.24.3` | Node `>=18`, MIT | `verified` (M6 GA; mixed Native + Bits UI + Token + lazy Custom, Vite compiler, SSR `svelte/server`, JS `63,573 B` / CSS `652 B` gzip) | M6 |
| Angular (`@angular/core`, `@angular/material`, `@angular/cli`) | `22.3.4` / `22.3.4` / `22.3.2` | Node `^22.22.3 \|\| ^24.15.0 \|\| >=26.0.0`, TypeScript `~6.0.3`, MIT | `verified` (M6 GA; native `ng build` / `@angular/build:application` + `@ftpsofts/panel-suite-build-angular`, Native + Angular Material + lazy Custom, `ngc` AOT SSR via `@angular/platform-server`, JS `140,593 B` / CSS `642 B` gzip) | M6 |
| Vite (`vite`) | `8.4.5` | Node `^20.19.0 \|\| >=22.12.0`, MIT | `verified` | M1/M2/M6 |
| Vite Plugins (React/Vue/Svelte) | `6.4.0` / `6.1.2` / `7.4.0` | Node `^20.19 \|\| >=22.12`, MIT | `verified` | M1/M6 |

## 3. Package Namespace Availability Audit

Checked via live HTTP registry lookups on **2026-12-22** (all returned HTTP 404 or empty vendor list, meaning currently unclaimed; formal reservation by repository owner is tracked as `OQ-001` prior to publication):

| Ecosystem | Proposed Namespace / Package Names | Registry Query Result | Reservation Status |
| :--- | :--- | :--- | :--- |
| **Packagist** (`ftpsofts/panel-suite-*`) | `ftpsofts/panel-suite-backend-php-core`, `ftpsofts/panel-suite-adapter-laravel`, `ftpsofts/panel-suite-adapter-symfony`, `ftpsofts/panel-suite-adapter-slim`, `ftpsofts/panel-suite-adapter-wordpress` (`GPL-2.0-or-later`), plus persistence/state/render packages (11 total) | Standardized from legacy `panel-suite/*` to `ftpsofts/panel-suite-*` with read-only split mirrors under `github.com/ftpsofts/panel-suite-*` | Ready for mirror bootstrap + Packagist submit (`tooling/bootstrap_php_split_repos.sh`) |
| **npm** (`@ftpsofts/panel-suite-*`, `panel-suite`) | `@ftpsofts/panel-suite-cli`, `@ftpsofts/panel-suite-ui-core`, `@ftpsofts/panel-suite-backend-node-core`, `@ftpsofts/panel-suite-adapter-fastify`, `@ftpsofts/panel-suite-ui-react`, `@ftpsofts/panel-suite-ui-vue`, `@ftpsofts/panel-suite-ui-svelte`, `@ftpsofts/panel-suite-ui-angular`, `@ftpsofts/panel-suite-plugin-rbac-ui` | 2026-12-22 lookup checked legacy `@panel-suite` (HTTP 404); migrated all 27 npm packages to `@ftpsofts/panel-suite-*` for `v0.1.0-rc.1` | Migrated to `@ftpsofts/*` scope on `github.com/ftpsofts/panel-suite`; CLI exposes `panel-suite` & `psuite` |
| **PyPI** (`ftpsofts-panel-suite-*`) | `ftpsofts-panel-suite-backend-core`, `ftpsofts-panel-suite-django`, `ftpsofts-panel-suite-flask`, `ftpsofts-panel-suite-sqlalchemy` (`0.1.0rc1`) | Standardized from legacy `panel-suite-*` to `ftpsofts-panel-suite-*` | Ready for PyPI Trusted Publishing (`.github/workflows/release-pypi.yml`) |

## 4. M6 35-Pair Compatibility Gate Results (`7 Backends × 5 UI Hosts`)

Verified via headless Chromium (`/usr/bin/google-chrome`) against live processes and real databases (`tests/e2e/run_m6_35pair_matrix_e2e.mjs`), checking strict CSP headers (no `unsafe-eval`), canonical `{raw, display}` rendering (`***-001`, `$1,234.57`, `Mar 8, 2026`, `$119.48`), viewer write denial / tenant isolation, and zero runtime errors:

| Backend | Persistence Tier | `ui-html` | `ui-react` | `ui-vue` | `ui-svelte` | `ui-angular` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Laravel (`adapter-laravel` / Eloquent) | `relational-full` | `verified` | `verified` | `verified` | `verified` | `verified` |
| Symfony (`adapter-symfony` / Doctrine) | `relational-full` | `verified` | `verified` | `verified` | `verified` | `verified` |
| Slim (`adapter-slim` / PDO) | `relational-limited` | `verified` (relational subset; pivot/aggregates `422 CAPABILITY_UNSUPPORTED`) | `verified` (relational subset) | `verified` (relational subset) | `verified` (relational subset) | `verified` (relational subset) |
| WordPress (`adapter-wordpress` / `$wpdb`, `GPL-2.0-or-later`) | `flat-limited` | `customers` `verified`; `orders.list` explicit `422 CAPABILITY_UNSUPPORTED` | `customers` `verified`; `orders.list` explicit `422 CAPABILITY_UNSUPPORTED` | `customers` `verified`; `orders.list` explicit `422 CAPABILITY_UNSUPPORTED` | `customers` `verified`; `orders.list` explicit `422 CAPABILITY_UNSUPPORTED` | `customers` `verified`; `orders.list` explicit `422 CAPABILITY_UNSUPPORTED` |
| Django (`adapter-django` / ORM) | `relational-full` | `verified` | `verified` | `verified` | `verified` | `verified` |
| Flask (`adapter-flask` / SQLAlchemy) | `relational-full` | `verified` | `verified` | `verified` | `verified` | `verified` |
| Fastify (`adapter-fastify` / Prisma) | `relational-full` | `verified` | `verified` | `verified` | `verified` | `verified` |

## 5. M8 Release Candidate (`0.1.0-rc.1`) Readiness & Explicit `NOT RUN` Gates

- **Certified Runtimes (`0.1.0-rc.1`):** `php-fpm 8.4.29`, `openswoole 26.2.0` (`laravel-octane`, `symfony`, `slim`), `node v24.24.0` (`fastify@5.12.10` + `prisma`/`drizzle`), `bun 1.5.0` (`fastify@5.12.10` + `drizzle`), `python-asgi 3.14.6` (`django@6.1` + `uvicorn`), and `python-wsgi 3.14.6` (`flask@3.1.3` + `sqlalchemy@2.1`).
- **Experimental / Partial:** `deno 2.5.6` (`experimental-spike`; `backend-node-core` + `render-html-node` pass with `--sloppy-imports`).
- **Release Packaging, SBOM & Checksums:** Local reproducible artifacts (`27` npm tarballs, `9` Python wheels/sdists, `11` Composer archives, `3` CycloneDX 1.5 SBOMs) and verified `SHA256SUMS.txt` generated under `.artifacts/rc-0.1.0/` (`npm audit --prod`: `0` vulnerabilities; `composer audit`: `0` advisories; `packages/adapter-wordpress` strictly isolated under `GPL-2.0-or-later`).
- **Explicit `NOT RUN` / Pre-GA Pending Items:**
  - `swoole` (`ext-swoole`), `roadrunner` (`rr`), and `frankenphp` binaries — absent on audit host (`NOT RUN`).
  - **Full 24h (`86400s`) wall-clock soak test** — accelerated 100-session / 100k-record in-session soak verified (`p95 = 42.72 ms <= 80 ms`, `0%` errors, `0` tenant leaks); full 24h scheduled soak deferred to [nightly-soak-and-rc.yml](file:///home/zisun/projects/packages/frameworks/web-admin/.github/workflows/nightly-soak-and-rc.yml) (`NOT RUN`).
  - **External independent human security review, manual screen-reader WCAG 2.2 AA audit, and human onboarding study** — automated checks passed (`run_m8_security_and_fuzz_suite.mjs`, Chromium keyboard/ARIA modal trap, external tarball consumer onboarding); independent human reviews marked `NOT RUN` prior to final GA tag/publish.
