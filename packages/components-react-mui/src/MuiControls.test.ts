import { describe, expect, it } from 'vitest';
import { MuiDecimalField, MuiSelectField } from './MuiControls.js';

describe('@ftpsofts/panel-suite-components-react-mui', () => {
  it('exports tree-shakeable MUI field adapters', () => {
    expect(typeof MuiSelectField).toBe('function');
    expect(typeof MuiDecimalField).toBe('function');
  });
});
