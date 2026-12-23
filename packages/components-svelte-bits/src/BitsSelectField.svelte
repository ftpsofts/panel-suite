<script lang="ts">
  import { Label, Select } from 'bits-ui';
  import type { DraftConflict, SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

  let {
    field,
    value,
    errors,
    onChange,
    onFocus,
    onBlur,
  }: {
    field: SchemaFieldNode;
    value: unknown;
    errors: string[];
    conflict?: DraftConflict;
    onChange: (v: unknown) => void;
    onFocus: () => void;
    onBlur: () => void;
  } = $props();

  const inputId = $derived(`field-${field.name}`);
  const strVal = $derived(value === null || value === undefined ? '' : String(value));
  const items = $derived(Object.entries(field.options ?? {}).map(([v, label]) => ({ value: v, label })));
</script>

<div class="ps-field ps-layer-bits" data-testid={`field-wrap-${field.name}`} data-ps-adapter="bits-select">
  <Label.Root for={inputId}>{field.label}{#if field.required} *{/if}</Label.Root>
  <Select.Root
    type="single"
    value={strVal}
    {items}
    disabled={field.readonly}
    onValueChange={(v) => onChange(v)}
  >
    <Select.Trigger
      id={inputId}
      data-testid={`input-${field.name}`}
      class="ps-bits-trigger"
      onfocus={onFocus}
      onblur={onBlur}
    >
      {field.options?.[strVal] ?? 'Select...'}
    </Select.Trigger>
    <Select.Content class="ps-bits-content" style="z-index: var(--ps-z-popover, 1350)">
      {#each items as opt (opt.value)}
        <Select.Item value={opt.value} label={opt.label} class="ps-bits-item">
          {opt.label}
        </Select.Item>
      {/each}
    </Select.Content>
  </Select.Root>
  {#if errors.length > 0}
    <div class="ps-field-errors" role="alert" data-testid={`error-${field.name}`}>{errors[0]}</div>
  {/if}
</div>
