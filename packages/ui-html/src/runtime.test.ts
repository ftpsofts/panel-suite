import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

describe('@ftpsofts/panel-suite-ui-html prebuilt runtime', () => {
  it('stays well under the 20 KiB gzip budget and contains zero eval()', () => {
    const jsPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/panel-suite-html.min.js');
    const js = fs.readFileSync(jsPath, 'utf8');
    const gz = zlib.gzipSync(js);
    expect(gz.length).toBeLessThanOrEqual(20 * 1024);
    expect(js).not.toMatch(/\beval\s*\(/);
    expect(js).not.toMatch(/new\s+Function\s*\(/);
  });
});
