import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AccessibleModal, PanelProvider, composeComponentPack } from '@ftpsofts/panel-suite-ui-react';
import { shadcnPack } from '@ftpsofts/panel-suite-components-react-shadcn';
import { MuiCspWrapper } from '@ftpsofts/panel-suite-components-react-mui/controls';
import {
  ALLOWED_DYNAMIC_COMPONENTS,
  lazyComponentRegistry,
  staticComponentRegistry,
} from 'virtual:panel-suite-registry';
import './styles.css';

const mixedPack = composeComponentPack(shadcnPack, {
  id: '@ftpsofts/panel-suite-mixed-shadcn-mui-acme',
  components: staticComponentRegistry,
  lazyComponents: lazyComponentRegistry,
  allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
});

const params = new URLSearchParams(window.location.search);
const user = params.get('user') ?? 'u-admin';
const tenant = params.get('tenant') ?? 'acme-north';
const route = params.get('route') ?? 'customers.list';
const locale = params.get('locale') ?? undefined;

const cspNonce = document.querySelector('meta[name="csp-nonce"]')?.getAttribute('content') ?? undefined;
const rawBase = document.querySelector('meta[name="ps-base-path"]')?.getAttribute('content') ?? '';
const basePath = rawBase && !rawBase.startsWith('__PS_') ? rawBase.replace(/\/$/, '') : '';

function App() {
  const [helpOpen, setHelpOpen] = useState(false);

  return (
    <MuiCspWrapper nonce={cspNonce}>
      <div style={{ padding: '0.5rem 1rem', background: '#e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span data-testid="mixed-pack-badge">Mixed Pack: shadcn + MUI + 3P Lazy</span>
        <button type="button" data-testid="btn-open-a11y-modal" onClick={() => setHelpOpen(true)}>
          Keyboard Shortcuts
        </button>
      </div>
      <PanelProvider
        pack={mixedPack}
        initialRoute={route}
        config={{
          baseUrl: `${window.location.origin}${basePath}`,
          panelId: 'admin',
          user,
          tenant,
          locale,
        }}
      />
      <AccessibleModal open={helpOpen} title="Panel Suite Shortcuts" onClose={() => setHelpOpen(false)}>
        <p>Press Tab to cycle focus inside this dialog and Escape to close.</p>
        <button type="button" data-testid="modal-primary-action" onClick={() => setHelpOpen(false)}>
          Got it
        </button>
      </AccessibleModal>
    </MuiCspWrapper>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
