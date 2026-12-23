import type { Plugin } from 'vite';
import {
  analyzeBundleAssets,
  generateTypedRegistrySource,
  validateAdapterManifest,
  type CompilerBuildConfig,
} from '@ftpsofts/panel-suite-build-core';

const VIRTUAL_ID = 'virtual:panel-suite-registry';
const RESOLVED_VIRTUAL_ID = '\0' + VIRTUAL_ID;

export function panelSuiteCompilerPlugin(config: CompilerBuildConfig): Plugin {
  return {
    name: 'panel-suite-compiler',
    buildStart() {
      validateAdapterManifest(config);
    },
    resolveId(id) {
      if (id === VIRTUAL_ID) {
        return RESOLVED_VIRTUAL_ID;
      }
      return null;
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_ID) {
        return generateTypedRegistrySource(config);
      }
      return null;
    },
    generateBundle(_options, bundle) {
      const assets: Array<{ fileName: string; content: string | Buffer }> = [];
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          assets.push({ fileName, content: item.code });
        } else if (item.type === 'asset') {
          const src = item.source instanceof Uint8Array ? Buffer.from(item.source) : String(item.source);
          assets.push({ fileName, content: src });
        }
      }

      const report = analyzeBundleAssets(assets, config);
      if (!report.unusedModulesAbsent) {
        this.error(
          `Panel Suite bundle verification failed: forbidden unused modules present: ${report.foundForbiddenSymbols.join(', ')}`,
        );
      }
      if (!report.withinJsBudget) {
        this.error(
          `Panel Suite JS budget exceeded: ${report.totalJsGzipBytes} B gzip > ${report.maxJsGzipBytes} B limit`,
        );
      }

      this.emitFile({
        type: 'asset',
        fileName: 'panel-suite-manifest.json',
        source: JSON.stringify(
          {
            schema_version: '1.0.0',
            panel_id: config.panelId,
            schema_definition_version: config.schemaDefinitionVersion,
            css_layers: config.cssLayers ?? ['ps-base', 'ps-shadcn', 'ps-mui', 'ps-custom'],
            allowed_dynamic_components: config.allowedDynamicAdapters.map((d) => d.id),
            bundle: report,
          },
          null,
          2,
        ),
      });
    },
  };
}
