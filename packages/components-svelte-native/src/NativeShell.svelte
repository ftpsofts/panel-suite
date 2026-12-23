<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ErrorDetail, PanelSnapshot, ProtocolEffect } from '@ftpsofts/panel-suite-ui-core';

  let { snapshot, toasts, errorBanner, busy, onNavigate, onSwitchTenant, children }: {
    snapshot: PanelSnapshot;
    toasts: ProtocolEffect[];
    errorBanner: ErrorDetail | null;
    busy: boolean;
    onNavigate: (r: string) => void;
    onSwitchTenant: (t: string) => void;
    children?: Snippet;
  } = $props();
</script>

<div class="ps-shell ps-layer-svelte-native" data-testid="panel-shell">
  <aside class="ps-sidebar" aria-label="Primary navigation">
    <div class="ps-brand" data-testid="panel-brand">{snapshot.panel.brand_name}</div>
    <div class="ps-tenant-switcher">
      <label for="ps-tenant-select">Tenant</label>
      <select
        id="ps-tenant-select"
        data-testid="tenant-switcher"
        value={snapshot.panel.tenant?.slug ?? ''}
        onchange={(e) => onSwitchTenant((e.currentTarget as HTMLSelectElement).value)}
      >
        <option value="acme-north">Acme North</option>
        <option value="beta-south">Beta South</option>
      </select>
    </div>
    <nav class="ps-nav">
      {#each snapshot.navigation as item (item.slug)}
        <button
          type="button"
          data-testid={`nav-${item.slug}`}
          class={item.active ? 'ps-nav-item ps-nav-active' : 'ps-nav-item'}
          aria-current={item.active ? 'page' : undefined}
          onclick={() => onNavigate(item.route_id)}
        >
          {item.label}
        </button>
      {/each}
    </nav>
  </aside>
  <main class="ps-main">
    {#if busy}
      <div class="ps-busy" role="status" aria-live="polite" data-testid="busy-indicator">Syncing...</div>
    {/if}
    {#if errorBanner}
      <div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner">
        <strong>{errorBanner.code}:</strong> {errorBanner.message}
      </div>
    {/if}
    {#if toasts.length > 0}
      <div class="ps-toasts" aria-live="polite" data-testid="toast-list">
        {#each toasts.slice(-3) as t (t.effect_id)}
          <div class="ps-toast">{String(t.payload.title ?? 'Done')}</div>
        {/each}
      </div>
    {/if}
    {@render children?.()}
  </main>
</div>
