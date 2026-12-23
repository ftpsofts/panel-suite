import { describe, expect, it } from 'vitest';
import { shadcnPack } from './ShadcnPack.js';

describe('@ftpsofts/panel-suite-components-react-shadcn', () => {
  it('exports a complete UiComponentPack', () => {
    expect(shadcnPack.id).toBe('@ftpsofts/panel-suite-components-react-shadcn');
    expect(typeof shadcnPack.PanelShell).toBe('function');
    expect(typeof shadcnPack.TableView).toBe('function');
    expect(typeof shadcnPack.FormContainer).toBe('function');
    expect(typeof shadcnPack.FieldControl).toBe('function');
  });
});
