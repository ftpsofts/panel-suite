# Security Policy

## 1. Reporting a Vulnerability
**Please do NOT open public GitHub issues for security vulnerabilities.**

Report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/ftpsofts/panel-suite/security/advisories/new) or `security@panel-suite.dev` with:
- Affected package(s), runtime/framework/adapter versions, and protocol version
- Reproduction steps or proof-of-concept
- Potential impact (tenant escape, IDOR, XSS, CSRF, upload bypass, etc.)

## 2. Response Targets
- **Initial Acknowledgment:** Within 48 hours
- **Triage & Severity Classification:** Within 5 business days
- **Remediation & Coordinated Disclosure:** Critical/High issues block releases (`docs/threat-model/README.md`) and receive prioritized patch advisories.

## 3. Supported Versions
During pre-GA milestones (M0–M7), security fixes target the active development branch. Upon `1.0.0` GA, security advisories and backports follow the published SemVer policy in [GOVERNANCE.md](file:///home/zisun/projects/packages/frameworks/web-admin/GOVERNANCE.md).
