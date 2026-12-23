# Panel Suite Governance, SemVer & Deprecation Policy

## 1. Ownership & Decision Process
- **Project Owner & Copyright Holder:** Fintech Point Software Solutions
- **Architecture & Normative Specs:** Governed by [agent-docs/01-PRD.md](file:///home/zisun/projects/packages/frameworks/web-admin/agent-docs/01-PRD.md), [agent-docs/02-Implementation-Plan.md](file:///home/zisun/projects/packages/frameworks/web-admin/agent-docs/02-Implementation-Plan.md), and reviewed ADRs in [docs/adr/](file:///home/zisun/projects/packages/frameworks/web-admin/docs/adr).
- **Milestone Gates:** No milestone advances without passing its defined gate criteria, updating [protocol/features/registry.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/features/registry.json), and receiving explicit maintainer approval.
- **Releases:** Require protected branches, peer review, signed provenance/SBOM where supported by the registry, and zero unresolved Critical/High security findings.

## 2. Semantic Versioning & Backward Compatibility
- All published packages (`panel-suite/*`, `@ftpsofts/panel-suite-*`, `panel-suite-*`) and the wire protocol follow **SemVer 2.0.0**.
- **Protocol Major Compatibility:** Additive protocol capabilities negotiate via `required_capabilities` / `optional_capabilities` without breaking a major protocol version. Breaking wire changes require a new major `protocol_version` and documented migration path.
- **Public vs. Internal APIs:** Only documented symbols/interfaces exported in package root entry points and recorded in the AI context contract are public API; internal classes/modules are explicitly marked `@internal` and may change in minor releases.
- **Deprecation Policy:** Public API deprecations MUST be announced in `CHANGELOG.md` and emit deprecation warnings for at least one minor release cycle before removal in the next major release, accompanied by an automated migration guide (`panel-suite upgrade`).
