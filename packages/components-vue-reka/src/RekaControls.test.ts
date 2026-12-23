import { describe, expect, it } from 'vitest';
import { RekaSelectField, RekaUnusedExtraWidget } from './index.js';

describe('@panel-suite/components-vue-reka', () => {
  it('exposes RekaSelectField independently of tree-shakeable RekaUnusedExtraWidget', () => {
    expect(RekaSelectField).toBeDefined();
    expect(RekaSelectField.name).toBe('RekaSelectField');
    expect(RekaUnusedExtraWidget).toBeDefined();
  });
});
