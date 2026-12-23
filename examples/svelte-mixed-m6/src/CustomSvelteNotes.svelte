<script lang="ts">
  import type { SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

  let { field, value, onChange, onFocus, onBlur, onCompositionStart, onCompositionEnd }: {
    field: SchemaFieldNode;
    value: unknown;
    onChange: (v: unknown) => void;
    onFocus: () => void;
    onBlur: () => void;
    onCompositionStart: () => void;
    onCompositionEnd: () => void;
  } = $props();

  const inputId = $derived(`field-${field.name}`);
</script>

<div class="ps-field ps-layer-custom" data-testid={`field-wrap-${field.name}`} data-ps-adapter="custom-svelte-notes">
  <label for={inputId}>{field.label} (Custom Adapter)</label>
  <textarea
    id={inputId}
    data-testid={`input-${field.name}`}
    value={value == null ? '' : String(value)}
    readonly={field.readonly}
    onfocus={onFocus}
    onblur={onBlur}
    oncompositionstart={onCompositionStart}
    oncompositionend={onCompositionEnd}
    oninput={(e) => onChange((e.currentTarget as HTMLTextAreaElement).value)}
  ></textarea>
</div>
