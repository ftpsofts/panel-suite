# ADR-0002: Explicit Immutable Runtime Context and Multi-Worker Isolation

- **Status:** Accepted (M0a Baseline)
- **Date:** 2026-12-22
- **Related Features:** `PS-PROTO-003`, `PS-PANELS-001`, `PS-PANELS-003`, `PS-RES-003`

## 1. Context

Panel Suite targets both request-per-process runtimes (`PHP-FPM`, Python WSGI) and long-lived/concurrent worker runtimes (`Laravel Octane` + `OpenSwoole`, `Swoole`, `RoadRunner`, `FrankenPHP`, `Node.js`, `Bun`, `Deno`, Python `ASGI`). In upstream Filament `v5.12.7`, Laravel facades (`auth()`, `Filament::getTenant()`), static container bindings, and `ScopedModelPropertiesComponentHook` rely on container state resets between Octane requests. Across three language ecosystems and coroutine/async event-loop workers, mutable globals or ambient container state cause severe cross-tenant data leaks, stale DB transaction handles, and memory growth.

## 2. Alternatives Considered

1. **Ambient thread-local / async-local / container globals as primary domain API:**
   - Rejected: Easy to lose across callbacks, background jobs, coroutine spawns, or third-party promises; hides coupling and fails static architecture checks.
2. **Process-recycling mitigation (`max_requests = 500`):**
   - Rejected: Explicitly forbidden by PRD Section 9 ("Never rely on worker recycling to fix leakage").
3. **Explicit immutable `RequestContext` passed at all core domain boundaries + strict `RuntimePort` lifecycle hooks (Chosen):**
   - Framework adapters construct an immutable `RequestContext` at ingress and pass it explicitly into core dispatchers; worker adapters isolate connections and guarantee `finally` cleanup on completion, exception, or cancellation.

## 3. Tradeoffs

- **Pros:** Eliminates ambient global state leaks across concurrent coroutines/async tasks; makes background jobs, unit tests, and multi-language ports deterministic; exposes explicit deadlines and cancellation.
- **Cons:** Slightly more verbose method signatures inside `backend-*-core` (`ctx: RequestContext` parameter); requires framework adapters to bridge idiomatic framework facades/DI into explicit `RequestContext` at the adapter boundary.

## 4. Decision

### 4.1 Immutable `RequestContext` Contract
Every core invocation (bootstrap, intent dispatch, query execution, upload grant, background job) receives an immutable `RequestContext` value object containing:
- `correlation_id: string` (unique per request/job)
- `panel_id: string`
- `principal: { id: string, guard: string, model_type: string, roles: string[] } | null`
- `session_id: string | null`
- `tenant: { id: string, slug: string | null } | null`
- `locale: string` (BCP 47), `timezone: string` (IANA), `currency: string | null`
- `deadline_utc_ms: int` (bounded request budget)
- `trusted_origin: string`
- `clock: ClockPort` (injectable for deterministic testing)

Core packages (`backend-*-core`) MUST NOT read `$_SERVER`, `$_SESSION`, `global`, static mutable caches, Laravel facades, `process.env` per-request overrides, or module-level mutable variables for request/tenant/principal data. Immutable schema/definition metadata MAY be cached only when keyed by `(panel_id, schema_definition_version)`.

### 4.2 Runtime-Specific Contracts
1. **PHP-FPM:** Stateless across requests; no reliance on in-process memory persistence.
2. **Laravel Octane / OpenSwoole / Swoole:**
   - Every coroutine MUST receive its own `RequestContext` and acquire DB/Redis connections from coroutine-safe pools (never sharing a PDO/DB connection or open transaction handle across concurrent coroutines).
   - Connection release, lock release, and request-scoped cleanup MUST execute in `finally` blocks covering normal return, exceptions, and coroutine cancellation.
   - Unsupported blocking libraries (e.g., blocking singletons or non-coroutine-safe extensions) MUST be detected at `doctor`/startup and reported as unsupported for coroutine mode.
