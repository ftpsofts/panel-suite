import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { panelSuiteCompilerPlugin } from '@ftpsofts/panel-suite-vite-plugin-compiler';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    panelSuiteCompilerPlugin({
      panelId: 'admin',
      host: 'react',
      schemaDefinitionVersion: '1.0.0',
      requiredNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea'],
      providedNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea', 'checkbox'],
      staticAdapters: [
        {
          id: 'mui:select',
          importPath: '@ftpsofts/panel-suite-components-react-mui/controls',
          exportName: 'MuiSelectField',
        },
        {
          id: 'mui:decimal',
          importPath: '@ftpsofts/panel-suite-components-react-mui/controls',
          exportName: 'MuiDecimalField',
        },
      ],
      allowedDynamicAdapters: [
        {
          id: 'acme:notes',
          importPath: '@acme/panel-suite-priority-field',
          exportName: 'AcmePriorityNotesAdapter',
          lazy: true,
        },
      ],
      requiredComponentAdapters: ['mui:select', 'mui:decimal', 'acme:notes'],
      forbiddenUnusedSymbols: [
        '__PS_UNUSED_MUI_EXTRA_MODULE_SENTINEL__',
        'MuiUnusedExtraWidget',
      ],
      maxJsGzipBytes: 250 * 1024,
    }),
  ],
  build: {
    outDir: '../public/dist',
    emptyOutDir: true,
  },
});
