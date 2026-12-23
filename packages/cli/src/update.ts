import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLI_PACKAGE_NAME = '@ftpsofts/panel-suite-cli';
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';
export const SUPPORTED_PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;

export type SupportedPackageManager = (typeof SUPPORTED_PACKAGE_MANAGERS)[number];
export type InvokedCliBin = 'panel-suite' | 'psuite';
export type InstallMethod = SupportedPackageManager | 'ephemeral' | 'local-checkout';

export interface InstallDetection {
  method: InstallMethod;
  ephemeralRunner?: 'npx' | 'pnpx' | 'bunx';
  resolvedPath: string;
  reason: string;
}

export interface ExecRunnerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  errorCode?: string;
}

export type ExecRunner = (bin: string, args: string[], cwd: string) => ExecRunnerResult;
export type FetchLike = typeof fetch;

export interface UpdateDependencies {
  currentVersion?: string;
  packageDir?: string;
  resolvedBinPath?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  execRunner?: ExecRunner;
}

export interface UpdateOptions {
  cwd?: string;
  argv1?: string;
  check?: boolean;
  dryRun?: boolean;
  version?: string;
  pm?: string;
  registry?: string;
  json?: boolean;
  deps?: UpdateDependencies;
}

export interface UpdateCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

const SEMVER_REGEX = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;

export function detectInvokedBin(argv1?: string): InvokedCliBin {
  if (!argv1) return 'panel-suite';
  const lastSeg = argv1.split(/[/\\]/).pop() ?? '';
  const base = lastSeg.toLowerCase().replace(/\.(c?js|mjs|cmd|exe|ps1)$/, '');
  if (base === 'psuite') return 'psuite';
  return 'panel-suite';
}

export function readCliPackageMeta(): { name: string; version: string; packageDir: string } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgPath = path.resolve(here, '..', 'package.json');
  const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string };
  return {
    name: String(raw.name ?? CLI_PACKAGE_NAME),
    version: String(raw.version ?? '0.1.0'),
    packageDir: path.dirname(pkgPath),
  };
}

export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  const m = SEMVER_REGEX.exec(trimmed);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  };
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease.localeCompare(b.prerelease);
}

export function validateSemverTarget(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) {
    return { ok: false, error: 'Invalid --version target: must be a non-empty SemVer (e.g. 0.2.0) or "latest".' };
  }
  if (trimmed === 'latest') {
    return { ok: true, value: 'latest' };
  }
  const m = SEMVER_REGEX.exec(trimmed);
  if (!m) {
    return {
      ok: false,
      error: `Invalid --version value '${trimmed}': expected strict SemVer (X.Y.Z or X.Y.Z-pre.1) or 'latest'.`,
    };
  }
  const normalized = `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ''}`;
  return { ok: true, value: normalized };
}

export function validateRegistryUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: `Invalid --registry URL '${trimmed}': only http:// and https:// protocols are supported.` };
    }
    return { ok: true, url: parsed.toString().replace(/\/+$/, '') };
  } catch {
    return { ok: false, error: `Invalid --registry URL '${trimmed}': could not parse URL.` };
  }
}

export function validatePackageManager(raw: string): { ok: true; pm: SupportedPackageManager } | { ok: false; error: string } {
  const normalized = raw.trim().toLowerCase();
  if ((SUPPORTED_PACKAGE_MANAGERS as readonly string[]).includes(normalized)) {
    return { ok: true, pm: normalized as SupportedPackageManager };
  }
  return {
    ok: false,
    error: `Unsupported package manager '${raw}'. Supported values: ${SUPPORTED_PACKAGE_MANAGERS.join(', ')}.`,
  };
}

