# ADR-0003: Transaction Boundaries, Crash Recovery, Idempotency, and Fencing

- **Status:** Accepted (M0a Baseline)
- **Date:** 2026-12-22
- **Related Features:** `PS-PROTO-004`, `PS-ACTIONS-001`, `PS-FORMS-003`, `PS-SEC-002`, `PS-NOTIFY-001`

## 1. Context

Panel Suite separates **authoritative domain persistence** (SQL/ORM databases) from **ephemeral UI session/instance state** (`StateStorePort`: Redis, SQLite, or DB table). A naive design that assumes Redis CAS provides domain atomicity, holds database transactions open while a user fills out a multi-step modal, or writes domain rows without an idempotency ledger will corrupt data on network retries, worker crashes between DB commit and state update, or lock-lease expirations.

## 2. Alternatives Considered

1. **Two-Phase Commit (2PC / XA) across DB and Redis:**
   - Rejected: Unsupported by Redis and most serverless/managed adapters; brittle under network partitions and incompatible with PRD Section 9 ("No distributed transaction claims across arbitrary adapters").
2. **State-store-only CAS with best-effort DB writes and silent Redis->memory fallback:**
   - Rejected: Cannot prevent duplicate domain mutations on post-commit crash, and silent fallback to in-memory state in multi-worker production causes split-brain state and replay vulnerabilities.
3. **Domain-DB-colocated transactional outbox + idempotency ledger, post-commit state reconciliation, resource-enforced fencing tokens, and explicit state-store failure semantics (Chosen):**
   - Guarantees at-most-once domain mutation per idempotency key and deterministic recovery after mid-flight worker crashes without distributed 2PC.

## 3. Tradeoffs

- **Pros:** Crash-safe recovery between DB commit and response/state-projection update; clean separation of DB ACID transactions from UI session state; works across single-node SQLite and multi-replica Postgres/MySQL + Redis.
- **Cons:** Requires `ps_idempotency_ledger` and `ps_outbox` tables (or equivalent atomic store) inside transactional persistence adapters; external side effects (emails, webhooks, object-store promotion) are documented **at-least-once** with deduplication keys rather than falsely claiming exactly-once.

## 4. Decision

### 4.1 Transaction Scope & No Long-Lived Interactive Transactions
1. Database transactions (`BEGIN ... COMMIT/ROLLBACK`) MUST wrap only the synchronous server execution step of an intent (e.g., `CreateRecord`, `EditRecord`, `Action::call`, MFA recovery code consumption).
2. No database transaction or row lock may ever remain open across HTTP requests or user modal think time.

### 4.2 Idempotency Ledger & Transactional Outbox
1. Every mutating intent MUST carry a client-generated `idempotency_key` scoped server-side to `(panel_id, tenant_id, principal_id, operation)`.
2. Every mutating request computes `payload_hash = SHA-256(canonical_json(target_id, payload))`.
3. Inside the **same** database transaction as the domain mutation (whenever the persistence adapter declares `transactional_outbox_with_domain: true`):
   - Insert/acquire `(scope_key, idempotency_key)` in `ps_idempotency_ledger`.
   - If the key already exists:
     - If `stored.payload_hash != payload_hash`: abort with `409 IDEMPOTENCY_PAYLOAD_MISMATCH`.
     - If `stored.status == 'committed'`: return the stored outcome + effect IDs + trigger state projection reconciliation without re-executing domain logic.
   - Execute domain mutation.
   - Persist serialized normalized `outcome_snapshot`, `effect_ids`, and any `ps_outbox` events, marking ledger row `committed`.
4. If the persistence adapter lacks ACID transactional co-location (`transactional_outbox_with_domain: false`, e.g., `flat-limited` adapters):
   - The adapter MUST declare this explicitly in its capability manifest (`ADR-0004`), refuse workflows marked `requires_atomic_idempotency` (e.g., financial/MFA recovery consumption), and document best-effort deduplication limits.

