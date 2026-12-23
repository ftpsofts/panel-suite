<script lang="ts">
  import PanelHost from '@ftpsofts/panel-suite-ui-svelte/PanelHost.svelte';
  import PortalModal from '@ftpsofts/panel-suite-ui-svelte/PortalModal.svelte';
  import { composeSveltePack } from '@ftpsofts/panel-suite-ui-svelte';
  import { svelteNativePack } from '@ftpsofts/panel-suite-components-svelte-native';
  import type { ClientConfig, IntentResponse } from '@ftpsofts/panel-suite-ui-core';
  import {
    ALLOWED_DYNAMIC_COMPONENTS,
    lazyComponentRegistry,
    staticComponentRegistry,
  } from 'virtual:panel-suite-registry';

  let {
    config,
    initialRoute = 'customers.list',
    initialEnvelope = null,
  }: {
    config: ClientConfig;
    initialRoute?: string;
    initialEnvelope?: IntentResponse | null;
  } = $props();

  const mixedPack = composeSveltePack(svelteNativePack, {
    id: '@ftpsofts/panel-suite-mixed-svelte-bits-token',
    components: staticComponentRegistry as Record<string, never>,
    lazyComponents: lazyComponentRegistry as Record<string, never>,
    allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
  });

  let modalOpen = $state(false);
  let stackedOpen = $state(false);
</script>

<div>
  <div style="padding: 0.5rem 1rem; background: #e2e8f0; display: flex; justify-content: space-between; align-items: center;">
    <span data-testid="mixed-pack-badge">Mixed Svelte 5 Pack: Native + Bits UI + Token + Custom</span>
    <button type="button" data-testid="btn-open-a11y-modal" onclick={() => (modalOpen = true)}>
      Keyboard Shortcuts
    </button>
  </div>

  <PanelHost {config} pack={mixedPack} {initialRoute} {initialEnvelope} />

  <PortalModal open={modalOpen} title="Panel Suite Shortcuts" stackLevel={0} onClose={() => (modalOpen = false)}>
    <p>Press Tab to cycle focus inside this dialog and Escape to close.</p>
    <button type="button" data-testid="btn-open-stacked-modal" onclick={() => (stackedOpen = true)}>Open Stacked Confirm</button>
    <button type="button" data-testid="modal-primary-action" onclick={() => (modalOpen = false)}>Got it</button>
  </PortalModal>

  <PortalModal open={stackedOpen} title="Stacked Action Confirm" stackLevel={1} onClose={() => (stackedOpen = false)}>
    <p>Nested modal layer preserves stack focus restoration.</p>
    <button type="button" data-testid="stacked-confirm-close" onclick={() => (stackedOpen = false)}>Done</button>
  </PortalModal>
</div>
