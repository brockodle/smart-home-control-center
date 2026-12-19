import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { automationRunMessage } from './automationCatalog.js';

describe('automationRunMessage', () => {
  it('returns success label when applied', () => {
    assert.equal(automationRunMessage({ applied: true }), 'Started');
  });

  it('maps known failure reasons', () => {
    assert.equal(
      automationRunMessage({ applied: false, reason: 'no_lights_in_area' }),
      'No lights found in that room'
    );
  });
});
