import { createApp, defineComponent, h, ref } from 'vue';
import PrimeVue from 'primevue/config';
import { AccessibleModal, PanelProvider, composeVuePack } from '@ftpsofts/panel-suite-ui-vue';
import { vueNativePack } from '@ftpsofts/panel-suite-components-vue-native';
import {
  ALLOWED_DYNAMIC_COMPONENTS,
  lazyComponentRegistry,
  staticComponentRegistry,
} from 'virtual:panel-suite-registry';
import './styles.css';

const mixedPack = composeVuePack(vueNativePack, {
  id: '@ftpsofts/panel-suite-mixed-vue-reka-primevue',
  components: staticComponentRegistry as Record<string, never>,
  lazyComponents: lazyComponentRegistry as Record<string, never>,
  allowedDynamicComponents: [...ALLOWED_DYNAMIC_COMPONENTS],
});

const params = new URLSearchParams(window.location.search);
const user = params.get('user') ?? 'u-admin';
const tenant = params.get('tenant') ?? 'acme-north';
const route = params.get('route') ?? 'customers.list';
const locale = params.get('locale') ?? undefined;
const rawBase = document.querySelector('meta[name="ps-base-path"]')?.getAttribute('content') ?? '';
const basePath = rawBase && !rawBase.startsWith('__PS_') ? rawBase.replace(/\/$/, '') : '';

const App = defineComponent({
  setup() {
    const modalOpen = ref(false);
    const stackedOpen = ref(false);
    return () =>
      h('div', null, [
        h(
          'div',
          { style: { padding: '0.5rem 1rem', background: '#e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          [
            h('span', { 'data-testid': 'mixed-pack-badge' }, 'Mixed Vue 3 Pack: Native + Reka UI + PrimeVue + Custom'),
            h('button', { type: 'button', 'data-testid': 'btn-open-a11y-modal', onClick: () => (modalOpen.value = true) }, 'Keyboard Shortcuts'),
          ],
        ),
        h(PanelProvider, {
          pack: mixedPack,
          initialRoute: route,
          config: {
            baseUrl: `${window.location.origin}${basePath}`,
            panelId: 'admin',
            user,
            tenant,
            locale,
          },
        }),
        h(
          AccessibleModal,
          { open: modalOpen.value, title: 'Panel Suite Shortcuts', stackLevel: 0, onClose: () => (modalOpen.value = false) },
          {
            default: () => [
              h('p', null, 'Press Tab to cycle focus inside this dialog and Escape to close.'),
              h('button', { type: 'button', 'data-testid': 'btn-open-stacked-modal', onClick: () => (stackedOpen.value = true) }, 'Open Stacked Confirm'),
              h('button', { type: 'button', 'data-testid': 'modal-primary-action', onClick: () => (modalOpen.value = false) }, 'Got it'),
            ],
          },
        ),
        h(
          AccessibleModal,
          { open: stackedOpen.value, title: 'Stacked Action Confirm', stackLevel: 1, onClose: () => (stackedOpen.value = false) },
          {
            default: () => [
              h('p', null, 'Nested modal layer preserves stack focus restoration.'),
              h('button', { type: 'button', 'data-testid': 'stacked-confirm-close', onClick: () => (stackedOpen.value = false) }, 'Done'),
            ],
          },
        ),
      ]);
  },
});

const app = createApp(App);
app.use(PrimeVue, { unstyled: true });
app.mount('#root');
