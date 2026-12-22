import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface InitOptions {
  targetDir: string;
  panelId?: string;
  force?: boolean;
  dryRun?: boolean;
}

export interface MakeResourceOptions {
  targetDir: string;
  name: string;
  force?: boolean;
  dryRun?: boolean;
}

function writeSafe(filePath: string, content: string, opts: { force?: boolean; dryRun?: boolean }, logs: string[]): boolean {
  const exists = fs.existsSync(filePath);
  if (exists && !opts.force) {
    logs.push(`SKIP (exists; pass --force to overwrite): ${filePath}`);
    return false;
  }
  if (opts.dryRun) {
    logs.push(`DRY-RUN write: ${filePath}`);
    return true;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  logs.push(`${exists ? 'OVERWRITE' : 'CREATE'}: ${filePath}`);
  return true;
}

export function runInit(opts: InitOptions): CliResult {
  const logs: string[] = [];
  const panelId = opts.panelId ?? 'admin';
  const cfgPath = path.join(opts.targetDir, 'config', 'panel-suite.json');
  const cfg = JSON.stringify(
    {
      panel_id: panelId,
      protocol_version: '1.0.0',
      ui_host: 'react',
      component_pack: '@panel-suite/components-react-shadcn',
      state_store: 'database',
    },
    null,
    2,
  ) + '\n';

  writeSafe(cfgPath, cfg, opts, logs);
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runMakeResource(opts: MakeResourceOptions): CliResult {
  const logs: string[] = [];
  const cleanName = opts.name.replace(/[^A-Za-z0-9]/g, '');
  if (!cleanName) {
    return { exitCode: 1, stdout: '', stderr: 'Invalid resource name.' };
  }
  const slug = cleanName.toLowerCase() + 's';
  const phpPath = path.join(opts.targetDir, 'app', 'PanelSuite', 'Resources', `${cleanName}Resource.php`);
  const content = `<?php

declare(strict_types=1);

namespace App\\PanelSuite\\Resources;

use PanelSuite\\Core\\Schema\\ColumnDefinition;
use PanelSuite\\Core\\Schema\\FieldDefinition;
use PanelSuite\\Core\\Schema\\ResourceDefinition;

final class ${cleanName}Resource
{
    public static function make(): ResourceDefinition
    {
        return new ResourceDefinition(
            slug: '${slug}',
            label: '${cleanName}',
            pluralLabel: '${cleanName}s',
            table: '${slug}',
            fields: [
                new FieldDefinition(name: 'name', label: 'Name', type: 'text', required: true),
            ],
            columns: [
                new ColumnDefinition(name: 'name', label: 'Name', sortable: true, searchable: true),
            ],
            searchableColumns: ['name'],
            sortableColumns: ['id', 'name'],
        );
    }
}
`;
  const wrote = writeSafe(phpPath, content, opts, logs);
  if (!wrote && !opts.dryRun && fs.existsSync(phpPath) && !opts.force) {
    return { exitCode: 1, stdout: logs.join('\n'), stderr: `Refusing to overwrite existing resource without --force: ${phpPath}` };
  }
  return { exitCode: 0, stdout: logs.join('\n'), stderr: '' };
}

export function runDoctor(targetDir: string): CliResult {
  const phpVersion = (() => {
    try {
      return execFileSync('php', ['-r', 'echo PHP_VERSION;'], { encoding: 'utf8' }).trim();
    } catch {
      return 'NOT_FOUND';
    }
  })();

  const hasConfig = fs.existsSync(path.join(targetDir, 'config', 'panel-suite.json'));
  const report = {
    panel_suite_cli: '0.1.0',
    node_version: process.version,
    php_version: phpVersion,
    config_present: hasConfig,
    redacted_env_keys: Object.keys(process.env).filter((k) => /KEY|SECRET|TOKEN|PASS/i.test(k)).length,
  };
  return { exitCode: 0, stdout: JSON.stringify(report, null, 2), stderr: '' };
}

export function runCli(argv: string[], cwd: string = process.cwd()): CliResult {
  const cmd = argv[0];
  const flags = new Set(argv.slice(1).filter((a) => a.startsWith('--')));
  const positional = argv.slice(1).filter((a) => !a.startsWith('--'));
  const force = flags.has('--force');
  const dryRun = flags.has('--dry-run');

  switch (cmd) {
    case 'init':
      return runInit({ targetDir: positional[0] ?? cwd, force, dryRun });
    case 'make:resource':
      if (!positional[0]) {
        return { exitCode: 1, stdout: '', stderr: 'Usage: panel-suite make:resource <Name> [targetDir] [--force] [--dry-run]' };
      }
      return runMakeResource({ targetDir: positional[1] ?? cwd, name: positional[0], force, dryRun });
    case 'doctor':
      return runDoctor(positional[0] ?? cwd);
    default:
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Commands: panel-suite init [dir] | make:resource <Name> [dir] | doctor [dir]',
      };
  }
}
