import { Component, inject, signal } from '@angular/core';
import {
  AccessibleModalComponent,
  PANEL_INITIAL_ENVELOPE,
  PanelHostComponent,
  composeAngularPack,
} from '@ftpsofts/panel-suite-ui-angular';
import { angularNativePack } from '@ftpsofts/panel-suite-components-angular-native';
import type { ClientConfig, IntentResponse } from '@ftpsofts/panel-suite-ui-core';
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

function readQueryAndBase(): { config: ClientConfig; route: string } {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      route: 'customers.list',
      config: { baseUrl: 'http://localhost', panelId: 'admin', user: 'u-admin', tenant: 'acme-north' },
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawBase = document.querySelector('meta[name="ps-base-path"]')?.getAttribute('content') ?? '';
  const basePath = rawBase && !rawBase.startsWith('__PS_') ? rawBase.replace(/\/$/, '') : '';
  return {
    route: params.get('route') ?? 'customers.list',
    config: {
      baseUrl: `${window.location.origin}${basePath}`,
      panelId: 'admin',
      user: params.get('user') ?? 'u-admin',
      tenant: params.get('tenant') ?? 'acme-north',
      locale: params.get('locale') ?? undefined,
    },
  };
}

@Component({
  selector: 'ps-app-root',
  standalone: true,
  imports: [PanelHostComponent, AccessibleModalComponent],
  template: `
    <div>
      <div style="padding: 0.5rem 1rem; background: #e2e8f0; display: flex; justify-content: space-between; align-items: center;">
        <span data-testid="mixed-pack-badge">Mixed Angular 22 Pack: Native + Material + Custom</span>
        <button type="button" data-testid="btn-open-a11y-modal" (click)="modalOpen.set(true)">
          Keyboard Shortcuts
        </button>
      </div>

      <ps-panel-host
        [config]="boot.config"
        [pack]="pack"
        [initialRoute]="boot.route"
        [initialEnvelope]="initialEnvelope"
      />

      <ps-accessible-modal [open]="modalOpen()" title="Panel Suite Shortcuts" [stackLevel]="0" [onClose]="closeModal">
        <p>Press Tab to cycle focus inside this dialog and Escape to close.</p>
        <button type="button" data-testid="btn-open-stacked-modal" (click)="stackedOpen.set(true)">Open Stacked Confirm</button>
        <button type="button" data-testid="modal-primary-action" (click)="modalOpen.set(false)">Got it</button>
      </ps-accessible-modal>

      <ps-accessible-modal [open]="stackedOpen()" title="Stacked Action Confirm" [stackLevel]="1" [onClose]="closeStacked">
        <p>Nested modal layer preserves stack focus restoration.</p>
        <button type="button" data-testid="stacked-confirm-close" (click)="stackedOpen.set(false)">Done</button>
      </ps-accessible-modal>
    </div>
  `,
})
export class AppComponent {
  readonly pack = mixedAngularPack;
  readonly boot = readQueryAndBase();
  readonly initialEnvelope: IntentResponse | null = inject(PANEL_INITIAL_ENVELOPE, { optional: true }) ?? null;
  readonly modalOpen = signal(false);
  readonly stackedOpen = signal(false);
  readonly closeModal = () => this.modalOpen.set(false);
  readonly closeStacked = () => this.stackedOpen.set(false);
}