### 4.3 Crash Recovery & State Projection Reconciliation
If a worker crashes **after** DB commit but **before** updating `StateStorePort` or returning the HTTP/WS response:
1. Client retries the same mutating intent with the identical `idempotency_key` and `payload_hash`.
2. Dispatcher finds `ps_idempotency_ledger` status `committed`, skips domain re-execution, reconciles the `StateStorePort` instance projection (bumping revision via CAS if behind the committed mutation's `domain_revision`), and returns the deterministic recorded response and effect IDs.
3. External effects emitted via `ps_outbox` workers carry `(outbox_id, effect_id)` deduplication headers and are strictly documented as **at-least-once** delivery.

### 4.4 Locking & Fencing Tokens
1. Distributed locks (`LockPort`) MUST issue monotonically increasing `fencing_token` integers per resource key.
2. Any protected resource write under a lock (e.g., upload finalize promotion, background export finalization, concurrent edit lock) MUST verify `incoming_fencing_token >= resource.last_fencing_token` atomically at the resource/DB layer, rejecting stale lock holders even if a GC pause outlived a lease TTL.

### 4.5 Upload Quarantine & Crash Recovery (`PS-SEC-002`)
1. Uploads transition through `initiated -> transferring -> quarantined -> verified -> attached | expired/rejected`.
2. On finalize, server verifies object existence, byte size, SHA-256 checksum, and malware scan verdict in quarantine before atomically recording attachment ownership in DB and promoting to durable storage (idempotent on `upload_grant_id`).
3. Garbage collection deletes expired quarantine/orphan objects only after verifying TTL expiration AND absence of active lease or durable DB attachment reference.

### 4.6 State Store Outage & Multi-Worker Configuration
1. Single-node development MAY use SQLite/DB state store (`memory` store allowed only in `dev/test` with startup warning).
2. Multi-worker / multi-replica production MUST validate shared state store + shared session + durable idempotency at startup.
3. **No silent fallback:** Redis/state-store unavailability MUST fail readiness and return typed `503 STATE_STORE_UNAVAILABLE` rather than silently degrading to process-local memory.

## 5. Invariants

1. State-store CAS never substitutes for DB transaction atomicity.
2. Duplicate `idempotency_key` with matching `payload_hash` produces at most one domain DB commit; differing `payload_hash` is always rejected (`409`).
3. Fencing tokens are enforced by the protected resource, not merely checked by the lock client.
4. No silent fallback to in-memory state store on Redis/DB state failure.

## 6. Failure Modes & Mitigations

| Failure Mode | Detection | Mitigation |
| :--- | :--- | :--- |
| Worker crash between DB commit and state-store update/HTTP response | Client retry hits existing `committed` ledger entry | Return stored outcome and reconcile `StateStorePort` projection idempotently |
| Stale lock holder resumes after lease expiry | Resource compares `fencing_token < stored_fencing_token` | Reject stale write at DB/storage boundary with `409 STALE_FENCING_TOKEN` |
| Idempotency key reused with tampered payload | `stored.payload_hash !== incoming.payload_hash` | Reject with `409 IDEMPOTENCY_PAYLOAD_MISMATCH`; audit anomaly |
| Redis outage in multi-worker production | Health/readiness & `StateStorePort` error | Fail fast with `503`; never silently fall back to local memory |
| Crash during file upload finalize/promotion | Ledger `upload_grant_id` + storage `HEAD` check | Reconcile idempotently; GC skips objects with active lease or DB reference |

## 7. Testable Acceptance Criteria

- `TC-TX-CRASH-RECOVERY`: Fault injection kills worker immediately after DB `COMMIT` and before `StateStorePort` write/HTTP response; retry of identical intent yields exact one DB row mutation, consistent state projection, and original response.
- `TC-IDEMPOTENCY-CONFLICT`: Reusing same `idempotency_key` with altered payload returns `409` without side effects; reusing across different tenant/actor scopes isolates keys properly.
- `TC-STATE-REDIS-OUTAGE`: Stopping Redis in multi-worker mode returns `503` and marks `/ready` unhealthy without falling back to process memory.
- `TC-UPLOAD-CRASH-GC`: Crash between upload verification and attachment commit reconciles cleanly on retry, and concurrent GC run does not delete attached or actively leased objects.
- `TC-LOCK-FENCING`: Simulated paused worker holding expired lock is rejected by DB fencing token check when a newer worker has already advanced the token.

## 8. References

- `agent-docs/01-PRD.md` — Sections 4, 7.1, 9, and Runtime Contracts
- `agent-docs/02-Implementation-Plan.md` — M3 Runtime/DX Gate and Required Scenario Matrix
- `.reference/filament/packages/actions/src/Concerns/CanUseDatabaseTransactions.php` (tag `v5.12.7`)
- `.reference/filament/docs/07-users/02-multi-factor-authentication.md` (concurrent recovery code locking notes, tag `v5.12.7`)
