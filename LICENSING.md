# Panel Suite Licensing Policy (`OQ-002`)

**Project Owner & Copyright Holder:** Fintech Point Software Solutions

## 1. Default Repository & Core License (MIT)
Unless explicitly noted in a package's own `LICENSE` file, all specifications (`protocol/`), documentation (`docs/`), CLI/build tooling, frontend host renderers, persistence adapters, and backend cores (`packages/backend-php-core`, `packages/backend-python-core`, `packages/backend-node-core`) are copyright **Fintech Point Software Solutions** and licensed under the **MIT License** ([LICENSE](file:///home/zisun/projects/packages/frameworks/web-admin/LICENSE)).

## 2. WordPress Adapter Boundary (`GPL-2.0-or-later`)
Per `OQ-002`, `packages/adapter-wordpress` (and WordPress-coupled integration code calling WordPress PHP GPL APIs) is licensed under **`GPL-2.0-or-later`** to preserve full WordPress ecosystem compatibility.
- Core packages (`backend-php-core`, `protocol/`, UI renderers, and non-WordPress adapters) MUST NEVER import or depend on `packages/adapter-wordpress`.
- Dependency direction flows strictly from `packages/adapter-wordpress` -> `packages/backend-php-core` -> `protocol/`, keeping the MIT core boundary clean.

## 3. Third-Party & Upstream Containment
- Upstream Filament (`v5.12.7`, MIT) is inspected strictly in gitignored `.reference/` and is never vendored or committed.
- UI adapter packs and optional plugins MUST declare their SPDX license in their manifest ([plugin-manifest.schema.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/schemas/plugin-manifest.schema.json)). Default examples use free/open-source dependencies only.
- Every release generates a verified SBOM and dependency license audit before GA.