3. **RoadRunner / FrankenPHP:** Framework adapter MUST explicitly reset request-scoped services, error bags, and container instances after each request without relying on worker restarts.
4. **TypeScript (`Node.js`, `Bun`, `Deno`):**
   - Framework adapters (e.g., Fastify `onRequest`) bind `RequestContext` per request (`AsyncLocalStorage` allowed only at the framework adapter edge to bridge legacy hooks, never inside `backend-node-core` domain logic).
   - Node-specific APIs (`node:crypto`, `node:fs`, `node:http`) are isolated behind `RuntimePort` interfaces so Web-standard APIs (`crypto.subtle`, `ReadableStream`, `AbortSignal`) work across Node, Bun, and Deno.
5. **Python (`WSGI`, `ASGI`):**
   - Distinguish sync vs async ORM boundaries explicitly (`backend-python-core` defines async-aware ports or explicit sync adapter bridges).
   - Never invoke blocking synchronous DB/HTTP/file I/O directly on an ASGI event loop without controlled threadpool offload (`asgiref.sync.sync_to_async` / explicit executor).
   - Propagate `contextvars.ContextVar` only at adapter edge; pass `RequestContext` explicitly inside core.

### 4.3 Backpressure, Timeouts, and Graceful Drain
- All connection pools, request queues, payload sizes (`max_payload_bytes`), JSON depths (`max_json_depth`), and outbound timeouts MUST have finite configured bounds.
- Overload/pool exhaustion returns typed retryable `503 SERVICE_UNAVAILABLE` (`Retry-After`) rather than hanging indefinitely.
- `SIGTERM` / drain triggers admission stop, drains in-flight requests up to configured grace period, aborts/rolls back uncompleted work cleanly, and closes pools.
- Background jobs MUST construct a fresh `RequestContext` from stored `(panel_id, principal_id, tenant_id)` and re-verify `canAccessPanel()`, `canAccessTenant()`, and resource policy before executing (`PS-RES-003`).

## 5. Invariants

1. Zero mutable process/module globals hold principal, session, tenant, locale, or request data.
2. No database transaction or connection handle is shared concurrently across coroutines/tasks or leaked past a `finally` block.
3. Health/readiness checks verify actual required dependencies (DB, state store) without leaking credentials or stack traces.
4. Background jobs never inherit ambient HTTP globals and always reauthorize before executing.

## 6. Failure Modes & Mitigations

| Failure Mode | Detection | Mitigation |
| :--- | :--- | :--- |
| Cross-tenant or cross-user leak in OpenSwoole coroutine interleaving | Static analysis + concurrent coroutine harness test | Pass `RequestContext` explicitly; forbid static/singleton request state; assert distinct user/tenant/locale outputs under interleaved sleep/yield |
| Connection pool exhaustion after thrown exception | Pool metrics + leak tests | Mandatory `try/finally` connection release and transaction rollback on error/cancellation |
| Blocking I/O stalls Python ASGI / Node event loop | Event-loop lag monitor + async runtime tests | Enforce async drivers or bounded worker-thread offload; reject blocking calls on ASGI loop |
| Untrusted `X-Forwarded-*` spoofing tenant host or scheme | Request ingress middleware | Ignore forwarded headers unless peer IP matches configured trusted proxy CIDRs |

## 7. Testable Acceptance Criteria

- `TC-RUNTIME-COROUTINE-ISOLATION`: Concurrent interleaved requests on Laravel Octane/OpenSwoole (and Node/Bun/ASGI) with distinct principals, tenants, and locales, including forced exceptions and mid-flight client cancellations, produce zero cross-context leakage and zero leaked DB connections.
- `TC-RUNTIME-DRAIN`: Graceful shutdown stops new admissions, completes in-flight requests cleanly, and closes DB/Redis pools with exit code 0.
- `TC-JOB-IMPORT-REVOKE` / `TC-JOB-EXPORT-AUTH`: Background job constructs fresh `RequestContext` and aborts cleanly if user's tenant membership or permission was revoked before execution.

## 8. References

- `agent-docs/01-PRD.md` — Sections 2, 7, 9, and Runtime Contracts
- `.reference/filament/packages/panels/src/Livewire/ScopedModelPropertiesComponentHook.php` (tag `v5.12.7`)
- `.reference/filament/docs/09-advanced/06-security.md` (tag `v5.12.7`)
- `.reference/filament/docs/13-deployment.md` (tag `v5.12.7`)
