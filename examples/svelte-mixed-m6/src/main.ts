import { mount } from 'svelte';
import App from './App.svelte';
import './styles.css';

const params = new URLSearchParams(window.location.search);
const user = params.get('user') ?? 'u-admin';
const tenant = params.get('tenant') ?? 'acme-north';
const route = params.get('route') ?? 'customers.list';
const locale = params.get('locale') ?? undefined;
const rawBase = document.querySelector('meta[name="ps-base-path"]')?.getAttribute('content') ?? '';
const basePath = rawBase && !rawBase.startsWith('__PS_') ? rawBase.replace(/\/$/, '') : '';

mount(App, {
  target: document.getElementById('root')!,
  props: {
    initialRoute: route,
    config: {
      baseUrl: `${window.location.origin}${basePath}`,
      panelId: 'admin',
      user,
      tenant,
      locale,
    },
  },
});
