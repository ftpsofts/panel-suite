# Runtime Launchers, Fault Injection, and CI Pipeline Design

## 1. Real Runtime Launchers (No Mocked Runtime Flags)

Each certified target executes the shared conformance scenarios (`SCN-01`..`SCN-15`) and runtime isolation suite (`FLT-08`) through a real runtime process supervisor under `tooling/launchers/` (created as each language milestone begins):

| Runtime Target | Process Model | Launcher Mechanism | Mandatory Isolation Checks | Milestone |
| :--- | :--- | :--- | :--- | :--- |
| `php-fpm` | Request-per-process | `php-fpm` + nginx/caddy local harness | Zero static state reliance, clean request teardown | M1 |
| `openswoole` | Coroutine-concurrent | Laravel Octane (`--server=openswoole`, 4 workers) | Interleaved coroutine user/tenant/locale isolation, forced exception & cancellation pool cleanup | M1 |
| `roadrunner` / `frankenphp` / `swoole` | Long-lived worker | Dedicated worker binary launchers | Per-request service reset without worker recycling | M5 (independent certification) |
| `node` (`>=24.15.0`) | Async event loop | Real Fastify server process | Async context isolation, `SIGTERM` graceful drain, pool bounds | M4 |
| `bun` (`>=1.5.0`) | Async event loop | Fastify on Bun (or approved Bun adapter per `OQ-004`) | Same TS suite + Web API portability + WS/timers | M4 |
| `deno` (`>=2.9.9`) | Async event loop | Portability spike harness | Publish exact capability gaps (subsequent target) | M4 (spike) |
| `python-asgi` / `python-wsgi` | Async / Sync workers | `uvicorn` (ASGI) & `gunicorn` (WSGI) | Sync/async ORM boundary check, zero blocking I/O on ASGI loop | M4 / M5 |

Every runtime test report MUST record: `runtime_id`, `runtime_version`, `framework_version`, `os_kernel`, `worker_topology`, `db_adapter`, `state_adapter`, `commit_sha`, `seed_id`, `concurrency`, `pass/fail/unsupported` counts, and log paths.

## 2. Fault Injection Hooks (M3+)

Testing harnesses provide deterministic fault injection interfaces at three boundaries:
1. **Post-Commit Worker Crash (`FLT-03`):** Test hook `PS_FAULT_KILL_AFTER_DB_COMMIT=1` terminates worker immediately after `COMMIT` and before `StateStorePort` write / HTTP response.
2. **State Store & Scanner Outage (`FLT-02`, `FLT-04`):** Stops Redis / AV scanner service mid-session and asserts `503` readiness + typed `STATE_STORE_UNAVAILABLE` without memory fallback.
3. **Lock Lease Expiry (`FLT-05`):** Simulates GC pause via injectable `ClockPort` advance past lease TTL while a competing worker acquires a higher `fencing_token`.

## 3. CI Pipeline Architecture

1. **PR Fast Gate (Fork-Safe, Zero Secrets):**
   - Runs JSON Schema validation across `protocol/` (`tooling/validate_m0b.py`)
   - Architecture boundary lint (zero forbidden imports across layers)
   - Language unit/contract suites (`pest`/`phpstan`/`pint`, `vitest`/`tsc`, `pytest`)
   - Stale AI context check (`ai:context --check`)
   - SAST / secret scan
2. **Scheduled & Release Matrix Pipeline:**
   - Full 7 backend x 5 UI host combination matrix (M6+)
   - Real-browser Playwright E2E + WCAG 2.2 AA accessibility suite + bundle size check
   - Real-runtime concurrency, crash-recovery, and 24h soak gates
   - Provenance + SBOM generation (signed releases require explicit human approval)
