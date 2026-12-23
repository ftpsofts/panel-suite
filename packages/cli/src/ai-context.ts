import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeFileSafe, type SafeWriteOptions } from './filesafe.js';
import type { SupportedLanguage, SupportedUiHost } from './scaffolder.js';

export interface AiContextDocument {
  schema_version: '1.0.0';
  generated_from_lockfile_hash: string;
  runtime: {
    language: SupportedLanguage;
    runtime_id: string;
    runtime_version: string;
    framework_id: string;
    framework_version: string;
  };
  installed_packages: Array<{ name: string; version: string; license: string }>;
  selected_ui_host: SupportedUiHost;
  component_mappings: Record<string, string>;
  allowed_overrides: string[];
  public_api_signatures: Array<{ symbol: string; signature: string; doc_summary: string }>;
  policy_constraints: string[];
  supported_features: string[];
}

export function computeLockfileHash(targetDir: string): string {
  const hash = crypto.createHash('sha256');
  const candidateFiles = [
    'config/panel-suite.json',
    'config/panel-suite.manifest.json',
    'package.json',
    'pnpm-lock.yaml',
    'composer.json',
    'composer.lock',
    'pyproject.toml',
    'uv.lock',
  ];
  for (const rel of candidateFiles) {
    const abs = path.join(targetDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      hash.update(rel + '\0');
      hash.update(fs.readFileSync(abs));
    }
  }
  return hash.digest('hex');
}

function readJsonIfExists(filePath: string): Record<string, any> | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
}

