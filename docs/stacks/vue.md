<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/vue.svg" alt="Vue 3" height="44" />
</p>

# Vue 3 UI Host (`ui-vue` + Reka UI + PrimeVue)

Mount Panel Suite natively inside Vue `3.5+` applications with Composition API components, `Reka UI` accessible select popovers, `PrimeVue` decimal inputs, lazy dynamic custom adapters, stacked `<Teleport>` modals with `Tab`/`Escape` focus trapping, and SSR (`renderVuePanelToString`).

- **Packages:** `@ftpsofts/panel-suite-ui-core`, `@ftpsofts/panel-suite-ui-vue`, `@ftpsofts/panel-suite-components-vue-native`, `@ftpsofts/panel-suite-components-vue-reka`, `@ftpsofts/panel-suite-components-vue-primevue`
- **Measured M6 mixed bundle:** `95,386 B` JS gzip / `659 B` CSS gzip (unused adapter sentinels absent; CSS layers `ps-base` -> `ps-vue-native` -> `ps-reka` -> `ps-primevue` -> `ps-custom`)
- **Verified across all 7 backends:** Laravel, Symfony, Slim, WordPress, Django, Flask, Fastify
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 1. Register Mixed Packs and Mount `<PanelProvider>`

See [examples/vue-mixed-m6/src/main.ts](../../examples/vue-mixed-m6/src/main.ts):

```ts
import { createApp, h } from 'vue';
import PrimeVue from 'primevue/config';
import { PanelProvider, composeVuePack } from '@ftpsofts/panel-suite-ui-vue';
import { vueNativePack } from '@ftpsofts/panel-suite-components-vue-native';
import {
  ALLOWED_DYNAMIC_COMPONENTS,
  lazyComponentRegistry,
  staticComponentRegistry,
} from 'virtual:panel-suite-registry';

const mixedPack = composeVuePack(vueNativePack, {
  id: '@ftpsofts/panel-suite-mixed-vue-reka-primevue',
  components: staticComponentRegistry as Record<string, never>,
  lazyComponents: lazyComponentRegistry as Record<string, never>,
  allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
});

const app = createApp({
  render: () =>
    h(PanelProvider, {
      pack: mixedPack,
      initialRoute: 'customers.list',
      config: { baseUrl: `${window.location.origin}/admin-proxy`, panelId: 'admin', user: 'u-admin', tenant: 'acme-north' },
    }),
});
app.use(PrimeVue, { unstyled: true });
app.mount('#root');
```

## 2. Server-Side Rendering (SSR)

Import `renderVuePanelToString` from `@ftpsofts/panel-suite-ui-vue/ssr` to render initial snapshots on the server preserving exact backend `{raw, display}` currency and masked strings (`$1,234.57`, `***-001`) before browser hydration.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
