# Package Upgrade, Migration & Clean Uninstall Guide

## 1. SemVer & Compatibility Policy
- Protocol wire format `1.0.0` maintains backward compatibility across minor/patch releases; breaking changes increment major protocol versions and ship an ADR + migration guide.
- Every plugin and adapter declares `panel_suite_range` and `protocol_range` in `plugin.manifest.json`. `PluginManager` / `ExtensionHookRegistry` rejects incompatible ranges at boot before handling traffic.

## 2. Safe Upgrade Workflow
1. Update packages using your native package manager (`composer update`, `pnpm update`, or `uv lock --upgrade`).
2. Run upgrade & manifest reconciliation:
   ```bash panel-suite:doc-bash
   node packages/cli/dist/bin.js upgrade . --dry-run
   node packages/cli/dist/bin.js upgrade .
   node packages/cli/dist/bin.js manifest:check .
   node packages/cli/dist/bin.js ai:check .
   ```
3. Run your test suite and `panel-suite doctor`. Modified user files (resources, pages, custom adapters) are never overwritten without displaying a unified diff and receiving `--force`.

## 3. Clean Uninstall & Reversible Plugin Migrations
To cleanly uninstall a third-party plugin or Panel Suite itself without leaving orphaned host files:
1. Invoke plugin `teardown()` / run reversible migration down steps (declared via `migrations[].reversible: true` in `plugin.manifest.json`).
2. Remove the plugin package (`pnpm remove @panel-suite/plugin-rbac-ui`, `composer remove ...`) and run `panel-suite manifest:sync && panel-suite ai:context --force && panel-suite ai:check`.
3. Remove `config/panel-suite.json`, `config/panel-suite.manifest.json`, `.panel-suite-ai-context.json`, and `app/PanelSuite/` only if completely removing Panel Suite from the host app.
