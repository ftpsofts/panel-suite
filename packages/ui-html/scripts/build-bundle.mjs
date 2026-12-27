import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outJs = path.join(pkgDir, 'dist', 'panel-suite-html.min.js');
const outCss = path.join(pkgDir, 'dist', 'panel-suite-html.css');

await build({
  entryPoints: [path.join(pkgDir, 'src', 'runtime.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  outfile: outJs,
});

const rawCss = fs.readFileSync(path.join(pkgDir, 'src', 'styles.css'), 'utf8');
fs.mkdirSync(path.dirname(outCss), { recursive: true });
fs.writeFileSync(outCss, rawCss, 'utf8');

const jsBuf = fs.readFileSync(outJs);
const jsGz = zlib.gzipSync(jsBuf);
const cssBuf = fs.readFileSync(outCss);
const cssGz = zlib.gzipSync(cssBuf);

console.log(`ui-html JS: ${jsBuf.length} B raw | ${jsGz.length} B gzip (budget <= 20480 B)`);
console.log(`ui-html CSS: ${cssBuf.length} B raw | ${cssGz.length} B gzip`);

if (jsGz.length > 20480) {
  throw new Error(`ui-html JS gzip ${jsGz.length} B exceeds 20 KiB budget!`);
}
