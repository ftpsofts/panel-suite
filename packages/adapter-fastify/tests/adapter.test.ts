import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStorageAdapterNode } from '../src/index.js';

describe('LocalStorageAdapterNode quarantine/durable path safety', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0, dirs.length)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects directory traversal and promotes quarantine uploads cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-fast-store-'));
    dirs.push(tmp);
    const store = new LocalStorageAdapterNode(path.join(tmp, 'q'), path.join(tmp, 'd'));

    await expect(store.putQuarantine('../escape.bin', new Uint8Array([1, 2]))).rejects.toMatchObject({
      errorCode: 'INVALID_PAYLOAD',
    });

    await store.putQuarantine('quarantine/t-acme/att-1.bin', new Uint8Array([10, 20, 30]));
    expect(await store.existsQuarantine('quarantine/t-acme/att-1.bin')).toBe(true);
    await store.promoteToDurable('quarantine/t-acme/att-1.bin', 'tenants/t-acme/att-1.bin');
    expect(await store.existsQuarantine('quarantine/t-acme/att-1.bin')).toBe(false);
    expect(await store.existsDurable('tenants/t-acme/att-1.bin')).toBe(true);
  });
});
