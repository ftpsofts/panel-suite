# Implementation plan v4.1
Each milestone requires approved scope, ADRs, actual command logs, test reports, feature registry updates and human approval before advancing. Security, AI rules, docs and CI start at M0, not at the end. No schedule estimates until vertical slice measurements and staffing are known.

## Repository
```
protocol/{schemas,openapi,ws,semantics,fixtures,features,conformance}
packages/{backend-php-core,backend-python-core,backend-node-core}
packages/{adapter-laravel,adapter-symfony,adapter-slim,adapter-wordpress,adapter-django,adapter-flask,adapter-fastify}
packages/{persistence-*,state-*,transport-*,render-html-*}
packages/{ui-core,ui-html,ui-react,ui-vue,ui-svelte,ui-angular}
packages/{components-react-shadcn,components-react-mui,components-react-native,components-*}
packages/{build-core,vite-plugin-compiler,build-angular,cli}
examples/ tests/{e2e,security,performance,differential} docs/{adr,threat-model,runbooks} tooling/
```
Use pnpm, Composer and uv with locked dependencies and reproducible CI. Native packages must install without the monorepo. Dependency direction enforced by lint/architecture tests. Names are provisional; reserve package namespaces before publication.

## M0a — Upstream audit and foundational architecture
Clone or inspect upstream Filament only in a gitignored `.reference/` directory (verify ignore before cloning) or via read-only remote fetch; never vendor or commit upstream source or verbatim upstream fixtures. Record pinned references and licensing evidence; author independent fixtures.
Pin exact Filament tag/commit, audit docs/source/tests and licensing, inventory features with evidence and unresolved questions, verify dependency/runtime versions and package naming. Produce architecture/package graph, capability schema, protocol/lifecycle/schema addressing ADR, runtime context ADR, transaction recovery ADR and persistence capability ADR. Each ADR includes context, alternatives, tradeoffs, decision, invariants, failure modes, testable acceptance and references. No placeholder or stub deliverables. Gate: reviewed traceable inventory and foundational decisions; unresolved mandatory issues block approval. No production feature code.

## M0b — Threat model, conformance and delivery design
After explicit M0a approval, define threat model, canonical reference domain, fixtures, test matrix, runtime launchers, benchmark workload, CI, DX tasks, governance, license proposal, contributor SDK design, certification policy, AGENTS.md and AI context contract. Include upload/GC, dirty draft reconciliation, display-formatting golden fixtures and fault injection cases. Gate: executable fixture/schema validation, reviewed abuse cases and test mapping, measurable benchmark/DX criteria, no placeholder deliverables or unresolved mandatory decisions. Specification tooling allowed; production feature implementation prohibited until approval.

## M1 — Minimal protocol and real vertical slice
Implement version negotiation, bootstrap, typed intent, state revisions, validation, effects, error taxonomy, stable keys, HTTP and basic authorization. Build Laravel/PHP core, Eloquent adapter, React native/shadcn adapter, one real resource (customer + orders) with CRUD and dependent field. Golden fixtures and mock only as auxiliary tests. Gate: real DB/browser, stale request, duplicate mutation, cross-tenant denial, malformed payload and reconnect/resync tests. Do not freeze entire protocol before this slice.

Runtime/DX gate: run same Laravel vertical slice on PHP-FPM and Octane/OpenSwoole with real concurrent requests. Test sequential reuse and interleaved coroutine requests with distinct users/tenants/locales; verify no context or connection leakage after exceptions and cancellation. Include native install and scaffold command from day one.

## M2 — HTML and mixed-library compilation
Add native HTML template renderer, prebuilt enhancement runtime, no-bundler example, mixed React shadcn/MUI/custom adapters, CSS/portal/focus coordination, manifest and Vite static/lazy imports, build compatibility checks. Gate: same scenario in HTML and React, including canonical display formatting and localized input round-trips; accessible keyboard flows; dynamic component allowlist; missing adapter build failure; bundle analysis; no consumer bundler for HTML.

