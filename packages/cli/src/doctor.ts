import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readCliPackageMeta, type InvokedCliBin } from './update.js';

function probeCmd(bin: string, args: string[]): { ok: boolean; output: string } {
  try {
    const out = execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    return { ok: true, output: out.split('\n')[0] ?? out };
  } catch {
    return { ok: false, output: 'NOT_FOUND' };
  }
}

export function redactEnvSummary(env: NodeJS.ProcessEnv): { total_vars: number; redacted_sensitive_keys: string[] } {
  const sensitivePattern = /KEY|SECRET|TOKEN|PASS|PWD|AUTH|CREDENTIAL|DSN|DATABASE_URL/i;
  const redacted: string[] = [];
  for (const key of Object.keys(env).sort()) {
    if (sensitivePattern.test(key)) {
      redacted.push(`${key}=<REDACTED>`);
    }
  }
  return {
    total_vars: Object.keys(env).length,
    redacted_sensitive_keys: redacted,
  };
}

export function runDoctor(
  targetDir: string,
  opts?: { invokedBin?: InvokedCliBin },
): { exitCode: number; stdout: string; stderr: string } {
  const invokedBin: InvokedCliBin = opts?.invokedBin ?? 'panel-suite';
  const cliMeta = readCliPackageMeta();
  const php = probeCmd('php', ['-r', 'echo PHP_VERSION;']);
  const phpExt = php.ok
    ? probeCmd('php', ['-r', 'echo implode(",", array_filter(["pdo_sqlite", "openswoole"], fn($e) => extension_loaded($e)));'])
    : { ok: false, output: '' };
  const bun = probeCmd('bun', ['--version']);
  const python = probeCmd('python3', ['--version']);
  const redisCli = probeCmd('redis-cli', ['--version']);

  const cfgPath = path.join(targetDir, 'config', 'panel-suite.json');
  const pkgPath = path.join(targetDir, 'package.json');
  const composerPath = path.join(targetDir, 'composer.json');
  const hasConfig = fs.existsSync(cfgPath);
  const config = hasConfig ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : null;
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : null;

  const peerDeps: Record<string, string> = {};
  if (pkg) {
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const [k, v] of Object.entries(pkg[section] ?? {})) {
        if (k.startsWith('@ftpsofts/panel-suite-')) {
          peerDeps[k] = String(v);
        }
      }
    }
  }

  const remediations: string[] = [];
  if (!hasConfig) {
    remediations.push(`Run \`${invokedBin} init .\` (or \`panel-suite init .\`) to create config/panel-suite.json.`);
  }
  if (!php.ok) {
    remediations.push('Install PHP >= 8.4.1 (cli + fpm + pdo_sqlite) if running PHP backends.');
  }
  if (config?.state_store === 'redis' && !redisCli.ok) {
    remediations.push('State store is set to "redis", but redis-cli was not found; ensure Redis >= 7.0 is reachable or switch state_store to "database" for zero-Redis local mode.');
  }
  if (!fs.existsSync(path.join(targetDir, '.panel-suite-ai-context.json'))) {
    remediations.push(`Run \`${invokedBin} ai:context .\` to generate verified AGENTS.md and .panel-suite-ai-context.json.`);
  }

  const report = {
    panel_suite_cli: cliMeta.version,
    invoked_bin: invokedBin,
    cli_aliases: ['panel-suite', 'psuite'],
    config_present: hasConfig,
    status: hasConfig ? 'ok' : 'warnings',
    runtimes: {
      node: process.version,
      bun: bun.ok ? bun.output : 'not-installed',
      php: php.ok ? php.output : 'not-installed',
      php_extensions: phpExt.output ? phpExt.output.split(',') : [],
      python: python.ok ? python.output : 'not-installed',
      redis_cli: redisCli.ok ? redisCli.output : 'not-installed',
    },
    topology: {
      target_dir: targetDir,
      config_present: hasConfig,
      composer_present: fs.existsSync(composerPath),
      package_json_present: fs.existsSync(pkgPath),
      state_store: config?.state_store ?? 'unconfigured',
      ui_host: config?.ui_host ?? 'unconfigured',
      route_prefix: config?.route_prefix ?? '/panels/admin',
      installed_panel_suite_packages: peerDeps,
    },
    diagnostics: redactEnvSummary(process.env),
    remediations,
  };

  return { exitCode: 0, stdout: JSON.stringify(report, null, 2), stderr: '' };
}
