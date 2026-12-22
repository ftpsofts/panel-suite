# Ratified Performance, Bundle, Soak, and DX Budgets (M0b)

All targets below are ratified at M0b as **release gates** measured against the reference hardware and benchmark workload defined in Section 2. None of these budgets represent measured software performance at M0b; actual measurements begin at M1/M3/M8.

## 1. Ratified Budgets

| Category | Metric | Ratified Gate | Measurement Rules |
| :--- | :--- | :--- | :--- |
| **Wire Payload** | Representative initial authorized bootstrap JSON (`orders.edit` + table page) | **`<= 50 KiB` gzip** | Measured over HTTP response body (`Accept-Encoding: gzip`) on reference seed + 25-row page. |
| **Server Latency** | Local reactive intent processing (`field.update`, `table.query` on 100k indexed DB) | **`p95 <= 80 ms`** | Excludes network RTT; report `p50`, `p95`, `p99`, DB query count, and end-to-end RTT separately. |
| **HTML Runtime** | Prebuilt HTML progressive enhancement JS | **`<= 20 KiB` gzip** | Single prebuilt asset; zero consumer Node/Vite bundler required. |
| **SPA Bundle** | React mixed-kit initial JS (`ui-react` + `shadcn` + `mui` subset) | **`<= 250 KiB` gzip** | Measure CSS separately; verify unused adapter modules absent from initial chunk. |
| **Regression Gate** | Baseline latency / bundle delta | **`<= 10%` regression** | Exceeding `+10%` over prior milestone baseline requires an explicit reviewed ADR. |
| **24h Soak** | Memory & connection stability under 100 concurrent sessions | **Bounded RSS after 15m warm-up; 0 connection leaks; 0 cross-context leaks; error rate `< 0.01%`** | Executed on PHP-FPM, OpenSwoole, Node.js, and Bun before M8 GA. |
| **Accessibility** | Automated + manual audit | **WCAG 2.2 AA** | Zero critical/serious axe violations; keyboard, focus trap, reduced motion, RTL, mobile verified. |
| **DX — Onboarding** | Clean install to working CRUD by an independent developer unfamiliar with Panel Suite | **`<= 10 minutes`** | Cached package registries, documented reference hardware, zero paid services. |
| **DX — Custom Field** | First custom field + validation + adapter mapping using tutorial | **`<= 30 minutes`** | Independent developer timing recorded in M7/M8 release evidence. |
| **DX — Third-Party Driver** | Minimal persistence or component driver passes conformance harness | **Passes without modifying core** | Verified outside monorepo via public SDK templates at M7. |

## 2. Reference Hardware & Benchmark Workload

- **Reference Hardware Profile:** Linux x86_64 (`kernel >= 6.6`), 4 vCPU, 8 GiB RAM, NVMe local SSD, loopback PostgreSQL 17 + Redis 7.4 (with SQLite single-node profile benchmarked separately).
- **Indexed Dataset:** Seed generated deterministically extending [seed.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/conformance/seed.json) to **100,000 `orders`** and **10,000 `customers`** across 10 tenants with composite indexes on `(tenant_id, status, order_date)` and `(tenant_id, customer_id)`.
- **Concurrent Workload Mix (100 virtual sessions):**
  - 40% `table.query` (filtered + paginated + sorted)
  - 30% `field.update` (reactive dependent calculation)
  - 15% `action.call` (validated edit/create with idempotency ledger)
  - 10% `search.query` (tenant-scoped global search)
  - 5% `bootstrap` / `resync`
- **Captured Telemetry per Run:** Cold start time, warm `p50`/`p95`/`p99` latency, error rate, DB query count per intent, RSS/heap peak, open DB/Redis pool connections, and commit SHA.
