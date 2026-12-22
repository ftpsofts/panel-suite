# Upstream Audit — Filament v5 (`v5.12.7`)

## 1. Pinned Upstream Reference

- **Repository:** `https://github.com/filamentphp/filament.git`
- **Pinned Tag:** `v5.12.7`
- **Pinned Commit SHA:** `67aa040376826cb34ff627a16a54352d95050eee`
- **Local Inspection Path:** `.reference/filament/` (shallow clone `--depth 1 --branch v5.12.7`, verified excluded via `.gitignore` and `git check-ignore -v .reference/`)
- **Containment Policy:** Zero upstream source files, templates, or verbatim test fixtures are vendored or committed into the Panel Suite repository. All Panel Suite specs and fixtures are authored independently.

## 2. License & Dependency Provenance Audit

### 2.1 Upstream Filament Packages
All 17 Composer packages under `.reference/filament/packages/*/composer.json` and the root `composer.json` + `LICENSE.md` are licensed under the **MIT License** (`Copyright (c) Filament`).

| Upstream Package | Composer Name | License | PHP Constraint | Notes for Panel Suite |
| :--- | :--- | :--- | :--- | :--- |
| Root monorepo | `filament/filament` | MIT | `^8.2` | Requires `ext-intl`, `composer-runtime-api:^2.1` |
| Panels | `filament/filament` (`packages/panels`) | MIT | `^8.2` | Bundles `chillerlan/php-qrcode` (MIT), `pragmarx/google2fa` (MIT), `pragmarx/google2fa-qrcode` (MIT) |
| Schemas | `filament/schemas` | MIT | `^8.2` | Unified layout/form/infolist container & state engine |
| Forms | `filament/forms` | MIT | `^8.2` | Requires `danharrin/date-format-converter`, `ueberdosis/tiptap-php` (MIT) |
| Infolists | `filament/infolists` | MIT | `^8.2` | Read-only entry display & layout |
| Tables | `filament/tables` | MIT | `^8.2` | Columns, filters, grouping, summaries, reorder, column manager |
| Query Builder | `filament/query-builder` | MIT | `^8.2` | Recursive boolean/date/number/text/select/relationship filter AST |
| Actions | `filament/actions` | MIT | `^8.2` | Modals, wizards, confirmation, CRUD/relation actions, import/export (`league/csv`, `openspout/openspout` MIT) |
| Widgets | `filament/widgets` | MIT | `^8.2` | Stats overview, Chart.js widgets, table widgets |
| Notifications | `filament/notifications` | MIT | `^8.2` | Flash toast, database inbox, broadcast notifications |
| Support | `filament/support` | MIT | `^8.2` | Requires `ext-intl`, `livewire/livewire`, `symfony/html-sanitizer` (MIT), `league/flysystem` (MIT), `kirschbaum-development/eloquent-power-joins` (MIT) |
| Upgrade | `filament/upgrade` | MIT | `^8.2` | Rector-based upgrade automation (`rector/rector` MIT) |
| Spark Billing Provider | `filament/spark-billing-provider` | MIT (bridge) | `^8.2` | **Commercial dependency warning:** Requires paid `laravel/spark-stripe` or `laravel/spark-paddle` at runtime; excluded from Panel Suite default/core parity (`not-applicable` in core, optional plugin pattern only) |
| Spatie Google Fonts | `filament/spatie-laravel-google-fonts-plugin` | MIT | `^8.2` | Optional font plugin (`spatie/laravel-google-fonts`, MIT) |
| Spatie Media Library | `filament/spatie-laravel-media-library-plugin` | MIT | `^8.2` | Optional media library integration (`spatie/laravel-medialibrary`, MIT) |
| Spatie Settings | `filament/spatie-laravel-settings-plugin` | MIT | `^8.2` | Optional settings page integration (`spatie/laravel-settings`, MIT) |
| Spatie Tags | `filament/spatie-laravel-tags-plugin` | MIT | `^8.2` | Optional tags integration (`spatie/laravel-tags`, MIT) |

### 2.2 License Compatibility Assessment
- Filament v5.12.7 core and all first-party packages are **MIT-licensed**, which is compatible with Panel Suite's proposed **MIT License** (subject to owner approval at M0b).
- Upstream JS dependencies in `.reference/filament/package.json` (`alpinejs`, `@tiptap/*`, `chart.js`, `filepond`, `codemirror`, `sortablejs`, `luxon`, `dayjs`, `tailwindcss`) are primarily MIT/ISC/BSD. Note that **Panel Suite core and wire protocol do not mandate any upstream JS library**: UI adapter packs select host-native libraries and declare their own license metadata in the adapter manifest (PRD Section 5).
- **No GPL/AGPL dependencies** appear in Filament v5.12.7's core PHP dependency manifest. (WordPress itself is GPLv2+, which affects `packages/adapter-wordpress` when distributed/linked with WordPress PHP APIs; that adapter-specific licensing boundary must be documented in M0b governance.)

## 3. Architectural & Semantic Findings from Upstream Inspection

