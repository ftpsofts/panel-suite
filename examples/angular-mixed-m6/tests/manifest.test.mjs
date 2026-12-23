import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

describe('@ftpsofts/panel-suite-example-angular-mixed-m6 bundle manifest', () => {
  it('emits dist/browser/panel-suite-manifest.json within budget and without unused sentinels', () => {
    const manifestPath = path.resolve(import.meta.dirname, '../dist/browser/panel-suite-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.panel_id, 'admin');
    assert.equal(manifest.bundle.withinJsBudget, true);
    assert.equal(manifest.bundle.unusedModulesAbsent, true);
  });
});
