import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { ClientConfig, IntentResponse } from '@ftpsofts/panel-suite-ui-core';
import type { VueComponentPack } from './pack.js';
import { PanelProvider } from './PanelProvider.js';

export async function renderVuePanelToString(options: {
  config: ClientConfig;
  pack: VueComponentPack;
  initialEnvelope: IntentResponse;
  initialRoute?: string;
}): Promise<string> {
  const app = createSSRApp({
    render() {
      return h(PanelProvider, {
        config: options.config,
        pack: options.pack,
        initialRoute: options.initialRoute ?? options.initialEnvelope.snapshot?.route_id ?? 'customers.list',
        initialEnvelope: options.initialEnvelope,
      });
    },
  });
  return renderToString(app);
}
