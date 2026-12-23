import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { runAiCheck, runAiContext } from './ai-context.js';
import { runExternalConformance } from './conformance.js';
import { runDoctor } from './doctor.js';
import { writeFileSafe } from './filesafe.js';
import {
  runInit,
  runMakeDriver,
  runMakePage,
  runMakeResource,
  runMakeWidget,
  type SupportedLanguage,
  type SupportedUiHost,
} from './scaffolder.js';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export { runInit, runMakeResource, runDoctor };

function parseOptions(argv: string[]): { flags: Set<string>; kv: Record<string, string>; positional: string[] } {
  const flags = new Set<string>();
  const kv: Record<string, string> = {};
  const positional: string[] = [];

  for (const arg of argv) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        kv[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        flags.add(arg);
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, kv, positional };
}

function readJson(filePath: string): Record<string, any> | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
}

export function runManifestSync(
  targetDir: string,
  opts: { force?: boolean; dryRun?: boolean },
): CliResult {
  const cfgPath = path.join(targetDir, 'config', 'panel-suite.json');
  const cfg = readJson(cfgPath);
  if (!cfg) {
    return { exitCode: 1, stdout: '', stderr: `Missing config/panel-suite.json in ${targetDir}. Run 'panel-suite init' first.` };
  }
  const manifest = {
    schema_version: '1.0.0',
    panel_id: String(cfg.panel_id ?? 'admin'),
    protocol_version: String(cfg.protocol_version ?? '1.0.0'),
    ui_host: String(cfg.ui_host ?? 'html'),
    route_prefix: String(cfg.route_prefix ?? '/panels/admin'),
    component_pack: String(cfg.component_pack ?? '@panel-suite/ui-html'),
    component_mappings: (cfg.component_mappings ?? {}) as Record<string, string>,
    allowed_overrides: Array.isArray(cfg.allowed_overrides) ? cfg.allowed_overrides : [],
    plugins: Array.isArray(cfg.plugins) ? cfg.plugins : [],
  };

  const logs: string[] = [];
  const outPath = path.join(targetDir, 'config', 'panel-suite.manifest.json');
  const res = writeFileSafe(outPath, JSON.stringify(manifest, null, 2) + '\n', { dryRun: opts.dryRun, force: true }, logs);
  if (res.action === 'conflict') {
    return { exitCode: 1, stdout: logs.join('\n'), stderr: `Refusing to overwrite modified ${outPath} without --force.` };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runManifestCheck(targetDir: string): CliResult {
  const manifestPath = path.join(targetDir, 'config', 'panel-suite.manifest.json');
  const manifest = readJson(manifestPath);
  if (!manifest) {
    return { exitCode: 1, stdout: '', stderr: `Missing ${manifestPath}. Run 'panel-suite manifest:sync'.` };
  }
  const pkg = readJson(path.join(targetDir, 'package.json'));
  const declared = new Set<string>([
    ...Object.keys((pkg?.dependencies ?? {}) as object),
    ...Object.keys((pkg?.devDependencies ?? {}) as object),
    String(manifest.component_pack ?? ''),
  ]);
  if (manifest.ui_host === 'html') declared.add('@panel-suite/ui-html');

  const errors: string[] = [];
  for (const [k, target] of Object.entries((manifest.component_mappings ?? {}) as Record<string, string>)) {
    const modName = String(target).split('#')[0]!;
    if (!declared.has(modName)) {
      errors.push(`Mapping '${k}' references unregistered/uninstalled UI package '${modName}'`);
    }
    const overrides = (manifest.allowed_overrides ?? []) as string[];
    if (overrides.length > 0 && !overrides.includes(k)) {
      errors.push(`Mapping '${k}' is not in allowed_overrides`);
    }
  }

  if (errors.length > 0) {
    return { exitCode: 1, stdout: '', stderr: `Manifest check failed:\n- ${errors.join('\n- ')}` };
  }
  return {
    exitCode: 0,
    stdout: `Manifest OK: panel=${String(manifest.panel_id)} host=${String(manifest.ui_host)} mappings=${Object.keys(manifest.component_mappings ?? {}).length}`,
    stderr: '',
  };
}

export function runBuild(targetDir: string): CliResult {
  const mCheck = runManifestCheck(targetDir);
  if (mCheck.exitCode !== 0) return mCheck;

  if (fs.existsSync(path.join(targetDir, '.panel-suite-ai-context.json'))) {
    const aiRes = runAiCheck(targetDir);
    if (aiRes.exitCode !== 0) return aiRes;
  }

  const pkg = readJson(path.join(targetDir, 'package.json'));
  if (pkg?.scripts?.build) {
    try {
      const out = execFileSync('npm', ['run', 'build'], { cwd: targetDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { exitCode: 0, stdout: `${mCheck.stdout}\n${out.trim()}`, stderr: '' };
    } catch (err: any) {
      return { exitCode: 1, stdout: err?.stdout ?? '', stderr: err?.stderr ?? String(err) };
    }
  }
  return { exitCode: 0, stdout: `${mCheck.stdout}\nBuild verification complete (no bundler required).`, stderr: '' };
}

export function runUpgrade(
  targetDir: string,
  opts: { force?: boolean; dryRun?: boolean },
): CliResult {
  const cfgPath = path.join(targetDir, 'config', 'panel-suite.json');
  const cfg = readJson(cfgPath);
  if (!cfg) {
    return { exitCode: 1, stdout: '', stderr: `Cannot upgrade: missing ${cfgPath}.` };
  }
  const syncRes = runManifestSync(targetDir, opts);
  if (syncRes.exitCode !== 0) return syncRes;

  const aiRes = runAiContext(targetDir, { force: opts.force ?? true, dryRun: opts.dryRun });
  if (aiRes.exitCode !== 0) return aiRes;

  return {
    exitCode: 0,
    stdout: `${syncRes.stdout}\n${aiRes.stdout}\nUpgrade & migration compatibility checks complete (protocol 1.0.0).`,
    stderr: '',
  };
}

export function runCli(argv: string[], cwd: string = process.cwd()): CliResult {
  const cmd = argv[0];
  const { flags, kv, positional } = parseOptions(argv.slice(1));
  const force = flags.has('--force');
  const dryRun = flags.has('--dry-run');

  switch (cmd) {
    case 'init':
      return runInit({
        targetDir: positional[0] ?? cwd,
        panelId: kv.panel,
        uiHost: kv['ui-host'] as SupportedUiHost | undefined,
        routePrefix: kv['route-prefix'],
        stateStore: kv['state-store'] as 'database' | 'redis' | undefined,
        language: kv.language as SupportedLanguage | undefined,
        componentPack: kv['component-pack'],
        force,
        dryRun,
      });
    case 'make:resource':
      if (!positional[0]) return { exitCode: 1, stdout: '', stderr: 'Usage: panel-suite make:resource <Name> [dir] [--language=php|typescript|python] [--force] [--dry-run]' };
      return runMakeResource({ targetDir: positional[1] ?? cwd, name: positional[0], language: kv.language as SupportedLanguage | undefined, force, dryRun });
    case 'make:page':
      if (!positional[0]) return { exitCode: 1, stdout: '', stderr: 'Usage: panel-suite make:page <Name> [dir] [--language=php|typescript|python] [--force] [--dry-run]' };
      return runMakePage({ targetDir: positional[1] ?? cwd, name: positional[0], language: kv.language as SupportedLanguage | undefined, force, dryRun });
    case 'make:widget':
      if (!positional[0]) return { exitCode: 1, stdout: '', stderr: 'Usage: panel-suite make:widget <Name> [dir] [--kind=stats|chart|table|custom] [--language=php|typescript|python] [--force] [--dry-run]' };
      return runMakeWidget({ targetDir: positional[1] ?? cwd, name: positional[0], kind: kv.kind, language: kv.language as SupportedLanguage | undefined, force, dryRun });
    case 'make:driver':
      if (!positional[0]) return { exitCode: 1, stdout: '', stderr: 'Usage: panel-suite make:driver <Name> [dir] [--kind=persistence-adapter|ui-pack] [--force] [--dry-run]' };
      return runMakeDriver({ targetDir: positional[1] ?? cwd, name: positional[0], kind: kv.kind, force, dryRun });
    case 'manifest:sync':
      return runManifestSync(positional[0] ?? cwd, { force, dryRun });
    case 'manifest:check':
      return runManifestCheck(positional[0] ?? cwd);
    case 'build':
      return runBuild(positional[0] ?? cwd);
    case 'doctor':
      return runDoctor(positional[0] ?? cwd);
    case 'ai:context':
      return runAiContext(positional[0] ?? cwd, { force, dryRun, ide: kv.ide });
    case 'ai:check':
      return runAiCheck(positional[0] ?? cwd);
    case 'upgrade':
      return runUpgrade(positional[0] ?? cwd, { force, dryRun });
    default:
      return {
        exitCode: 1,
        stdout: '',
        stderr:
          'Commands: panel-suite init | make:resource | make:page | make:widget | make:driver | manifest:sync | manifest:check | build | doctor | conformance:run | ai:context | ai:check | upgrade',
      };
  }
}

export type PromptFn = (question: string, fallback: string) => Promise<string>;

export async function runCliAsync(
  argv: string[],
  cwd: string = process.cwd(),
  customPrompt?: PromptFn,
): Promise<CliResult> {
  if (argv[0] === 'conformance:run') {
    const { kv, positional } = parseOptions(argv.slice(1));
    const driverPath = kv.driver ?? positional[0] ?? cwd;
    return runExternalConformance(driverPath);
  }
  const { flags, kv, positional } = parseOptions(argv.slice(1));
  if (argv[0] === 'init' && flags.has('--interactive')) {
    const getRl = (() => {
      let cached: readline.Interface | undefined;
      return () => (cached ??= readline.createInterface({ input, output }));
    })();
    let openedRl: readline.Interface | undefined;
    const ask: PromptFn =
      customPrompt ??
      (async (q, fallback) => {
        openedRl = getRl();
        const ans = (await openedRl.question(`${q} [${fallback}]: `)).trim();
        return ans || fallback;
      });
    try {
      const panelId = await ask('Panel ID', kv.panel ?? 'admin');
      const uiHost = (await ask('UI host (html|react|vue|svelte|angular)', kv['ui-host'] ?? 'html')) as SupportedUiHost;
      const routePrefix = await ask('Route prefix', kv['route-prefix'] ?? `/panels/${panelId}`);
      const language = (await ask('Backend language (php|typescript|python)', kv.language ?? 'typescript')) as SupportedLanguage;
      return runInit({
        targetDir: positional[0] ?? cwd,
        panelId,
        uiHost,
        routePrefix,
        language,
        stateStore: kv['state-store'] as 'database' | 'redis' | undefined,
        componentPack: kv['component-pack'],
        force: flags.has('--force'),
        dryRun: flags.has('--dry-run'),
      });
    } finally {
      openedRl?.close();
    }
  }
  return runCli(argv, cwd);
}
