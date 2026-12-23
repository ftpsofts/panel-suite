import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMinimalUiPack } from '../src/index.mjs';

describe('minimal-ui-pack standalone template', () => {
  it('renders canonical formatted display strings without reformatting or HTML injection', () => {
    const pack = createMinimalUiPack();
    const out = pack.TableView([
      { cells: { credit_limit: { raw: '1234.57', display: '<$1,234.57>' } } },
    ]);
    assert.equal(out, '<tr><td>&lt;$1,234.57&gt;</td></tr>');
    assert.throws(() => createMinimalUiPack({ FieldControl: null }), /Missing required UI component adapter/);
  });
});
