<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/svelte.svg" alt="Svelte 5" height="44" />
</p>

# Svelte 5 UI Host (`ui-svelte` + Bits UI + Token Pack)

Use Svelte 5 runes (`$state`, `$derived`) with `@panel-suite/ui-svelte`, `Bits UI` accessible selects, tokenized numeric inputs, lazy async custom adapters, stacked `<PortalModal>` focus management, and Svelte 5 server rendering (`svelte/server`).

- **Packages:** `@panel-suite/ui-core`, `@panel-suite/ui-svelte`, `@panel-suite/components-svelte-native`, `@panel-suite/components-svelte-bits`, `@panel-suite/components-svelte-token`
- **Measured M6 mixed bundle:** `63,091 B` JS gzip / `652 B` CSS gzip (unused adapter sentinels verified absent)
- **Verified across all 7 backends:** Laravel, Symfony, Slim, WordPress, Django, Flask, Fastify
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 1. Compose Svelte 5 Packs in `<PanelHost>`

See [examples/svelte-mixed-m6/src/App.svelte](../../examples/svelte-mixed-m6/src/App.svelte):

```svelte
<script lang="ts">
  import PanelHost from '@panel-suite/ui-svelte/PanelHost.svelte';
  import { composeSveltePack } from '@panel-suite/ui-svelte';
  import { svelteNativePack } from '@panel-suite/components-svelte-native';
  import {
    ALLOWED_DYNAMIC_COMPONENTS,
    lazyComponentRegistry,
    staticComponentRegistry,
  } from 'virtual:panel-suite-registry';

  let { config } = $props();

  const mixedPack = composeSveltePack(svelteNativePack, {
    id: '@panel-suite/mixed-svelte-bits-token',
    components: staticComponentRegistry as Record<string, never>,
    lazyComponents: lazyComponentRegistry as Record<string, never>,
    allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
  });
</script>

<PanelHost {config} pack={mixedPack} initialRoute="customers.list" />
```

## 2. Draft & IME Preservation Under Concurrent Patches

`createPanelController` in `@panel-suite/ui-svelte` wraps `@panel-suite/ui-core`'s `DraftReconciler` so active typing and multi-byte IME compositions stay intact even when server `field.update` cascades arrive out of order.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
