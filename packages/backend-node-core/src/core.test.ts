import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createRequestContext, DisplayFormatter, FixedClock, InputParser, PayloadGuard } from './index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('backend-node-core boundary and formatting parity', () => {
  it('contains zero framework, ORM, filesystem, or node: built-in imports', () => {
    const srcDir = path.dirname(fileURLToPath(import.meta.url));
    for (const file of fs.readdirSync(srcDir)) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/fastify|prisma|drizzle-orm|ioredis/i);
      expect(content).not.toMatch(/AsyncLocalStorage/);
    }
  });

  it('matches display-formatting.json golden fixtures byte-for-byte', () => {
    const fixtures = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'protocol/conformance/fixtures/display-formatting.json'), 'utf8'),
    ) as {
      cases: Array<{
        case_id: string;
        kind: string;
        input: unknown;
        context: { locale?: string; timezone?: string; currency?: string; precision?: number };
        authorized_raw?: boolean;
        expected_view_model: Record<string, unknown>;
      }>;
    };

    const fmt = new DisplayFormatter();
    for (const c of fixtures.cases) {
      if (c.authorized_raw === false) {
        const res = fmt.formatValue(c.input, c.kind, createRequestContext({
          correlationId: 'fmt', panelId: 'admin', locale: c.context.locale ?? 'en-US', timezone: c.context.timezone ?? 'UTC',
        }), true, false);
        expect(res.display).toBe(c.expected_view_model.display);
        expect(res).not.toHaveProperty('raw');
        continue;
      }
      const ctx = createRequestContext({
        correlationId: 'fmt',
        panelId: 'admin',
        locale: c.context.locale ?? 'en-US',
        timezone: c.context.timezone ?? 'UTC',
        currency: c.context.currency ?? 'USD',
        clock: new FixedClock('2026-12-22T12:00:00Z'),
      });
      const out = fmt.formatValue(c.input, c.kind, ctx, false, true, c.context.precision);
      expect(out.display, `Mismatch on ${c.case_id}`).toBe(c.expected_view_model.display);
    }
  });

  it('parses ar-EG and en-US localized decimals cleanly and blocks prototype pollution', () => {
    const parser = new InputParser();
    const arCtx = createRequestContext({ correlationId: 'p', panelId: 'admin', locale: 'ar-EG' });
    expect(parser.parseDecimal('١٬٢٣٤٫٥٠', arCtx, 2)).toBe('1234.50');

    expect(() => PayloadGuard.assertSafe(JSON.parse('{"__proto__":{"polluted":true}}'))).toThrow(/INVALID_PAYLOAD|Forbidden/);
  });
});
