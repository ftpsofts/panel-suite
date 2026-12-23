import { describe, expect, it } from 'vitest';
import { assertValidAngularPack, definePanelUI } from './pack.js';

describe('@ftpsofts/panel-suite-ui-angular', () => {
  it('enforces definePanelUI / assertValidAngularPack missing adapter failure', () => {
    expect(() => assertValidAngularPack({ id: 'broken' })).toThrowError(/PanelShell/);
    class Dummy {}
    const pack = definePanelUI({
      id: 'angular-pack-ok',
      PanelShell: Dummy,
      TableView: Dummy,
      FormContainer: Dummy,
      FieldControl: Dummy,
    });
    expect(pack.id).toBe('angular-pack-ok');
  });
});
