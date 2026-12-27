<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/angular.svg" alt="Angular 22" height="44" />
</p>

# Angular 22 UI Host (`ui-angular` + Angular Material)

Use Panel Suite inside Angular `22.3+` standalone zoneless applications built natively with `@angular/build:application` (`ng build`) and `@ftpsofts/panel-suite-build-angular`. Never force Vite onto Angular apps; Panel Suite validates your adapter manifest and compiles directly through the native Angular CLI toolchain with strict `CSP_NONCE` support and AOT SSR (`@angular/platform-server`).

- **Packages:** `@ftpsofts/panel-suite-ui-core`, `@ftpsofts/panel-suite-ui-angular`, `@ftpsofts/panel-suite-build-angular`, `@ftpsofts/panel-suite-components-angular-native`, `@ftpsofts/panel-suite-components-angular-material`, `@ftpsofts/panel-suite-components-angular-custom`
- **Measured M6 mixed bundle:** `141,065 B` JS gzip / `642 B` CSS gzip (unused Material adapter sentinel absent; strict CSP without `unsafe-eval` or `unsafe-inline`)
- **Verified across all 7 backends:** Laravel, Symfony, Slim, WordPress, Django, Flask, Fastify
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / Angular 22 UI Host)

**1. Backend runtime package:** Pair with any Panel Suite backend (`ftpsofts/panel-suite-adapter-{laravel,symfony,slim,wordpress}`, `ftpsofts-panel-suite-{django,flask}`, or `@ftpsofts/panel-suite-adapter-fastify`).

**2. CLI & Angular 22 UI host packages (npm):**
```bash
# Current RC (0.1.0-rc.1)
pnpm add @ftpsofts/panel-suite-ui-core@rc @ftpsofts/panel-suite-ui-angular@rc @ftpsofts/panel-suite-build-angular@rc @ftpsofts/panel-suite-components-angular-native@rc @ftpsofts/panel-suite-components-angular-material@rc @ftpsofts/panel-suite-components-angular-custom@rc
npm i -g @ftpsofts/panel-suite-cli@rc

# Upcoming stable (0.1.x)
pnpm add @ftpsofts/panel-suite-ui-core @ftpsofts/panel-suite-ui-angular @ftpsofts/panel-suite-build-angular @ftpsofts/panel-suite-components-angular-native @ftpsofts/panel-suite-components-angular-material @ftpsofts/panel-suite-components-angular-custom
npm i -g @ftpsofts/panel-suite-cli
```

## 1. Define Your Angular Pack & Mount `<ps-panel-host>`

See [examples/angular-mixed-m6/src/app/app.component.ts](../../examples/angular-mixed-m6/src/app/app.component.ts) and [examples/angular-mixed-m6/scripts/build-panel.mjs](../../examples/angular-mixed-m6/scripts/build-panel.mjs):

```ts
import { Component } from '@angular/core';
import { PanelHostComponent, composeAngularPack } from '@ftpsofts/panel-suite-ui-angular';
import { angularNativePack } from '@ftpsofts/panel-suite-components-angular-native';
import {
  ALLOWED_DYNAMIC_COMPONENTS,
  lazyComponentRegistry,
  staticComponentRegistry,
} from './generated-registry.js';

export const mixedAngularPack = composeAngularPack(angularNativePack, {
  id: '@ftpsofts/panel-suite-mixed-angular-material-custom',
  components: staticComponentRegistry,
  lazyComponents: lazyComponentRegistry,
  allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
});

@Component({
  selector: 'ps-app-root',
  standalone: true,
  imports: [PanelHostComponent],
  template: `<ps-panel-host [config]="config" [pack]="pack" initialRoute="customers.list" />`,
})
export class AppComponent {
  readonly pack = mixedAngularPack;
  readonly config = {
    baseUrl: `${window.location.origin}/admin-proxy`,
    panelId: 'admin',
    user: 'u-admin',
    tenant: 'acme-north',
  };
}
```

## 2. Native `ng build` + CSP Nonce Integration

- Run `prepareAngularPanelBuild(config, './src/app/generated-registry.ts')` to generate the static/lazy TypeScript registry and reject missing required adapters before `ng build`.
- Provide `CSP_NONCE` in `bootstrapApplication` and set `"inlineCritical": false` under `styles` in `angular.json` so emitted bundles comply with strict `script-src 'self' 'nonce-...'` headers.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
