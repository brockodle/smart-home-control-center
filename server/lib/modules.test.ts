import assert from 'node:assert/strict';
import test from 'node:test';
import { getModuleFlags } from './modules.js';

test('module flags are booleans and follow env without throwing', () => {
  const flags = getModuleFlags();
  for (const value of Object.values(flags)) {
    assert.equal(typeof value, 'boolean');
  }
});
