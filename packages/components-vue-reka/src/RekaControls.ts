import { defineComponent, h, type PropType } from 'vue';
import { Label, SelectContent, SelectItem, SelectItemText, SelectRoot, SelectTrigger, SelectValue } from 'reka-ui';
import type { DraftConflict, SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

export const RekaSelectField = defineComponent({
  name: 'RekaSelectField',
  props: {
    field: { type: Object as PropType<SchemaFieldNode>, required: true },
    value: { validator: () => true, required: true },
    errors: { type: Array as PropType<string[]>, required: true },
    conflict: { type: Object as PropType<DraftConflict | undefined>, default: undefined },
    onChange: { type: Function as PropType<(v: unknown) => void>, required: true },
    onFocus: { type: Function as PropType<() => void>, required: true },
    onBlur: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    return () => {
      const f = props.field;
      const inputId = `field-${f.name}`;
      const strVal = props.value === null || props.value === undefined ? '' : String(props.value);

      return h('div', { class: 'ps-field ps-layer-reka', 'data-testid': `field-wrap-${f.name}`, 'data-ps-adapter': 'reka-select' }, [
        h(Label, { for: inputId }, { default: () => [f.label, f.required ? ' *' : ''] }),
        h(
          SelectRoot,
          {
            modelValue: strVal,
            disabled: f.readonly,
            'onUpdate:modelValue': (val: unknown) => props.onChange(val),
          },
          {
            default: () => [
              h(
                SelectTrigger,
                {
                  id: inputId,
                  'data-testid': `input-${f.name}`,
                  class: 'ps-reka-trigger',
                  onFocus: () => props.onFocus(),
                  onBlur: () => props.onBlur(),
                },
                { default: () => h(SelectValue, { placeholder: 'Select...' }) },
              ),
              h(
                SelectContent,
                { class: 'ps-reka-content', style: { zIndex: 'var(--ps-z-popover, 1350)' } },
                {
                  default: () =>
                    Object.entries(f.options ?? {}).map(([ov, ol]) =>
                      h(
                        SelectItem,
                        { key: ov, value: ov, class: 'ps-reka-item' },
                        { default: () => h(SelectItemText, null, { default: () => ol }) },
                      ),
                    ),
                },
              ),
            ],
          },
        ),
        props.errors.length > 0
          ? h('div', { class: 'ps-field-errors', role: 'alert', 'data-testid': `error-${f.name}` }, props.errors[0])
          : null,
      ]);
    };
  },
});
