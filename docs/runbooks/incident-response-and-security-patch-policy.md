# Incident Response, Vulnerability Reporting & Patch Policy Runbook

**Owner:** Fintech Point Software Solutions

## 1. Severity Classification & Patch SLAs

| Severity | Examples | Initial Triage | Fix / Advisory Target |
| :--- | :--- | :---: | :--- |
| **Critical** | Tenant isolation bypass, auth bypass (`AUTHORIZATION_DENIED` skip), RCE, arbitrary file read/upload | `<= 4 hours` | `<= 24 hours` (out-of-band patch release) |
| **High** | Cross-site scripting (XSS), CSRF bypass, prototype pollution, IDOR, unauthorized export download | `<= 24 hours` | `<= 7 days` |
| **Medium** | ReDoS, unbounded memory DoS without crash isolation, diagnostic secret leakage | `<= 72 hours` | Next scheduled maintenance release |
| **Low** | Defense-in-depth hardening, missing headers in dev-only examples | `<= 7 days` | Backlog / minor release |

## 2. Immediate Containment Actions
1. **Preserve Evidence Without Secret Exposure:** Collect sanitized correlation IDs, `panel-suite doctor` output, DB idempotency/outbox state counts, and container logs. Never copy PII, session tokens, or private keys into tickets.
2. **Revoke Active Compromised Sessions / WS Channels:** Rotate panel signing/CSRF keys, invalidate impacted session IDs in `ps_panel_instances`, and revoke user memberships in `memberships` (background jobs re-check authorization immediately on execution/download).
3. **Emergency Feature Disablement / Read-Only Degradation:** Drain workers cleanly (`SIGTERM`), disable offending external plugins via `PluginManager::teardownAll()`, or force maintenance mode at ingress while keeping `/health/live` distinct from `/health/ready`.

## 3. Private Vulnerability Disclosure Process
- Report privately per [SECURITY.md](file:///home/zisun/projects/packages/frameworks/web-admin/SECURITY.md); never open public GitHub issues for unpatched security bugs.
- Releases ship with signed/checksummed release manifests, CycloneDX SBOMs, and an explicit advisory mapping affected package SemVer ranges.
