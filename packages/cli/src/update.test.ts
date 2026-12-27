import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import { runCli, runCliAsync } from './cli.js';
import {
  buildUpdateCommand,
  detectInstallMethod,
  detectInvokedBin,
  runUpdateAsync,
  validateRegistryUrl,
  validateSemverTarget,
} from './update.js';

interface MockRegistryState {
  latest: string;
  versions: string[];
  statusCode: number;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('cli alias (psuite) & self-updater (update)', () => {
  let server: http.Server;
  let registryUrl: string;
  const regState: MockRegistryState = {
    latest: '0.2.0',
    versions: ['0.1.0', '0.2.0', '0.2.5', '1.0.0', '2.0.0'],
    statusCode: 200,
  };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (regState.statusCode !== 200) {
        res.writeHead(regState.statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Mock registry error' }));
        return;
      }
      if (req.url === '/@ftpsofts/panel-suite-cli' || req.url === '/@ftpsofts%2fpanel-suite-cli') {
        const versionsObj: Record<string, { name: string; version: string }> = {};
        for (const v of regState.versions) {
          versionsObj[v] = { name: '@ftpsofts/panel-suite-cli', version: v };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            name: '@ftpsofts/panel-suite-cli',
            'dist-tags': { latest: regState.latest },
            versions: versionsObj,
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          registryUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('detects both panel-suite and psuite aliases in help, version, and doctor output', () => {
    expect(detectInvokedBin('/usr/local/bin/psuite')).toBe('psuite');
    expect(detectInvokedBin('C:\\npm\\psuite.cmd')).toBe('psuite');
    expect(detectInvokedBin('/usr/local/bin/panel-suite')).toBe('panel-suite');

    const helpPsuite = runCli(['--help'], process.cwd(), { argv1: '/usr/local/bin/psuite' });
    expect(helpPsuite.exitCode).toBe(0);
    expect(helpPsuite.stdout).toContain('Usage: psuite <command>');
    expect(helpPsuite.stdout).toContain('psuite update');
    expect(helpPsuite.stdout).toContain('psuite upgrade');

    const verRes = runCli(['--version'], process.cwd(), { argv1: '/usr/local/bin/psuite' });
    expect(verRes.exitCode).toBe(0);
    expect(verRes.stdout).toContain('psuite v0.1.0-rc.1 (@ftpsofts/panel-suite-cli)');

    const docPsuite = runCli(['doctor', '.'], process.cwd(), { argv1: '/usr/local/bin/psuite' });
    expect(docPsuite.exitCode).toBe(0);
    const parsedDoc = JSON.parse(docPsuite.stdout);
    expect(parsedDoc.invoked_bin).toBe('psuite');
    expect(parsedDoc.cli_aliases).toEqual(['panel-suite', 'psuite']);
    expect(parsedDoc.remediations.some((r: string) => r.includes('psuite init'))).toBe(true);
  });

  it('refuses global overwrite when invoked from a local workspace/git checkout', async () => {
    let executed = false;
    const res = await runCliAsync(['update', '--pm', 'npm', `--registry=${registryUrl}`], repoRoot, undefined, {
      argv1: path.join(repoRoot, 'packages/cli/dist/bin.js'),
      updateDeps: {
        execRunner: () => {
          executed = true;
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
    });
    expect(res.exitCode).toBe(0);
    expect(executed).toBe(false);
    expect(res.stdout).toContain('local workspace checkout');
    expect(res.stdout).toContain('git pull && pnpm -r build');
  });

  it('detects npm, pnpm, yarn, bun, and ephemeral runners accurately', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-detect-'));
    try {
      const npmPkgDir = path.join(tmp, 'usr/lib/node_modules/@ftpsofts/panel-suite-cli');
      fs.mkdirSync(npmPkgDir, { recursive: true });
      expect(
        detectInstallMethod({ packageDir: npmPkgDir, resolvedBinPath: path.join(tmp, 'usr/bin/psuite'), env: {} }).method,
      ).toBe('npm');

      const pnpmPkgDir = path.join(tmp, 'home/.local/share/pnpm/global/5/.pnpm/node_modules/@ftpsofts/panel-suite-cli');
      fs.mkdirSync(pnpmPkgDir, { recursive: true });
      expect(
        detectInstallMethod({
          packageDir: pnpmPkgDir,
          resolvedBinPath: path.join(tmp, 'home/.local/share/pnpm/psuite'),
          env: { PNPM_HOME: path.join(tmp, 'home/.local/share/pnpm') },
        }).method,
      ).toBe('pnpm');

      const bunPkgDir = path.join(tmp, 'home/.bun/install/global/node_modules/@ftpsofts/panel-suite-cli');
      fs.mkdirSync(bunPkgDir, { recursive: true });
      expect(
        detectInstallMethod({
          packageDir: bunPkgDir,
          resolvedBinPath: path.join(tmp, 'home/.bun/bin/psuite'),
          env: { BUN_INSTALL: path.join(tmp, 'home/.bun') },
        }).method,
      ).toBe('bun');

      const npxDir = path.join(tmp, 'home/.npm/_npx/12345/node_modules/@ftpsofts/panel-suite-cli');
      fs.mkdirSync(npxDir, { recursive: true });
      const eph = detectInstallMethod({ packageDir: npxDir, resolvedBinPath: npxDir, env: {} });
      expect(eph.method).toBe('ephemeral');
      expect(eph.ephemeralRunner).toBe('npx');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports --check, --dry-run, --version, and --pm across npm/pnpm/yarn/bun via local mock registry', async () => {
    const installedPkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-global-'));
    const pkgInsideNm = path.join(installedPkgDir, 'node_modules/@ftpsofts/panel-suite-cli');
    fs.mkdirSync(pkgInsideNm, { recursive: true });
    try {
      // --check sees update available
      regState.statusCode = 200;
      regState.latest = '0.2.0';
      const checkRes = await runCliAsync(
        ['update', '--check', '--registry', registryUrl, '--json'],
        installedPkgDir,
        undefined,
        {
          argv1: '/usr/local/bin/psuite',
          updateDeps: {
            currentVersion: '0.1.0',
            packageDir: pkgInsideNm,
            resolvedBinPath: '/usr/local/bin/psuite',
            env: {},
          },
        },
      );
      expect(checkRes.exitCode).toBe(0);
      const checkJson = JSON.parse(checkRes.stdout);
      expect(checkJson.update_available).toBe(true);
      expect(checkJson.latest_version).toBe('0.2.0');
      expect(checkJson.install_method).toBe('npm');

      // --check reports up-to-date when current matches latest
      const upToDateRes = await runCliAsync(
        ['update', '--check', `--registry=${registryUrl}`, '--json'],
        installedPkgDir,
        undefined,
        {
          argv1: '/usr/local/bin/psuite',
          updateDeps: {
            currentVersion: '0.2.0',
            packageDir: pkgInsideNm,
            resolvedBinPath: '/usr/local/bin/psuite',
            env: {},
          },
        },
      );
      expect(upToDateRes.exitCode).toBe(0);
      expect(JSON.parse(upToDateRes.stdout).update_available).toBe(false);

      // --dry-run does not execute package manager and prints exact command
      let ranDry = false;
      const dryRes = await runCliAsync(
        ['update', '--dry-run', '--pm', 'pnpm', '--version', '0.2.5', '--registry', registryUrl],
        installedPkgDir,
        undefined,
        {
          argv1: '/home/u/.pnpm/psuite',
          updateDeps: {
            currentVersion: '0.1.0',
            packageDir: pkgInsideNm,
            resolvedBinPath: '/home/u/.pnpm/psuite',
            env: {},
            execRunner: () => {
              ranDry = true;
              return { exitCode: 0, stdout: '', stderr: '' };
            },
          },
        },
      );
      expect(dryRes.exitCode).toBe(0);
      expect(ranDry).toBe(false);
      expect(dryRes.stdout).toContain(`pnpm add -g @ftpsofts/panel-suite-cli@0.2.5 --registry ${registryUrl}`);

      // Verify exact argument arrays passed for npm, pnpm, yarn, bun without shell interpolation
      for (const [pm, expectedArgs] of [
        ['npm', ['install', '-g', '@ftpsofts/panel-suite-cli@0.2.5', '--registry', registryUrl]],
        ['pnpm', ['add', '-g', '@ftpsofts/panel-suite-cli@0.2.5', '--registry', registryUrl]],
        ['bun', ['add', '-g', '@ftpsofts/panel-suite-cli@0.2.5', '--registry', registryUrl]],
        ['yarn', ['global', 'add', '@ftpsofts/panel-suite-cli@0.2.5', '--registry', registryUrl]],
      ] as const) {
        let capturedBin = '';
        let capturedArgs: string[] = [];
        const execRes = await runCliAsync(
          ['update', '--version', '0.2.5', '--pm', pm, '--registry', registryUrl],
          installedPkgDir,
          undefined,
          {
            argv1: '/usr/local/bin/psuite',
            updateDeps: {
              currentVersion: '0.1.0',
              packageDir: pkgInsideNm,
              resolvedBinPath: '/usr/local/bin/psuite',
              env: {},
              execRunner: (bin, args) => {
                capturedBin = bin;
                capturedArgs = args;
                return { exitCode: 0, stdout: 'installed', stderr: '' };
              },
            },
          },
        );
        expect(execRes.exitCode).toBe(0);
        expect(capturedBin).toBe(pm);
        expect(capturedArgs).toEqual([...expectedArgs]);
      }
    } finally {
      fs.rmSync(installedPkgDir, { recursive: true, force: true });
    }
  });

  it('rejects SemVer injection, invalid registries, offline registries, and EACCES failures safely', async () => {
    const installedPkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-sec-'));
    const pkgInsideNm = path.join(installedPkgDir, 'node_modules/@ftpsofts/panel-suite-cli');
    fs.mkdirSync(pkgInsideNm, { recursive: true });
    try {
      for (const evil of [
        '0.2.0; rm -rf /',
        'latest && whoami',
        '$(id)',
        '0.2.0 --ignore-scripts',
        '../0.2.0',
        '0.2.0\nid',
      ]) {
        expect(validateSemverTarget(evil).ok).toBe(false);
        const badRes = await runUpdateAsync({
          cwd: installedPkgDir,
          version: evil,
          deps: {
            packageDir: pkgInsideNm,
            resolvedBinPath: '/usr/local/bin/psuite',
            env: {},
            execRunner: () => {
              throw new Error('execRunner must never run on invalid semver');
            },
          },
        });
        expect(badRes.exitCode).toBe(1);
        expect(badRes.stderr).toMatch(/Invalid --version/);
      }

      expect(validateRegistryUrl('file:///etc/passwd').ok).toBe(false);
      expect(validateRegistryUrl('not a url').ok).toBe(false);

      // Registry HTTP 500 error
      regState.statusCode = 500;
      const err500 = await runUpdateAsync({
        cwd: installedPkgDir,
        check: true,
        registry: registryUrl,
        deps: { packageDir: pkgInsideNm, resolvedBinPath: '/usr/local/bin/psuite', env: {} },
      });
      expect(err500.exitCode).toBe(1);
      expect(err500.stderr).toContain('500');
      expect(err500.stderr).toContain('Manual update command once online');

      // Offline / network refusal
      regState.statusCode = 200;
      const offline = await runUpdateAsync({
        cwd: installedPkgDir,
        check: true,
        registry: 'http://127.0.0.1:1',
        deps: {
          packageDir: pkgInsideNm,
          resolvedBinPath: '/usr/local/bin/psuite',
          env: {},
          fetchImpl: async () => {
            throw new Error('ECONNREFUSED');
          },
        },
      });
      expect(offline.exitCode).toBe(1);
      expect(offline.stderr).toContain('ECONNREFUSED');

      // EACCES failure includes permission remediation and rollback hint
      const eaccesRes = await runUpdateAsync({
        cwd: installedPkgDir,
        version: '0.2.5',
        pm: 'npm',
        registry: registryUrl,
        deps: {
          currentVersion: '0.1.0',
          packageDir: pkgInsideNm,
          resolvedBinPath: '/usr/local/bin/psuite',
          env: {},
          execRunner: () => ({ exitCode: 1, stdout: '', stderr: 'EACCES: permission denied', errorCode: 'EACCES' }),
        },
      });
      expect(eaccesRes.exitCode).toBe(1);
      expect(eaccesRes.stderr).toContain('Permission error');
      expect(eaccesRes.stderr).toContain('Rollback/pin command: npm install -g @ftpsofts/panel-suite-cli@0.1.0');
    } finally {
      regState.statusCode = 200;
      fs.rmSync(installedPkgDir, { recursive: true, force: true });
    }
  });

  it('emits compatibility notice pointing to psuite upgrade when target CLI major differs from project packages', async () => {
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-compat-'));
    const pkgInsideNm = path.join(appDir, 'node_modules/@ftpsofts/panel-suite-cli');
    fs.mkdirSync(pkgInsideNm, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'consumer-app', dependencies: { '@ftpsofts/panel-suite-backend-node-core': '^0.1.0' } }),
    );
    try {
      const res = await runCliAsync(
        ['update', '--check', '--registry', registryUrl],
        appDir,
        undefined,
        {
          argv1: '/usr/local/bin/psuite',
          updateDeps: {
            currentVersion: '0.1.0',
            packageDir: pkgInsideNm,
            resolvedBinPath: '/usr/local/bin/psuite',
            env: {},
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  'dist-tags': { latest: '2.0.0' },
                  versions: { '0.1.0': {}, '2.0.0': {} },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
          },
        },
      );
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain('Compatibility notice');
      expect(res.stdout).toContain('psuite upgrade');
    } finally {
      fs.rmSync(appDir, { recursive: true, force: true });
    }
  });

  it('packs @ftpsofts/panel-suite-cli and resolves both panel-suite and psuite binaries outside the monorepo', async () => {
    // Ensure dist exists (build cli before tarball pack)
    const cliDir = path.join(repoRoot, 'packages/cli');
    const isWin = process.platform === 'win32';
    execFileSync('pnpm', ['build'], { cwd: cliDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: isWin });

    const packTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-cli-pack-'));
    const consumerTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-cli-consumer-'));
    try {
      const tarballName = execFileSync('npm', ['pack', '--pack-destination', packTmp], {
        cwd: cliDir,
        encoding: 'utf8',
        shell: isWin,
      })
        .trim()
        .split('\n')
        .pop()!;
      const tarballPath = path.join(packTmp, tarballName);

      fs.writeFileSync(
        path.join(consumerTmp, 'package.json'),
        JSON.stringify({ name: 'tarball-cli-smoke', version: '1.0.0', private: true }, null, 2),
      );
      execFileSync('npm', ['install', '--no-audit', '--no-fund', tarballPath], {
        cwd: consumerTmp,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: isWin,
      });

      const panelSuiteBin = path.join(consumerTmp, `node_modules/.bin/panel-suite${isWin ? '.cmd' : ''}`);
      const psuiteBin = path.join(consumerTmp, `node_modules/.bin/psuite${isWin ? '.cmd' : ''}`);
      expect(fs.existsSync(panelSuiteBin)).toBe(true);
      expect(fs.existsSync(psuiteBin)).toBe(true);

      const { stdout: verFull } = await execFileAsync(panelSuiteBin, ['--version'], { cwd: consumerTmp, encoding: 'utf8', shell: isWin });
      const { stdout: verShort } = await execFileAsync(psuiteBin, ['--version'], { cwd: consumerTmp, encoding: 'utf8', shell: isWin });
      expect(verFull).toContain('panel-suite v0.1.0-rc.1');
      expect(verShort).toContain('psuite v0.1.0-rc.1');

      const { stdout: docShort } = await execFileAsync(psuiteBin, ['doctor', '.'], { cwd: consumerTmp, encoding: 'utf8', shell: isWin });
      expect(JSON.parse(docShort).invoked_bin).toBe('psuite');

      const { stdout: checkShort } = await execFileAsync(psuiteBin, ['update', '--check', '--registry', registryUrl], {
        cwd: consumerTmp,
        encoding: 'utf8',
        shell: isWin,
      });
      expect(checkShort).toContain('Update available for @ftpsofts/panel-suite-cli: 0.1.0-rc.1 -> 0.2.0');

      const cmdMeta = buildUpdateCommand('npm', '0.2.0', registryUrl);
      expect(cmdMeta.bin).toBe('npm');
      expect(cmdMeta.args).toContain('--registry');
    } finally {
      fs.rmSync(packTmp, { recursive: true, force: true });
      fs.rmSync(consumerTmp, { recursive: true, force: true });
    }
  }, 60_000);
});
