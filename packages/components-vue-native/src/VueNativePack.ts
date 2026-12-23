import { defineComponent, h, type PropType } from 'vue';
import type {
  DraftConflict,
  ErrorDetail,
  PanelSnapshot,
  ProtocolEffect,
  SchemaFieldNode,
  TableColumnMeta,
  TableRowModel,
} from '@ftpsofts/panel-suite-ui-core';
import { definePanelUI } from '@ftpsofts/panel-suite-ui-vue';

const PanelShell = defineComponent({
  name: 'VueNativePanelShell',
  props: {
    snapshot: { type: Object as PropType<PanelSnapshot>, required: true },
    toasts: { type: Array as PropType<ProtocolEffect[]>, required: true },
    errorBanner: { type: Object as PropType<ErrorDetail | null>, default: null },
    busy: { type: Boolean, required: true },
    onNavigate: { type: Function as PropType<(r: string) => void>, required: true },
    onSwitchTenant: { type: Function as PropType<(t: string) => void>, required: true },
  },
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'ps-shell ps-layer-vue-native', 'data-testid': 'panel-shell' }, [
        h('aside', { class: 'ps-sidebar', 'aria-label': 'Primary navigation' }, [
          h('div', { class: 'ps-brand', 'data-testid': 'panel-brand' }, props.snapshot.panel.brand_name),
          h('div', { class: 'ps-tenant-switcher' }, [
            h('label', { for: 'ps-tenant-select' }, 'Tenant'),
            h(
              'select',
              {
                id: 'ps-tenant-select',
                'data-testid': 'tenant-switcher',
                value: props.snapshot.panel.tenant?.slug ?? '',
                onChange: (e: Event) => props.onSwitchTenant((e.target as HTMLSelectElement).value),
              },
              [
                h('option', { value: 'acme-north' }, 'Acme North'),
                h('option', { value: 'beta-south' }, 'Beta South'),
              ],
            ),
          ]),
          h(
            'nav',
            { class: 'ps-nav' },
            props.snapshot.navigation.map((item) =>
              h(
                'button',
                {
                  key: item.slug,
                  type: 'button',
                  'data-testid': `nav-${item.slug}`,
                  class: item.active ? 'ps-nav-item ps-nav-active' : 'ps-nav-item',
                  'aria-current': item.active ? 'page' : undefined,
                  onClick: () => props.onNavigate(item.route_id),
                },
                item.label,
              ),
            ),
          ),
        ]),
        h('main', { class: 'ps-main' }, [
          props.busy
            ? h('div', { class: 'ps-busy', role: 'status', 'aria-live': 'polite', 'data-testid': 'busy-indicator' }, 'Syncing...')
            : null,
          props.errorBanner
            ? h('div', { class: 'ps-alert ps-alert-error', role: 'alert', 'data-testid': 'error-banner' }, [
                h('strong', null, `${props.errorBanner.code}:`),
                ` ${props.errorBanner.message}`,
              ])
            : null,
          props.toasts.length > 0
            ? h(
                'div',
                { class: 'ps-toasts', 'aria-live': 'polite', 'data-testid': 'toast-list' },
                props.toasts.slice(-3).map((t) =>
                  h('div', { key: t.effect_id, class: 'ps-toast' }, String(t.payload.title ?? 'Done')),
                ),
              )
            : null,
          slots.default?.(),
        ]),
      ]);
  },
});

