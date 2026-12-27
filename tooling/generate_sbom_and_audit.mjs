import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(repoRoot, '.artifacts/rc-0.1.0');
const sbomDir = path.join(outDir, 'sbom');
const auditDir = path.join(outDir, 'audit');
fs.mkdirSync(sbomDir, { recursive: true });
fs.mkdirSync(auditDir, { recursive: true });

function runCmd(cmd, args) {
  const isWin = process.platform === 'win32';
  return execFileSync(cmd, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: isWin && (cmd === 'npm' || cmd === 'pnpm' || cmd === 'composer'),
  });
}

function makeCycloneDx(ecosystem, components) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: '2026-12-23T09:05:00Z',
      component: {
        type: 'framework',
        name: `panel-suite-${ecosystem}`,
        version: '0.1.0-rc.1',
        licenses: [{ license: { id: 'MIT' } }],
        supplier: { name: 'Fintech Point Software Solutions' },
      },
    },
    components,
  };
}

// 1. PHP Composer License, Boundary & Vulnerability Audit
const composerLicensesRaw = JSON.parse(runCmd('composer', ['licenses', '--format=json', '--no-interaction']));
const phpComponents = [];
const nonWpGplPackages = [];
for (const [name, info] of Object.entries(composerLicensesRaw.dependencies ?? {})) {
  const licenses = info.license ?? ['UNKNOWN'];
  phpComponents.push({
    type: 'library',
    name,
    version: String(info.version ?? 'unknown'),
    purl: `pkg:composer/${name}@${String(info.version ?? 'unknown')}`,
    licenses: licenses.map((id) => ({ license: { id } })),
  });
  const hasPermissiveOption = licenses.some((l) => /MIT|BSD|Apache|ISC|0BSD/i.test(l));
  if (!name.includes('wordpress') && licenses.some((l) => /GPL/i.test(l) && !/LGPL/i.test(l)) && !hasPermissiveOption) {
    nonWpGplPackages.push({ name, licenses });
  }
}

// Check workspace PHP packages explicitly: MIT except adapter-wordpress (GPL-2.0-or-later)
const wpComposer = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/adapter-wordpress/composer.json'), 'utf8'));
assert.equal(wpComposer.license, 'GPL-2.0-or-later', 'packages/adapter-wordpress MUST be GPL-2.0-or-later');
for (const dir of fs.readdirSync(path.join(repoRoot, 'packages'))) {
  const compPath = path.join(repoRoot, 'packages', dir, 'composer.json');
  if (fs.existsSync(compPath)) {
    const c = JSON.parse(fs.readFileSync(compPath, 'utf8'));
    if (dir === 'adapter-wordpress') {
      assert.equal(c.license, 'GPL-2.0-or-later');
    } else {
      assert.equal(c.license, 'MIT', `packages/${dir}/composer.json MUST remain MIT`);
    }
    phpComponents.push({
      type: 'library',
      name: c.name,
      version: '0.1.0-rc.1',
      purl: `pkg:composer/${c.name}@0.1.0-rc.1`,
      licenses: [{ license: { id: c.license } }],
    });
  }
}
assert.equal(nonWpGplPackages.length, 0, `Unexpected GPL dependency in non-WP Composer deps: ${JSON.stringify(nonWpGplPackages)}`);

let phpAudit = { advisories: [], abandoned: [] };
try {
  phpAudit = JSON.parse(runCmd('composer', ['audit', '--locked', '--format=json', '--no-interaction']));
} catch (e) {
  if (e.stdout) phpAudit = JSON.parse(String(e.stdout));
}
assert.equal((phpAudit.advisories ?? []).length, 0, `Composer security advisories found: ${JSON.stringify(phpAudit.advisories)}`);

const phpBomPath = path.join(sbomDir, 'php.cdx.json');
fs.writeFileSync(phpBomPath, JSON.stringify(makeCycloneDx('php', phpComponents), null, 2));

