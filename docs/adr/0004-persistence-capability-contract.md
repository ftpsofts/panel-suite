# ADR-0004: Persistence Capability Contract and Limited-Adapter Enforcement

- **Status:** Accepted (M0a Baseline)
- **Date:** 2026-12-22
- **Related Features:** `PS-PERSIST-001`, `PS-RES-002`, `PS-TABLES-001`, `PS-TABLES-002`, `PS-QBUILD-001`

## 1. Context

Panel Suite targets diverse persistence engines across three languages: full relational ORMs (`Eloquent`, `Doctrine ORM`, `Django ORM`, `SQLAlchemy`, `Prisma`, `Drizzle`), raw SQL/PDO (`Slim/PDO`), WordPress (`wpdb` / `WP_Query` custom post/meta/table models), and potential future flat/document/API adapters. As documented in Filament `v5.12.7` (`docs/09-advanced/07-database-compatibility.md`), SQL-specific features—such as correlated relationship subqueries, relationship aggregate filters, `BelongsToMany` pivot duplicate keys, `CASE`-based bulk reordering, and grouped SQL summaries—do not work uniformly on non-SQL or restricted drivers.

Silently dropping unsupported filters, performing unbounded `SELECT *` in-memory table scans, or claiming full parity for limited drivers creates both security vulnerabilities and broken applications.

## 2. Alternatives Considered

1. **Lowest-common-denominator persistence abstraction (forbid joins/aggregates everywhere):**
   - Rejected: cripples core Filament parity on SQL databases (`Eloquent`, `Doctrine`, `Prisma`, `Django`).
2. **Transparent in-memory emulation of missing joins, sorting, and filters:**
   - Rejected: Causes OOM/DoS on 100k-record datasets, breaks consistency/locking guarantees, and violates PRD Section 5.1 ("No silent filter omission, unbounded in-memory emulation or unsafe SQL generation").
3. **Versioned granular capability vector + human-readable summary tiers + boot-time validation (Chosen):**
   - Every persistence adapter declares exact capabilities validated against registered panels/resources at boot/build time.

## 3. Tradeoffs

- **Pros:** Honest compatibility reporting; immediate actionable boot errors when an app configures a feature unsupported by its chosen adapter; preserves high-performance SQL pushdown for `relational-full` adapters while enabling bounded `relational-limited` and `flat-limited` adapters (e.g., WordPress `wpdb`).
- **Cons:** Limited adapters cannot claim full Filament parity and must report unsupported conformance scenarios explicitly rather than skipping silently.

## 4. Decision

### 4.1 Capability Schema & Tiers
Every persistence adapter MUST implement `PersistencePort::capabilities(): PersistenceCapabilities` conforming to [capability-manifest.schema.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/schemas/capability-manifest.schema.json):
- **Summary Tiers** (informational only; validation MUST inspect individual capability flags):
  - `relational-full`: Supports joins, nested relation predicates, relation sorting, aggregates/counts, relation aggregates, polymorphic relations, pivots, ACID transactions, savepoints, pessimistic row locking, optimistic version checks, transactional outbox, cursor/offset pagination, and bulk reorder (e.g., Eloquent/Doctrine/Django/SQLAlchemy/Prisma/Drizzle on PostgreSQL/MySQL/MariaDB/SQLite).
  - `relational-limited`: SQL or relational driver missing a subset of features (e.g., SQLite lacking certain concurrent row-lock semantics, `Slim/PDO` without full ORM polymorphism/pivots, or custom builders lacking `orderByRelationAggregate`).
  - `flat-limited`: Non-relational, REST/RPC, or constrained key-meta stores (e.g., `WordPress WP_Query/wpdb` without arbitrary multi-hop joins/pivots/ACID outbox).

