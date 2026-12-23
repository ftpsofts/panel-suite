import { defineComponent, h, type PropType } from 'vue';
import type { DraftConflict, SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

export const CustomVueNotesAdapter = defineComponent({
  name: 'CustomVueNotesAdapter',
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
      return h('div', { class: 'ps-field ps-layer-custom', 'data-testid': `field-wrap-${f.name}`, 'data-ps-adapter': 'custom-vue-notes' }, [
        h('label', { for: inputId }, `${f.label} (Custom Adapter)`),
        h('textarea', {
          id: inputId,
          'data-testid': `input-${f.name}`,
          value: props.value == null ? '' : String(props.value),
          readonly: f.readonly,
          onFocus: () => props.onFocus(),
          onBlur: () => props.onBlur(),
          onCompositionstart: () => props.onCompositionStart(),
          onCompositionend: () => props.onCompositionEnd(),
          onInput: (e: Event) => props.onChange((e.target as HTMLTextAreaElement).value),
        }),
      ]);
    };
  },
});
