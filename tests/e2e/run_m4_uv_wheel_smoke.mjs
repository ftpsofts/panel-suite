import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m4-uv-smoke-'));
const distDir = path.join(tmpDir, 'wheels');
fs.mkdirSync(distDir, { recursive: true });

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] uv-wheel-smoke: ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] uv-wheel-smoke: ${name} ${detail}`);
  }
}

try {
  execFileSync('uv', ['build', '--wheel', '--out-dir', distDir, path.join(repoRoot, 'packages/backend-python-core')], { encoding: 'utf8' });
  execFileSync('uv', ['build', '--wheel', '--out-dir', distDir, path.join(repoRoot, 'packages/adapter-django')], { encoding: 'utf8' });

  const wheels = fs.readdirSync(distDir).filter((f) => f.endsWith('.whl')).map((f) => path.join(distDir, f));
  check('built both Python wheels with uv build', wheels.length === 2, JSON.stringify(wheels));

  const consumerScript = path.join(tmpDir, 'smoke.py');
  fs.writeFileSync(
    consumerScript,
    `import json, django
from django.conf import settings
settings.configure(DEBUG=False, SECRET_KEY='uv-smoke', INSTALLED_APPS=['panel_suite_django'], DATABASES={'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': ':memory:'}})
django.setup()
import panel_suite_core
import panel_suite_django
from panel_suite_core import PanelDefinition, ResourceDefinition, FieldDefinition, ColumnDefinition, PanelDispatcher, RequestContext, Principal, TenantContext, FixedClock
from panel_suite_django import DjangoPersistenceAdapter, DjangoStateStore, DjangoIdempotencyLedger, DjangoMembershipPolicy, HtmlPanelRendererPython, migrate_and_seed_django

seed = json.loads(open(${JSON.stringify(path.join(repoRoot, 'protocol/conformance/seed.json'))}).read())
migrate_and_seed_django(seed)
panel = PanelDefinition(id='admin', brand_name='UV Smoke', resources={
    'customers': ResourceDefinition(slug='customers', label='Customer', plural_label='Customers', table='customers', columns=[ColumnDefinition(name='name', label='Name'), ColumnDefinition(name='credit_limit', label='Credit', format_kind='currency')])
})
disp = PanelDispatcher(panel, DjangoPersistenceAdapter(), DjangoStateStore(), DjangoIdempotencyLedger(), DjangoMembershipPolicy())
ctx = RequestContext(correlation_id='uv1', panel_id='admin', principal=Principal('u-viewer', 'panel', 'users', ('viewer',)), tenant=TenantContext('t-acme', 'acme-north', 'Acme'), clock=FixedClock('2026-12-22T12:00:00Z'))
boot = disp.bootstrap(ctx, 'customers.list')
html = HtmlPanelRendererPython().render_document(boot, {'base_path': '/admin'})
assert '$1,234.57' in html
print('UV_SMOKE_OK')
`,
  );

  // Run from tmpDir outside monorepo with ONLY the built wheels + PyPI deps
  const run = spawnSync(
    'uv',
    ['run', '--no-project', '--with', wheels[0], '--with', wheels[1], '--with', 'django>=6.0,<7', '--with', 'babel>=2.16', '--with', 'asgiref>=3.11', 'python', consumerScript],
    { cwd: tmpDir, encoding: 'utf8' },
  );
  check('uv installed external consumer imports wheels & renders $1,234.57 outside monorepo', run.status === 0 && run.stdout.includes('UV_SMOKE_OK'), run.stderr || run.stdout);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nM4 uv Wheel Smoke Summary: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
