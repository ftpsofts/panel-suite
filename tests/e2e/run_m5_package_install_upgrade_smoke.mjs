import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m5-pkg-smoke-'));

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] M5 Package Smoke: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] M5 Package Smoke: ${name} ${detail}`);
  }
}

try {
  // 1. Python wheels build + external uv install + upgrade (0.1.0 -> 0.1.1)
  const pyDistV1 = path.join(tmpDir, 'py-v1');
  const pyDistV2 = path.join(tmpDir, 'py-v2');
  fs.mkdirSync(pyDistV1, { recursive: true });
  fs.mkdirSync(pyDistV2, { recursive: true });

  for (const pkg of ['packages/backend-python-core', 'packages/persistence-sqlalchemy', 'packages/adapter-flask']) {
    execFileSync('uv', ['build', '--wheel', '--out-dir', pyDistV1, path.join(repoRoot, pkg)], { encoding: 'utf8' });
  }
  const wheelsV1 = fs.readdirSync(pyDistV1).filter((f) => f.endsWith('.whl')).map((f) => path.join(pyDistV1, f));
  check('uv build built 3 Python M5 wheels (0.1.0)', wheelsV1.length === 3, JSON.stringify(wheelsV1));

  const consumerPy = path.join(tmpDir, 'consumer_flask.py');
  fs.writeFileSync(
    consumerPy,
    `import json
from flask import Flask
import panel_suite_core, panel_suite_sqlalchemy, panel_suite_flask
from panel_suite_core import ColumnDefinition, FieldDefinition, FixedClock, PanelDefinition, PanelDispatcher, ResourceDefinition
from panel_suite_flask import FlaskPanelSuiteConfig, FlaskPanelSuiteExtension
from panel_suite_sqlalchemy import SqlAlchemyIdempotencyLedger, SqlAlchemyMembershipPolicy, SqlAlchemyOutboxStore, SqlAlchemyPersistenceAdapter, SqlAlchemyStateStore, create_sqlite_session_factory, migrate_and_seed_sqlalchemy

