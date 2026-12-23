# Production Upgrade, Expand-Contract Migration & Rollback Runbook

## 1. Zero-Downtime Rolling Deploy Contract
Panel Suite enforces **explicit schema version compatibility** (`schema_definition_version`, `protocol_version`) between backend instances and browser clients:
- **Rolling Upgrade Rule:** Never deploy destructive column drops (`CONTRACT`) while previous backend containers or cached client manifests (`v1.0`) remain live.
- **Expand Phase (`v1.0` -> `v1.1`):**
  1. Apply additive DDL (`ALTER TABLE ... ADD COLUMN ...` nullable or with safe defaults). Verified in [tests/reliability/run_m8_backup_rollback_tests.mjs](file:///home/zisun/projects/packages/frameworks/web-admin/tests/reliability/run_m8_backup_rollback_tests.mjs).
  2. Roll out new backend workers while old frontend/API clients continue operating safely.
  3. Backfill historical rows idempotently in bounded batches.
- **Stale Asset / Protocol Detection:** When a running client sends intents targeting a retired `schema_definition_version`, the dispatcher MUST return HTTP `409` (`SCHEMA_VERSION_MISMATCH`) with reload guidance rather than corrupting state.

## 2. Clean Backup Before Migration
Before any schema migration:
1. Run database snapshot / online WAL backup (`sqlite3 .backup` or `pg_dump --format=custom`).
2. Verify row counts and integrity checksums across `tenants`, `users`, `memberships`, `customers`, `orders`, `ps_idempotency_ledger`, and `ps_outbox`.

## 3. Emergency Rollback Procedure
1. **Halt rollout / Shift ingress traffic back** to the prior green artifact digest using verified hashed assets (`panel-suite-manifest.json`).
2. **Rollback Reversible App Migrations:** Run reversible plugin down-steps (`migrations[].reversible === true`), verify expand-phase nullable columns remain ignored by the previous binary, and execute `panel-suite doctor` + `panel-suite ai:check`.
3. **Database Restore (only if destructive corruption occurred):** Restore the pre-migration snapshot, replay durable `ps_outbox` entries cleanly using idempotency keys, and verify `/health/ready` returns `200`.
