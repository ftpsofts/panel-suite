# Contributing to Panel Suite

Thank you for contributing to Panel Suite (`https://github.com/ftpsofts/panel-suite`)!

## 1. Developer Certificate of Origin (DCO)
All commits MUST include a `Signed-off-by:` trailer (`git commit -s`) certifying that you have the right to submit the contribution under the applicable package license (`MIT` for core/non-WordPress packages, `GPL-2.0-or-later` for `packages/adapter-wordpress`).

## 2. Architectural & Quality Rules
1. **No Vendored Upstream Code:** Never commit `.reference/` or copy upstream Filament source/templates/verbatim fixtures into this repository.
2. **Protocol & ADR First:** Changes to wire format, runtime context, transactions, or persistence capability contracts require an ADR in [docs/adr/](file:///home/zisun/projects/packages/frameworks/web-admin/docs/adr) and schema updates in [protocol/](file:///home/zisun/projects/packages/frameworks/web-admin/protocol).
3. **Traceable Parity:** Update [protocol/features/registry.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/features/registry.json) alongside new features and tests. Never claim parity without executing real-DB/real-runtime tests.
4. **Fork-Safe CI:** PR workflows run with read-only permissions and zero repository secrets.

## 3. Pull Request Checklist
- [ ] DCO `Signed-off-by` present on all commits
- [ ] `uv run --no-project --with jsonschema --with openapi-spec-validator python3 tooling/validate_m0b.py` passes
- [ ] Applicable unit, integration, conformance, and security tests added and passing
- [ ] Documentation and `ai:context` updated if public APIs or capabilities changed
