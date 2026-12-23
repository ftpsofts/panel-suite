import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli, runCliAsync } from './cli.js';

describe('@ftpsofts/panel-suite-cli (M7 full ecosystem)', () => {
  it('supports init, make:*, diff-safe overwrite protection, --dry-run, and --force', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-cli-test-'));
    try {
      const dry = runCli(['init', tmp, '--dry-run']);
      expect(dry.exitCode).toBe(0);
      expect(dry.stdout).toMatch(/DRY-RUN/);
      expect(fs.existsSync(path.join(tmp, 'config', 'panel-suite.json'))).toBe(false);

      const initRes = runCli(['init', tmp, '--panel=ops', '--route-prefix=/ops-admin', '--ui-host=html', '--language=typescript']);
      expect(initRes.exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'config', 'panel-suite.json'))).toBe(true);

      expect(runCli(['make:resource', 'Invoice', tmp, '--language=php']).exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'app', 'PanelSuite', 'Resources', 'InvoiceResource.php'))).toBe(true);
      expect(runCli(['make:page', 'AuditOverview', tmp, '--language=typescript']).exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'src', 'panel-suite', 'pages', 'audit-overview.ts'))).toBe(true);
      expect(runCli(['make:widget', 'RevenueStats', tmp, '--kind=stats', '--language=python']).exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'panel_suite_app', 'widgets', 'revenue_stats.py'))).toBe(true);
      expect(runCli(['make:driver', 'JsonFlat', tmp]).exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'panel-suite-driver-json-flat', 'plugin.manifest.json'))).toBe(true);

      // Modify resource file -> repeat make:resource shows unified diff and refuses without --force
      const resFile = path.join(tmp, 'app', 'PanelSuite', 'Resources', 'InvoiceResource.php');
      fs.appendFileSync(resFile, '// user edit\n');
      const refused = runCli(['make:resource', 'Invoice', tmp, '--language=php']);
      expect(refused.exitCode).toBe(1);
      expect(refused.stdout).toContain('DIFF DETECTED');
      expect(refused.stderr).toMatch(/--force/);

      expect(runCli(['make:resource', 'Invoice', tmp, '--language=php', '--force']).exitCode).toBe(0);

      // Doctor redacts secrets and reports topology
      const oldSecret = process.env.PANEL_TEST_SECRET_TOKEN;
      process.env.PANEL_TEST_SECRET_TOKEN = 'super-secret-value-never-leak';
      try {
        const doc = runCli(['doctor', tmp]);
        expect(doc.exitCode).toBe(0);
        expect(doc.stdout).not.toContain('super-secret-value-never-leak');
        const parsed = JSON.parse(doc.stdout);
        expect(parsed.config_present).toBe(true);
        expect(parsed.diagnostics.redacted_sensitive_keys).toContain('PANEL_TEST_SECRET_TOKEN=<REDACTED>');
      } finally {
        if (oldSecret === undefined) delete process.env.PANEL_TEST_SECRET_TOKEN;
        else process.env.PANEL_TEST_SECRET_TOKEN = oldSecret;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('generates deterministic ai:context + AGENTS.md + Cursor rule and fails ai:check when stale or using unregistered UI libraries', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ai-test-'));
    try {
      expect(runCli(['init', tmp, '--ui-host=vue', '--language=typescript']).exitCode).toBe(0);
      expect(runCli(['manifest:sync', tmp]).exitCode).toBe(0);
      expect(runCli(['manifest:check', tmp]).exitCode).toBe(0);
      expect(runCli(['ai:context', tmp, '--ide=cursor']).exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'AGENTS.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmp, '.cursor', 'rules', 'panel-suite.mdc'))).toBe(true);
      expect(runCli(['ai:check', tmp]).exitCode).toBe(0);

      // Stale lockfile negative check: mutate config/panel-suite.json without regenerating ai:context
      const cfgPath = path.join(tmp, 'config', 'panel-suite.json');
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      cfg.route_prefix = '/mutated-prefix';
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
      const staleCheck = runCli(['ai:check', tmp]);
      expect(staleCheck.exitCode).toBe(1);
      expect(staleCheck.stderr).toMatch(/Stale AI context/);

      // Invalid / unregistered UI library mapping negative check fails manifest:check, build, and ai:check
      cfg.component_mappings['ps:date'] = 'uninstalled-ui-lib#EvilDate';
      cfg.allowed_overrides.push('ps:date');
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
      expect(runCli(['manifest:sync', tmp]).exitCode).toBe(0);
      const badManifest = runCli(['manifest:check', tmp]);
      expect(badManifest.exitCode).toBe(1);
      expect(badManifest.stderr).toMatch(/uninstalled-ui-lib/);
      expect(runCli(['ai:context', tmp, '--force']).exitCode).toBe(0);
      const badAi = runCli(['ai:check', tmp]);
      expect(badAi.exitCode).toBe(1);
      expect(badAi.stderr).toMatch(/uninstalled-ui-lib/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('runs standalone conformance:run on generated driver and supports clean upgrade', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-conf-test-'));
    try {
      expect(runCli(['init', tmp, '--ui-host=html']).exitCode).toBe(0);
      expect(runCli(['make:driver', 'CustomStore', tmp]).exitCode).toBe(0);
      const driverDir = path.join(tmp, 'panel-suite-driver-custom-store');
      const confRes = await runCliAsync(['conformance:run', `--driver=${driverDir}`]);
      expect(confRes.exitCode).toBe(0);
      const parsed = JSON.parse(confRes.stdout);
      expect(parsed.id).toBe('@custom/custom-store');

      expect(runCli(['upgrade', tmp]).exitCode).toBe(0);
      expect(runCli(['ai:check', tmp]).exitCode).toBe(0);
      expect(runCli(['build', tmp]).exitCode).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports interactive init prompts alongside noninteractive flags', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-cli-interactive-'));
    try {
      const answers = new Map<string, string>([
        ['Panel ID', 'billing'],
        ['UI host (html|react|vue|svelte|angular)', 'svelte'],
        ['Route prefix', '/billing-portal'],
        ['Backend language (php|typescript|python)', 'python'],
      ]);
      const res = await runCliAsync(
        ['init', tmp, '--interactive'],
        tmp,
        async (q, fallback) => answers.get(q) ?? fallback,
      );
      expect(res.exitCode).toBe(0);
      const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config', 'panel-suite.json'), 'utf8'));
      expect(cfg.panel_id).toBe('billing');
      expect(cfg.ui_host).toBe('svelte');
      expect(cfg.route_prefix).toBe('/billing-portal');
      expect(cfg.language).toBe('python');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