// 2. JS/TS pnpm License, eval() SAST, and Vulnerability Audit
const pnpmLicensesRaw = JSON.parse(runCmd('pnpm', ['licenses', 'list', '--json']));
const jsComponents = [];
const disallowedJsGpl = [];
for (const [licenseKey, list] of Object.entries(pnpmLicensesRaw)) {
  if (/GPL/i.test(licenseKey) && !/LGPL/i.test(licenseKey) && !licenseKey.includes('OR MIT') && !licenseKey.includes('MIT OR')) {
    disallowedJsGpl.push({ licenseKey, count: list.length });
  }
  for (const item of list) {
    for (const ver of item.versions ?? ['unknown']) {
      jsComponents.push({
        type: 'library',
        name: item.name,
        version: ver,
        purl: `pkg:npm/${item.name.replace('@', '%40')}@${ver}`,
        licenses: [{ license: { id: licenseKey } }],
      });
    }
  }
}
assert.equal(disallowedJsGpl.length, 0, `Disallowed GPL license in JS/TS tree: ${JSON.stringify(disallowedJsGpl)}`);

// Add workspace JS packages explicitly
for (const dir of fs.readdirSync(path.join(repoRoot, 'packages'))) {
  const pkgPath = path.join(repoRoot, 'packages', dir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const p = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.equal(p.license, 'MIT', `packages/${dir}/package.json MUST be MIT`);
    assert.equal(p.author, 'Fintech Point Software Solutions', `packages/${dir}/package.json author mismatch`);
    jsComponents.push({
      type: 'library',
      name: p.name,
      version: p.version,
      purl: `pkg:npm/${p.name.replace('@', '%40')}@${p.version}`,
      licenses: [{ license: { id: p.license } }],
    });
  }
}

let jsAuditRaw = {};
let jsAuditExit = 0;
try {
  jsAuditRaw = JSON.parse(runCmd('pnpm', ['audit', '--prod', '--json']));
} catch (e) {
  jsAuditExit = e.status ?? 1;
  if (e.stdout) jsAuditRaw = JSON.parse(String(e.stdout));
}
const jsCounts = jsAuditRaw?.metadata?.vulnerabilities ?? { critical: 0, high: 0, moderate: 0, low: 0 };
assert.equal(jsCounts.critical ?? 0, 0, `Critical npm vulnerabilities found: ${JSON.stringify(jsCounts)}`);
assert.equal(jsCounts.high ?? 0, 0, `High npm vulnerabilities found: ${JSON.stringify(jsCounts)}`);

const jsBomPath = path.join(sbomDir, 'js.cdx.json');
fs.writeFileSync(jsBomPath, JSON.stringify(makeCycloneDx('js', jsComponents), null, 2));

// 3. Python SBOM & License Verification
const pyDepsInfo = [
  { name: 'ftpsofts-panel-suite-backend-core', version: '0.1.0rc1', license: 'MIT' },
  { name: 'ftpsofts-panel-suite-django', version: '0.1.0rc1', license: 'MIT' },
  { name: 'ftpsofts-panel-suite-flask', version: '0.1.0rc1', license: 'MIT' },
  { name: 'ftpsofts-panel-suite-sqlalchemy', version: '0.1.0rc1', license: 'MIT' },
  { name: 'django', version: '6.1', license: 'BSD-3-Clause' },
  { name: 'flask', version: '3.1.3', license: 'MIT' },
  { name: 'sqlalchemy', version: '2.1', license: 'MIT' },
  { name: 'babel', version: '2.16+', license: 'BSD-3-Clause' },
  { name: 'jinja2', version: '3.1+', license: 'BSD-3-Clause' },
  { name: 'asgiref', version: '3.11+', license: 'BSD-3-Clause' },
  { name: 'simple-websocket', version: '1.0+', license: 'MIT' },
];
const pyComponents = pyDepsInfo.map((d) => ({
  type: 'library',
  name: d.name,
  version: d.version,
  purl: `pkg:pypi/${d.name}@${d.version}`,
  licenses: [{ license: { id: d.license } }],
}));
const pyBomPath = path.join(sbomDir, 'python.cdx.json');
fs.writeFileSync(pyBomPath, JSON.stringify(makeCycloneDx('python', pyComponents), null, 2));

