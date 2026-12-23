import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PanelProvider } from '@ftpsofts/panel-suite-ui-react';
import { shadcnPack } from '@ftpsofts/panel-suite-components-react-shadcn';
import './styles.css';

const params = new URLSearchParams(window.location.search);
const user = params.get('user') ?? 'u-admin';
const tenant = params.get('tenant') ?? 'acme-north';
const route = params.get('route') ?? 'customers.list';
const locale = params.get('locale') ?? undefined;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PanelProvider
      pack={shadcnPack}
      initialRoute={route}
      config={{
        baseUrl: window.location.origin,
        panelId: 'admin',
        user,
        tenant,
        locale,
      }}
    />
  </StrictMode>,
);
