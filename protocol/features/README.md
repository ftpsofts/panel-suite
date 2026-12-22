# Panel Suite Feature Registry (`protocol/features/`)

This directory holds the traceable parity and extension inventory for Panel Suite against pinned upstream **Filament `v5.12.7`** (`67aa040376826cb34ff627a16a54352d95050eee`).

- [schema.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/features/schema.json) — JSON Schema 2020-12 contract for feature entries.
- [registry.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/features/registry.json) — Machine-readable inventory of all 32 foundational feature groups across 14 families, mapping upstream docs/source/tests, normative behavior, edge cases, security invariants, applicable drivers, test IDs, status, and target milestones.

## Summary by Family (M0a Baseline)

| Family | Feature IDs | Origin | Target Milestones | Status |
| :--- | :--- | :--- | :--- | :--- |
| `panels` | `PS-PANELS-001` .. `005` | `filament-v5` | M1, M2, M3 | `planned` |
| `resources` | `PS-RES-001` .. `003` | `filament-v5` | M1, M3 | `planned` |
| `schemas` | `PS-SCHEMAS-001` .. `003` | `filament-v5` | M1, M3 | `planned` |
| `forms` | `PS-FORMS-001` .. `003` | `filament-v5` | M2, M3 | `planned` |
| `infolists` | `PS-INFOLIST-001` | `filament-v5` | M2 | `planned` |
| `tables` | `PS-TABLES-001` .. `002` | `filament-v5` | M1, M3 | `planned` |
| `query-builder` | `PS-QBUILD-001` | `filament-v5` | M3 | `planned` |
| `actions` | `PS-ACTIONS-001` .. `002` | `filament-v5` | M1, M3 | `planned` |
| `widgets` | `PS-WIDGETS-001` | `filament-v5` | M3 | `planned` |
| `global-search` | `PS-SEARCH-001` | `filament-v5` | M3 | `planned` |
| `notifications` | `PS-NOTIFY-001` | `filament-v5` | M3 | `planned` |
| `rbac-security` | `PS-RBAC-001`, `PS-SEC-001`, `PS-SEC-002` | `panel-suite-extension` | M1, M3 | `planned` |
| `extensions-dx` | `PS-DX-001` | `filament-v5` | M7 | `planned` |
| `protocol-runtime` | `PS-PROTO-001` .. `004`, `PS-PERSIST-001` | `panel-suite-extension` | M1, M2, M3 | `planned` |

> [!NOTE]
> At M2, **17** feature groups are `partial` with executed PHPUnit, PHPStan, Vitest, Vite compiler, HTML no-bundler (`2.01 KiB` gzip), React mixed-library (`136.6 KiB` gzip), PHP-FPM 8.4, OpenSwoole, and Playwright Chromium CSP/E2E evidence (`PS-PANELS-001`, `003`, `005`, `PS-RES-001`, `PS-SCHEMAS-001`, `003`, `PS-FORMS-001`, `PS-INFOLIST-001`, `PS-TABLES-001`, `PS-ACTIONS-001`, `PS-RBAC-001`, `PS-SEC-001`, `PS-DX-001`, `PS-PROTO-001`..`003`, `PS-PERSIST-001`). Full parity (`conformant`) awaits M3/M6/M8 completion.
