import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from './cli.js';

describe('@panel-suite/cli', () => {
  it('scaffolds config and resource cleanly without overwriting existing files unless --force', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-cli-test-'));
    try {
      const initRes = runCli(['init', tmp]);
      expect(initRes.exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'config', 'panel-suite.json'))).toBe(true);

      const mk1 = runCli(['make:resource', 'Invoice', tmp]);
      expect(mk1.exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'app', 'PanelSuite', 'Resources', 'InvoiceResource.php'))).toBe(true);

      // Second make:resource without --force refuses overwrite
      const mk2 = runCli(['make:resource', 'Invoice', tmp]);
      expect(mk2.exitCode).toBe(1);
      expect(mk2.stderr).toMatch(/--force/);

      // With --force succeeds
      const mk3 = runCli(['make:resource', 'Invoice', tmp, '--force']);
      expect(mk3.exitCode).toBe(0);

      // Doctor reports redacted info
      const doc = runCli(['doctor', tmp]);
      expect(doc.exitCode).toBe(0);
      expect(JSON.parse(doc.stdout).config_present).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