function resolveRealPathSafe(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function hasWorkspaceRootMarker(dir: string): string | null {
  let current = path.resolve(dir);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml')) || fs.existsSync(path.join(current, '.git'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function isInsideNodeModules(p: string): boolean {
  const segments = p.split(path.sep);
  return segments.includes('node_modules');
}

export function detectInstallMethod(opts: {
  argv1?: string;
  packageDir: string;
  resolvedBinPath?: string;
  env?: NodeJS.ProcessEnv;
  pmOverride?: SupportedPackageManager;
}): InstallDetection {
  const env = opts.env ?? process.env;
  const resolvedPkgDir = resolveRealPathSafe(opts.packageDir);
  const resolvedBin = opts.resolvedBinPath ?? (opts.argv1 ? resolveRealPathSafe(opts.argv1) : resolvedPkgDir);
  const lowerBin = resolvedBin.toLowerCase();
  const lowerPkg = resolvedPkgDir.toLowerCase();
  const userAgent = String(env.npm_config_user_agent ?? '').toLowerCase();
  const execPath = String(env.npm_execpath ?? '').toLowerCase();

  // 1. Safe local-checkout / linked workspace guard (even if --pm was passed):
  // An installed tarball lives inside node_modules/@ftpsofts/panel-suite-cli; a monorepo checkout does not.
  if (!isInsideNodeModules(resolvedPkgDir)) {
    const repoRoot = hasWorkspaceRootMarker(resolvedPkgDir);
    if (repoRoot) {
      return {
        method: 'local-checkout',
        resolvedPath: resolvedPkgDir,
        reason: `CLI package resides directly in workspace/git checkout (${repoRoot}) outside node_modules.`,
      };
    }
  }

  // 2. Ephemeral runner detection (npx / pnpx / bunx) unless user explicitly pinned --pm
  if (!opts.pmOverride) {
    if (lowerPkg.includes('_npx') || lowerBin.includes('_npx') || execPath.includes('npx')) {
      return {
        method: 'ephemeral',
        ephemeralRunner: 'npx',
        resolvedPath: resolvedBin,
        reason: 'Detected ephemeral execution via npx cache (_npx).',
      };
    }
    if (lowerPkg.includes('dlx') || lowerBin.includes('dlx') || execPath.includes('pnpx')) {
      return {
        method: 'ephemeral',
        ephemeralRunner: 'pnpx',
        resolvedPath: resolvedBin,
        reason: 'Detected ephemeral execution via pnpm dlx / pnpx.',
      };
    }
    if (lowerPkg.includes('bunx') || lowerBin.includes('bunx') || env.BUN_INSTALL_CACHE_HIT === '1') {
      return {
        method: 'ephemeral',
        ephemeralRunner: 'bunx',
        resolvedPath: resolvedBin,
        reason: 'Detected ephemeral execution via bunx.',
      };
    }
  }

  // 3. Explicit package manager override
  if (opts.pmOverride) {
    return {
      method: opts.pmOverride,
      resolvedPath: resolvedBin,
      reason: `Using explicitly selected package manager '${opts.pmOverride}'.`,
    };
  }

  // 4. Auto-detect global package manager from install path and env metadata
  const bunInstall = env.BUN_INSTALL ? resolveRealPathSafe(env.BUN_INSTALL).toLowerCase() : '';
  if (
    (bunInstall && (lowerBin.startsWith(bunInstall) || lowerPkg.startsWith(bunInstall))) ||
    lowerBin.includes(`${path.sep}.bun${path.sep}`) ||
    lowerPkg.includes(`${path.sep}.bun${path.sep}`) ||
    userAgent.startsWith('bun/')
  ) {
    return {
      method: 'bun',
      resolvedPath: resolvedBin,
      reason: 'Detected global Bun installation path/runtime.',
    };
  }

  const pnpmHome = env.PNPM_HOME ? resolveRealPathSafe(env.PNPM_HOME).toLowerCase() : '';
  if (
    (pnpmHome && (lowerBin.startsWith(pnpmHome) || lowerPkg.startsWith(pnpmHome))) ||
    lowerBin.includes('.pnpm') ||
    lowerPkg.includes('.pnpm') ||
    userAgent.startsWith('pnpm/') ||
    execPath.includes('pnpm')
  ) {
    return {
      method: 'pnpm',
      resolvedPath: resolvedBin,
      reason: 'Detected global pnpm installation path/user-agent.',
    };
  }

  if (
    lowerBin.includes(`${path.sep}yarn${path.sep}`) ||
    lowerBin.includes(`${path.sep}.yarn${path.sep}`) ||
    lowerPkg.includes(`${path.sep}.yarn${path.sep}`) ||
    userAgent.startsWith('yarn/') ||
    execPath.includes('yarn')
  ) {
    return {
      method: 'yarn',
      resolvedPath: resolvedBin,
      reason: 'Detected global Yarn installation path/user-agent.',
    };
  }

  return {
    method: 'npm',
    resolvedPath: resolvedBin,
    reason: 'Defaulted to global npm installation.',
  };
}

export function buildUpdateCommand(
  pm: SupportedPackageManager,
  targetVersion: string,
  registryUrl?: string,
): { bin: SupportedPackageManager; args: string[] } {
  const pkgSpec = `${CLI_PACKAGE_NAME}@${targetVersion}`;
  const customRegistry = registryUrl && registryUrl !== DEFAULT_NPM_REGISTRY ? registryUrl : undefined;

  switch (pm) {
    case 'npm':
      return {
        bin: 'npm',
        args: ['install', '-g', pkgSpec, ...(customRegistry ? ['--registry', customRegistry] : [])],
      };
    case 'pnpm':
      return {
        bin: 'pnpm',
        args: ['add', '-g', pkgSpec, ...(customRegistry ? ['--registry', customRegistry] : [])],
      };
    case 'bun':
      return {
        bin: 'bun',
        args: ['add', '-g', pkgSpec, ...(customRegistry ? ['--registry', customRegistry] : [])],
      };
    case 'yarn':
      return {
        bin: 'yarn',
        args: ['global', 'add', pkgSpec, ...(customRegistry ? ['--registry', customRegistry] : [])],
      };
  }
}

export function formatCommandLine(bin: string, args: string[]): string {
  return [bin, ...args].join(' ');
}

function defaultExecRunner(bin: string, args: string[], cwd: string): ExecRunnerResult {
  try {
    const out = execFileSync(bin, args, {
      cwd,
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { exitCode: 0, stdout: String(out ?? '').trim(), stderr: '' };
  } catch (err: any) {
    return {
      exitCode: typeof err?.status === 'number' ? err.status : 1,
      stdout: String(err?.stdout ?? '').trim(),
      stderr: String(err?.stderr ?? err?.message ?? 'Unknown execution error').trim(),
      errorCode: typeof err?.code === 'string' ? err.code : undefined,
    };
  }
}

interface RegistryMetadata {
  latestVersion: string;
  versions: Set<string>;
}

async function fetchRegistryMetadata(
  registryUrl: string,
  fetchImpl: FetchLike,
): Promise<{ ok: true; data: RegistryMetadata } | { ok: false; error: string }> {
  const endpoint = `${registryUrl}/${CLI_PACKAGE_NAME}`;
  try {
    const resp = await fetchImpl(endpoint, {
      headers: {
        Accept: 'application/vnd.npm.install-v1+json, application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      return {
        ok: false,
        error: `Registry lookup failed (${resp.status} ${resp.statusText}) for ${endpoint}.`,
      };
    }
    const payload = (await resp.json()) as {
      'dist-tags'?: Record<string, string>;
      versions?: Record<string, unknown>;
    };
    const latest = payload['dist-tags']?.latest;
    const versions = new Set(Object.keys(payload.versions ?? {}));
    if (!latest || !parseSemver(latest)) {
      return {
        ok: false,
        error: `Registry metadata at ${endpoint} did not contain a valid dist-tags.latest SemVer.`,
      };
    }
    return { ok: true, data: { latestVersion: latest, versions } };
  } catch (err: any) {
    const msg = err?.name === 'TimeoutError' ? 'request timed out after 8s' : String(err?.message ?? err);
    return {
      ok: false,
      error: `Unable to reach registry ${registryUrl} (${msg}). Verify network connectivity or pass --registry <url>.`,
    };
  }
}

export function checkProjectCompatibility(
  cwd: string,
  targetVersion: string,
  invokedBin: InvokedCliBin,
): string[] {
  const parsedTarget = parseSemver(targetVersion);
  if (!parsedTarget) return [];

  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) return [];

  let pkgJson: Record<string, any>;
  try {
    pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, any>;
  } catch {
    return [];
  }

  const warnings: string[] = [];
  const mismatched: string[] = [];
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = pkgJson[section] as Record<string, unknown> | undefined;
    if (!deps || typeof deps !== 'object') continue;
    for (const [depName, rawRange] of Object.entries(deps)) {
      if (!depName.startsWith('@ftpsofts/panel-suite-') || depName === CLI_PACKAGE_NAME) continue;
      const versionMatch = /(\d+)\.(\d+)\.(\d+)/.exec(String(rawRange));
      if (!versionMatch) continue;
      const depMajor = Number(versionMatch[1]);
      if (depMajor !== parsedTarget.major) {
        mismatched.push(`${depName}@${String(rawRange)}`);
      }
    }
  }

  if (mismatched.length > 0) {
    warnings.push(
      `Compatibility notice: CLI target ${targetVersion} has major version ${parsedTarget.major}, which differs from installed project packages (${mismatched.join(', ')}). Run '${invokedBin} upgrade .' and verify '${invokedBin} manifest:check .' after updating.`,
    );
  }
  return warnings;
}

export async function runUpdateAsync(opts: UpdateOptions): Promise<UpdateCommandResult> {
  const cwd = opts.cwd ?? process.cwd();
  const deps = opts.deps ?? {};
  const invokedBin = detectInvokedBin(opts.argv1);
  const pkgMeta = readCliPackageMeta();
  const currentVersion = deps.currentVersion ?? pkgMeta.version;
  const packageDir = deps.packageDir ?? pkgMeta.packageDir;
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const execRunner = deps.execRunner ?? defaultExecRunner;

  let pmOverride: SupportedPackageManager | undefined;
  if (opts.pm !== undefined) {
    const pmValidation = validatePackageManager(opts.pm);
    if (!pmValidation.ok) {
      return formatError(opts.json, pmValidation.error);
    }
    pmOverride = pmValidation.pm;
  }

  let registryUrl = DEFAULT_NPM_REGISTRY;
  if (opts.registry !== undefined) {
    const regValidation = validateRegistryUrl(opts.registry);
    if (!regValidation.ok) {
      return formatError(opts.json, regValidation.error);
    }
    registryUrl = regValidation.url;
  }

  let requestedVersion: string | undefined;
  if (opts.version !== undefined) {
    const verValidation = validateSemverTarget(opts.version);
    if (!verValidation.ok) {
      return formatError(opts.json, verValidation.error);
    }
    requestedVersion = verValidation.value;
  }

  const installInfo = detectInstallMethod({
    argv1: opts.argv1,
    packageDir,
    resolvedBinPath: deps.resolvedBinPath,
    env,
    pmOverride,
  });

  if (installInfo.method === 'local-checkout') {
    const payload = {
      status: 'local-checkout',
      updated: false,
      invoked_bin: invokedBin,
      current_version: currentVersion,
      install_method: installInfo.method,
      resolved_path: installInfo.resolvedPath,
      remediation: 'git pull && pnpm -r build',
      message: `Running from local workspace checkout (${installInfo.resolvedPath}). Skipping global registry overwrite; update via: git pull && pnpm -r build`,
    };
    return {
      exitCode: 0,
      stdout: opts.json ? JSON.stringify(payload, null, 2) : payload.message,
      stderr: '',
    };
  }

  if (installInfo.method === 'ephemeral') {
    const runner = installInfo.ephemeralRunner ?? 'npx';
    const payload = {
      status: 'ephemeral-runner',
      updated: false,
      invoked_bin: invokedBin,
      current_version: currentVersion,
      install_method: installInfo.method,
      runner,
      remediation: `npm install -g ${CLI_PACKAGE_NAME}@latest`,
      message: `Running via ephemeral runner (${runner}). Global self-update was skipped; install globally with 'npm install -g ${CLI_PACKAGE_NAME}' or invoke '${runner} ${CLI_PACKAGE_NAME}@latest'.`,
    };
    return {
      exitCode: 0,
      stdout: opts.json ? JSON.stringify(payload, null, 2) : payload.message,
      stderr: '',
    };
  }

  const activePm: SupportedPackageManager = installInfo.method;
  const shouldFetchRegistry =
    Boolean(opts.check) ||
    !requestedVersion ||
    requestedVersion === 'latest';

  let latestVersion: string | null = null;
  let targetVersion = requestedVersion ?? currentVersion;

  if (shouldFetchRegistry) {
    const regResult = await fetchRegistryMetadata(registryUrl, fetchImpl);
    if (!regResult.ok) {
      const manual = formatCommandLine(
        buildUpdateCommand(activePm, requestedVersion ?? 'latest', registryUrl).bin,
        buildUpdateCommand(activePm, requestedVersion ?? 'latest', registryUrl).args,
      );
      return formatError(
        opts.json,
        `${regResult.error}\nManual update command once online: ${manual}`,
      );
    }
    latestVersion = regResult.data.latestVersion;
    if (!requestedVersion || requestedVersion === 'latest') {
      targetVersion = latestVersion;
    } else if (regResult.data.versions.size > 0 && !regResult.data.versions.has(requestedVersion)) {
      return formatError(
        opts.json,
        `Requested version '${requestedVersion}' was not found in registry ${registryUrl}.`,
      );
    }
  } else if (opts.version && !opts.dryRun && requestedVersion) {
    // When pinning an explicit version for a live install, also verify registry metadata if non-dry-run unless offline-fallback blocked:
    // Actually validateSemverTarget already guarantees safe SemVer; package manager enforces exact version existence during install.
    targetVersion = requestedVersion;
  }

  const cmp = compareSemver(targetVersion, currentVersion);
  const updateAvailable = cmp > 0;
  const isPinnedTarget = Boolean(requestedVersion && requestedVersion !== 'latest');
  const cmdSpec = buildUpdateCommand(activePm, targetVersion, registryUrl);
  const commandStr = formatCommandLine(cmdSpec.bin, cmdSpec.args);
  const compatibilityWarnings = checkProjectCompatibility(cwd, targetVersion, invokedBin);

  if (opts.check) {
    const payload = {
      status: updateAvailable ? 'update-available' : 'up-to-date',
      updated: false,
      invoked_bin: invokedBin,
      current_version: currentVersion,
      latest_version: latestVersion ?? targetVersion,
      target_version: targetVersion,
      update_available: updateAvailable,
      install_method: activePm,
      registry: registryUrl,
      planned_command: commandStr,
      compatibility_warnings: compatibilityWarnings,
    };
    const lines = [
      updateAvailable
        ? `Update available for ${CLI_PACKAGE_NAME}: ${currentVersion} -> ${targetVersion} (detected ${activePm}).`
        : `${CLI_PACKAGE_NAME} is up to date (${currentVersion}).`,
      ...(updateAvailable ? [`Run '${invokedBin} update' (or: ${commandStr})`] : []),
      ...compatibilityWarnings,
    ];
    return {
      exitCode: 0,
      stdout: opts.json ? JSON.stringify(payload, null, 2) : lines.join('\n'),
      stderr: '',
    };
  }

  if (!isPinnedTarget && !updateAvailable) {
    const payload = {
      status: 'up-to-date',
      updated: false,
      dry_run: Boolean(opts.dryRun),
      invoked_bin: invokedBin,
      current_version: currentVersion,
      latest_version: latestVersion ?? targetVersion,
      install_method: activePm,
      registry: registryUrl,
      planned_command: commandStr,
      compatibility_warnings: compatibilityWarnings,
    };
    return {
      exitCode: 0,
      stdout: opts.json
        ? JSON.stringify(payload, null, 2)
        : `${CLI_PACKAGE_NAME} is already up to date (${currentVersion}).`,
      stderr: '',
    };
  }

  if (opts.dryRun) {
    const payload = {
      status: 'dry-run',
      updated: false,
      dry_run: true,
      invoked_bin: invokedBin,
      current_version: currentVersion,
      target_version: targetVersion,
      install_method: activePm,
      registry: registryUrl,
      command: commandStr,
      args: cmdSpec.args,
      compatibility_warnings: compatibilityWarnings,
    };
    const lines = [
      `[dry-run] Would update ${CLI_PACKAGE_NAME} from ${currentVersion} to ${targetVersion} via ${activePm}:`,
      `  ${commandStr}`,
      ...compatibilityWarnings,
    ];
    return {
      exitCode: 0,
      stdout: opts.json ? JSON.stringify(payload, null, 2) : lines.join('\n'),
      stderr: '',
    };
  }

  const execRes = execRunner(cmdSpec.bin, cmdSpec.args, cwd);
  if (execRes.exitCode !== 0) {
    const isPerm = execRes.errorCode === 'EACCES' || execRes.errorCode === 'EPERM' || /EACCES|permission denied/i.test(execRes.stderr);
    const rollbackCmd = formatCommandLine(
      buildUpdateCommand(activePm, currentVersion, registryUrl).bin,
      buildUpdateCommand(activePm, currentVersion, registryUrl).args,
    );
    const detail = isPerm
      ? `Permission error (${execRes.errorCode ?? 'EACCES'}) running '${commandStr}'. Fix global prefix ownership or use a user-scoped Node manager (nvm/fnm/corepack), then retry.`
      : `Failed to update ${CLI_PACKAGE_NAME} (exit ${execRes.exitCode}) running '${commandStr}': ${execRes.stderr || 'unknown error'}.`;
    return formatError(
      opts.json,
      `${detail}\nRollback/pin command: ${rollbackCmd}`,
    );
  }

  const payload = {
    status: 'updated',
    updated: true,
    invoked_bin: invokedBin,
    previous_version: currentVersion,
    target_version: targetVersion,
    install_method: activePm,
    registry: registryUrl,
    command: commandStr,
    compatibility_warnings: compatibilityWarnings,
  };
  const lines = [
    `Updated ${CLI_PACKAGE_NAME} from ${currentVersion} to ${targetVersion} via ${activePm} (both 'panel-suite' and 'psuite' updated).`,
    ...compatibilityWarnings,
  ];
  return {
    exitCode: 0,
    stdout: opts.json ? JSON.stringify(payload, null, 2) : lines.join('\n'),
    stderr: '',
  };
}

function formatError(jsonMode: boolean | undefined, message: string): UpdateCommandResult {
  if (jsonMode) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: JSON.stringify({ status: 'error', updated: false, error: message }, null, 2),
    };
  }
  return {
    exitCode: 1,
    stdout: '',
    stderr: message,
  };
}