1. **Livewire & Blade Coupling vs. Language-Neutral Protocol:**
   - Filament v5 relies on `livewire/livewire` (`^4.4.9`), Blade views, and Eloquent model snapshots (`InteractsWithActions`, `InteractsWithSchemas`, `ScopedModelPropertiesComponentHook`).
   - Security lessons documented directly in `.reference/filament/docs/09-advanced/06-security.md` inform Panel Suite's design:
     - Livewire public methods are exposed to RPC unless marked `#[Unexposed]` or returning a `Component`; Panel Suite eliminates arbitrary method RPC entirely in favor of a typed intent allowlist (`ADR-0001`).
     - Livewire model snapshot restoration does not automatically preserve resource/tenant query scopes across child widgets/relation managers (`ScopedModelPropertiesComponentHook` only covers `ResourcePage` and `EditTenantProfile`); Panel Suite prohibits serialized ORM model snapshots and re-queries from opaque IDs + immutable `RequestContext` (`ADR-0001`, `ADR-0002`).
     - Filament v5 `afterStateUpdatedJs()` and `visibleJs()`/`hiddenJs()` evaluate developer-provided JS strings with `eval()` on the client (documented in `packages/schemas/src/Components/Concerns/HasState.php` line 154) and require `'unsafe-eval'` + `'unsafe-inline'` in CSP (`docs/09-advanced/06-security.md`). Panel Suite replaces client `eval()` with a bounded declarative expression AST and explicitly registered compiled handlers so CSP operates without `unsafe-eval` (PRD Section 5 & Section 7).

2. **Schema State Paths, Stable Keys, and Programmatic `Set`:**
   - `packages/forms/src/Components/Repeater.php` (`hydrateItems()`, `dehydrateItems()`) stores repeater items keyed by server-generated UUIDs (`generateUuid()`) while dehydrating to sequential lists (`array_values($state)`). Actions (`add`, `addBetween`, `clone`, `delete`, `moveUp`, `moveDown`) address items by opaque key (`$arguments['item']` / `$arguments['afterItem']`).
   - `packages/schemas/src/Components/Concerns/HasKey.php` strips dangerous HTML/JS attribute characters (`/[<>"'`\x00-\x1F\x7F]/`) from component keys and composes hierarchical inheritance keys (`getInheritanceKey()`).
   - `packages/schemas/src/Components/Utilities/Set.php` (`__invoke(..., bool $shouldCallUpdatedHooks = false)`) confirms that programmatic `Set` does **not** trigger `afterStateUpdated` hooks by default, unlike user-initiated state changes.

3. **Action Lifecycle & Transactions:**
   - `packages/actions/src/Concerns/InteractsWithActions.php` maintains an ordered `$mountedActions` stack (`mountAction`, `callMountedAction`, `unmountAction`).
   - Modal-less actions triggered via URL query params (`mountedFromUrl => true`) are explicitly blocked from auto-executing on mount to prevent CSRF/link-triggered mutations.
   - `packages/actions/src/Concerns/CanUseDatabaseTransactions.php` executes `DB::beginTransaction()` / `DB::commit()` / `DB::rollBack()` strictly within the execution phase of `callMountedAction` — never holding a DB transaction open across user modal interaction.

4. **Database Compatibility & Capability Fallbacks:**
   - `.reference/filament/docs/09-advanced/07-database-compatibility.md` defines Filament v5's built-in SQL driver assumptions (`mariadb`, `mysql`, `pgsql`, `sqlite`, `sqlsrv`) and fallback hooks for custom drivers (`whereLike`, `getOrders`, `reorderRecords`, `orderByRelation`, `orderByRelationAggregate`, `whereRelationAggregate`, `newUnattachedQuery`, non-subquery summary aggregation).
   - Panel Suite formalizes this into a versioned capability contract (`ADR-0004` and `protocol/schemas/capability-manifest.schema.json`) so limited/flat persistence adapters fail loudly at boot/registration rather than silently dropping filters or doing unbounded in-memory scans.

5. **Deployment & Rolling Release Tokens:**
   - `.reference/filament/docs/13-deployment.md` highlights that Livewire snapshots break across incompatible deployments unless `release_token` is manually bumped. Panel Suite automates protocol version + pinned schema definition version checks (`ADR-0001`).

## 4. Resolved Decisions & Tracked Follow-ups (M0a -> M0b)

| ID | Topic | Decision / Resolution | Impacted Milestones | Status |
| :--- | :--- | :--- | :--- | :--- |
| `OQ-001` | **Package Namespace Reservation** | Keep `panel-suite` as the working namespace; registry reservation on npm/PyPI/Packagist is deferred to pre-M8 publishing and is not a blocker. | M8 (pre-publish) | **Resolved** |
| `OQ-002` | **WordPress Adapter Licensing** | Core and all non-WordPress packages use **MIT**; `packages/adapter-wordpress` uses **`GPL-2.0-or-later`** to maintain WordPress ecosystem compatibility without affecting MIT core. | M0b / M5 | **Resolved** |
| `OQ-003` | **Upstream `specification/` & `conformance/` Directories** | Keep `protocol/conformance/` strictly independent with **no** cross-reference IDs to upstream's `conformance/` folder. | M0b | **Resolved** |
| `OQ-004` | **Bun & Host Tooling Gaps** | Missing `pnpm`/`bun`/`deno` and host Node `v24.10.0` are accepted as non-blockers for M0b (spec/schema validation only); host tooling will be upgraded before M1/M2/M4 as needed. Fastify compatibility under Bun remains tracked for the M4 runtime spike. | M1 / M2 / M4 | **Resolved** |
| `OQ-005` | **Optional RBAC & Extension Parity** | Keep RBAC authorization/policy contracts in **M3 core**; scope the optional Role/Permission Management UI as a separate optional extension package (**M7** plugin SDK showcase). | M3 / M7 | **Resolved** |
