import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hexToRgbTuple } from './posterThemeSampler.js';

describe('hexToRgbTuple', () => {
  it('parses hex colors', () => {
    assert.deepEqual(hexToRgbTuple('#ff8040'), [255, 128, 64]);
    assert.equal(hexToRgbTuple('bad'), null);
  });
});
