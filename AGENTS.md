# AGENTS.md — Panel Suite Engineering & AI Context Rules

## 1. Authoritative Specifications
- **Product Baseline:** [agent-docs/01-PRD.md](file:///home/zisun/projects/packages/frameworks/web-admin/agent-docs/01-PRD.md)
- **Milestones & Gates:** [agent-docs/02-Implementation-Plan.md](file:///home/zisun/projects/packages/frameworks/web-admin/agent-docs/02-Implementation-Plan.md)
- **Execution Discipline:** [agent-docs/03-AGY-Master-Prompt.md](file:///home/zisun/projects/packages/frameworks/web-admin/agent-docs/03-AGY-Master-Prompt.md)
- **Foundational ADRs:** [docs/adr/](file:///home/zisun/projects/packages/frameworks/web-admin/docs/adr)

## 2. Non-Negotiable Engineering Rules
1. **Upstream Containment:** Never vendor, copy, or commit files from `.reference/` into git-tracked paths. Never add cross-reference IDs to upstream's `conformance/` directory (`OQ-003`).
2. **Milestone Discipline:** Never start future milestones or claim parity without executed, non-mocked evidence and explicit human approval.
3. **Architecture Boundaries:**
   - `backend-*-core` MUST NEVER import web frameworks, ORMs, Redis clients, UI libraries, or generate HTML strings.
   - Zero mutable process globals for request, tenant, principal, or locale (`ADR-0002`).
   - Zero client `eval()` / `new Function()` (`ADR-0001`).
   - Zero silent filter omission or unbounded in-memory table scans (`ADR-0004`).
   - `packages/adapter-wordpress` uses `GPL-2.0-or-later`; all core and other packages remain `MIT` (`OQ-002`).
4. **AI Context & Hallucination Guard:**
   - AI assistants MUST consume only verified APIs, component mappings, and package versions conforming to [protocol/schemas/ai-context.schema.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/schemas/ai-context.schema.json).
   - Never invent unsupported SDK APIs, silently install unapproved third-party libraries, or include secrets/credentials/production records in generated context files.
5. **Validation Command (M0b+):**
   ```bash
   uv run --no-project --with jsonschema --with openapi-spec-validator python3 tooling/validate_m0b.py
   ```
