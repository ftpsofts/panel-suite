# Package Upgrade, Migration & Clean Uninstall Guide

## 1. SemVer & Compatibility Policy
- Protocol wire format `1.0.0` maintains backward compatibility across minor/patch releases; breaking changes increment major protocol versions and ship an ADR + migration guide.
- Every plugin and adapter declares `panel_suite_range` and `protocol_range` in `plugin.manifest.json`. `PluginManager` / `ExtensionHookRegistry` rejects incompatible ranges at boot before handling traffic.

## 2. Updating the CLI vs. Upgrading a Project
- **`psuite update`** (or `panel-suite update`) updates the global `@ftpsofts/panel-suite-cli` binary via `npm`, `pnpm`, `yarn`, or `bun` (`--check`, `--dry-run`, `--version <semver>`). Local workspace checkouts skip global overwrites automatically and instruct you to run `git pull && pnpm -r build`.
- **`psuite upgrade`** (or `panel-suite upgrade`) reconciles your consumer project's `config/panel-suite.json`, `config/panel-suite.manifest.json`, and AI context (`AGENTS.md` / `.panel-suite-ai-context.json`).

### Updating the CLI Binary
```bash
psuite update --check
psuite update --dry-run
psuite update                 # updates via detected npm / pnpm / yarn / bun
psuite update --version 0.2.0
```

Manual global update equivalents:
```bash
npm install -g @ftpsofts/panel-suite-cli@latest
pnpm add -g @ftpsofts/panel-suite-cli@latest
bun add -g @ftpsofts/panel-suite-cli@latest
yarn global add @ftpsofts/panel-suite-cli@latest
```

### Safe Project Upgrade Workflow
1. Update project packages using your native package manager:
   - **PHP (Packagist):** `composer update ftpsofts/panel-suite-*` (RC constraint: `^0.1.0-rc.1`; stable: `^0.1`).
   - **Python (PyPI):** `pip install --upgrade --pre ftpsofts-panel-suite-django==0.1.0rc1` or `uv lock --upgrade` (stable: `>=0.1,<0.2`).
   - **JS/TS (npm):** `pnpm up "@ftpsofts/panel-suite-*@rc"` (stable: `pnpm up "@ftpsofts/panel-suite-*"`).
2. Run project upgrade & manifest reconciliation (`psuite` and `panel-suite` work identically):
   ```bash panel-suite:doc-bash
   psuite upgrade . --dry-run
   psuite upgrade .
   psuite manifest:check .
   psuite ai:check .
   ```
3. Run your test suite and `psuite doctor` (or `panel-suite doctor`). Modified user files (resources, pages, custom adapters) are never overwritten without displaying a unified diff and receiving `--force`.

## 3. Clean Uninstall & Reversible Plugin Migrations
To cleanly uninstall a third-party plugin or Panel Suite itself without leaving orphaned host files:
1. Invoke plugin `teardown()` / run reversible migration down steps (declared via `migrations[].reversible: true` in `plugin.manifest.json`).
2. Remove the plugin package (`pnpm remove @ftpsofts/panel-suite-plugin-rbac-ui`, `composer remove ...`) and run `psuite manifest:sync && psuite ai:context --force && psuite ai:check`.
3. Remove `config/panel-suite.json`, `config/panel-suite.manifest.json`, `.panel-suite-ai-context.json`, and `app/PanelSuite/` only if completely removing Panel Suite from the host app.
