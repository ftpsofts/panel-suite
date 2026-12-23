<script lang="ts">
  import type { Snippet } from 'svelte';

  let { title, mode, onSubmit, onCancel, onDelete, canDelete, children }: {
    title: string;
    mode: 'create' | 'edit' | 'view';
    onSubmit: () => void;
    onCancel: () => void;
    onDelete?: () => void;
    canDelete: boolean;
    children?: Snippet;
  } = $props();
</script>

<form
  class="ps-card ps-form"
  data-testid="resource-form"
  onsubmit={(e) => {
    e.preventDefault();
    onSubmit();
  }}
>
  <h2>{title}</h2>
  <div class="ps-form-fields">{@render children?.()}</div>
  <div class="ps-form-actions">
    {#if mode !== 'view'}
      <button type="submit" class="ps-btn-primary" data-testid="btn-save">
        {mode === 'create' ? 'Create' : 'Save Changes'}
      </button>
    {/if}
    <button type="button" class="ps-btn-secondary" data-testid="btn-cancel" onclick={onCancel}>Back</button>
    {#if mode === 'edit' && canDelete && onDelete}
      <button type="button" class="ps-btn-danger" data-testid="btn-delete" onclick={onDelete}>Delete</button>
    {/if}
  </div>
</form>
