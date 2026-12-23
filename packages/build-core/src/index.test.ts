import { describe, expect, it } from 'vitest';
import {
  analyzeBundleAssets,
  generateTypedRegistrySource,
  MissingAdapterBuildError,
  validateAdapterManifest,
  type CompilerBuildConfig,
} from './index.js';

const baseConfig: CompilerBuildConfig = {
  panelId: 'admin',
  host: 'react',
  schemaDefinitionVersion: '1.0.0',
  requiredNodeTypes: ['text', 'select', 'decimal'],
  providedNodeTypes: ['text', 'select', 'decimal'],
  staticAdapters: [{ id: 'mui:select', importPath: '@ftpsofts/panel-suite-components-react-mui/controls', exportName: 'MuiSelectField' }],
  allowedDynamicAdapters: [{ id: 'acme:notes', importPath: '@acme/panel-suite-priority-field', exportName: 'AcmePriorityNotesAdapter', lazy: true }],
  requiredComponentAdapters: ['mui:select', 'acme:notes'],
};

describe('@ftpsofts/panel-suite-build-core', () => {
  it('fails hard when a required component or node adapter is missing', () => {
    expect(() =>
      validateAdapterManifest({
        ...baseConfig,
        requiredComponentAdapters: ['mui:select', 'missing:sparkline'],
      }),
    ).toThrow(MissingAdapterBuildError);
  });

  it('generates typed static + allowlisted lazy registry source', () => {
    const src = generateTypedRegistrySource(baseConfig);
    expect(src).toContain('MuiSelectField');
    expect(src).toContain('ALLOWED_DYNAMIC_COMPONENTS = ["acme:notes"]');
  });

  it('detects unused sentinel symbols and enforces JS gzip budget', () => {
    const ok = analyzeBundleAssets(
      [
        { fileName: 'assets/app.js', content: 'console.log("ok");' },
        { fileName: 'assets/app.css', content: '@layer ps-base { body { margin: 0; } }' },
      ],
      {
        panelId: 'admin',
        schemaDefinitionVersion: '1.0.0',
        forbiddenUnusedSymbols: ['__PS_UNUSED_MUI_EXTRA_MODULE_SENTINEL__'],
      },
    );
    expect(ok.withinJsBudget).toBe(true);
    expect(ok.unusedModulesAbsent).toBe(true);

    const leaked = analyzeBundleAssets(
      [{ fileName: 'assets/app.js', content: 'const s = "__PS_UNUSED_MUI_EXTRA_MODULE_SENTINEL__";' }],
      {
        panelId: 'admin',
        schemaDefinitionVersion: '1.0.0',
        forbiddenUnusedSymbols: ['__PS_UNUSED_MUI_EXTRA_MODULE_SENTINEL__'],
      },
    );
    expect(leaked.unusedModulesAbsent).toBe(false);
  });
});