function inspectInstalledPackages(targetDir: string, cfg: Record<string, any> | null): Array<{ name: string; version: string; license: string }> {
  const out: Array<{ name: string; version: string; license: string }> = [];
  const seen = new Set<string>();
  const add = (name: string, version: string, license: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ name, version, license });
  };

  const pkgJson = readJsonIfExists(path.join(targetDir, 'package.json'));
  if (pkgJson) {
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const [dep, rawVer] of Object.entries((pkgJson[section] ?? {}) as Record<string, string>)) {
        let license = dep.includes('wordpress') ? 'GPL-2.0-or-later' : 'MIT';
        let version = String(rawVer);
        const nmPkg = readJsonIfExists(path.join(targetDir, 'node_modules', dep, 'package.json'));
        if (nmPkg) {
          if (nmPkg.version) version = String(nmPkg.version);
          if (nmPkg.license) license = String(nmPkg.license);
        }
        add(dep, version, license);
      }
    }
  }

  const composerJson = readJsonIfExists(path.join(targetDir, 'composer.json'));
  if (composerJson) {
    for (const section of ['require', 'require-dev']) {
      for (const [dep, rawVer] of Object.entries((composerJson[section] ?? {}) as Record<string, string>)) {
        if (dep === 'php' || dep.startsWith('ext-')) continue;
        add(dep, String(rawVer), dep.includes('wordpress') ? 'GPL-2.0-or-later' : 'MIT');
      }
    }
  }

  if (cfg?.component_pack && !seen.has(String(cfg.component_pack))) {
    add(String(cfg.component_pack), '0.1.0', 'MIT');
  }
  if (!seen.has('@ftpsofts/panel-suite-ui-core') && (cfg?.ui_host ?? 'html') !== 'html') {
    add('@ftpsofts/panel-suite-ui-core', '0.1.0', 'MIT');
  }
  if (out.length === 0) {
    add('@ftpsofts/panel-suite-ui-html', '0.1.0', 'MIT');
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function publicApiSignaturesForLanguage(lang: SupportedLanguage, uiHost: SupportedUiHost): Array<{ symbol: string; signature: string; doc_summary: string }> {
  const sigs: Array<{ symbol: string; signature: string; doc_summary: string }> = [];
  if (lang === 'php') {
    sigs.push(
      { symbol: 'PanelDispatcher::dispatch', signature: '(RequestContext $ctx, array $envelope): array', doc_summary: 'Execute intent transactionally with CAS, idempotency, and RFC 6902 diff.' },
      { symbol: 'ResourceDefinition::__construct', signature: '(string $slug, string $label, string $pluralLabel, string $table, array $fields, array $columns)', doc_summary: 'Declare schema resource fields, writable allowlist, and table columns.' },
      { symbol: 'ExtensionHookRegistry::registerContract', signature: '(PanelPluginContract $plugin): self', doc_summary: 'Validate SemVer ranges and topologically register a third-party plugin.' },
    );
  } else if (lang === 'typescript') {
    sigs.push(
      { symbol: 'PanelDispatcher.dispatch', signature: '(ctx: RequestContext, envelope: Record<string, unknown>) => Promise<Record<string, unknown>>', doc_summary: 'Execute intent with RequestContext, CAS, and idempotency ledger.' },
      { symbol: 'PluginManager.register', signature: '(plugin: PanelPluginContract) => PluginManager', doc_summary: 'Validate plugin manifest SemVer ranges and detect collisions/cycles.' },
      { symbol: 'DraftReconciler.recordLocalEdit', signature: '(nodeId: string, value: unknown) => number', doc_summary: 'Track active draft edits and preserve IME state across patches.' },
    );
  } else {
    sigs.push(
      { symbol: 'PanelDispatcher.dispatch', signature: '(ctx: RequestContext, envelope: dict[str, Any]) -> dict[str, Any]', doc_summary: 'Execute protocol intent using explicit immutable RequestContext.' },
      { symbol: 'PluginManager.register', signature: '(plugin: PanelPluginContract) -> PluginManager', doc_summary: 'Validate SemVer compatibility and topologically sort plugin hooks.' },
    );
  }
  if (uiHost === 'react' || uiHost === 'vue' || uiHost === 'svelte' || uiHost === 'angular') {
    const fnName = uiHost === 'react' ? 'definePanelUI' : uiHost === 'vue' ? 'definePanelUI' : uiHost === 'svelte' ? 'definePanelUI' : 'definePanelUI';
    sigs.push({
      symbol: `@ftpsofts/panel-suite-ui-${uiHost}.${fnName}`,
      signature: '(pack: ComponentPack) => ComponentPack',
      doc_summary: `Validate and freeze required ${uiHost} UI component adapters without runtime eval().`,
    });
  }
  sigs.push(
    {
      symbol: 'psuite / panel-suite update',
      signature: '[--check] [--dry-run] [--version <semver>] [--pm <npm|pnpm|yarn|bun>] [--registry <url>] [--json]',
      doc_summary: 'Self-update the @ftpsofts/panel-suite-cli global binary (panel-suite & psuite) via detected package manager.',
    },
    {
      symbol: 'psuite / panel-suite upgrade',
      signature: '[dir] [--dry-run] [--force]',
      doc_summary: 'Reconcile consumer project config/panel-suite.json, manifests, and AI context without touching global CLI.',
    },
  );
  return sigs;
}

export function buildAiContext(targetDir: string): AiContextDocument {
  const cfg = readJsonIfExists(path.join(targetDir, 'config', 'panel-suite.json'));
  const pkgJson = readJsonIfExists(path.join(targetDir, 'package.json'));
  const composerJson = readJsonIfExists(path.join(targetDir, 'composer.json'));

  const language: SupportedLanguage =
    cfg?.language === 'php' || cfg?.language === 'python' || cfg?.language === 'typescript'
      ? cfg.language
      : composerJson
        ? 'php'
        : 'typescript';
  const selectedUiHost: SupportedUiHost =
    ['html', 'react', 'vue', 'svelte', 'angular'].includes(String(cfg?.ui_host ?? ''))
      ? (cfg!.ui_host as SupportedUiHost)
      : 'html';

  const runtimeVersion =
    language === 'php'
      ? (() => {
          try {
            return execFileSync('php', ['-r', 'echo PHP_VERSION;'], { encoding: 'utf8' }).trim();
          } catch {
            return '8.4.1';
          }
        })()
      : language === 'python'
        ? '3.14'
        : process.version.replace(/^v/, '');

  const frameworkId =
    language === 'php'
      ? composerJson?.require?.['laravel/framework']
        ? 'laravel'
        : composerJson?.require?.['symfony/framework-bundle']
          ? 'symfony'
          : 'php-core'
      : language === 'python'
        ? 'django-or-flask'
        : pkgJson?.dependencies?.['fastify']
          ? 'fastify'
          : 'node-core';

  const componentMappings: Record<string, string> = {};
  const rawMappings = (cfg?.component_mappings ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(rawMappings)) {
    componentMappings[k] = String(v);
  }
  if (Object.keys(componentMappings).length === 0 && cfg?.component_pack) {
    componentMappings['ps:table'] = `${String(cfg.component_pack)}#TableView`;
    componentMappings['ps:form'] = `${String(cfg.component_pack)}#FormContainer`;
    componentMappings['ps:field'] = `${String(cfg.component_pack)}#FieldControl`;
  }

  return {
    schema_version: '1.0.0',
    generated_from_lockfile_hash: computeLockfileHash(targetDir),
    runtime: {
      language,
      runtime_id: language === 'php' ? 'php-cli-fpm' : language === 'python' ? 'python-3' : 'nodejs',
      runtime_version: runtimeVersion,
      framework_id: frameworkId,
      framework_version: '1.0.0',
    },
    installed_packages: inspectInstalledPackages(targetDir, cfg),
    selected_ui_host: selectedUiHost,
    component_mappings: componentMappings,
    allowed_overrides: Array.isArray(cfg?.allowed_overrides) ? cfg.allowed_overrides.map(String) : ['ps:table', 'ps:form', 'ps:field'],
    public_api_signatures: publicApiSignaturesForLanguage(language, selectedUiHost),
    policy_constraints: [
      'Deny-by-default authorization per record, field, action, and export/download job.',
      'Pass immutable RequestContext explicitly; zero mutable process globals (ADR-0002).',
      'Render canonical {raw, display} strings verbatim without browser Intl reformatting.',
      'Zero client eval(), new Function(), or arbitrary unallowlisted dynamic UI imports (ADR-0001).',
      'Consume ONLY packages listed in installed_packages and component_mappings.',
    ],
    supported_features: [
      'PS-PANELS-001',
      'PS-RES-001',
      'PS-FORMS-001',
      'PS-TABLES-001',
      'PS-ACTIONS-001',
      'PS-SEC-001',
      'PS-PROTO-001',
      'PS-PROTO-002',
      'PS-PROTO-003',
      'PS-DX-001',
    ],
  };
}

export function renderAgentsMd(doc: AiContextDocument): string {
  const pkgLines = doc.installed_packages.map((p) => `- \`${p.name}@${p.version}\` (${p.license})`).join('\n');
  const mapLines = Object.entries(doc.component_mappings)
    .map(([k, v]) => `- \`${k}\` -> \`${v}\``)
    .join('\n') || '- *(none configured)*';
  const sigLines = doc.public_api_signatures
    .map((s) => `- \`${s.signature.startsWith('(') ? `${s.symbol}${s.signature}` : `${s.symbol} ${s.signature}`}\`: ${s.doc_summary}`)
    .join('\n');
  const policyLines = doc.policy_constraints.map((c) => `- ${c}`).join('\n');

  return `# AGENTS.md — Generated Panel Suite Context

- **Schema Version:** \`${doc.schema_version}\`
- **Lockfile Hash:** \`${doc.generated_from_lockfile_hash}\`
- **Runtime:** \`${doc.runtime.language}\` (\`${doc.runtime.runtime_id}@${doc.runtime.runtime_version}\`, \`${doc.runtime.framework_id}\`)
- **Selected UI Host:** \`${doc.selected_ui_host}\`

## Installed Packages & Licenses
${pkgLines}

## Verified Component Mappings
${mapLines}

## Public SDK Signatures
${sigLines}

## CLI Aliases & Updating
- Invoke either \`psuite\` or \`panel-suite\` (both aliases ship in \`@ftpsofts/panel-suite-cli\`).
- Update the CLI binary via \`psuite update\` (or \`panel-suite update --check\`).
- Reconcile project config/manifests/AI context via \`psuite upgrade .\` (or \`panel-suite upgrade .\`).

## Non-Negotiable Constraints
${policyLines}
`;
}

export function runAiContext(
  targetDir: string,
  opts: SafeWriteOptions & { ide?: string },
): { exitCode: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const doc = buildAiContext(targetDir);
  const jsonContent = JSON.stringify(doc, null, 2) + '\n';
  const agentsContent = renderAgentsMd(doc);

  // Generated AI context files overwrite cleanly only with --force or when absent/unchanged;
  // for ai:context regeneration, allow updating AGENTS.md only when forced or absent.
  const r1 = writeFileSafe(path.join(targetDir, '.panel-suite-ai-context.json'), jsonContent, { ...opts, force: opts.force ?? true }, logs);
  const r2 = writeFileSafe(path.join(targetDir, 'AGENTS.md'), agentsContent, opts, logs);

  if (opts.ide === 'cursor') {
    const r3 = writeFileSafe(
      path.join(targetDir, '.cursor', 'rules', 'panel-suite.mdc'),
      `---\ndescription: Panel Suite verified context (${doc.selected_ui_host})\n---\n\n${agentsContent}`,
      opts,
      logs,
    );
    if (r3.action === 'conflict') {
      return { exitCode: 1, stdout: logs.join('\n'), stderr: 'Refusing to overwrite modified IDE rule without --force.' };
    }
  } else if (opts.ide === 'vscode' || opts.ide === 'claude') {
    const rel = opts.ide === 'vscode' ? path.join('.vscode', 'panel-suite-rules.md') : 'CLAUDE.md';
    const r3 = writeFileSafe(path.join(targetDir, rel), agentsContent, opts, logs);
    if (r3.action === 'conflict') {
      return { exitCode: 1, stdout: logs.join('\n'), stderr: `Refusing to overwrite modified ${rel} without --force.` };
    }
  }

  if (r1.action === 'conflict' || r2.action === 'conflict') {
    return {
      exitCode: 1,
      stdout: logs.join('\n'),
      stderr: 'Refusing to overwrite existing AGENTS.md without --force.',
    };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runAiCheck(targetDir: string): { exitCode: number; stdout: string; stderr: string } {
  const ctxPath = path.join(targetDir, '.panel-suite-ai-context.json');
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  if (!fs.existsSync(ctxPath)) {
    return { exitCode: 1, stdout: '', stderr: `Missing AI context file: ${ctxPath}. Run 'panel-suite ai:context'.` };
  }
  if (!fs.existsSync(agentsPath)) {
    return { exitCode: 1, stdout: '', stderr: `Missing AGENTS.md in ${targetDir}. Run 'panel-suite ai:context'.` };
  }

  const rawText = fs.readFileSync(ctxPath, 'utf8');
  if (/BEGIN PRIVATE KEY|AWS_SECRET_ACCESS_KEY|PASSWORD=|API_SECRET=/i.test(rawText)) {
    return { exitCode: 1, stdout: '', stderr: 'AI context contains forbidden secret-like material.' };
  }

  const doc = JSON.parse(rawText) as AiContextDocument;
  const requiredKeys = [
    'schema_version',
    'generated_from_lockfile_hash',
    'runtime',
    'installed_packages',
    'selected_ui_host',
    'component_mappings',
    'allowed_overrides',
    'public_api_signatures',
    'policy_constraints',
    'supported_features',
  ];
  for (const k of requiredKeys) {
    if (!(k in doc)) {
      return { exitCode: 1, stdout: '', stderr: `AI context missing required field: ${k}` };
    }
  }
  if (doc.schema_version !== '1.0.0' || !/^[0-9a-f]{64}$/.test(doc.generated_from_lockfile_hash)) {
    return { exitCode: 1, stdout: '', stderr: 'AI context has invalid schema_version or lockfile hash.' };
  }

  const currentHash = computeLockfileHash(targetDir);
  if (doc.generated_from_lockfile_hash !== currentHash) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Stale AI context: expected lockfile hash ${currentHash}, found ${doc.generated_from_lockfile_hash}. Run 'panel-suite ai:context --force'.`,
    };
  }

  // Verify every mapped UI component points to an installed package and allowed override
  const installedSet = new Set(doc.installed_packages.map((p) => p.name));
  const pkgJson = readJsonIfExists(path.join(targetDir, 'package.json'));
  const declaredDeps = new Set<string>([
    ...Object.keys((pkgJson?.dependencies ?? {}) as object),
    ...Object.keys((pkgJson?.devDependencies ?? {}) as object),
    ...installedSet,
  ]);

  const invalidMappings: string[] = [];
  for (const [compKey, target] of Object.entries(doc.component_mappings ?? {})) {
    const pkgName = String(target).split('#')[0]!;
    if (!declaredDeps.has(pkgName)) {
      invalidMappings.push(`${compKey} -> ${target} (package '${pkgName}' is not installed/registered)`);
    }
    if (doc.allowed_overrides.length > 0 && !doc.allowed_overrides.includes(compKey)) {
      invalidMappings.push(`${compKey} -> not listed in allowed_overrides`);
    }
  }
  if (invalidMappings.length > 0) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Invalid or unregistered AI component mappings:\n- ${invalidMappings.join('\n- ')}`,
    };
  }

  return {
    exitCode: 0,
    stdout: `AI context valid (hash=${currentHash}, host=${doc.selected_ui_host}, packages=${doc.installed_packages.length}, mappings=${Object.keys(doc.component_mappings).length}).`,
    stderr: '',
  };
}
