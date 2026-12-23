import { defineComponent, h, type PropType } from 'vue';
import InputText from 'primevue/inputtext';
import type { DraftConflict, SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

export const PrimeVueDecimalField = defineComponent({
  name: 'PrimeVueDecimalField',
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
  },
  setup(props) {
    return () => {
      const f = props.field;
      const inputId = `field-${f.name}`;
      const strVal = props.value === null || props.value === undefined ? '' : String(props.value);

      return h('div', { class: 'ps-field ps-layer-primevue', 'data-testid': `field-wrap-${f.name}`, 'data-ps-adapter': 'primevue-decimal' }, [
        h('label', { for: inputId }, [f.label, f.required ? ' *' : '']),
        h(InputText as never, {
          id: inputId,
          type: 'text',
          'data-testid': `input-${f.name}`,
          modelValue: strVal,
          readonly: f.readonly,
          invalid: props.errors.length > 0,
          'onUpdate:modelValue': (v: string | undefined) => props.onChange(v ?? ''),
          onFocus: () => props.onFocus(),
          onBlur: () => props.onBlur(),
          onCompositionstart: () => props.onCompositionStart(),
          onCompositionend: () => props.onCompositionEnd(),
        }),
        f.formatted?.display
          ? h('div', { class: 'ps-helper', 'data-testid': `display-hint-${f.name}` }, `Formatted: ${f.formatted.display}`)
          : null,
        props.errors.length > 0
          ? h('div', { class: 'ps-field-errors', role: 'alert', 'data-testid': `error-${f.name}` }, props.errors[0])
          : null,
      ]);
    };
  },
});
