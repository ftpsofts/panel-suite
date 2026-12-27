import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wpDir = path.join(repoRoot, 'packages/adapter-wordpress');
const pluginPhp = fs.readFileSync(path.join(wpDir, 'panel-suite.php'), 'utf8');
const versionMatch = pluginPhp.match(/^\s*\*\s*Version:\s*([^\s]+)/m);
const version = versionMatch ? versionMatch[1] : '0.1.0-rc.1';

const outDir = path.join(repoRoot, '.artifacts/rc-0.1.0/wordpress');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const zipName = `panel-suite-wordpress-${version}.zip`;
const zipPath = path.join(outDir, zipName);

// Build POSIX-path deterministic ZIP via Python stdlib (no zip binary required on Windows/Linux)
const pyBin = process.platform === 'win32' ? 'python' : 'python3';
const pyScript = `
import os, sys, zipfile

wp_dir, zip_path = sys.argv[1], sys.argv[2]
include_top = ("panel-suite.php", "LICENSE", "composer.json")
entries = []
for name in include_top:
    full = os.path.join(wp_dir, name)
    if os.path.isfile(full):
        entries.append((full, f"panel-suite/{name}"))

src_dir = os.path.join(wp_dir, "src")
for root, subdirs, files in os.walk(src_dir):
    subdirs.sort()
    for fn in sorted(files):
        if fn.startswith(".") or fn.endswith((".test.php", ".bak")):
            continue
        full = os.path.join(root, fn)
        rel = os.path.relpath(full, wp_dir).replace(os.sep, "/")
        entries.append((full, f"panel-suite/{rel}"))

with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for full, arcname in entries:
        info = zipfile.ZipInfo(arcname, date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        with open(full, "rb") as f:
            zf.writestr(info, f.read())

print(f"{len(entries)}")
`;

const fileCount = Number(execFileSync(pyBin, ['-c', pyScript, wpDir, zipPath], { encoding: 'utf8' }).trim());
const buf = fs.readFileSync(zipPath);
const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

// Verify required GPL-2.0-or-later header & LICENSE exist in archive
if (!/License:\s*GPL-2\.0-or-later/.test(pluginPhp)) {
  throw new Error('packages/adapter-wordpress/panel-suite.php missing License: GPL-2.0-or-later header');
}
if (!fs.existsSync(path.join(wpDir, 'LICENSE'))) {
  throw new Error('packages/adapter-wordpress/LICENSE missing');
}

console.log(JSON.stringify({
  status: 'ok',
  archive: `.artifacts/rc-0.1.0/wordpress/${zipName}`,
  version,
  license: 'GPL-2.0-or-later',
  files: fileCount,
  bytes: buf.length,
  sha256,
}, null, 2));
