import { describe, expect, it } from 'vitest';
import { assertValidComponentPack, composeComponentPack, type UiComponentPack } from './pack.js';
import { DynamicFieldResolver } from './PortalModal.js';

describe('ui-react component pack contract', () => {
  it('fails deterministically when a required component adapter is missing', () => {
    expect(() => assertValidComponentPack({ id: 'incomplete' })).toThrow(/Missing required UI component adapter/);
  });

  it('rejects unregistered or non-allowlisted dynamic component strings', () => {
    const basePack: UiComponentPack = {
      id: 'test-pack',
      PanelShell: ({ children }) => children,
      TableView: () => null,
      FormContainer: ({ children }) => children,
      FieldControl: () => null,
    };
    const mixed = composeComponentPack(basePack, {
      allowedDynamicComponents: ['acme:notes'],
      lazyComponents: {
        'acme:notes': async () => ({ default: () => null }),
      },
    });

    expect(() =>
      DynamicFieldResolver({
        pack: mixed,
        props: {
          field: {
            node_id: 'form/evil',
            name: 'evil',
            label: 'Evil',
            type: 'text',
            component: 'evil:unregistered',
            required: false,
            readonly: false,
            live: false,
            masked: false,
            options: null,
            visible_when: null,
            helper_text: null,
            formatted: { display: '' },
          },
          value: '',
          errors: [],
          onChange: () => {},
          onFocus: () => {},
          onBlur: () => {},
          onCompositionStart: () => {},
          onCompositionEnd: () => {},
          onAcceptServerConflict: () => {},
          onReapplyDraftConflict: () => {},
        },
      }),
    ).toThrow(/Unregistered or disallowed dynamic component adapter: evil:unregistered/);
  });
});
