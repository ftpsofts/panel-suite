# Support Policy

## 1. Support Tiers
- **Certified GA Combinations:** Tracked in [docs/compatibility-matrix.md](file:///home/zisun/projects/packages/frameworks/web-admin/docs/compatibility-matrix.md) and certified under [docs/delivery/contributor-sdk-and-certification.md](file:///home/zisun/projects/packages/frameworks/web-admin/docs/delivery/contributor-sdk-and-certification.md).
- **Experimental / Planned Combinations:** Community best-effort only; known limitations are published alongside conformance evidence.
- **Current Milestone Status (M0b):** Pre-implementation specification phase; no runtime packages are published yet.

## 2. Diagnostics & Issue Filing
When filing a bug report (see [GitHub Issues](https://github.com/ftpsofts/panel-suite/issues)), include redacted output from `psuite doctor` / `panel-suite doctor` (runtime, PHP/Node/Python versions, active persistence tier, state store topology, and capability manifest) plus exact reproduction steps. Never attach credentials, session cookies, or private tenant data.
