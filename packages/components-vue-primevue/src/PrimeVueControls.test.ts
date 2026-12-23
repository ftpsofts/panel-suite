import { describe, expect, it } from 'vitest';
import { PrimeVueDecimalField, PrimeVueUnusedExtraWidget } from './index.js';

describe('@ftpsofts/panel-suite-components-vue-primevue', () => {
  it('exposes PrimeVueDecimalField independently of tree-shakeable PrimeVueUnusedExtraWidget', () => {
    expect(PrimeVueDecimalField).toBeDefined();
    expect(PrimeVueDecimalField.name).toBe('PrimeVueDecimalField');
    expect(PrimeVueUnusedExtraWidget).toBeDefined();
  });
});
