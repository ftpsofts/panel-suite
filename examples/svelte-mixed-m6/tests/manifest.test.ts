import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('@ftpsofts/panel-suite-example-svelte-mixed-m6 bundle manifest', () => {
  it('emits panel-suite-manifest.json within budget and without unused sentinels', () => {
    const manifestPath = path.resolve(import.meta.dirname, '../dist/panel-suite-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.panel_id).toBe('admin');
    expect(manifest.bundle.withinJsBudget).toBe(true);
    expect(manifest.bundle.unusedModulesAbsent).toBe(true);
  });
});
