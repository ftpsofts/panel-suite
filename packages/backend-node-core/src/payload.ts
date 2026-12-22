import { ProtocolException } from './errors.js';

const encoder = new TextEncoder();

export function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Pure TypeScript SHA-256 (Web/Node/Bun/Deno compatible with zero node:crypto import).
 */
export function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(i + t * 4, false);
    }
    for (let t = 16; t < 64; t++) {
      const s0 = (rot(w[t - 15]!, 7) ^ rot(w[t - 15]!, 18) ^ (w[t - 15]! >>> 3)) >>> 0;
      const s1 = (rot(w[t - 2]!, 17) ^ rot(w[t - 2]!, 19) ^ (w[t - 2]! >>> 10)) >>> 0;
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H as unknown as [number, number, number, number, number, number, number, number];
    for (let t = 0; t < 64; t++) {
      const S1 = (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + K[t]! + w[t]!) >>> 0;
      const S0 = (rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0]! + a) >>> 0;
    H[1] = (H[1]! + b) >>> 0;
    H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0;
    H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0;
    H[7] = (H[7]! + h) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += H[i]!.toString(16).padStart(8, '0');
  }
  return hex;
}

function rot(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

export class PayloadGuard {
  public static readonly MAX_PAYLOAD_BYTES = 1_048_576;
  public static readonly MAX_DEPTH = 32;
  private static readonly FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  public static assertSafe(payload: unknown, rawBytesLength?: number): void {
    if (rawBytesLength !== undefined && rawBytesLength > PayloadGuard.MAX_PAYLOAD_BYTES) {
      throw new ProtocolException('INVALID_PAYLOAD', 'Payload exceeds max_payload_bytes.');
    }
    PayloadGuard.walk(payload, 0);
  }

  private static walk(val: unknown, depth: number): void {
    if (depth > PayloadGuard.MAX_DEPTH) {
      throw new ProtocolException('INVALID_PAYLOAD', 'JSON depth exceeds max_json_depth.');
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        PayloadGuard.walk(item, depth + 1);
      }
      return;
    }
    if (val !== null && typeof val === 'object') {
      for (const k of Object.getOwnPropertyNames(val)) {
        if (PayloadGuard.FORBIDDEN_KEYS.has(k)) {
          throw new ProtocolException('INVALID_PAYLOAD', `Forbidden prototype key in payload: ${k}`);
        }
        PayloadGuard.walk((val as Record<string, unknown>)[k], depth + 1);
      }
    }
  }

  public static canonicalHash(value: unknown): string {
    return sha256Hex(JSON.stringify(PayloadGuard.sortKeys(value)));
  }

  private static sortKeys(val: unknown): unknown {
    if (Array.isArray(val)) {
      return val.map((v) => PayloadGuard.sortKeys(v));
    }
    if (val !== null && typeof val === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = PayloadGuard.sortKeys((val as Record<string, unknown>)[k]);
      }
      return sorted;
    }
    return val;
  }
}

export interface Rfc6902Op {
  op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
  path: string;
  from?: string;
  value?: unknown;
}

export class JsonPatch {
  private static readonly FORBIDDEN_PATH_RE = /(?:^|\/)(?:__proto__|constructor|prototype)(?:\/|$)/;

  public static diff(fromObj: Record<string, unknown>, toObj: Record<string, unknown>, prefix = ''): Rfc6902Op[] {
    const ops: Rfc6902Op[] = [];

    for (const key of Object.keys(fromObj)) {
      const path = `${prefix}/${JsonPatch.escapePointer(key)}`;
      JsonPatch.assertSafePath(path);

      if (!Object.prototype.hasOwnProperty.call(toObj, key)) {
        ops.push({ op: 'remove', path });
        continue;
      }

      const oldVal = fromObj[key];
      const newVal = toObj[key];
      if (JsonPatch.deepEqual(oldVal, newVal)) {
        continue;
      }

      if (JsonPatch.isPlainObject(oldVal) && JsonPatch.isPlainObject(newVal)) {
        ops.push(...JsonPatch.diff(oldVal, newVal, path));
      } else {
        ops.push({ op: 'replace', path, value: newVal });
      }
    }

    for (const key of Object.keys(toObj)) {
      if (!Object.prototype.hasOwnProperty.call(fromObj, key)) {
        const path = `${prefix}/${JsonPatch.escapePointer(key)}`;
        JsonPatch.assertSafePath(path);
        ops.push({ op: 'add', path, value: toObj[key] });
      }
    }

    return ops;
  }

  public static apply(doc: Record<string, unknown>, ops: Rfc6902Op[]): Record<string, unknown> {
    const copy = structuredClone(doc) as Record<string, unknown>;
    for (const op of ops) {
      JsonPatch.assertSafePath(op.path);
      const segments = op.path.replace(/^\//, '').split('/').map(JsonPatch.unescapePointer);
      if (segments.length === 0 || (segments.length === 1 && segments[0] === '')) {
        continue;
      }
      let cursor: Record<string, unknown> = copy;
      for (let i = 0; i < segments.length - 1; i++) {
        const seg = segments[i]!;
        if (!JsonPatch.isPlainObject(cursor[seg])) {
          cursor[seg] = {};
        }
        cursor = cursor[seg] as Record<string, unknown>;
      }
      const leaf = segments[segments.length - 1]!;
      if (op.op === 'remove') {
        delete cursor[leaf];
      } else if (op.op === 'add' || op.op === 'replace') {
        cursor[leaf] = op.value;
      }
    }
    return copy;
  }

  private static escapePointer(token: string): string {
    return token.replace(/~/g, '~0').replace(/\//g, '~1');
  }

  private static unescapePointer(token: string): string {
    return token.replace(/~1/g, '/').replace(/~0/g, '~');
  }

  private static assertSafePath(path: string): void {
    if (JsonPatch.FORBIDDEN_PATH_RE.test(path)) {
      throw new ProtocolException('INVALID_PAYLOAD', `Unsafe RFC 6902 patch path rejected: ${path}`);
    }
  }

  private static isPlainObject(v: unknown): v is Record<string, unknown> {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  private static deepEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== typeof b) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((v, i) => JsonPatch.deepEqual(v, b[i]));
    }
    if (JsonPatch.isPlainObject(a) && JsonPatch.isPlainObject(b)) {
      const ka = Object.keys(a);
      const kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && JsonPatch.deepEqual(a[k], b[k]));
    }
    return false;
  }
}
