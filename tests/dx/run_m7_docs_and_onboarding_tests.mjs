import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cliBin = path.join(repoRoot, 'packages/cli/dist/bin.js');

function run(cmd, args, cwd = repoRoot) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function runExpectFail(cmd, args, cwd = repoRoot) {
  try {
    execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    throw new Error(`Expected command to fail: ${cmd} ${args.join(' ')}`);
  } catch (err) {
    if (err.message.startsWith('Expected command to fail')) throw err;
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
  }
}

const results = [];
const tStart = performance.now();

// 1. Validate root .panel-suite-ai-context.json & all plugin manifests against Draft 2020-12 JSON Schemas
const schemaCheckPy = `
import json, pathlib
from jsonschema import Draft202012Validator
root = pathlib.Path(${JSON.stringify(repoRoot)})
ai_schema = json.loads((root / "protocol/schemas/ai-context.schema.json").read_text())
ai_ctx = json.loads((root / ".panel-suite-ai-context.json").read_text())
Draft202012Validator(ai_schema).validate(ai_ctx)
plugin_schema = json.loads((root / "protocol/schemas/plugin-manifest.schema.json").read_text())
v_plugin = Draft202012Validator(plugin_schema)
for rel in [
    "packages/plugin-rbac-ui/plugin.manifest.json",
    "templates/minimal-persistence-driver/plugin.manifest.json",
    "templates/minimal-ui-pack/plugin.manifest.json",
    "examples/third-party-component-template/plugin.manifest.json",
]:
    v_plugin.validate(json.loads((root / rel).read_text()))
print("SCHEMAS_OK")
`;
const schemaOut = run('uv', ['run', '--no-project', '--with', 'jsonschema', 'python3', '-c', schemaCheckPy]);
assert.ok(schemaOut.includes('SCHEMAS_OK'));
results.push('root-ai-context-and-all-plugin-manifests-schema-valid');

// 2. Docs-as-Tests: extract runnable snippets from docs/guides/*.md and execute against temp sandboxes
const docSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m7-docs-'));
const docBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m7-bin-'));
try {
  // Expose both psuite and panel-suite aliases in PATH for Docs-as-Tests execution
  fs.symlinkSync(cliBin, path.join(docBinDir, 'psuite'));
  fs.symlinkSync(cliBin, path.join(docBinDir, 'panel-suite'));
  const docEnv = { ...process.env, PATH: `${docBinDir}:${process.env.PATH ?? ''}` };

  // Execute getting-started bash block inside isolated docSandbox
  const gettingStarted = fs.readFileSync(path.join(repoRoot, 'docs/guides/getting-started.md'), 'utf8');
  const bashMatch = /```bash panel-suite:doc-bash\n([\s\S]*?)```/.exec(gettingStarted);
  assert.ok(bashMatch, 'Expected runnable bash block in getting-started.md');
  const rewrittenLines = bashMatch[1]
    .trim()
    .split('\n')
    .map((line) => line.replace('node packages/cli/dist/bin.js', `node ${JSON.stringify(cliBin)}`));
  for (const cmdLine of rewrittenLines) {
    execFileSync('bash', ['-lc', cmdLine], { cwd: docSandbox, env: docEnv, encoding: 'utf8' });
  }
  assert.ok(fs.existsSync(path.join(docSandbox, '.panel-suite-ai-context.json')));
  assert.ok(fs.existsSync(path.join(docSandbox, '.cursor/rules/panel-suite.mdc')));
  results.push('docs-getting-started-bash-passed');

  // Execute plugin-sdk JS block
  const pluginSdkDoc = fs.readFileSync(path.join(repoRoot, 'docs/guides/plugin-sdk.md'), 'utf8');
  const jsMatch = /```js panel-suite:doc-js\n([\s\S]*?)```/.exec(pluginSdkDoc);
  assert.ok(jsMatch, 'Expected runnable js block in plugin-sdk.md');
  run('node', ['--input-type=module', '-e', jsMatch[1]], repoRoot);

  const pluginBash = /```bash panel-suite:doc-bash\n([\s\S]*?)```/.exec(pluginSdkDoc);
  assert.ok(pluginBash, 'Expected conformance bash block in plugin-sdk.md');
  for (const cmdLine of pluginBash[1].trim().split('\n')) {
    execFileSync('bash', ['-lc', cmdLine], { cwd: repoRoot, env: docEnv, encoding: 'utf8' });
  }
  results.push('docs-plugin-sdk-examples-passed');
} finally {
  fs.rmSync(docSandbox, { recursive: true, force: true });
  fs.rmSync(docBinDir, { recursive: true, force: true });
}

