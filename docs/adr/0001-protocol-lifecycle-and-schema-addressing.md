# ADR-0001: Protocol, Lifecycle, Canonical Display Formatting, and Deterministic Schema Addressing

- **Status:** Accepted (M0a Baseline)
- **Date:** 2026-12-22
- **Related Features:** `PS-PROTO-001`, `PS-PROTO-002`, `PS-SCHEMAS-001`, `PS-SCHEMAS-003`, `PS-FORMS-002`, `PS-ACTIONS-001`

## 1. Context

Upstream Filament `v5.12.7` relies on Livewire (`livewire/livewire ^4.4.9`) component snapshots, Blade HTML morphing, and client-side `eval()` for `afterStateUpdatedJs`/`visibleJs`/`hiddenJs`. While effective inside a monolithic Laravel + Livewire stack, that model cannot serve independent PHP/Python/TypeScript backends or HTML/React/Vue/Svelte/Angular hosts, and creates documented security/deployment coupling (snapshot `release_token` expiry, `#[Unexposed]` RPC method filtering, and `'unsafe-eval'` CSP requirements).

Panel Suite requires a language-neutral wire protocol, deterministic server-side schema reconstruction and callback binding, canonical backend display formatting, and non-destructive local draft reconciliation across both progressive HTML and SPA host runtimes.

## 2. Alternatives Considered

1. **Direct Livewire-style HTML-over-the-wire + RPC method invocation:**
   - Rejected: Ties backend core to HTML generation, leaks framework RPC surfaces, and cannot support idiomatic React/Vue/Svelte/Angular client component trees.
2. **Client-authoritative JSON form schema with client-evaluated expressions:**
   - Rejected: Violates server authority over authorization, validation, dynamic options, and display formatting; forces unsafe `eval` or complex cross-language expression parity on untrusted inputs.
3. **Server-authoritative typed-intent protocol with deterministic node addressing, RFC 6902 server-to-client patches, `{raw, display}` view models, and local draft overlay (Chosen):**
   - Server owns schema construction, validation, authorization, formatting, and state transitions; clients submit typed intents and maintain an isolated local draft overlay reconciled against acknowledged server revisions.

## 3. Tradeoffs

- **Pros:** Language-neutral parity across PHP, Python, and TypeScript; zero `eval()`/`unsafe-eval` in CSP; works identically over HTTP (baseline), WebSocket, or SSE; preserves user typing/IME composition across async server patches.
- **Cons:** Higher initial specification surface (JSON Schema 2020-12 envelopes, patch validator, reconciliation state machine); requires explicit node identity discipline for repeaters and builders rather than positional array offsets.

## 4. Decision

### 4.1 Wire Envelope & Transport Semantics
1. **Transport:** HTTP (`POST /panels/{panelId}/intents`, `GET /panels/{panelId}/bootstrap`) is baseline; WebSocket and SSE are optional and MUST invoke the identical dispatcher, authorization, and capability checks.
2. **Request Envelope:** Contains `protocol_version`, `request_id`, `panel_id`, `instance_id`, `schema_definition_version`, `base_revision`, `operation` (closed enum of typed intents: `bootstrap`, `field.update`, `field.blur`, `repeater.add`, `repeater.add_between`, `repeater.clone`, `repeater.delete`, `repeater.reorder`, `action.mount`, `action.step`, `action.call`, `action.cancel`, `table.query`, `table.select`, `table.reorder`, `search.query`, `resync`, `ping`), `target_id`, `edit_seq` (monotonic per-field client counter where applicable), `idempotency_key` (required for mutating intents), and typed `payload`.
3. **Response Envelope:** Contains `protocol_version`, `request_id`, `instance_id`, `revision`, `schema_definition_version`, `ack_edit_seq` (per-field acknowledged sequence), `sync_mode` (`patch` | `snapshot`), RFC 6902 `patch` or full authorized `snapshot`, `validation_errors`, `server_mutations` (array of `{path, cause, revision, originating_intent}`), and typed `effects` with stable `effect_id`s (toast, redirect, modal open/close, download grant, event).
4. **Wire Data Semantics:**
   - Explicit distinction between `missing` (omitted key) and `null`.
   - High-precision decimals serialized as canonical decimal strings (never IEEE-754 floats).
   - UTC instants serialized as RFC 3339 UTC strings; date-only values serialized as `YYYY-MM-DD` without timezone conversion.
   - Safe integer bounds enforced (`±(2^53 - 1)` for JSON interoperability; 64-bit IDs exceeding safe JS integers serialized as opaque strings).
   - Strict rejection of `__proto__`, `constructor`, and `prototype` keys anywhere in requests or patches.

