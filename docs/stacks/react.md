<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/react.svg" alt="React 19" height="44" />
</p>

# React 19 UI Host (`ui-react` + shadcn + MUI)

Use React 19 with `@ftpsofts/panel-suite-ui-react` and mix component packs inside the same panel (`shadcn/ui` base tables and inputs + `Material UI` selects/decimals + lazy-loaded third-party custom controls) using CSS `@layer` isolation and strict CSP nonces.

- **Packages:** `@ftpsofts/panel-suite-ui-core`, `@ftpsofts/panel-suite-ui-react`, `@ftpsofts/panel-suite-components-react-shadcn`, `@ftpsofts/panel-suite-components-react-mui`, `@ftpsofts/panel-suite-vite-plugin-compiler`
- **Verified across all 7 backends:** Laravel, Symfony, Slim, WordPress, Django, Flask, Fastify
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / React UI Host)

**1. Backend runtime package:** Pair with any Panel Suite backend (`ftpsofts/panel-suite-adapter-{laravel,symfony,slim,wordpress}`, `ftpsofts-panel-suite-{django,flask}`, or `@ftpsofts/panel-suite-adapter-fastify`).

**2. CLI & React UI host packages (npm):**
```bash
# Current RC (0.1.0-rc.1)
pnpm add @ftpsofts/panel-suite-ui-core@rc @ftpsofts/panel-suite-ui-react@rc @ftpsofts/panel-suite-components-react-shadcn@rc @ftpsofts/panel-suite-components-react-mui@rc @ftpsofts/panel-suite-vite-plugin-compiler@rc
npm i -g @ftpsofts/panel-suite-cli@rc

# Upcoming stable (0.1.x)
pnpm add @ftpsofts/panel-suite-ui-core @ftpsofts/panel-suite-ui-react @ftpsofts/panel-suite-components-react-shadcn @ftpsofts/panel-suite-components-react-mui @ftpsofts/panel-suite-vite-plugin-compiler
npm i -g @ftpsofts/panel-suite-cli
```

## 1. Compose Packs and Mount `<PanelProvider>`

See the full working app in [examples/react-mixed-m2/frontend/src/main.tsx](../../examples/react-mixed-m2/frontend/src/main.tsx):

```tsx
import { PanelProvider, AccessibleModal, composeComponentPack } from '@ftpsofts/panel-suite-ui-react';
import { shadcnPack } from '@ftpsofts/panel-suite-components-react-shadcn';
import { MuiCspWrapper } from '@ftpsofts/panel-suite-components-react-mui/controls';
import {
  ALLOWED_DYNAMIC_COMPONENTS,
  lazyComponentRegistry,
  staticComponentRegistry,
} from 'virtual:panel-suite-registry';

const mixedPack = composeComponentPack(shadcnPack, {
  id: '@ftpsofts/panel-suite-mixed-shadcn-mui',
  components: staticComponentRegistry,
  lazyComponents: lazyComponentRegistry,
  allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
});

export function AdminApp({ cspNonce, basePath }: { cspNonce?: string; basePath: string }) {
  return (
    <MuiCspWrapper nonce={cspNonce}>
      <PanelProvider
        pack={mixedPack}
        initialRoute="customers.list"
        config={{
          baseUrl: `${window.location.origin}${basePath}`,
          panelId: 'admin',
          user: 'u-admin',
          tenant: 'acme-north',
        }}
      />
    </MuiCspWrapper>
  );
}
```

## 2. Build-Time Safety Guarantees

`@ftpsofts/panel-suite-vite-plugin-compiler` validates `requiredComponentAdapters`, tree-shakes unused library adapters out of the emitted bundle, and fails the build cleanly whenever a declared component adapter is missing.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
