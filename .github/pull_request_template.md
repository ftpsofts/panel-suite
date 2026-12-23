## Pull Request Checklist
- [ ] Preserves architecture boundaries (`backend-*-core` zero framework/ORM/HTML imports; `ADR-0001`–`0004`)
- [ ] Preserves `MIT` core and `GPL-2.0-or-later` WordPress adapter licensing (`Fintech Point Software Solutions` ownership)
- [ ] Updated `AGENTS.md` / `.panel-suite-ai-context.json` (`panel-suite ai:check` green)
- [ ] Verified locally (`tooling/validate_m0b.py`, PHPUnit, PHPStan Level 6, `pnpm -r test`, `pytest`)
- [ ] No secrets, `.reference/` files, or unverified compatibility claims committed
