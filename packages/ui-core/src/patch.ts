import type { Rfc6902Operation } from './types.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function assertSafeObjectKeys(value: unknown): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeObjectKeys(item);
    }
    return;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Prototype pollution key rejected: ${key}`);
    }
    assertSafeObjectKeys((value as Record<string, unknown>)[key]);
  }
}

export function parseJsonPointer(pointer: string): string[] {
  if (!pointer.startsWith('/')) {
    throw new Error(`Invalid JSON pointer: ${pointer}`);
  }
  const tokens = pointer
    .slice(1)
    .split('/')
    .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'));

  for (const tok of tokens) {
    if (FORBIDDEN_KEYS.has(tok)) {
      throw new Error(`Forbidden prototype pollution segment in patch path: ${pointer}`);
    }
  }
  return tokens;
}

function deepClone<T>(val: T): T {
  return structuredClone(val);
}

/**
 * Applies server-to-client RFC 6902 patch safely onto a cloned projection (ADR-0001).
 */
export function applyRfc6902Patch<T extends Record<string, unknown>>(
  base: T,
  ops: Rfc6902Operation[],
): T {
  const doc = deepClone(base) as Record<string, unknown>;

  for (const op of ops) {
    assertSafeObjectKeys(op.value);
    const tokens = parseJsonPointer(op.path);
    if (tokens.length === 0) {
      throw new Error('Root replacement patch disallowed; use full resync snapshot.');
    }

    let parent: unknown = doc;
    for (let i = 0; i < tokens.length - 1; i++) {
      const key = tokens[i]!;
      if (parent === null || typeof parent !== 'object') {
        throw new Error(`Missing patch parent path: ${op.path}`);
      }
      parent = Array.isArray(parent) ? parent[Number(key)] : (parent as Record<string, unknown>)[key];
    }

    if (parent === null || typeof parent !== 'object') {
      throw new Error(`Target parent missing for patch: ${op.path}`);
    }
    const leaf = tokens[tokens.length - 1]!;

    if (Array.isArray(parent)) {
      const idx = leaf === '-' ? parent.length : Number(leaf);
      if (Number.isNaN(idx)) {
        throw new Error(`Invalid array index in patch: ${op.path}`);
      }
      if (op.op === 'add') {
        parent.splice(idx, 0, deepClone(op.value));
      } else if (op.op === 'replace') {
        if (idx < 0 || idx >= parent.length) {
          throw new Error(`Array index out of bounds for replace: ${op.path}`);
        }
        parent[idx] = deepClone(op.value);
      } else if (op.op === 'remove') {
        if (idx < 0 || idx >= parent.length) {
          throw new Error(`Array index out of bounds for remove: ${op.path}`);
        }
        parent.splice(idx, 1);
      } else {
        throw new Error(`Unsupported patch op on array: ${op.op}`);
      }
      continue;
    }

    const obj = parent as Record<string, unknown>;
    if (op.op === 'add' || op.op === 'replace') {
      if (op.op === 'replace' && !(leaf in obj)) {
        throw new Error(`Missing target key for replace: ${op.path}`);
      }
      obj[leaf] = deepClone(op.value);
    } else if (op.op === 'remove') {
      if (!(leaf in obj)) {
        throw new Error(`Missing target key for remove: ${op.path}`);
      }
      delete obj[leaf];
    } else {
      throw new Error(`Unsupported patch op: ${op.op}`);
    }
  }

  return doc as T;
}
