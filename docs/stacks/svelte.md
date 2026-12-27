<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/svelte.svg" alt="Svelte 5" height="44" />
</p>

# Svelte 5 UI Host (`ui-svelte` + Bits UI + Token Pack)

Use Svelte 5 runes (`$state`, `$derived`) with `@ftpsofts/panel-suite-ui-svelte`, `Bits UI` accessible selects, tokenized numeric inputs, lazy async custom adapters, stacked `<PortalModal>` focus management, and Svelte 5 server rendering (`svelte/server`).

- **Packages:** `@ftpsofts/panel-suite-ui-core`, `@ftpsofts/panel-suite-ui-svelte`, `@ftpsofts/panel-suite-components-svelte-native`, `@ftpsofts/panel-suite-components-svelte-bits`, `@ftpsofts/panel-suite-components-svelte-token`
- **Measured M6 mixed bundle:** `63,091 B` JS gzip / `652 B` CSS gzip (unused adapter sentinels verified absent)
- **Verified across all 7 backends:** Laravel, Symfony, Slim, WordPress, Django, Flask, Fastify
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / Svelte 5 UI Host)

**1. Backend runtime package:** Pair with any Panel Suite backend (`ftpsofts/panel-suite-adapter-{laravel,symfony,slim,wordpress}`, `ftpsofts-panel-suite-{django,flask}`, or `@ftpsofts/panel-suite-adapter-fastify`).

**2. CLI & Svelte 5 UI host packages (npm):**
```bash
# Current RC (0.1.0-rc.1)
pnpm add @ftpsofts/panel-suite-ui-core@rc @ftpsofts/panel-suite-ui-svelte@rc @ftpsofts/panel-suite-components-svelte-native@rc @ftpsofts/panel-suite-components-svelte-bits@rc @ftpsofts/panel-suite-components-svelte-token@rc @ftpsofts/panel-suite-vite-plugin-compiler@rc
npm i -g @ftpsofts/panel-suite-cli@rc

# Upcoming stable (0.1.x)
pnpm add @ftpsofts/panel-suite-ui-core @ftpsofts/panel-suite-ui-svelte @ftpsofts/panel-suite-components-svelte-native @ftpsofts/panel-suite-components-svelte-bits @ftpsofts/panel-suite-components-svelte-token @ftpsofts/panel-suite-vite-plugin-compiler
npm i -g @ftpsofts/panel-suite-cli
```

## 1. Compose Svelte 5 Packs in `<PanelHost>`

See [examples/svelte-mixed-m6/src/App.svelte](../../examples/svelte-mixed-m6/src/App.svelte):

```svelte
<script lang="ts">
  import PanelHost from '@ftpsofts/panel-suite-ui-svelte/PanelHost.svelte';
  import { composeSveltePack } from '@ftpsofts/panel-suite-ui-svelte';
  import { svelteNativePack } from '@ftpsofts/panel-suite-components-svelte-native';
  import {
    ALLOWED_DYNAMIC_COMPONENTS,
    lazyComponentRegistry,
    staticComponentRegistry,
  } from 'virtual:panel-suite-registry';

  let { config } = $props();

  const mixedPack = composeSveltePack(svelteNativePack, {
    id: '@ftpsofts/panel-suite-mixed-svelte-bits-token',
    components: staticComponentRegistry as Record<string, never>,
    lazyComponents: lazyComponentRegistry as Record<string, never>,
    allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
  });
</script>

<PanelHost {config} pack={mixedPack} initialRoute="customers.list" />
```

## 2. Draft & IME Preservation Under Concurrent Patches

`createPanelController` in `@ftpsofts/panel-suite-ui-svelte` wraps `@ftpsofts/panel-suite-ui-core`'s `DraftReconciler` so active typing and multi-byte IME compositions stay intact even when server `field.update` cascades arrive out of order.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
