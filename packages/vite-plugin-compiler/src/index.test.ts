import { describe, expect, it } from 'vitest';
import { build } from 'vite';
import { panelSuiteCompilerPlugin } from './index.js';

describe('@ftpsofts/panel-suite-vite-plugin-compiler', () => {
  it('fails real Vite build hard when a required UI adapter is missing', async () => {
    await expect(
      build({
        logLevel: 'silent',
        plugins: [
          panelSuiteCompilerPlugin({
            panelId: 'admin',
            host: 'react',
            schemaDefinitionVersion: '1.0.0',
            requiredNodeTypes: ['text', 'missing-widget-node'],
            providedNodeTypes: ['text'],
            staticAdapters: [],
            allowedDynamicAdapters: [],
          }),
        ],
        build: {
          write: false,
          rollupOptions: {
            input: 'virtual:panel-suite-registry',
          },
        },
      }),
    ).rejects.toThrow(/MissingAdapterBuildError.*missing-widget-node/s);
  });
});