const TableView = defineComponent({
  name: 'VueNativeTableView',
  props: {
    columns: { type: Array as PropType<TableColumnMeta[]>, required: true },
    rows: { type: Array as PropType<TableRowModel[]>, required: true },
    total: { type: Number, required: true },
    search: { type: String, required: true },
    sort: { type: String, required: true },
    direction: { type: String as PropType<'asc' | 'desc'>, required: true },
    canCreate: { type: Boolean, required: true },
    onSearchChange: { type: Function as PropType<(q: string) => void>, required: true },
    onSortChange: { type: Function as PropType<(c: string) => void>, required: true },
    onCreateClick: { type: Function as PropType<() => void>, required: true },
    onEditRow: { type: Function as PropType<(id: string) => void>, required: true },
    onDeleteRow: { type: Function as PropType<(id: string) => void>, required: true },
  },
  setup(props) {
    return () =>
      h('section', { class: 'ps-card', 'data-testid': 'table-view' }, [
        h('div', { class: 'ps-toolbar' }, [
          h('input', {
            type: 'search',
            'aria-label': 'Search records',
            'data-testid': 'table-search',
            placeholder: 'Search...',
            value: props.search,
            onInput: (e: Event) => props.onSearchChange((e.target as HTMLInputElement).value),
          }),
          props.canCreate
            ? h(
                'button',
                { type: 'button', class: 'ps-btn-primary', 'data-testid': 'btn-create', onClick: () => props.onCreateClick() },
                'New Record',
              )
            : null,
        ]),
        h('table', { class: 'ps-table' }, [
          h('thead', null, [
            h('tr', null, [
              ...props.columns.map((col) =>
                h('th', { key: col.name }, [
                  col.sortable
                    ? h(
                        'button',
                        { type: 'button', class: 'ps-sort-btn', onClick: () => props.onSortChange(col.name) },
                        `${col.label} ${props.sort === col.name ? (props.direction === 'asc' ? '↑' : '↓') : ''}`,
                      )
                    : col.label,
                ]),
              ),
              h('th', null, 'Actions'),
            ]),
          ]),
          h(
            'tbody',
            null,
            props.rows.map((row) =>
              h('tr', { key: row.id, 'data-testid': `row-${row.id}` }, [
                ...props.columns.map((col) => {
                  const cell = row.cells[col.name];
                  return h('td', { key: col.name, 'data-testid': `cell-${row.id}-${col.name}` }, cell?.display ?? '');
                }),
                h('td', { class: 'ps-row-actions' }, [
                  row.can_edit
                    ? h(
                        'button',
                        { type: 'button', class: 'ps-btn-secondary', 'data-testid': `edit-${row.id}`, onClick: () => props.onEditRow(row.id) },
                        'Edit',
                      )
                    : null,
                  row.can_delete
                    ? h(
                        'button',
                        { type: 'button', class: 'ps-btn-danger', 'data-testid': `delete-${row.id}`, onClick: () => props.onDeleteRow(row.id) },
                        'Delete',
                      )
                    : null,
                ]),
              ]),
            ),
          ),
        ]),
        h('div', { class: 'ps-table-footer', 'data-testid': 'table-total' }, `Total: ${props.total}`),
      ]);
  },
});

const FormContainer = defineComponent({
  name: 'VueNativeFormContainer',
  props: {
    title: { type: String, required: true },
    mode: { type: String as PropType<'create' | 'edit' | 'view'>, required: true },
    onSubmit: { type: Function as PropType<() => void>, required: true },
    onCancel: { type: Function as PropType<() => void>, required: true },
    onDelete: { type: Function as PropType<() => void>, default: undefined },
    canDelete: { type: Boolean, required: true },
  },
  setup(props, { slots }) {
    return () =>
      h(
        'form',
        {
          class: 'ps-card ps-form',
          'data-testid': 'resource-form',
          onSubmit: (e: Event) => {
            e.preventDefault();
            props.onSubmit();
          },
        },
        [
          h('h2', null, props.title),
          h('div', { class: 'ps-form-fields' }, slots.default?.()),
          h('div', { class: 'ps-form-actions' }, [
            props.mode !== 'view'
              ? h('button', { type: 'submit', class: 'ps-btn-primary', 'data-testid': 'btn-save' }, props.mode === 'create' ? 'Create' : 'Save Changes')
              : null,
            h('button', { type: 'button', class: 'ps-btn-secondary', 'data-testid': 'btn-cancel', onClick: () => props.onCancel() }, 'Back'),
            props.mode === 'edit' && props.canDelete && props.onDelete
              ? h('button', { type: 'button', class: 'ps-btn-danger', 'data-testid': 'btn-delete', onClick: () => props.onDelete!() }, 'Delete')
              : null,
          ]),
        ],
      );
  },
});