### 4.2 Boot-Time & Dynamic Branch Validation
1. **Static Requirement Extraction:** During panel boot / `manifest:check` / `build`, core inspects every registered resource, table column, filter, query builder constraint, relation manager, summarizer, reorder action, and transaction requirement to compute a `RequiredCapabilities` set.
2. **Dynamic Branches:** Components with runtime-conditional capability needs (e.g., dynamically enabled relationship filter or optional soft-delete scope) MUST declare either the union of required capabilities or an explicitly guarded optional capability block.
3. **Fail-Loud Policy:** If any required capability flag is `false` on the bound `PersistencePort`, boot/registration MUST fail immediately with a typed `UnsupportedPersistenceCapabilityException` naming the resource/component, missing capability flag, and remediation (remove feature or switch adapter).
4. **Native Escape Hatches:** Adapters MAY expose a `nativeQuery()` escape hatch when `native_escape_hatch.supported === true`, which is always tagged `portable: false` and excluded from automatic cross-backend parity claims unless explicitly backed by adapter-specific conformance tests.

### 4.3 Mandatory Invariants Across All Tiers
Even at `flat-limited`, an adapter MUST NOT bypass:
1. Parameterized query / placeholder binding (zero raw string interpolation of user input).
2. Pre-pagination / pre-search / pre-count tenant & policy query scoping.
3. Explicit writable field allowlists and authorization checks.
4. Deterministic tie-broken sorting (primary key fallback) and bounded page size limits.

### 4.4 Mapping to Upstream Filament `v5.12.7` Database Compatibility
Upstream Filament defines explicit extension methods (`whereLike`, `getOrders`, `reorderRecords`, `orderByRelation`, `orderByRelationAggregate`, `whereRelationAggregate`, `newUnattachedQuery`, and separate non-subquery summary queries). Panel Suite ports these semantics into optional sub-interfaces on `PersistencePort` rather than relying on PHP `method_exists()` reflection tricks, ensuring identical capability discovery across PHP, Python, and TypeScript.

## 5. Invariants

1. Tiers (`relational-full`, `relational-limited`, `flat-limited`) never substitute for individual boolean capability checks.
2. Unsupported filters, sorts, joins, or aggregates MUST fail at boot/validation—never silently omitted at query time.
3. Unbounded in-memory table emulation (loading full unpaginated tables into app memory to filter/sort/summarize) is strictly forbidden.
4. Every persistence tier enforces parameterized queries and tenant/policy scoping prior to pagination/count.

## 6. Failure Modes & Mitigations

| Failure Mode | Detection | Mitigation |
| :--- | :--- | :--- |
| Resource configures `QueryBuilder` relationship aggregate filter on `flat-limited` adapter | Boot/registration capability validator | Reject boot with actionable error naming resource, filter, and missing `relation_aggregates` flag |
| Developer uses `nativeQuery()` escape hatch expecting cross-ORM portability | Capability manifest `native_escape_hatch.portable === false` | Emit build/doctor warning; mark feature non-portable in conformance report |
| Limited adapter attempts summary aggregation over `GROUP BY` / `UNION` / `DISTINCT` source | Query validator | Reject explicitly (matching Filament `09-advanced/07-database-compatibility.md` rules) rather than returning wrong totals |
| Missing `cursor_pagination` on `flat-limited` driver | Capability flag check | Fall back only if page explicitly configures `offset_pagination` and capability is `true`; otherwise reject |

## 7. Testable Acceptance Criteria

- `TC-PERSIST-BOOT-REJECT`: Registering a resource with nested relationship aggregate filter or pivot duplicate keys against a `flat-limited` mock/real adapter (or `Slim/PDO` / `WP_Query` without pivot support) fails startup with typed `UnsupportedPersistenceCapabilityException`.
- `TC-PERSIST-CAP-MATRIX`: Automated contract suite runs against `relational-full` (Postgres/MySQL/SQLite), `relational-limited` (Slim/PDO), and `flat-limited` (WordPress/limited fixture) adapters; unsupported scenarios report `unsupported` explicitly and never count as `pass` or silent `skip`.
- `TC-TABLE-TENANT-COUNT`: Every tier enforces tenant and policy predicates before `COUNT`, search, sort, and `LIMIT/OFFSET` execution.

## 8. References

- `agent-docs/01-PRD.md` — Section 5.1 (Persistence Capability Contract)
- `protocol/schemas/capability-manifest.schema.json`
- `.reference/filament/docs/09-advanced/07-database-compatibility.md` (tag `v5.12.7`)
- `.reference/filament/packages/support/src/Services/RelationshipJoiner.php` (tag `v5.12.7`)
- `.reference/filament/packages/support/src/Services/RelationshipOrderer.php` (tag `v5.12.7`)
