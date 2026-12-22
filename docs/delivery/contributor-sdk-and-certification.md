# Contributor SDK Design & Compatibility Certification Policy

## 1. Public Extension & Driver SDK Contracts

Panel Suite supports third-party extensions without requiring core modifications or official central approval to load compatible packages.

### 1.1 Plugin & Driver Manifest
Every plugin, persistence driver, state adapter, or UI component pack MUST ship a declarative manifest validated against [plugin-manifest.schema.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/schemas/plugin-manifest.schema.json):
- Unique package `id`, `version` (SemVer), `kind` (`panel-plugin` | `persistence-adapter` | `state-adapter` | `ui-pack` | `framework-adapter`), `license` (SPDX), `panel_suite_range`, `protocol_range`, `peer_dependencies`, `entry_points`, and `capabilities`.
- **Deterministic Registration:** Core sorts registered plugins topologically; dependency cycles, duplicate IDs, and incompatible SemVer ranges fail boot deterministically with actionable remediation.
- **Trust Boundary:** Installed plugins run as trusted host application code (no sandbox claim). Core never executes remote code or auto-downloads marketplace packages at runtime.

### 1.2 Minimal Driver Templates & External Conformance Runner (M7)
The monorepo publishes standalone starter templates runnable **outside** the monorepo:
- `templates/minimal-persistence-driver` (PHP / TS / Python)
- `templates/minimal-ui-pack` (React / Vue / Svelte / Angular / HTML)
- External conformance CLI (`panel-suite conformance:run --driver=<pkg>`) executing the independent [protocol/conformance/](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/reference-domain.md) suite against any external driver package.

## 2. Compatibility Certification Policy

Panel Suite strictly separates **compatibility support levels** so no blanket parity claims are made without executed evidence:

| Status | Meaning | Requirements to Claim |
| :--- | :--- | :--- |
| **`certified`** | Production GA supported combination | All mandatory `PS-*` feature IDs for the declared persistence tier pass in real DB/browser/runtime CI, including isolation, security, and soak gates; published evidence report with commit SHA and dependency versions. |
| **`experimental`** | Runnable but not GA-certified (e.g., Swoole, RoadRunner, FrankenPHP, Deno spike) | Published test run with explicit known limitations and failing/unsupported scenarios documented. |
| **`planned`** | Architectural target; not yet verified | Tracked in [compatibility-matrix.md](file:///home/zisun/projects/packages/frameworks/web-admin/docs/compatibility-matrix.md) and [registry.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/features/registry.json); zero parity claimed. |
| **`unsupported`** | Declared incompatible capability or runtime | Boot-time rejection or explicit conformance report marker (`unsupported`), **never** counted as `pass` or silent `skip`. |

### Limited-Persistence Rule
Adapters declaring `relational-limited` or `flat-limited` tiers can achieve `certified` status **only** for the subset of features matching their declared `PersistenceCapabilities` (`ADR-0004`), with unsupported upstream Filament features publicly disclosed.
