import { describe, expect, it } from 'vitest';
import { applyRfc6902Patch, DraftReconciler, evaluateExprAst, type IntentResponse } from './index.js';

describe('ui-core protocol & draft reconciler', () => {
  it('preserves newer local edit and IME composition across delayed patches', () => {
    const rec = new DraftReconciler();
    rec.applyResponse({
      protocol_version: '1.0.0',
      request_id: 'r0',
      instance_id: 'inst-1',
      revision: 1,
      schema_definition_version: '1.0.0',
      sync_mode: 'snapshot',
      snapshot: {
        panel: { id: 'admin', brand_name: 'Panel', tenant: null, actor: { id: 'u1', roles: [] }, locale: 'en-US', timezone: 'UTC' },
        navigation: [],
        route_id: 'customers.edit',
        resource: { slug: 'customers', label: 'Customer', plural_label: 'Customers', mode: 'edit', record_id: 'c-1', can_create: true, can_delete: true },
        schema: [],
        fields: { 'form/name': 'Alex', 'form/notes': '' },
      },
      validation_errors: {},
      server_mutations: [],
      effects: [],
    });

    const seq1 = rec.recordLocalEdit('form/name', 'Alex R');
    rec.markSubmitted('form/name', seq1);
    const seq2 = rec.recordLocalEdit('form/name', 'Alex Rivera');
    expect(seq2).toBe(2);

    rec.setComposing('form/notes', true);
    rec.recordLocalEdit('form/notes', 'にほん');

    const delayed: IntentResponse = {
      protocol_version: '1.0.0',
      request_id: 'r1',
      instance_id: 'inst-1',
      revision: 2,
      schema_definition_version: '1.0.0',
      ack_edit_seq: { 'form/name': 1 },
      sync_mode: 'patch',
      patch: [
        { op: 'replace', path: '/fields/form~1name', value: 'Alex R' },
        { op: 'replace', path: '/fields/form~1notes', value: 'Normalized' },
      ],
      validation_errors: {},
      server_mutations: [
        { path: 'form/notes', cause: 'normalization', revision: 2, originating_intent: 'field.update' },
      ],
      effects: [],
    };

    expect(rec.applyResponse(delayed)).toBe('applied');
    expect(rec.getLiveValue('form/name')).toBe('Alex Rivera');
    expect(rec.getLiveValue('form/notes')).toBe('にほん');
    expect(rec.conflicts['form/notes']?.deferredUntilCompositionEnd).toBe(true);
  });

  it('clears local draft on permission_revoked server-wins effect', () => {
    const rec = new DraftReconciler();
    rec.applyResponse({
      protocol_version: '1.0.0',
      request_id: 'r0',
      instance_id: 'inst-1',
      revision: 1,
      schema_definition_version: '1.0.0',
      sync_mode: 'snapshot',
      snapshot: {
        panel: { id: 'admin', brand_name: 'Panel', tenant: null, actor: { id: 'u1', roles: [] }, locale: 'en-US', timezone: 'UTC' },
        navigation: [],
        route_id: 'customers.edit',
        resource: { slug: 'customers', label: 'Customer', plural_label: 'Customers', mode: 'edit', record_id: 'c-1', can_create: true, can_delete: true },
        schema: [],
        fields: { 'form/tax_id': 'US-99-001' },
      },
      validation_errors: {},
      server_mutations: [],
      effects: [],
    });

    rec.recordLocalEdit('form/tax_id', 'US-99-999');
    rec.applyResponse({
      protocol_version: '1.0.0',
      request_id: 'r1',
      instance_id: 'inst-1',
      revision: 2,
      schema_definition_version: '1.0.0',
      sync_mode: 'patch',
      patch: [{ op: 'remove', path: '/fields/form~1tax_id' }],
      validation_errors: {},
      server_mutations: [{ path: 'form/tax_id', cause: 'permission_revoked', revision: 2, originating_intent: 'field.update' }],
      effects: [],
    });

    expect(rec.drafts['form/tax_id']).toBeUndefined();
  });

  it('rejects prototype pollution in RFC 6902 patch and evaluates ExprAst without eval', () => {
    expect(() =>
      applyRfc6902Patch({ fields: {} }, [{ op: 'add', path: '/__proto__/polluted', value: true }]),
    ).toThrow(/prototype pollution/i);

    expect(
      evaluateExprAst(
        { op: 'and', args: [{ op: 'eq', field: 'country', value: 'CA' }, { op: 'filled', field: 'name' }] },
        { country: 'CA', name: 'Nadia' },
      ),
    ).toBe(true);
  });
});
