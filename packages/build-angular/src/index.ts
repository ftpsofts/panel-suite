import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeBundleAssets,
  generateTypedRegistrySource,
  validateAdapterManifest,
  type BundleAnalysisReport,
  type CompilerBuildConfig,
} from '@ftpsofts/panel-suite-build-core';

export { MissingAdapterBuildError } from '@ftpsofts/panel-suite-build-core';

/**
 * Validates all required Angular UI node/component adapters and generates a static+lazy TypeScript
 * registry consumed directly by `@angular/build:application` / `ng build`.
 */
export function prepareAngularPanelBuild(config: CompilerBuildConfig, registryOutFile: string): string {
  validateAdapterManifest(config);
  const src = generateTypedRegistrySource(config);
  fs.mkdirSync(path.dirname(registryOutFile), { recursive: true });
  fs.writeFileSync(registryOutFile, src, 'utf8');
  return src;
}

/**
 * Verifies native `ng build` output directory (`dist/browser`) for unused adapter tree-shaking
 * and JS/CSS budgets, emitting `panel-suite-manifest.json`.
 */
export function verifyAngularBuildOutput(
  distBrowserDir: string,
  config: CompilerBuildConfig,
  manifestOutFile?: string,
): BundleAnalysisReport {
  if (!fs.existsSync(distBrowserDir)) {
    throw new Error(`Angular build output directory missing: ${distBrowserDir}`);
  }
  const files = fs.readdirSync(distBrowserDir);
  const assets: Array<{ fileName: string; content: Buffer }> = [];
  for (const f of files) {
    if (f.endsWith('.js') || f.endsWith('.css')) {
      assets.push({ fileName: f, content: fs.readFileSync(path.join(distBrowserDir, f)) });
    }
  }
  const report = analyzeBundleAssets(assets, config);
  if (!report.unusedModulesAbsent) {
    throw new Error(
      `Angular build verification failed: forbidden unused modules present: ${report.foundForbiddenSymbols.join(', ')}`,
    );
  }
  if (!report.withinJsBudget) {
    throw new Error(
      `Angular JS budget exceeded: ${report.totalJsGzipBytes} B gzip > ${report.maxJsGzipBytes} B limit`,
    );
  }
  const targetManifest = manifestOutFile ?? path.join(distBrowserDir, 'panel-suite-manifest.json');
  fs.writeFileSync(
    targetManifest,
    JSON.stringify(
      {
        schema_version: '1.0.0',
        host: 'angular',
        builder: '@angular/build:application',
        panel_id: config.panelId,
        schema_definition_version: config.schemaDefinitionVersion,
        css_layers: config.cssLayers ?? ['ps-base', 'ps-ng-native', 'ps-ng-material', 'ps-custom'],
        allowed_dynamic_components: config.allowedDynamicAdapters.map((d) => d.id),
        bundle: report,
      },
      null,
      2,
    ),
    'utf8',
  );
  return report;
}
