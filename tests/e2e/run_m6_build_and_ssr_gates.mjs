import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const req = createRequire(import.meta.url);

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function inspectDistHost(name, distDir, manifestPath, sentinels, expectedLayers) {
  assert.ok(fs.existsSync(manifestPath), `${name}: missing manifest at ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const bundleReport = manifest.bundle ?? manifest;
  const files = walkFiles(distDir);
  const jsFiles = files.filter((f) => f.endsWith('.js'));
  const cssFiles = files.filter((f) => f.endsWith('.css'));
  assert.ok(jsFiles.length > 0, `${name}: expected JS files in ${distDir}`);
  assert.ok(cssFiles.length > 0, `${name}: expected CSS files in ${distDir}`);

  let jsRaw = 0;
  let jsGzip = 0;
  for (const jf of jsFiles) {
    const buf = fs.readFileSync(jf);
    const src = buf.toString('utf8');
    jsRaw += buf.length;
    jsGzip += zlib.gzipSync(buf, { level: 9 }).length;
    for (const sentinel of sentinels) {
      assert.equal(src.includes(sentinel), false, `${name}: forbidden unused sentinel "${sentinel}" leaked into ${jf}`);
    }
  }

  let cssRaw = 0;
  let cssGzip = 0;
  let combinedCss = '';
  for (const cf of cssFiles) {
    const buf = fs.readFileSync(cf);
    cssRaw += buf.length;
    cssGzip += zlib.gzipSync(buf, { level: 9 }).length;
    combinedCss += buf.toString('utf8') + '\n';
  }

  for (const layer of expectedLayers) {
    assert.ok(combinedCss.includes(layer), `${name}: expected CSS layer "${layer}" in emitted CSS`);
  }

  assert.ok(jsGzip <= 250 * 1024, `${name}: JS gzip ${jsGzip} exceeds 256000 B budget`);
  assert.ok(cssGzip <= 20 * 1024, `${name}: CSS gzip ${cssGzip} exceeds 20480 B budget`);
  assert.equal(bundleReport.withinJsBudget, true, `${name}: manifest.withinJsBudget must be true`);
  assert.equal(bundleReport.unusedModulesAbsent, true, `${name}: manifest.unusedModulesAbsent must be true`);

  return {
    host: name,
    jsRawBytes: jsRaw,
    jsGzipBytes: jsGzip,
    cssRawBytes: cssRaw,
    cssGzipBytes: cssGzip,
    manifestJsGzipBytes: bundleReport.totalJsGzipBytes,
    manifestCssGzipBytes: bundleReport.totalCssGzipBytes,
    sentinelsChecked: sentinels,
    layersVerified: expectedLayers,
  };
}

const sampleEnvelope = {
  protocol_version: '1.0.0',
  request_id: 'ssr-req-1',
  instance_id: 'ssr-inst-1',
  revision: 1,
  schema_definition_version: '1.0.0',
  sync_mode: 'snapshot',
  validation_errors: {},
  server_mutations: [],
  effects: [],
  snapshot: {
    route_id: 'customers.list',
    panel: {
      id: 'admin',
      brand_name: 'Panel Suite SSR',
      locale: 'en-US',
      timezone: 'America/New_York',
      currency: 'USD',
    },
    tenant: {
      id: 't-north',
      slug: 'acme-north',
      name: 'Acme North',
      available_tenants: [{ id: 't-north', slug: 'acme-north', name: 'Acme North' }],
    },
    navigation: [
      { id: 'customers.list', label: 'Customers', active: true },
      { id: 'orders.list', label: 'Orders', active: false },
    ],
    resource: {
      slug: 'customers',
      label: 'Customer',
      plural_label: 'Customers',
      mode: 'list',
      can_create: true,
      can_edit: true,
      can_delete: true,
    },
    table: {
      columns: [
        { name: 'name', label: 'Name', sortable: true },
        { name: 'email', label: 'Email', sortable: true },
        { name: 'country_code', label: 'Country', sortable: true },
        { name: 'tax_id', label: 'Tax ID', sortable: false },
        { name: 'credit_limit', label: 'Credit Limit', sortable: true },
      ],
      rows: [
        {
          id: 'c-1',
          can_edit: true,
          can_delete: true,
          cells: {
            name: { raw: 'Acme Buyer', display: 'Acme Buyer' },
            email: { raw: 'buyer@north.example', display: 'buyer@north.example' },
            country_code: { raw: 'US', display: 'US' },
            tax_id: { raw: '99-1110001', display: '***-001' },
            credit_limit: { raw: '1234.57', display: '$1,234.57' },
          },
        },
      ],
      total: 1,
      query: { search: '', sort: 'id', direction: 'asc', page: 1, per_page: 25 },
    },
  },
};

async function verifyNegativeMissingAdapterBuilds() {
  const { panelSuiteCompilerPlugin } = await import(pathToFileURL(path.join(repoRoot, 'packages/vite-plugin-compiler/dist/index.js')).href);
  const { MissingAdapterBuildError } = await import(pathToFileURL(path.join(repoRoot, 'packages/build-core/dist/index.js')).href);
  const { prepareAngularPanelBuild, verifyAngularBuildOutput } = await import(pathToFileURL(path.join(repoRoot, 'packages/build-angular/dist/index.js')).href);

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-m6-neg-'));
  try {
    // 1. Vue negative Vite build missing required 'reka:select'
    const vueExampleDir = path.join(repoRoot, 'examples/vue-mixed-m6');
    const vueReq = createRequire(path.join(vueExampleDir, 'package.json'));
    const { build: vueViteBuild } = await import(pathToFileURL(vueReq.resolve('vite')).href);
    const vuePlugin = (await import(pathToFileURL(vueReq.resolve('@vitejs/plugin-vue')).href)).default;

    let vueErr = null;
    try {
      await vueViteBuild({
        root: vueExampleDir,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          vuePlugin(),
          panelSuiteCompilerPlugin({
            panelId: 'admin',
            host: 'vue',
            schemaDefinitionVersion: '1.0.0',
            requiredNodeTypes: ['select'],
            providedNodeTypes: ['text', 'select'],
            staticAdapters: [], // Intentionally omits reka:select
            allowedDynamicAdapters: [],
            requiredComponentAdapters: ['reka:select'],
          }),
        ],
        build: { outDir: path.join(tmpOut, 'vue-neg'), emptyOutDir: true },
      });
    } catch (err) {
      vueErr = err;
    }
    assert.ok(vueErr, 'Vue missing adapter negative build MUST fail');
    assert.match(String(vueErr.message || vueErr), /reka:select|missing required/i);

    // 2. Svelte negative Vite build missing required 'bits:select'
    const svelteExampleDir = path.join(repoRoot, 'examples/svelte-mixed-m6');
    const svelteReq = createRequire(path.join(svelteExampleDir, 'package.json'));
    const { build: svelteViteBuild } = await import(pathToFileURL(svelteReq.resolve('vite')).href);
    const { svelte: sveltePlugin } = await import(pathToFileURL(svelteReq.resolve('@sveltejs/vite-plugin-svelte')).href);

    let svelteErr = null;
    try {
      await svelteViteBuild({
        root: svelteExampleDir,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          sveltePlugin(),
          panelSuiteCompilerPlugin({
            panelId: 'admin',
            host: 'svelte',
            schemaDefinitionVersion: '1.0.0',
            requiredNodeTypes: ['select'],
            providedNodeTypes: ['text', 'select'],
            staticAdapters: [], // Intentionally omits bits:select
            allowedDynamicAdapters: [],
            requiredComponentAdapters: ['bits:select'],
          }),
        ],
        build: { outDir: path.join(tmpOut, 'svelte-neg'), emptyOutDir: true },
      });
    } catch (err) {
      svelteErr = err;
    }
    assert.ok(svelteErr, 'Svelte missing adapter negative build MUST fail');
    assert.match(String(svelteErr.message || svelteErr), /bits:select|missing required/i);

    // 3. Angular negative compiler prep missing required 'mat:select' + unused sentinel failure
    assert.throws(
      () =>
        prepareAngularPanelBuild(
          {
            panelId: 'admin',
            host: 'angular',
            schemaDefinitionVersion: '1.0.0',
            requiredNodeTypes: ['select'],
            providedNodeTypes: ['select'],
            staticAdapters: [],
            allowedDynamicAdapters: [],
            requiredComponentAdapters: ['mat:select'],
          },
          path.join(tmpOut, 'neg-reg.ts'),
        ),
      /MissingAdapterBuildError|mat:select/,
    );

    const fakeAngDist = path.join(tmpOut, 'ang-sentinel');
    fs.mkdirSync(fakeAngDist, { recursive: true });
    fs.writeFileSync(path.join(fakeAngDist, 'main.js'), 'console.log("__PS_UNUSED_NG_MAT_SENTINEL__");');
    assert.throws(
      () =>
        verifyAngularBuildOutput(fakeAngDist, {
          panelId: 'admin',
          host: 'angular',
          schemaDefinitionVersion: '1.0.0',
          forbiddenUnusedSymbols: ['__PS_UNUSED_NG_MAT_SENTINEL__'],
        }),
      /forbidden unused modules/i,
    );

    return { vueNegativeFailed: true, svelteNegativeFailed: true, angularNegativeFailed: true };
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}

async function verifySsrAllThreeHosts() {
  // 1. Vue 3 SSR
  const { renderVuePanelToString } = await import(pathToFileURL(path.join(repoRoot, 'packages/ui-vue/dist/ssr.js')).href);
  const { vueNativePack } = await import(pathToFileURL(path.join(repoRoot, 'packages/components-vue-native/dist/index.js')).href);
  const vueHtml = await renderVuePanelToString({
    config: { baseUrl: 'http://localhost', panelId: 'admin', user: 'u-viewer', tenant: 'acme-north' },
    pack: vueNativePack,
    initialEnvelope: sampleEnvelope,
  });
  assert.ok(vueHtml.includes('***-001'), 'Vue SSR must preserve canonical masked tax_id ***-001');
  assert.ok(vueHtml.includes('$1,234.57'), 'Vue SSR must preserve canonical formatted currency $1,234.57');
  assert.ok(vueHtml.includes('data-testid="table-view"'), 'Vue SSR must render table-view');

  // 2. Svelte 5 SSR via Vite ssrLoadModule + svelte/server
  const svelteExampleDir = path.join(repoRoot, 'examples/svelte-mixed-m6');
  const svelteReq = createRequire(path.join(svelteExampleDir, 'package.json'));
  const { createServer } = await import(pathToFileURL(svelteReq.resolve('vite')).href);
  const viteSsr = await createServer({
    root: svelteExampleDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  let svelteHtml = '';
  try {
    const { render: svelteRender } = await viteSsr.ssrLoadModule('svelte/server');
    const appMod = await viteSsr.ssrLoadModule('/src/App.svelte');
    const res = svelteRender(appMod.default, {
      props: {
        config: { baseUrl: 'http://localhost', panelId: 'admin', user: 'u-viewer', tenant: 'acme-north' },
        initialEnvelope: sampleEnvelope,
      },
    });
    svelteHtml = res.body ?? res.html ?? '';
  } finally {
    await viteSsr.close();
  }
  assert.ok(svelteHtml.includes('***-001'), 'Svelte 5 SSR must preserve canonical masked tax_id ***-001');
  assert.ok(svelteHtml.includes('$1,234.57'), 'Svelte 5 SSR must preserve canonical formatted currency $1,234.57');
  assert.ok(svelteHtml.includes('data-testid="table-view"'), 'Svelte 5 SSR must render table-view');

  // 3. Angular 22 AOT SSR via ngc (@angular/compiler-cli) + @angular/platform-server
  const angExampleDir = path.join(repoRoot, 'examples/angular-mixed-m6');
  const tmpSsrDir = fs.mkdtempSync(path.join(repoRoot, '.tmp-ng-ssr-'));
  let angHtml = '';
  try {
    const ssrTsConfigPath = path.join(tmpSsrDir, 'tsconfig.ssr.json');
    fs.writeFileSync(
      ssrTsConfigPath,
      JSON.stringify(
        {
          extends: path.join(angExampleDir, 'tsconfig.app.json'),
          compilerOptions: {
            outDir: path.join(tmpSsrDir, 'out'),
            rootDir: repoRoot,
            module: 'esnext',
            moduleResolution: 'bundler',
            noEmit: false,
            declaration: false,
          },
          include: [
            path.join(angExampleDir, 'src/**/*.ts'),
            path.join(repoRoot, 'packages/ui-angular/src/**/*.ts'),
            path.join(repoRoot, 'packages/components-angular-native/src/**/*.ts'),
            path.join(repoRoot, 'packages/components-angular-material/src/**/*.ts'),
            path.join(repoRoot, 'packages/components-angular-custom/src/**/*.ts'),
          ],
          exclude: ['**/*.test.ts'],
        },
        null,
        2,
      ),
    );
    execFileSync(path.join(angExampleDir, 'node_modules/.bin/ngc'), ['-p', ssrTsConfigPath], {
      cwd: angExampleDir,
      stdio: 'pipe',
    });

    const angOut = path.join(tmpSsrDir, 'out');
    const pkgMap = {
      '@ftpsofts/panel-suite-ui-angular': path.join(angOut, 'packages/ui-angular/src/index.js'),
      '@ftpsofts/panel-suite-components-angular-native': path.join(angOut, 'packages/components-angular-native/src/index.js'),
      '@ftpsofts/panel-suite-components-angular-material/controls': path.join(
        angOut,
        'packages/components-angular-material/src/MatControls.js',
      ),
      '@ftpsofts/panel-suite-components-angular-custom': path.join(angOut, 'packages/components-angular-custom/src/index.js'),
    };
    const angParentUrl = pathToFileURL(path.join(angExampleDir, 'src/main.server.ts')).href;
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (pkgMap[specifier]) {
          return { shortCircuit: true, url: pathToFileURL(pkgMap[specifier]).href };
        }
        if (
          context.parentURL?.includes('.tmp-ng-ssr-') &&
          !specifier.startsWith('.') &&
          !specifier.startsWith('/') &&
          !specifier.startsWith('node:')
        ) {
          return nextResolve(specifier, { ...context, parentURL: angParentUrl });
        }
        return nextResolve(specifier, context);
      },
    });
    try {
      const angReq = createRequire(path.join(angExampleDir, 'package.json'));
      await import(pathToFileURL(angReq.resolve('@angular/compiler')).href);
      const serverEntry = path.join(angOut, 'examples/angular-mixed-m6/src/main.server.js');
      const mod = await import(pathToFileURL(serverEntry).href);
      angHtml = await mod.renderAngularPanelToString(sampleEnvelope);
    } finally {
      hooks.deregister();
    }
  } finally {
    fs.rmSync(tmpSsrDir, { recursive: true, force: true });
  }
  assert.ok(angHtml.includes('***-001'), 'Angular 22 SSR must preserve canonical masked tax_id ***-001');
  assert.ok(angHtml.includes('$1,234.57'), 'Angular 22 SSR must preserve canonical formatted currency $1,234.57');
  assert.ok(angHtml.includes('data-testid="table-view"'), 'Angular 22 SSR must render table-view');

  return {
    vueSsrBytes: Buffer.byteLength(vueHtml),
    svelteSsrBytes: Buffer.byteLength(svelteHtml),
    angularSsrBytes: Buffer.byteLength(angHtml),
  };
}

const bundles = [
  inspectDistHost(
    'vue',
    path.join(repoRoot, 'examples/vue-mixed-m6/dist'),
    path.join(repoRoot, 'examples/vue-mixed-m6/dist/panel-suite-manifest.json'),
    ['__PS_UNUSED_VUE_REKA_SENTINEL__', '__PS_UNUSED_VUE_PRIMEVUE_SENTINEL__'],
    ['ps-base', 'ps-vue-native', 'ps-reka', 'ps-primevue', 'ps-custom'],
  ),
  inspectDistHost(
    'svelte',
    path.join(repoRoot, 'examples/svelte-mixed-m6/dist'),
    path.join(repoRoot, 'examples/svelte-mixed-m6/dist/panel-suite-manifest.json'),
    ['__PS_UNUSED_SVELTE_BITS_SENTINEL__', '__PS_UNUSED_SVELTE_TOKEN_SENTINEL__'],
    ['ps-base', 'ps-svelte-native', 'ps-bits', 'ps-token', 'ps-custom'],
  ),
  inspectDistHost(
    'angular',
    path.join(repoRoot, 'examples/angular-mixed-m6/dist/browser'),
    path.join(repoRoot, 'examples/angular-mixed-m6/dist/browser/panel-suite-manifest.json'),
    ['__PS_UNUSED_NG_MAT_SENTINEL__'],
    ['ps-base', 'ps-ng-native', 'ps-ng-material', 'ps-custom'],
  ),
];

const negativeBuilds = await verifyNegativeMissingAdapterBuilds();
const ssr = await verifySsrAllThreeHosts();

console.log(JSON.stringify({ status: 'ok', bundles, negativeBuilds, ssr }, null, 2));
