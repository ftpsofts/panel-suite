import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { panelSuiteCompilerPlugin } from '@ftpsofts/panel-suite-vite-plugin-compiler';

export default defineConfig({
  base: './',
  plugins: [
    vue(),
    panelSuiteCompilerPlugin({
      panelId: 'admin',
      host: 'vue',
      schemaDefinitionVersion: '1.0.0',
      requiredNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea'],
      providedNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea', 'checkbox'],
      staticAdapters: [
        {
          id: 'reka:select',
          importPath: '@ftpsofts/panel-suite-components-vue-reka/controls',
          exportName: 'RekaSelectField',
        },
        {
          id: 'primevue:decimal',
          importPath: '@ftpsofts/panel-suite-components-vue-primevue/controls',
          exportName: 'PrimeVueDecimalField',
        },
      ],
      allowedDynamicAdapters: [
        {
          id: 'custom:notes',
          importPath: './src/CustomNotesAdapter.ts',
          exportName: 'CustomVueNotesAdapter',
          lazy: true,
        },
      ],
      requiredComponentAdapters: ['reka:select', 'primevue:decimal', 'custom:notes'],
      forbiddenUnusedSymbols: [
        '__PS_UNUSED_VUE_REKA_SENTINEL__',
        'RekaUnusedExtraWidget',
        '__PS_UNUSED_VUE_PRIMEVUE_SENTINEL__',
        'PrimeVueUnusedExtraWidget',
      ],
      cssLayers: ['ps-base', 'ps-vue-native', 'ps-reka', 'ps-primevue', 'ps-custom'],
      maxJsGzipBytes: 250 * 1024,
    }),
  ],
  build: {
    outDir: './dist',
    emptyOutDir: true,
  },
});
