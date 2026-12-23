# Panel Suite Public Plugin SDK & External Driver Guide

Plugins and drivers execute as trusted host code conforming to versioned public contracts (`PanelPluginContract` SDK `1.0.0`, `PluginManifest` schema `1.0.0`). Core loads any compatible third-party package without central approval or core modifications.

## 1. Plugin Manifest Contract (`plugin.manifest.json`)
Every external plugin, persistence adapter, state store, or UI pack ships a `plugin.manifest.json` validated against [plugin-manifest.schema.json](file:///home/zisun/projects/packages/frameworks/web-admin/protocol/schemas/plugin-manifest.schema.json). Core checks:
- SemVer compatibility (`panel_suite_range`, `protocol_range`, and inter-plugin `dependencies`)
- Deterministic topological dependency sorting (cycles and missing dependencies fail boot explicitly)
- Zero duplicate resource/page/widget/component ID collisions
- Explicit reverse-order `teardown()` hooks

## 2. Optional RBAC UI Showcase (`OQ-005`)
`@panel-suite/plugin-rbac-ui` demonstrates an installable external package adding a `roles` resource, `rbac-matrix` page, `rbac-audit` widget, reversible migration metadata, and `rbac:matrix` UI component override without modifying core.

```js panel-suite:doc-js
import assert from 'node:assert/strict';
import { PluginManager } from './packages/backend-node-core/dist/index.js';
import { createRbacUiPlugin } from './packages/plugin-rbac-ui/dist/index.js';

const manager = new PluginManager();
const plugin = createRbacUiPlugin();
manager.register(plugin);
const panel = manager.applyToPanel({
  id: 'admin',
  brandName: 'External Plugin Consumer',
  routePrefix: '/custom-admin',
  schemaDefinitionVersion: '1.0.0',
  resources: {},
});
assert.ok(panel.resources.roles);
assert.equal(manager.componentOverrides()['rbac:matrix'], '@panel-suite/plugin-rbac-ui/matrix');
manager.teardownAll();
```

## 3. Minimal Runnable Templates & Conformance Runner
Starter templates in [templates/](file:///home/zisun/projects/packages/frameworks/web-admin/templates/minimal-persistence-driver/package.json) run outside the monorepo:

```bash panel-suite:doc-bash
node packages/cli/dist/bin.js conformance:run --driver=templates/minimal-persistence-driver
node packages/cli/dist/bin.js conformance:run --driver=templates/minimal-ui-pack
node packages/cli/dist/bin.js conformance:run --driver=packages/plugin-rbac-ui
```