Runtime/DX gate: HTML clean install without consumer bundler, mixed-library example and third-party component template; verify reverse proxy/subpath assets and CSP.

## M3 — Core parity and lifecycle
Implement features in vertical batches: panels/auth/tenancy/navigation; schemas and validation; resource relationships and tables; actions and modal stack; widgets/search/notifications; import/export/jobs; extension hooks. For each batch update registry, protocol and real UI tests together. Implement WS authenticated dispatcher/push, distributed state and outbox. Gate: all applicable reference parity IDs pass; lifecycle golden traces, concurrent editors, multi-replica failover, tenant isolation, job authorization and performance baseline.

Runtime/DX gate: distributed state and durable mutation recovery; kill worker after DB commit before response/state projection, retry same intent, verify one domain mutation and recoverable projection. Test Redis outage, failover, DB timeout, stale lock fencing, concurrent bulk actions, rolling deployment and graceful drain.

## M4 — Independent backend proof
Implement TypeScript core + Fastify + Prisma reference, Python core + Django ORM reference. Run shared fixtures and differential traces against PHP. Include native callbacks and transaction boundaries, not just protocol mocks. Gate: no unexplained normalized differences; HTML and React work with each; native package installation. Drizzle as second Node persistence adapter after Prisma gate.

Runtime/DX gate: execute same TypeScript fixtures on Node.js and Bun, including real Fastify integration or separately approved Bun adapter; run Deno portability spike and publish actual gaps. Python Django reference tests sync/async boundaries. No runtime support claim from transpilation alone.

## M5 — Remaining framework adapters
Symfony/Doctrine, Slim/PDO with explicit query capability contract, WordPress/WP_Query and wpdb, Flask/SQLAlchemy. Use separate lifecycle/auth/CSRF adapters, native templates and framework-specific WS integration where supported. Gate: per-adapter parity and security suite, WordPress multisite and long-lived worker isolation, native install and upgrade. Core changes permitted via ADR and full regression.

Runtime/DX gate: test remaining framework adapters with applicable runtime combinations; RoadRunner, FrankenPHP, Swoole, WSGI/ASGI certification tracks may run independently but must publish evidence and limitations. WordPress multisite and plugin conflicts mandatory.

## M6 — Vue, Svelte, Angular
Implement host-specific renderers, native component packs, typed registries and at least two compatible library packs per host where feasible; Angular native builder integration. Gate: all applicable feature IDs, mixed-library example, SSR/progressive enhancement where advertised, accessibility and bundle budgets. Run 35 backend/host common workflow combinations (7 x 5); certify supported feature/driver pairs separately.

Runtime/DX gate: all 35 base backend/UI pairs plus certified runtime variants; risk-based expanded matrix does not replace mandatory runtime isolation tests. Test SSR/hydration and mixed libraries.

## M7 — Developer ecosystem
Finish scaffolding, plugin SDK, version negotiation, docs, examples, AI context generator and CI stale-context check. Validate clean consumer apps for all stacks, extension compatibility, dynamic schema manifests, package upgrades and migration guides. Gate: agent-generated sample app builds using only selected APIs and libraries; invalid library mapping fails; plugin fixture passes.

Runtime/DX gate: public SDK templates, external plugin fixture installed from built package, docs-as-tests, independent developer onboarding exercises, clean upgrade and uninstall, governance files and contribution workflow. DX is incremental from M0, not deferred.

## M8 — Release candidate and GA
Independent security review, dependency/license/SBOM audit, fuzzing, performance/load, accessibility manual audit, multi-worker/replica tests, fault injection, backup/restore, rollback and compatibility tests. Publish signed/provenanced packages where supported, compatibility matrix, known limitations, operational guides. Gate: all mandatory registry IDs conformant, no skipped required tests or unresolved release-blocking findings, reproducible evidence and explicit release approval.

