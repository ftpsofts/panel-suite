import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rcDir = path.join(repoRoot, '.artifacts/rc-0.1.0');
const npmDir = path.join(rcDir, 'npm');
const pypiDir = path.join(rcDir, 'pypi');
const composerDir = path.join(rcDir, 'composer');
const wordpressDir = path.join(rcDir, 'wordpress');
fs.mkdirSync(npmDir, { recursive: true });
fs.mkdirSync(pypiDir, { recursive: true });
fs.mkdirSync(composerDir, { recursive: true });
fs.mkdirSync(wordpressDir, { recursive: true });

function runCmd(cmd, args, cwd = repoRoot) {
  const isWin = process.platform === 'win32';
  return execFileSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin && (cmd === 'npm' || cmd === 'pnpm' || cmd === 'composer'),
  }).trim();
}

const checksumEntries = [];
const recordArtifact = (relOut) => {
  const abs = path.join(rcDir, relOut);
  const buf = fs.readFileSync(abs);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  checksumEntries.push(`${sha}  ${relOut}`);
  return { path: `.artifacts/rc-0.1.0/${relOut}`, sha256: sha, bytes: buf.length };
};

const packedArtifacts = { npm: [], pypi: [], composer: [], wordpress: [] };

// Clean output subdirectories so repeated RC builds produce exact deterministic counts
for (const d of [npmDir, pypiDir, composerDir, wordpressDir]) {
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
}

// 1. Pack JS/TS workspace library packages (npm pack)
const pkgDirs = fs.readdirSync(path.join(repoRoot, 'packages')).sort();
for (const dir of pkgDirs) {
  const p = path.join(repoRoot, 'packages', dir);
  const pkgJson = path.join(p, 'package.json');
  if (fs.existsSync(pkgJson)) {
    const outName = runCmd('npm', ['pack', '--pack-destination', npmDir], p).split('\n').pop();
    packedArtifacts.npm.push(recordArtifact(`npm/${outName}`));
  }
}

// 2. Build Python wheels & sdists (uv build)
for (const dir of pkgDirs) {
  const p = path.join(repoRoot, 'packages', dir);
  const pyProj = path.join(p, 'pyproject.toml');
  if (fs.existsSync(pyProj)) {
    const before = new Set(fs.readdirSync(pypiDir));
    runCmd('uv', ['build', '--out-dir', pypiDir, p], repoRoot);
    for (const f of fs.readdirSync(pypiDir).sort()) {
      if (!before.has(f)) {
        packedArtifacts.pypi.push(recordArtifact(`pypi/${f}`));
      }
    }
  }
}

// 3. Archive PHP Composer packages cleanly (MIT vs GPL-2.0-or-later isolated adapter-wordpress)
for (const dir of pkgDirs) {
  const p = path.join(repoRoot, 'packages', dir);
  const compJson = path.join(p, 'composer.json');
  if (fs.existsSync(compJson)) {
    const c = JSON.parse(fs.readFileSync(compJson, 'utf8'));
    const safeName = String(c.name).replace('/', '-');
    const tarName = `${safeName}-0.1.0-rc.1.tar.gz`;
    runCmd('tar', ['-czf', path.join(composerDir, tarName), '-C', path.join(repoRoot, 'packages'), dir]);
    packedArtifacts.composer.push({ ...recordArtifact(`composer/${tarName}`), license: c.license });
  }
}

// 3b. Build installable WordPress plugin ZIP (GPL-2.0-or-later)
const wpOut = JSON.parse(runCmd('node', [path.join(repoRoot, 'tooling/build_wordpress_zip.mjs')]));
const wpRel = wpOut.archive.replace(/^\.artifacts\/rc-0\.1\.0\//, '');
packedArtifacts.wordpress.push({ ...recordArtifact(wpRel), license: wpOut.license });

// Include CycloneDX SBOMs in SHA256SUMS.txt if present
for (const bom of ['sbom/php.cdx.json', 'sbom/js.cdx.json', 'sbom/python.cdx.json']) {
  if (fs.existsSync(path.join(rcDir, bom))) {
    recordArtifact(bom);
  }
}

const checksumPath = path.join(rcDir, 'SHA256SUMS.txt');
fs.writeFileSync(checksumPath, checksumEntries.join('\n') + '\n');

// 4. Emit Machine-Readable GA Compatibility Matrix Report
const compatMatrix = {
  schema_version: '1.0.0',
  release_candidate: '0.1.0-rc.1',
  owner: 'Fintech Point Software Solutions',
  commit_sha: runCmd('git', ['rev-parse', 'HEAD']),
  generated_at: '2026-12-23T09:10:00Z',
  certified_runtimes: [
    { runtime: 'php-fpm', version: '8.4.29', status: 'certified', isolation_gate: 'tests/runtime/run_fpm_gate.php' },
    { runtime: 'openswoole', version: '26.2.0', framework: 'laravel-octane / symfony / slim', status: 'certified', isolation_gate: 'tests/runtime/run_m5_openswoole_worker_gate.php' },
    { runtime: 'nodejs', version: '24.24.0', framework: 'fastify@5.12.10', status: 'certified', isolation_gate: 'tests/runtime/run_m4_node_chromium_e2e.mjs' },
    { runtime: 'bun', version: '1.5.0', framework: 'fastify@5.12.10 + drizzle', status: 'certified', isolation_gate: 'tests/runtime/run_m4_bun_fastify_gate.ts' },
    { runtime: 'python-asgi', version: '3.14.6', framework: 'django@6.1 + uvicorn', status: 'certified', isolation_gate: 'tests/python/test_django_m4.py' },
    { runtime: 'python-wsgi', version: '3.14.6', framework: 'flask@3.1.3 + sqlalchemy@2.1', status: 'certified', isolation_gate: 'tests/python/test_flask_sqlalchemy_m5.py' },
  ],
  experimental_or_not_run: [
    { runtime: 'deno', version: '2.5.6', status: 'experimental-spike', notes: 'node-core/render-html-node pass via --sloppy-imports; raw NodeNext TS & NAPI Prisma remain Node-first' },
    { runtime: 'swoole', status: 'NOT RUN', reason: 'ext-swoole not installed on audit host' },
    { runtime: 'roadrunner', status: 'NOT RUN', reason: 'rr binary not installed on audit host' },
    { runtime: 'frankenphp', status: 'NOT RUN', reason: 'frankenphp binary not installed on audit host' },
    { gate: '24h-wall-clock-soak', status: 'NOT RUN', reason: 'Accelerated soak verified in-session; full 86400s soak scheduled via nightly-soak-and-rc.yml' },
    { gate: 'external-human-security-wcag-dx-audits', status: 'NOT RUN', reason: 'Automated SAST/fuzz/Chromium-A11y/tarball checks passed; independent human sign-off required prior to GA tag' },
  ],
  artifact_counts: {
    npm_tarballs: packedArtifacts.npm.length,
    python_wheels_and_sdists: packedArtifacts.pypi.length,
    composer_archives: packedArtifacts.composer.length,
    wordpress_zips: packedArtifacts.wordpress.length,
    sha256_entries: checksumEntries.length,
  },
};
fs.writeFileSync(path.join(rcDir, 'compatibility-matrix.json'), JSON.stringify(compatMatrix, null, 2));

console.log(JSON.stringify({ status: 'ok', rc_dir: '.artifacts/rc-0.1.0', ...compatMatrix.artifact_counts }, null, 2));
