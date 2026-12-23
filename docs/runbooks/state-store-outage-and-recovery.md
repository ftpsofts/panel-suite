# State-Store Outage, Crash Recovery & Failover Runbook

## 1. Non-Negotiable Outage Invariant (`ADR-0003`)
- **Zero Silent Fallback to In-Memory State:** Multi-worker deployments configured for Redis (`RedisStateStore`) MUST fail loudly with HTTP `503` (`STATE_STORE_UNAVAILABLE`) on `/health/ready` and intent calls when Redis is unreachable. Never fall back silently to process-local memory.
- **Crash Boundary Guarantee:** Domain mutations, idempotency ledger commits, and outbox rows commit in the same ACID database transaction *before* projecting session state to Redis or sending HTTP responses.

## 2. Detection & Triage
- Monitor `/health/ready` (distinct from `/health/live`). When Redis is degraded, `/health/ready` returns `503` with `{"checks": {"database": "ok", "state_store": "unavailable"}}`.
- Inspect `ps_outbox` backlog age and `ps_idempotency_ledger` conflict rates.

## 3. Recovery Procedure
1. **Redis Outage / Restart Recovery:**
   - Restore Redis primary or promote replica (with fencing tokens enabled in `RedisLockManager`).
   - Confirm `/health/ready` returns `200`.
   - Clients reconnecting receive fresh snapshots rebuilt transparently from committed DB state or retry with identical `idempotency_key` (`FLT-03`: returns the original committed outcome without duplicating domain writes).
2. **Post-Commit Outbox Replay:**
   - Ensure workers drain `ps_outbox` rows marked `pending`. Because outbox delivery carries durable idempotency IDs, duplicate worker retries remain side-effect-safe.
3. **Graceful Worker Drain:**
   - Send `SIGTERM` to workers -> readiness probe immediately flips to `503` (stop new ingress admission) -> finish in-flight request/coroutine up to drain timeout -> close DB/Redis pools in `finally` blocks -> exit `0`.
