import { describe, expect, it } from 'vitest';
import type { IntentResponse } from '@ftpsofts/panel-suite-ui-core';
import { vueNativePack } from '../../components-vue-native/src/VueNativePack.js';
import { assertValidVuePack, composeVuePack, definePanelUI } from './pack.js';
import { renderVuePanelToString } from './ssr.js';

describe('@ftpsofts/panel-suite-ui-vue', () => {
  it('enforces definePanelUI / assertValidVuePack and merges mixed adapters', () => {
    expect(() => assertValidVuePack({ id: 'incomplete' })).toThrowError(/PanelShell/);
    const pack = definePanelUI(vueNativePack);
    expect(pack.id).toBe('@ftpsofts/panel-suite-components-vue-native');
    const mixed = composeVuePack(pack, { allowedDynamicComponents: ['custom:notes'] });
    expect(mixed.allowedDynamicComponents).toEqual(['custom:notes']);
  });

  it('renders Vue SSR HTML with canonical {raw, display} values & zero Intl reformatting', async () => {
    const mockEnvelope: IntentResponse = {
      protocol_version: '1.0.0',
      request_id: 'vue-ssr-1',
      instance_id: 'inst-ssr-1',
      revision: 1,
      schema_definition_version: '1.0.0',
      sync_mode: 'snapshot',
      snapshot: {
        route_id: 'customers.list',
        panel: { id: 'admin', brand_name: 'Vue SSR Admin', tenant: { id: 't-acme', slug: 'acme-north', name: 'Acme Corp' }, locale: 'en-US', timezone: 'America/New_York', actor: { id: 'u-viewer', roles: ['viewer'] } },
        navigation: [{ slug: 'customers', label: 'Customers', route_id: 'customers.list', active: true }],
        resource: { slug: 'customers', label: 'Customer', plural_label: 'Customers', mode: 'list', record_id: null, can_create: false, can_edit: false, can_delete: false },
        table: {
          columns: [
            { name: 'tax_id', label: 'Tax ID', sortable: false },
            { name: 'credit_limit', label: 'Credit Limit', sortable: true },
          ],
          rows: [
            {
              id: 'c-1',
              can_edit: false,
              can_delete: false,
              cells: {
                tax_id: { display: '***-001' },
                credit_limit: { raw: '1234.5678', display: '$1,234.57' },
              },
            },
          ],
          query: { search: '', sort: 'id', direction: 'asc', page: 1, per_page: 15 },
          total: 1,
        },
        fields: {},
      },
    };
    const html = await renderVuePanelToString({
      config: { baseUrl: 'http://localhost', panelId: 'admin', user: 'u-viewer', tenant: 'acme-north' },
      pack: vueNativePack,
      initialEnvelope: mockEnvelope,
    });
    expect(html).toContain('Vue SSR Admin');
    expect(html).toContain('$1,234.57');
    expect(html).toContain('***-001');
  });
});
