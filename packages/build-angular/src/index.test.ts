import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MissingAdapterBuildError, prepareAngularPanelBuild, verifyAngularBuildOutput } from './index.js';

describe('@ftpsofts/panel-suite-build-angular', () => {
  it('fails fast with MissingAdapterBuildError when required Angular component adapter is omitted', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ng-build-'));
    try {
      expect(() =>
        prepareAngularPanelBuild(
          {
            panelId: 'admin',
            host: 'angular',
            schemaDefinitionVersion: '1.0.0',
            requiredNodeTypes: ['text', 'select'],
            providedNodeTypes: ['text', 'select'],
            staticAdapters: [],
            allowedDynamicAdapters: [],
            requiredComponentAdapters: ['mat:select'],
          },
          path.join(tmp, 'reg.ts'),
        ),
      ).toThrowError(MissingAdapterBuildError);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects Angular build outputs containing forbidden unused module symbols', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ng-dist-'));
    try {
      fs.writeFileSync(path.join(tmp, 'main.js'), 'console.log("__PS_UNUSED_NG_MAT_SENTINEL__");');
      expect(() =>
        verifyAngularBuildOutput(tmp, {
          panelId: 'admin',
          host: 'angular',
          schemaDefinitionVersion: '1.0.0',
          requiredNodeTypes: [],
          providedNodeTypes: [],
          staticAdapters: [],
          allowedDynamicAdapters: [],
          forbiddenUnusedSymbols: ['__PS_UNUSED_NG_MAT_SENTINEL__'],
        }),
      ).toThrowError(/forbidden unused modules/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