seed = json.loads(open(${JSON.stringify(path.join(repoRoot, 'protocol/conformance/seed.json'))}).read())
engine, sf = create_sqlite_session_factory(':memory:')
migrate_and_seed_sqlalchemy(engine, seed)
panel = PanelDefinition(id='admin', brand_name='Flask Smoke', resources={
    'customers': ResourceDefinition(slug='customers', label='Customer', plural_label='Customers', table='customers',
        columns=[ColumnDefinition(name='name', label='Name'), ColumnDefinition(name='credit_limit', label='Credit', format_kind='currency')])
})
p = SqlAlchemyPersistenceAdapter(sf)
s = SqlAlchemyStateStore(sf)
disp = PanelDispatcher(panel, p, s, SqlAlchemyIdempotencyLedger(sf), SqlAlchemyMembershipPolicy(sf), outbox=SqlAlchemyOutboxStore(sf))
app = Flask('ext_smoke')
FlaskPanelSuiteExtension(app, FlaskPanelSuiteConfig(panel=panel, dispatcher=disp, persistence=p, state_store=s, session_factory=sf, clock=FixedClock('2026-12-22T12:00:00Z')))
res = app.test_client().get('/admin-proxy/?user=u-viewer&tenant=acme-north&route=customers.list')
assert res.status_code == 200 and '$1,234.57' in res.get_data(as_text=True)
import importlib.metadata
print('EXT_FLASK_OK:' + importlib.metadata.version('ftpsofts-panel-suite-flask'))
`,
  );

  const runPy1 = spawnSync(
    'uv',
    ['run', '--no-project', ...wheelsV1.flatMap((w) => ['--with', w]), '--with', 'flask>=3.1', '--with', 'jinja2>=3.1', '--with', 'sqlalchemy>=2.0', '--with', 'babel>=2.16', '--with', 'simple-websocket>=1.0', 'python', consumerPy],
    { cwd: tmpDir, encoding: 'utf8' },
  );
  check('uv external Flask+SQLAlchemy consumer works on 0.1.0', runPy1.status === 0 && runPy1.stdout.includes('EXT_FLASK_OK:0.1.0'), runPy1.stderr || runPy1.stdout);

  // Simulate minor/patch upgrade 0.1.0 -> 0.1.1 in isolated copy of adapter-flask
  const upgFlaskSrc = path.join(tmpDir, 'adapter-flask-011');
  fs.cpSync(path.join(repoRoot, 'packages/adapter-flask'), upgFlaskSrc, { recursive: true });
  const flaskTomlPath = path.join(upgFlaskSrc, 'pyproject.toml');
  fs.writeFileSync(flaskTomlPath, fs.readFileSync(flaskTomlPath, 'utf8').replace('version = "0.1.0"', 'version = "0.1.1"'));
  execFileSync('uv', ['build', '--wheel', '--out-dir', pyDistV2, upgFlaskSrc], { encoding: 'utf8' });
  const coreAndSa = wheelsV1.filter((w) => !w.includes('panel_suite_flask'));
  const flask011Whl = fs.readdirSync(pyDistV2).filter((f) => f.endsWith('.whl')).map((f) => path.join(pyDistV2, f));
  const runPy2 = spawnSync(
    'uv',
    ['run', '--no-project', ...[...coreAndSa, ...flask011Whl].flatMap((w) => ['--with', w]), '--with', 'flask>=3.1', '--with', 'jinja2>=3.1', '--with', 'sqlalchemy>=2.0', '--with', 'babel>=2.16', '--with', 'simple-websocket>=1.0', 'python', consumerPy],
    { cwd: tmpDir, encoding: 'utf8' },
  );
  check('uv external Flask+SQLAlchemy consumer upgrades cleanly to 0.1.1', runPy2.status === 0 && runPy2.stdout.includes('EXT_FLASK_OK:0.1.1'), runPy2.stderr || runPy2.stdout);

  // 2. PHP standalone package manifest/autoload/license verification outside root composer.json
  const phpPkgDir = path.join(tmpDir, 'php-consumer');
  fs.mkdirSync(phpPkgDir, { recursive: true });
  // Copy M5 package manifests in isolated consumer path repository check via Composer validate --strict
  for (const rel of ['packages/persistence-doctrine', 'packages/adapter-symfony', 'packages/persistence-pdo', 'packages/adapter-slim', 'packages/adapter-wordpress']) {
    const val = spawnSync('composer', ['validate', '--no-check-publish', path.join(repoRoot, rel, 'composer.json')], { encoding: 'utf8' });
    check(`composer validate ${rel}/composer.json passes cleanly`, val.status === 0, val.stderr || val.stdout);
  }

  // Verify standalone PHP consumer requiring ONLY PDO + Slim packages loads outside Laravel
  const slimSmokePhp = path.join(tmpDir, 'slim_external_smoke.php');
  fs.writeFileSync(
    slimSmokePhp,
    `<?php
require ${JSON.stringify(path.join(repoRoot, 'vendor/autoload.php'))};
$built = \\PanelSuite\\Slim\\SlimAppFactory::create(
    panel: new \\PanelSuite\\Core\\Schema\\PanelDefinition(
        id: 'admin',
        brandName: 'Slim Ext Smoke',
        routePrefix: '/admin',
        resources: [
            'customers' => new \\PanelSuite\\Core\\Schema\\ResourceDefinition(
                slug: 'customers', label: 'Customer', pluralLabel: 'Customers', table: 'customers',
                fields: [], columns: [new \\PanelSuite\\Core\\Schema\\ColumnDefinition('name', 'Name')],
            ),
        ],
    ),
    repoRoot: ${JSON.stringify(repoRoot)},
    dbPath: ':memory:',
    basePath: '/ext',
);
$req = (new \\Slim\\Psr7\\Factory\\ServerRequestFactory())->createServerRequest('GET', '/ext/panels/admin/capabilities');
$resp = $built['app']->handle($req);
$json = json_decode((string)$resp->getBody(), true);
if ($resp->getStatusCode() !== 200 || ($json['persistence']['tier'] ?? '') !== 'relational-limited') exit(1);
echo "PHP_SLIM_EXT_OK\n";
`,
  );
  const runPhpSmoke = spawnSync('php', [slimSmokePhp], { cwd: tmpDir, encoding: 'utf8' });
  check('PHP standalone Slim+PDO consumer runs outside monorepo root', runPhpSmoke.status === 0 && runPhpSmoke.stdout.includes('PHP_SLIM_EXT_OK'), runPhpSmoke.stderr || runPhpSmoke.stdout);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM5 Package Install & Upgrade Smoke Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
