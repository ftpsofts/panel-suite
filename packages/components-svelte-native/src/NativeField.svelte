<script lang="ts">
  import type { DraftConflict, SchemaFieldNode } from '@ftpsofts/panel-suite-ui-core';

  let {
    field,
    value,
    errors,
    conflict = undefined,
    onChange,
    onFocus,
    onBlur,
    onCompositionStart,
    onCompositionEnd,
    onAcceptServerConflict,
    onReapplyDraftConflict,
  }: {
    field: SchemaFieldNode;
    value: unknown;
    errors: string[];
    conflict?: DraftConflict;
    onChange: (v: unknown) => void;
    onFocus: () => void;
    onBlur: () => void;
    onCompositionStart: () => void;
    onCompositionEnd: () => void;
    onAcceptServerConflict: () => void;
    onReapplyDraftConflict: () => void;
  } = $props();

  const inputId = $derived(`field-${field.name}`);
  const strVal = $derived(value === null || value === undefined ? '' : String(value));
  const isMasked = $derived(field.masked && !('raw' in (field.formatted ?? {})));
</script>

<div class="ps-field" data-testid={`field-wrap-${field.name}`}>
  <label for={inputId}>{field.label}{#if field.required}<span aria-hidden="true"> *</span>{/if}</label>
  {#if isMasked}
    <div id={inputId} class="ps-masked-val" data-testid={`masked-${field.name}`}>{field.formatted?.display ?? ''}</div>
  {:else if field.type === 'select'}
    <select
      id={inputId}
      data-testid={`input-${field.name}`}
      value={strVal}
      disabled={field.readonly}
      onfocus={onFocus}
      onblur={onBlur}
      onchange={(e) => onChange((e.currentTarget as HTMLSelectElement).value)}
    >
      <option value="">Select...</option>
      {#each Object.entries(field.options ?? {}) as [ov, ol] (ov)}
        <option value={ov}>{ol}</option>
      {/each}
    </select>
  {:else if field.type === 'textarea'}
    <textarea
      id={inputId}
      data-testid={`input-${field.name}`}
      value={strVal}
      readonly={field.readonly}
      onfocus={onFocus}
      onblur={onBlur}
      oncompositionstart={onCompositionStart}
      oncompositionend={onCompositionEnd}
      oninput={(e) => onChange((e.currentTarget as HTMLTextAreaElement).value)}
    ></textarea>
  {:else}
    <input
      id={inputId}
      type={field.type === 'email' ? 'email' : field.type === 'date' ? 'date' : 'text'}
      data-testid={`input-${field.name}`}
      value={strVal}
      readonly={field.readonly}
      onfocus={onFocus}
      onblur={onBlur}
      oncompositionstart={onCompositionStart}
      oncompositionend={onCompositionEnd}
      oninput={(e) => onChange((e.currentTarget as HTMLInputElement).value)}
    />
  {/if}
  {#if field.type === 'decimal' && field.formatted?.display}
    <div class="ps-helper" data-testid={`display-hint-${field.name}`}>Formatted: {field.formatted.display}</div>
  {/if}
  {#if conflict}
    <div class="ps-conflict" role="alert" data-testid={`conflict-${field.name}`}>
      <span>Server updated ({conflict.cause}) -> "{String(conflict.serverValue ?? '')}"</span>
      <button type="button" onclick={onAcceptServerConflict}>Accept server</button>
      <button type="button" onclick={onReapplyDraftConflict}>Reapply mine</button>
    </div>
  {/if}
  {#if errors.length > 0}
    <div class="ps-field-errors" role="alert" data-testid={`error-${field.name}`}>
      {#each errors as err (err)}
        <div>{err}</div>
      {/each}
    </div>
  {/if}
</div>
