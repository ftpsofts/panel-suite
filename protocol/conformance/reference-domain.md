# Canonical Conformance Reference Domain (`protocol/conformance/`)

This specification defines the independent, language-neutral reference application implemented by all Panel Suite backend cores, framework adapters, persistence drivers, and UI hosts. Per `OQ-003`, all scenario IDs, seed IDs, routes, and fixtures below are authored independently for Panel Suite without referencing upstream conformance IDs.

## 1. Deterministic Environment Constants

- **Fixed Clock:** `2026-12-22T12:00:00Z` (injectable via `ClockPort`)
- **Deterministic ID Generator:** `det_uuid_v7(sequence)` producing `01948d00-0000-7000-8000-{seq:012x}` in test mode
- **Default Panel ID:** `admin` (`route_prefix = /admin`, `tenant_prefix = /team`)
- **Locales & Timezones:** Primary `en-US` / `America/New_York`, secondary `ar-EG` / `UTC`, plus DST boundary checks (`2026-03-08` spring-forward, `2026-11-01` fall-back)
- **Allowed Normalization Fields (never business/auth data):** `request_id`, `correlation_id`, `duration_ms`, `instance_id` (unless deterministic fixture ID asserted)

## 2. Logical Domain Entities & Route IDs

See [schema.sql](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/schema.sql) and [seed.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/seed.json) for exact columns, constraints, and initial data:
- `tenants` (`t-acme` "Acme North", `t-beta` "Beta South")
- `users` (`u-admin`, `u-manager`, `u-viewer`, `u-beta-only`)
- `memberships` (role bindings per `(tenant_id, user_id)`: `admin`, `manager`, `viewer`)
- `customers` (`route_id`: `customers.{list,create,edit}`) — includes overlapping names (`"Alex Rivera"` in both `t-acme` and `t-beta`), nullable `notes`, masked `tax_id` (`raw` omitted for `viewer`)
- `products` (`route_id`: `products.{list,create,edit}`), `tags`, `product_tags` (many-to-many with pivot `sort_order`)
- `orders` (`route_id`: `orders.{list,create,edit,view}`), `order_items` (repeater level 1), `variants` (repeater level 2/3 nested attributes), `attachments` (upload quarantine + rich-text inline media), `notifications` (durable inbox)
- `ps_idempotency_ledger`, `ps_outbox` (transactional recovery & outbox coordination)

## 3. Policy & Authorization Matrix (Deny-by-Default)

| Role | Customers | Orders | Products & Tags | Masked `tax_id` Raw | Bulk Approve / Delete | Export / Download |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `admin` | Full CRUD + Restore | Full CRUD + View | Full CRUD + Attach/Detach | Allowed | Allowed | Allowed |
| `manager` | List, Create, Edit (no Delete) | List, Create, Edit, View | List, Edit, Attach/Detach | Denied (`raw` omitted) | Approve allowed; Delete denied | Denied (`403`) |
| `viewer` | List only | List, View only | List only | Denied (`raw` omitted) | Denied (`403`) | Denied (`403`) |
| Non-member | `403` / `404` across tenant | `403` / `404` across tenant | `403` / `404` across tenant | Denied | Denied | Denied |

## 4. Callback Ordering & Reactivity Rules

1. Dependent customer country -> tax rate / currency field updates use `field.update` -> `afterStateUpdated` -> optional programmatic `Set(..., shouldCallUpdatedHooks=false)` -> schema diff.
2. Nested `order_items` -> `variants` repeaters bind opaque `item_id`s; `subtotal` recalculates cleanly on `item.quantity` / `item.unit_price` updates, quantity deletion, or item reorder.
3. Action execution runs strictly: `mount` -> `authorize` -> `beforeFormFilled` -> `fill` -> `afterFormFilled` -> modal/confirm -> `beforeValidate` -> `validate` -> `afterValidate` -> `before` -> `beginTx` -> `handler` -> `idempotency/outbox write` -> `commitTx` -> `after` -> `unmount`.

## 5. Scenario Suites

- [15-core-scenarios.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/scenarios/15-core-scenarios.json) — All 15 mandatory scenario entry points
- [display-formatting.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/fixtures/display-formatting.json) — Cross-language display formatting & localized parsing golden fixtures
- [draft-reconciliation.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/fixtures/draft-reconciliation.json) — Dirty/focused/IME local draft reconciliation fixtures
- [upload-gc-and-faults.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/fixtures/upload-gc-and-faults.json) — Upload quarantine/GC race, crash recovery, fencing, capability rejection, and security abuse fixtures