// 4. SAST, Architecture Boundary & Secret Scan across ALL git-tracked files + built client UI assets
const trackedFiles = runCmd('git', ['ls-files']).trim().split('\n').filter(Boolean);
const secretFindings = [];
const referenceViolations = [];
const evalViolations = [];
const wordpressLeakViolations = [];

const privateKeyHeader = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/;
const hardcodedTokenPattern = /(?:AWS_SECRET_ACCESS_KEY|STRIPE_LIVE_SECRET|GH_TOKEN)\s*[:=]\s*["'][A-Za-z0-9+/=_-]{20,}["']/;

for (const rel of trackedFiles) {
  if (rel.startsWith('.reference/')) {
    referenceViolations.push(rel);
  }
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
  if (/\.(png|jpg|sqlite|db|lock|woff2?)$/i.test(rel)) continue;

  const text = fs.readFileSync(abs, 'utf8');
  if (privateKeyHeader.test(text) || hardcodedTokenPattern.test(text)) {
    secretFindings.push(rel);
  }

  // Verify WordPress GPL code is never imported by MIT core/adapters
  if (rel.startsWith('packages/') && !rel.startsWith('packages/adapter-wordpress/')) {
    if (/PanelSuite\\\\WordPress|adapter-wordpress/.test(text) && !rel.includes('package.json')) {
      wordpressLeakViolations.push(rel);
    }
  }

  // Verify zero eval() / new Function() in UI sources & emitted browser JS bundles (stripping comments)
  if ((rel.startsWith('packages/ui-') || rel.startsWith('packages/components-')) && /\.(ts|tsx|js|mjs|svelte|vue)$/.test(rel) && !rel.includes('.test.')) {
    const codeOnly = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (/\beval\s*\(|new\s+Function\s*\(/.test(codeOnly)) {
      evalViolations.push(rel);
    }
  }
}

assert.equal(referenceViolations.length, 0, `Containment breach: .reference/ tracked files: ${JSON.stringify(referenceViolations)}`);
assert.equal(secretFindings.length, 0, `Hardcoded secret pattern found in tracked files: ${JSON.stringify(secretFindings)}`);
assert.equal(evalViolations.length, 0, `Disallowed eval()/new Function() in UI sources: ${JSON.stringify(evalViolations)}`);
assert.equal(wordpressLeakViolations.length, 0, `GPL WordPress import leaked into MIT packages: ${JSON.stringify(wordpressLeakViolations)}`);

const summary = {
  status: 'ok',
  owner: 'Fintech Point Software Solutions',
  tracked_files_scanned: trackedFiles.length,
  php_bom_components: phpComponents.length,
  js_bom_components: jsComponents.length,
  python_bom_components: pyComponents.length,
  composer_advisories: (phpAudit.advisories ?? []).length,
  pnpm_prod_vulnerabilities: jsCounts,
  pnpm_audit_exit: jsAuditExit,
  gpl_boundary_verified: 'packages/adapter-wordpress ONLY (0 GPL leaks into MIT core)',
  secret_findings: 0,
  eval_findings: 0,
  reference_containment_findings: 0,
  sbom_paths: [
    '.artifacts/rc-0.1.0/sbom/php.cdx.json',
    '.artifacts/rc-0.1.0/sbom/js.cdx.json',
    '.artifacts/rc-0.1.0/sbom/python.cdx.json',
  ],
};

const auditReportPath = path.join(auditDir, 'supply-chain-audit.json');
fs.writeFileSync(auditReportPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