Runtime/DX gate: certify PHP-FPM, OpenSwoole, Node.js and Bun GA gates, multi-worker/replica soak and failure injection, independent security review and release evidence. Proposed soak: 24h representative load, bounded memory after warm-up, no cross-context leaks, no connection exhaustion; ratify workload and thresholds at M0b. Additional runtimes certified only on passing their own gates.

## Canonical conformance application
`protocol/conformance/reference-domain.md` and versioned fixtures are mandatory M0b outputs. All adapters implement the same domain, route IDs, policies, callback semantics, seed IDs and normalized outcomes; no independently invented demo domains. Define portable logical SQL schema and dialect-specific migrations with equivalent constraints; fixed seed, clock, timezone, locale, deterministic ID generator and actor/tenant fixtures. Reference domain: tenants, users, memberships, customers, orders, order_items, variants, products, tags, product_tags, attachments, notifications, idempotency and outbox. Include two tenants, overlapping names, restricted roles, nulls, decimal values and deterministic relationships. Define 15 scenario entry points: customer list/create/edit; order list/create/edit/view; nested item/variant repeater; product list/filter; tag attach/detach; bulk order action; dashboard widget; global search; upload/rich text; tenant switch. Each specifies initial state, intent trace, callback order, authorized projection, errors, durable DB outcome and effects. Normalize only declared nondeterministic metadata, never authorization or business differences. Reset database per scenario; run HTTP and WS where applicable, real browser for draft/focus tests, real runtime for isolation. Capability-limited adapters report unsupported scenarios explicitly, never count skips as passes. M1 implements the first subset; M3 completes PHP reference; M4 compares independent engines; M5/M6 extend matrix. M0b must produce actual fixtures, not merely this outline.

## Required scenario matrix (minimum)
Three-level repeater callback rebinding and structural mutation; dirty/focused input and IME during delayed patch; server mutation conflict and permission revocation; multipart upload retry, quarantine, finalize crash and GC race; rich text attachment authorization; persistence capability boot rejection; CRUD with policy/field scope; nested relationship edits; dependent select debounce and out-of-order responses; repeater stable IDs; nested modal cancel/confirm; validation and callback order; bulk action partial failure semantics; search/count tenant isolation; upload and download authorization; export job permission revocation; reconnect and stale revision; duplicate idempotency key with changed payload; cross-tab editing; session expiry; malicious patch/prototype keys; CSP/XSS; WS origin and tenant subscription; missing UI adapter; stale asset manifest; database/state-store outage; plugin version mismatch; keyboard/RTL/mobile; clean install and rollback.

## Evidence and change control
Each milestone report: commit SHA, dependency versions, feature IDs, changed files, ADRs, commands/exit codes, pass/fail/skip counts, artifact paths, benchmark environment, security findings, limitations and next proposed scope. Never fabricate results. Stop on failing mandatory gates; fix or request explicit scope change. No destructive migrations or external publishing without approval. Maintain backward compatibility within supported protocol major; additive changes negotiate capabilities; breaking changes require new major and migration plan.

## Runtime test harness and evidence
Run common scenario IDs through real runtime launchers, not mocked runtime flags. Each result records runtime/framework/OS versions, process/worker topology, DB/state adapter, commit, seed, concurrency, test outcome and logs. Test fresh process, reused worker, concurrent tasks, cancellation, timeout, graceful shutdown, crash/restart, connection reuse, tenant switching, session revocation, duplicate requests, out-of-order responses and job context. CI fast checks on PRs; full certified matrix and soak on scheduled/release pipelines; mandatory failures block release. Use fault injection at transaction and outbox boundaries. Publish machine-readable compatibility report; unsupported combinations produce actionable startup errors or documented capability restrictions.

## Contributor deliverables
Add runtime adapter templates and example packages, native package install smoke tests, architecture lint, public API snapshot checks, docs examples and contributor bootstrap commands. Provide `panel-suite doctor` with runtime/extension/peer dependency/state topology checks, redacted diagnostics and suggested remediation. Require no paid service to run baseline tests. Separate package publishing from development; no publishing without explicit approval. Track onboarding completion time and friction in release evidence.