export const VueNativeFieldControl = defineComponent({
  name: 'VueNativeFieldControl',
  props: {
    field: { type: Object as PropType<SchemaFieldNode>, required: true },
    value: { validator: () => true, required: true },
    errors: { type: Array as PropType<string[]>, required: true },
    conflict: { type: Object as PropType<DraftConflict | undefined>, default: undefined },
    onChange: { type: Function as PropType<(v: unknown) => void>, required: true },
    onFocus: { type: Function as PropType<() => void>, required: true },
    onBlur: { type: Function as PropType<() => void>, required: true },
    onCompositionStart: { type: Function as PropType<() => void>, required: true },
    onCompositionEnd: { type: Function as PropType<() => void>, required: true },
    onAcceptServerConflict: { type: Function as PropType<() => void>, required: true },
    onReapplyDraftConflict: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    return () => {
      const f = props.field;
      const inputId = `field-${f.name}`;
      const strVal = props.value === null || props.value === undefined ? '' : String(props.value);
      const isMasked = f.masked && !('raw' in (f.formatted ?? {}));

      let control: ReturnType<typeof h>;
      if (isMasked) {
        control = h('div', { id: inputId, class: 'ps-masked-val', 'data-testid': `masked-${f.name}` }, f.formatted?.display ?? '');
      } else if (f.type === 'select') {
        control = h(
          'select',
          {
            id: inputId,
            'data-testid': `input-${f.name}`,
            value: strVal,
            disabled: f.readonly,
            onFocus: props.onFocus,
            onBlur: props.onBlur,
            onChange: (e: Event) => props.onChange((e.target as HTMLSelectElement).value),
          },
          [
            h('option', { value: '' }, 'Select...'),
            ...Object.entries(f.options ?? {}).map(([ov, ol]) => h('option', { key: ov, value: ov }, String(ol))),
          ],
        );
      } else if (f.type === 'textarea') {
        control = h('textarea', {
          id: inputId,
          'data-testid': `input-${f.name}`,
          value: strVal,
          readonly: f.readonly,
          onFocus: props.onFocus,
          onBlur: props.onBlur,
          onCompositionstart: props.onCompositionStart,
          onCompositionend: props.onCompositionEnd,
          onInput: (e: Event) => props.onChange((e.target as HTMLTextAreaElement).value),
        });
      } else {
        control = h('input', {
          id: inputId,
          type: f.type === 'email' ? 'email' : f.type === 'date' ? 'date' : 'text',
          'data-testid': `input-${f.name}`,
          value: strVal,
          readonly: f.readonly,
          onFocus: props.onFocus,
          onBlur: props.onBlur,
          onCompositionstart: props.onCompositionStart,
          onCompositionend: props.onCompositionEnd,
          onInput: (e: Event) => props.onChange((e.target as HTMLInputElement).value),
        });
      }

      return h('div', { class: 'ps-field', 'data-testid': `field-wrap-${f.name}` }, [
        h('label', { for: inputId }, [f.label, f.required ? h('span', { 'aria-hidden': 'true' }, ' *') : null]),
        control,
        f.type === 'decimal' && f.formatted?.display
          ? h('div', { class: 'ps-helper', 'data-testid': `display-hint-${f.name}` }, `Formatted: ${f.formatted.display}`)
          : null,
        props.conflict
          ? h('div', { class: 'ps-conflict', role: 'alert', 'data-testid': `conflict-${f.name}` }, [
              h('span', null, `Server updated (${props.conflict.cause}) -> "${String(props.conflict.serverValue ?? '')}"`),
              h('button', { type: 'button', onClick: () => props.onAcceptServerConflict() }, 'Accept server'),
              h('button', { type: 'button', onClick: () => props.onReapplyDraftConflict() }, 'Reapply mine'),
            ])
          : null,
        props.errors.length > 0
          ? h(
              'div',
              { class: 'ps-field-errors', role: 'alert', 'data-testid': `error-${f.name}` },
              props.errors.map((err, i) => h('div', { key: i }, err)),
            )
          : null,
      ]);
    };
  },
});

export const vueNativePack = definePanelUI({
  id: '@ftpsofts/panel-suite-components-vue-native',
  PanelShell,
  TableView,
  FormContainer,
  FieldControl: VueNativeFieldControl,
});
