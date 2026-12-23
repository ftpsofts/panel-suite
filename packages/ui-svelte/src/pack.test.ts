import { describe, expect, it } from 'vitest';
import type { IntentResponse } from '@ftpsofts/panel-suite-ui-core';
import { createPanelController } from './controller.js';
import { assertValidSveltePack, definePanelUI } from './pack.js';

describe('@ftpsofts/panel-suite-ui-svelte', () => {
  it('enforces definePanelUI / assertValidSveltePack contract', () => {
    expect(() => assertValidSveltePack({ id: 'incomplete' })).toThrowError(/PanelShell/);
    const dummy = (() => ({})) as never;
    const pack = definePanelUI({
      id: 'test-svelte-pack',
      PanelShell: dummy,
      TableView: dummy,
      FormContainer: dummy,
      FieldControl: dummy,
    });
    expect(pack.id).toBe('test-svelte-pack');
  });

  it('controller preserves dirty/IME drafts across server patches and resolves conflicts safely', () => {
    const mockEnvelope: IntentResponse = {
      protocol_version: '1.0.0',
      request_id: 'sv-1',
      instance_id: 'inst-sv-1',
      revision: 1,
      schema_definition_version: '1.0.0',
      sync_mode: 'snapshot',
      snapshot: {
        route_id: 'customers.edit',
        panel: { id: 'admin', brand_name: 'Svelte Admin', tenant: { id: 't-acme', slug: 'acme-north', name: 'Acme' }, locale: 'en-US', timezone: 'America/New_York', actor: { id: 'u-admin', roles: ['admin'] } },
        navigation: [],
        resource: { slug: 'customers', label: 'Customer', plural_label: 'Customers', mode: 'edit', record_id: 'c-1', can_create: true, can_edit: true, can_delete: true },
        schema: [
          { node_id: 'form/name', name: 'name', label: 'Name', type: 'text', required: true, readonly: false, live: false, masked: false, options: null, visible_when: null, helper_text: null, formatted: { raw: 'Alex Rivera', display: 'Alex Rivera' } },
        ],
        fields: { 'form/name': 'Alex Rivera' },
      },
    };

    const ctrl = createPanelController({ baseUrl: 'http://localhost', panelId: 'admin' }, { initialEnvelope: mockEnvelope });
    ctrl.focusField('form/name');
    ctrl.setComposing('form/name', true);
    ctrl.updateField('form/name', 'アレックス', false);

    // Server patch mutates form/name while user is actively IME composing a newer draft
    ctrl.reconciler.applyResponse({
      protocol_version: '1.0.0',
      request_id: 'sv-patch',
      instance_id: 'inst-sv-1',
      revision: 2,
      schema_definition_version: '1.0.0',
      sync_mode: 'patch',
      patch: [{ op: 'replace', path: '/fields/form~1name', value: 'Server Normalized' }],
      server_mutations: [{ path: 'form/name', cause: 'normalization', revision: 2 }],
    });

    // Must keep active IME composition draft and flag deferred conflict
    expect(ctrl.getLiveFieldValue('form/name')).toBe('アレックス');
    expect(ctrl.reconciler.conflicts['form/name']?.deferredUntilCompositionEnd).toBe(true);
    ctrl.acceptServerConflict('form/name');
    expect(ctrl.getLiveFieldValue('form/name')).toBe('Server Normalized');
  });
});