### 4.2 Deterministic Schema Reconstruction & Canonical Addressing
1. **Zero Closure/ORM Serialization:** Server reconstructs the authorized schema tree on every intent from registered definitions, immutable `RequestContext` (`ADR-0002`), pinned `schema_definition_version`, and authoritative instance state.
2. **Canonical Node ID Format:**
   - Every addressable node ID has the canonical path syntax: `<root_scope>/<definition_segment>[#<opaque_item_id>]...`, with reserved delimiters (`/`, `#`, `%`, control chars, `<`, `>`, `"`, `'`, `` ` ``) percent-escaped or stripped per canonical escaping rules.
   - Repeater and Builder items MUST be addressed by server-issued (or server-validated temporary mapped) opaque `item_id`s (`UUIDv7` or deterministic test-injected generator), **never** array indices.
   - Reordering preserves `item_id`; deletion invalidates `item_id`; recreation allocates a fresh `item_id`.
3. **Execution Lifecycle per Intent:**
   - Step 1: Verify `panel_id`, `instance_id`, principal/session/tenant binding, `schema_definition_version`, and `base_revision` (CAS). Reject stale definition version or revision gap with typed `409 Conflict` (`resync_required`).
   - Step 2: Reconstruct pre-intent authorized tree; resolve `target_id` and reauthorize target + ancestor chain against pre-intent tree.
   - Step 3: Validate typed payload; bind native callback from registered definition and item context.
   - Step 4: Execute lifecycle hooks in deterministic order:
     - For field updates: hydrate -> `afterStateUpdated` hooks (with explicit distinction: programmatic `Set` does NOT fire `afterStateUpdated` unless `shouldCallUpdatedHooks: true`, matching Filament `Set.php`) -> record structural changes in an ordered **mutation journal** -> abort any callback targeting a node removed earlier in the journal -> enforce max cascade depth (`MAX_CASCADE_DEPTH = 32`) and cycle detection (abort + rollback on cycle).
     - For actions: `mount` -> authorize -> `beforeFormFilled` -> fill schema -> `afterFormFilled` -> modal/wizard/confirm -> `call` (`beforeValidate` -> validate -> `afterValidate` -> `before` -> sync DB tx -> handler -> commit -> `after`) -> `cancel`/`halt` -> `unmount`. Modal-less URL-mounted actions (`mountedFromUrl`) MUST NOT auto-execute on mount.
   - Step 5: Reconstruct post-intent authorized tree, compute minimal RFC 6902 patch against prior authorized projection (or full snapshot on resync), commit state revision atomically, and emit response.

### 4.3 Backend-Owned Canonical Display Formatting
1. Read-only table cells, infolist entries, summaries, and widget stats emit `{ "display": string, "raw"?: scalar|null }` where `raw` is omitted if masked or unauthorized.
2. HTML and all SPA renderers MUST display `display` verbatim without browser `Intl` reformatting; sorting, filtering, and validation operate exclusively on canonical server values.
3. Editable controls consume canonical `raw` values plus explicit formatting hints (`locale`, `timezone`, `currency`, `precision`, `calendar`); server parses localized inputs under the identical declared rules.

### 4.4 Local Drafts and Authoritative Reconciliation
1. Clients maintain two separated layers: `acknowledgedProjection` (server-owned) and `localDraftOverlay` (keyed by canonical `node_id` with `local_seq`, `submitted_seq`, `dirty`, `focused`, `composing`).
2. Server patches apply strictly to `acknowledgedProjection`.
3. A field's live UI value updates from `acknowledgedProjection` only when:
   - No newer unacknowledged local edit exists (`local_seq <= ack_edit_seq`), OR
   - Server emitted an authoritative revocation/deletion/security-reset effect (server always wins and clears inaccessible draft).
4. A `server_mutations` marker for a field that also has `local_seq > ack_edit_seq` MUST NOT silently overwrite the active input or IME composition; the UI surfaces an explicit conflict prompt (`accept server` vs `reapply draft`), and revalidates any preserved draft against the new schema/options.

## 5. Invariants

1. Zero closures, ORM models, secrets, or executable JS strings ever cross the wire or reside in client snapshots.
2. Client `eval()` / `new Function()` is forbidden; declarative visibility/presentation uses a bounded AST evaluated safely without network or arbitrary object access.
3. Positional array indices are never used as node identities.
4. No arbitrary RPC method invocation; only allowlisted typed intents exist.
5. Stale `schema_definition_version` or `base_revision` never mutates authoritative state silently.

## 6. Failure Modes & Mitigations

| Failure Mode | Detection | Mitigation |
| :--- | :--- | :--- |
| Revision gap / dropped WS frame / invalid RFC 6902 patch path | Client revision mismatch or patch target missing | Trigger full `resync` snapshot; reconcile safe local drafts and clear removed/unauthorized paths |
| Cyclic `afterStateUpdated` / `Set` cascade | Visited `(node_id, hook_depth)` exceeds `MAX_CASCADE_DEPTH` | Abort cascade, roll back in-flight state mutation, return typed `422`/`500` diagnostic error |
| Out-of-order debounced updates (`req A` slower than `req B`) | Server/client `edit_seq` & `revision` monotonic check | Server ignores stale/out-of-order edit or rejects stale revision; client ignores stale ack `ack_edit_seq < local_seq` |
| Prototype pollution in patch or intent payload | Recursive key check before JSON patch/merge | Reject entire message with `400 INVALID_PAYLOAD` |
| Browser IME composition interrupted by server patch | `composing === true` flag in `localDraftOverlay` | Defer DOM/input sync until `compositionend`, preserving composition buffer unless field revoked/deleted |

## 7. Testable Acceptance Criteria

- `TC-PROTO-NEGOTIATE`: Unknown required capability fails handshake explicitly; compatible optional capability negotiates cleanly.
- `TC-PROTO-RESYNC`: Forced revision gap and invalid patch trigger full resync without losing newer safe unsent drafts.
- `TC-PROTO-DRAFT-IME`: Real browser test typing + IME composition during delayed server patch preserves caret/IME and surfaces conflict on `server_mutations` without silent discard.
- `TC-REPEATER-3LEVEL`: Three-level nested repeater reorder, insertion, deletion, duplicate key rejection, and ancestor-mutating callbacks pass identical normalized traces across PHP, Python, and TS.
- `TC-REACT-GET-SET`: Programmatic `Set` leaves `afterStateUpdated` uninvoked by default (`shouldCallUpdatedHooks=false`) and invokes it when `true`; cyclic cascade aborts cleanly.
- `TC-DISPLAY-PARITY` & `TC-DISPLAY-GOLDEN`: Exact byte-for-byte display string parity across PHP/Python/TS backends and HTML/React/Vue/Svelte/Angular hosts for DST gaps/folds, decimals, currency minor units, and non-Latin digits.
- `TC-ACTION-LIFECYCLE` & `TC-ACTION-URL-GUARD`: Modal stack nesting, halt/cancel semantics, and rejection of modal-less URL-mounted auto-execution.

## 8. References

- `agent-docs/01-PRD.md` — Sections 4, 4.1, 4.2, 5, and Display Formatting Ownership
- `.reference/filament/packages/forms/src/Components/Repeater.php` (tag `v5.12.7`)
- `.reference/filament/packages/schemas/src/Components/Concerns/HasKey.php` (tag `v5.12.7`)
- `.reference/filament/packages/schemas/src/Components/Utilities/Set.php` (tag `v5.12.7`)
- `.reference/filament/packages/schemas/src/Components/Concerns/HasState.php` (tag `v5.12.7`)
- `.reference/filament/packages/actions/src/Concerns/InteractsWithActions.php` (tag `v5.12.7`)
- `.reference/filament/docs/13-deployment.md` (tag `v5.12.7`)
