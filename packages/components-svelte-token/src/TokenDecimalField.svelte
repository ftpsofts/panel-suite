<script lang="ts">
  import type { SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

  let {
    field,
    value,
    errors,
    onChange,
    onFocus,
    onBlur,
    onCompositionStart,
    onCompositionEnd,
  }: {
    field: SchemaFieldNode;
    value: unknown;
    errors: string[];
    onChange: (v: unknown) => void;
    onFocus: () => void;
    onBlur: () => void;
    onCompositionStart: () => void;
    onCompositionEnd: () => void;
  } = $props();

  const inputId = $derived(`field-${field.name}`);
  const strVal = $derived(value === null || value === undefined ? '' : String(value));
</script>

<div class="ps-field ps-layer-token" data-testid={`field-wrap-${field.name}`} data-ps-adapter="svelte-token-decimal">
  <label for={inputId}>{field.label}{#if field.required} *{/if}</label>
  <input
    id={inputId}
    type="text"
    data-testid={`input-${field.name}`}
    value={strVal}
    readonly={field.readonly}
    onfocus={onFocus}
    onblur={onBlur}
    oncompositionstart={onCompositionStart}
    oncompositionend={onCompositionEnd}
    oninput={(e) => onChange((e.currentTarget as HTMLInputElement).value)}
  />
  {#if field.formatted?.display}
    <div class="ps-helper" data-testid={`display-hint-${field.name}`}>Formatted: {field.formatted.display}</div>
  {/if}
  {#if errors.length > 0}
    <div class="ps-field-errors" role="alert" data-testid={`error-${field.name}`}>{errors[0]}</div>
  {/if}
</div>
