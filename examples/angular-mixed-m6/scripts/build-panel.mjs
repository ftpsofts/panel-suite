import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepareAngularPanelBuild, verifyAngularBuildOutput } from '@ftpsofts/panel-suite-build-angular';
import { angularPanelBuildConfig } from '../src/panel-build.config.mjs';

const exampleRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const generatedRegistry = path.join(exampleRoot, 'src/app/generated-registry.ts');
const distBrowser = path.join(exampleRoot, 'dist/browser');

prepareAngularPanelBuild(angularPanelBuildConfig, generatedRegistry);

execFileSync(path.join(exampleRoot, 'node_modules/.bin/ng'), ['build', '--configuration', 'production'], {
  cwd: exampleRoot,
  stdio: 'inherit',
  env: { ...process.env, NG_CLI_ANALYTICS: 'false' },
});

const report = verifyAngularBuildOutput(distBrowser, angularPanelBuildConfig);

// Stage emitted .js/.css chunks under dist/browser/assets/ so subpath reverse-proxy hosts
// resolve them uniformly alongside React/Vue/Svelte under __PS_BASE_PATH__/assets/* with strict CSP nonces.
const assetsDir = path.join(distBrowser, 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
for (const fname of fs.readdirSync(distBrowser)) {
  if (fname.endsWith('.js') || fname.endsWith('.css')) {
    fs.renameSync(path.join(distBrowser, fname), path.join(assetsDir, fname));
  }
}
const indexPath = path.join(distBrowser, 'index.html');
let indexHtml = fs.readFileSync(indexPath, 'utf8');
indexHtml = indexHtml
  .replace(/(src|href)="((?:main|chunk|polyfills|styles)-[A-Za-z0-9._-]+\.(?:js|css))"/g, '$1="./assets/$2"')
  .replace(/<script src="([^"]+)" type="module"><\/script>/g, '<script type="module" src="$1"></script>');
fs.writeFileSync(indexPath, indexHtml, 'utf8');

console.log(JSON.stringify(report, null, 2));
