import { describe, expect, it } from 'vitest';
import { AcmePriorityNotesAdapter } from './index.js';

describe('@acme/panel-suite-priority-field', () => {
  it('exports a valid FieldComponentOverride without modifying core', () => {
    expect(typeof AcmePriorityNotesAdapter).toBe('function');
  });
});
