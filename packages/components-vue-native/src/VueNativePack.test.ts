import { describe, expect, it } from 'vitest';
import { vueNativePack } from './index.js';

describe('@ftpsofts/panel-suite-components-vue-native', () => {
  it('exposes complete definePanelUI native Vue pack', () => {
    expect(vueNativePack.id).toBe('@ftpsofts/panel-suite-components-vue-native');
    expect(vueNativePack.PanelShell).toBeDefined();
    expect(vueNativePack.TableView).toBeDefined();
    expect(vueNativePack.FormContainer).toBeDefined();
    expect(vueNativePack.FieldControl).toBeDefined();
  });
});
