import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { panelSuiteCompilerPlugin } from '@ftpsofts/panel-suite-vite-plugin-compiler';

export default defineConfig({
  base: './',
  plugins: [
    svelte(),
    panelSuiteCompilerPlugin({
      panelId: 'admin',
      host: 'svelte',
      schemaDefinitionVersion: '1.0.0',
      requiredNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea'],
      providedNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea', 'checkbox'],
      staticAdapters: [
        {
          id: 'bits:select',
          importPath: '@ftpsofts/panel-suite-components-svelte-bits',
          exportName: 'BitsSelectField',
        },
        {
          id: 'token:decimal',
          importPath: '@ftpsofts/panel-suite-components-svelte-token',
          exportName: 'TokenDecimalField',
        },
      ],
      allowedDynamicAdapters: [
        {
          id: 'custom:notes',
          importPath: './src/CustomSvelteNotes.svelte',
          exportName: 'default',
          lazy: true,
        },
      ],
      requiredComponentAdapters: ['bits:select', 'token:decimal', 'custom:notes'],
      forbiddenUnusedSymbols: [
        '__PS_UNUSED_SVELTE_BITS_SENTINEL__',
        '__PS_UNUSED_SVELTE_TOKEN_SENTINEL__',
      ],
      cssLayers: ['ps-base', 'ps-svelte-native', 'ps-bits', 'ps-token', 'ps-custom'],
      maxJsGzipBytes: 250 * 1024,
    }),
  ],
  build: {
    outDir: './dist',
    emptyOutDir: true,
  },
});