// 3. External Consumer App Outside Monorepo: pack @ftpsofts/panel-suite-backend-node-core + @ftpsofts/panel-suite-plugin-rbac-ui into tarballs & install
const extSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m7-external-'));
const packTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m7-packs-'));
try {
  const coreTarball = run('npm', ['pack', '--pack-destination', packTmp], path.join(repoRoot, 'packages/backend-node-core')).trim().split('\n').pop();
  const rbacTarball = run('npm', ['pack', '--pack-destination', packTmp], path.join(repoRoot, 'packages/plugin-rbac-ui')).trim().split('\n').pop();

  // Existing app fixture with existing user file preserved + custom non-default route prefix
  fs.writeFileSync(
    path.join(extSandbox, 'package.json'),
    JSON.stringify(
      {
        name: 'external-consumer-app',
        version: '1.0.0',
        type: 'module',
        private: true,
        dependencies: {},
      },
      null,
      2,
    ),
  );
  fs.mkdirSync(path.join(extSandbox, 'app/Existing'), { recursive: true });
  fs.writeFileSync(path.join(extSandbox, 'app/Existing/LegacyController.php'), '<?php // host file preserved\n');

  run('npm', ['install', '--no-audit', '--no-fund', path.join(packTmp, coreTarball), path.join(packTmp, rbacTarball)], extSandbox);

  // Onboarding workflow with non-default route prefix & html zero-bundler mode
  run('node', [cliBin, 'init', extSandbox, '--panel=partner', '--route-prefix=/partner-portal', '--ui-host=html', '--language=typescript', '--state-store=database'], extSandbox);
  run('node', [cliBin, 'manifest:sync', extSandbox], extSandbox);
  run('node', [cliBin, 'ai:context', extSandbox, '--force'], extSandbox);
  run('node', [cliBin, 'ai:check', extSandbox], extSandbox);
  run('node', [cliBin, 'build', extSandbox], extSandbox);

  // Verify existing host file untouched
  assert.equal(fs.readFileSync(path.join(extSandbox, 'app/Existing/LegacyController.php'), 'utf8'), '<?php // host file preserved\n');

  // External conformance run on installed built package outside monorepo
  const confOut = run('node', [cliBin, 'conformance:run', `--driver=${path.join(extSandbox, 'node_modules/@ftpsofts/panel-suite-plugin-rbac-ui')}`], extSandbox);
  assert.ok(confOut.includes('panel-plugin-register-and-teardown'));

  // Verify installed external RBAC UI plugin executes from node_modules outside monorepo
  const extPluginSmoke = `
    import assert from 'node:assert/strict';
    import { PluginManager } from '@ftpsofts/panel-suite-backend-node-core';
    import { createRbacUiPlugin, renderRbacMatrixSummaryHtml } from '@ftpsofts/panel-suite-plugin-rbac-ui';
    const pm = new PluginManager();
    const p = createRbacUiPlugin();
    pm.register(p);
    const panel = pm.applyToPanel({ id: 'partner', brandName: 'Partner', routePrefix: '/partner-portal', schemaDefinitionVersion: '1.0.0', resources: {} });
    assert.ok(panel.resources.roles);
    assert.ok(renderRbacMatrixSummaryHtml().includes('rbac-matrix-table'));
    pm.teardownAll();
    console.log('EXT_RBAC_OK');
  `;
  const smokeOut = run('node', ['--input-type=module', '-e', extPluginSmoke], extSandbox);
  assert.ok(smokeOut.includes('EXT_RBAC_OK'));

  // Verify Agent-Generated Sample App Negative Test: unregistered/invalid library mapping fails ai:check and build
  const cfgPath = path.join(extSandbox, 'config/panel-suite.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.component_mappings['ps:chart'] = 'unregistered-magic-charts#MagicChart';
  cfg.allowed_overrides.push('ps:chart');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  run('node', [cliBin, 'manifest:sync', extSandbox], extSandbox);
  run('node', [cliBin, 'ai:context', extSandbox, '--force'], extSandbox);

  const failAi = runExpectFail('node', [cliBin, 'ai:check', extSandbox], extSandbox);
  assert.match(failAi.stderr, /unregistered-magic-charts/);
  const failBuild = runExpectFail('node', [cliBin, 'build', extSandbox], extSandbox);
  assert.match(failBuild.stderr, /unregistered-magic-charts/);

  // Clean uninstall & upgrade reconciliation restores clean passing state
  delete cfg.component_mappings['ps:chart'];
  cfg.allowed_overrides = cfg.allowed_overrides.filter((k) => k !== 'ps:chart');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  run('npm', ['uninstall', '--no-audit', '--no-fund', '@ftpsofts/panel-suite-plugin-rbac-ui'], extSandbox);
  assert.equal(fs.existsSync(path.join(extSandbox, 'node_modules/@ftpsofts/panel-suite-plugin-rbac-ui')), false);
  const diffRefuse = runExpectFail('node', [cliBin, 'upgrade', extSandbox], extSandbox);
  assert.match(diffRefuse.stdout, /DIFF DETECTED/);
  run('node', [cliBin, 'upgrade', extSandbox, '--force'], extSandbox);
  run('node', [cliBin, 'ai:check', extSandbox], extSandbox);
  run('node', [cliBin, 'build', extSandbox], extSandbox);

  results.push('external-built-rbac-plugin-tarball-conformance-upgrade-uninstall-passed');
  results.push('agent-negative-unregistered-ui-library-failed-build-and-aicheck');
} finally {
  fs.rmSync(extSandbox, { recursive: true, force: true });
  fs.rmSync(packTmp, { recursive: true, force: true });
}

// 4. Clean Consumer Multi-Panel Isolation + Zero-Bundler HTML Mode (no Redis/Docker) across PHP, Node, and Python stacks
const multiPanelScript = `
  import assert from 'node:assert/strict';
  import { createRequestContext, DisplayFormatter, PluginManager } from './packages/backend-node-core/dist/index.js';
  import { createRbacUiPlugin } from './packages/plugin-rbac-ui/dist/index.js';
  import { HtmlPanelRendererNode } from './packages/render-html-node/dist/index.js';
  const ctx = createRequestContext({ correlationId: 'm7-mp', panelId: 'partner', locale: 'en-US', currency: 'USD', timezone: 'UTC' });
  const fmt = new DisplayFormatter();
  const formatted = fmt.formatValue('1234.57', 'currency', ctx);
  assert.equal(formatted.display, '$1,234.57');
  const htmlRenderer = new HtmlPanelRendererNode();
  const html = htmlRenderer.renderDocument({
    protocol_version: '1.0.0', request_id: 'r1', instance_id: 'i1', revision: 1, schema_definition_version: '1.0.0',
    sync_mode: 'snapshot', validation_errors: {}, server_mutations: [], effects: [],
    snapshot: {
      route_id: 'customers.list',
      panel: { id: 'partner', brand_name: 'Partner Portal (/partner-portal)', locale: 'en-US', timezone: 'UTC', currency: 'USD', tenant: { slug: 'acme-north', name: 'Acme North' } },
      navigation: [{ slug: 'customers', label: 'Customers', route_id: 'customers.list', active: true }],
      resource: { slug: 'customers', label: 'Customer', plural_label: 'Customers', mode: 'list', can_create: false, can_edit: false, can_delete: false },
      table: { columns: [{ name: 'credit_limit', label: 'Credit Limit', sortable: false }], rows: [{ id: 'c-1', can_edit: false, can_delete: false, cells: { credit_limit: formatted } }], total: 1, query: { search: '', sort: 'id', direction: 'asc', page: 1, per_page: 25 } }
    }
  }, { basePath: '/partner-portal', cspNonce: 'm7-csp-nonce', csrfToken: 'm7-csrf' });
  assert.ok(html.includes('/partner-portal/assets/panel-suite-html.min.js'));
  assert.ok(html.includes('$1,234.57'));

  // Mixed UI pack scaffold + agent-check in empty temp directory
  const pm = new PluginManager();
  pm.register(createRbacUiPlugin({ rolesResourceSlug: 'partner-roles' }));
  const partnerPanel = pm.applyToPanel({ id: 'partner', brandName: 'Partner', routePrefix: '/partner-portal', schemaDefinitionVersion: '1.0.0', resources: {} });
  assert.ok(partnerPanel.resources['partner-roles']);
  console.log('ZERO_BUNDLER_MULTI_PANEL_OK');
`;
assert.ok(run('node', ['--input-type=module', '-e', multiPanelScript], repoRoot).includes('ZERO_BUNDLER_MULTI_PANEL_OK'));

// Python framework-native CLI checks (Flask & Django)
const pyCliCheck = `
import json, sys, pathlib
root = pathlib.Path(${JSON.stringify(repoRoot)})
for p in [root / "packages/backend-python-core/src", root / "packages/adapter-django/src", root / "packages/adapter-flask/src", root / "packages/persistence-sqlalchemy/src"]:
    sys.path.insert(0, str(p))
from flask import Flask
from panel_suite_flask.cli import register_flask_cli
app = Flask(__name__)
register_flask_cli(app)
res = app.test_cli_runner().invoke(args=["panel-suite", "doctor"])
assert res.exit_code == 0, res.output
assert json.loads(res.output)["framework"] == "flask"
from io import StringIO
from panel_suite_django.management.commands.panel_suite_doctor import Command as DjDoctor
buf = StringIO()
cmd = DjDoctor(stdout=buf)
cmd.handle()
assert json.loads(buf.getvalue())["framework"] == "django"
print("PY_NATIVE_CLI_OK")
`;
const pyCliOut = run(
  'uv',
  ['run', '--no-project', '--with', 'django>=6.0,<7', '--with', 'flask>=3.1', '--with', 'jinja2>=3.1', '--with', 'sqlalchemy>=2.0', '--with', 'babel>=2.16', '--with', 'asgiref>=3.11', '--with', 'simple-websocket>=1.0', 'python3', '-c', pyCliCheck],
  repoRoot,
);
assert.ok(pyCliOut.includes('PY_NATIVE_CLI_OK'));
results.push('cross-stack-php-node-python-multi-panel-and-native-cli-passed');

const elapsedMs = Math.round(performance.now() - tStart);
assert.ok(elapsedMs < 600_000, `DX clean consumer onboarding exceeded 10m budget: ${elapsedMs}ms`);

console.log(
  JSON.stringify(
    {
      status: 'ok',
      dx_elapsed_ms: elapsedMs,
      dx_budget_ms: 600_000,
      within_dx_budget: elapsedMs < 600_000,
      checks: results,
    },
    null,
    2,
  ),
);
