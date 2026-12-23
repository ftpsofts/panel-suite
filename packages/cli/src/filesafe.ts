import fs from 'node:fs';
import path from 'node:path';

export interface SafeWriteOptions {
  force?: boolean;
  dryRun?: boolean;
}

export interface SafeWriteResult {
  written: boolean;
  action: 'create' | 'identical' | 'overwrite' | 'dry-run' | 'conflict';
  diff: string;
}

/**
 * Compute a concise unified line diff between two file contents without external tools.
 */
export function computeUnifiedDiff(filePath: string, existing: string, nextContent: string): string {
  const oldLines = existing.split(/\r?\n/);
  const newLines = nextContent.split(/\r?\n/);
  const out: string[] = [`--- a/${path.basename(filePath)}`, `+++ b/${path.basename(filePath)}`];
  const maxLen = Math.max(oldLines.length, newLines.length);
  let hunkLines = 0;

  for (let i = 0; i < maxLen; i++) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a !== b) {
      if (a !== undefined) out.push(`-${i + 1}: ${a}`);
      if (b !== undefined) out.push(`+${i + 1}: ${b}`);
      hunkLines++;
      if (hunkLines >= 40) {
        out.push('... (diff truncated)');
        break;
      }
    }
  }
  return out.join('\n');
}

export function writeFileSafe(
  filePath: string,
  content: string,
  opts: SafeWriteOptions,
  logs: string[],
): SafeWriteResult {
  const exists = fs.existsSync(filePath);
  if (exists) {
    const current = fs.readFileSync(filePath, 'utf8');
    if (current === content) {
      logs.push(`UNCHANGED (idempotent): ${filePath}`);
      return { written: false, action: 'identical', diff: '' };
    }
    const diff = computeUnifiedDiff(filePath, current, content);
    if (!opts.force) {
      logs.push(`DIFF DETECTED for ${filePath}:\n${diff}`);
      logs.push(`SKIP (exists with modifications; pass --force to overwrite): ${filePath}`);
      return { written: false, action: 'conflict', diff };
    }
    if (opts.dryRun) {
      logs.push(`DRY-RUN overwrite ${filePath}:\n${diff}`);
      return { written: true, action: 'dry-run', diff };
    }
    fs.writeFileSync(filePath, content, 'utf8');
    logs.push(`OVERWRITE (with --force): ${filePath}`);
    return { written: true, action: 'overwrite', diff };
  }

  if (opts.dryRun) {
    logs.push(`DRY-RUN create: ${filePath}`);
    return { written: true, action: 'dry-run', diff: '' };
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  logs.push(`CREATE: ${filePath}`);
  return { written: true, action: 'create', diff: '' };
}
