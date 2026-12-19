import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEntityAreaId } from './haRegistry.js';

describe('resolveEntityAreaId', () => {
  const deviceArea = new Map<string, string | null>([
    ['dev1', 'living_room'],
    ['dev2', null],
  ]);

  it('prefers entity area_id', () => {
    assert.equal(
      resolveEntityAreaId({ area_id: 'kitchen', device_id: 'dev1' }, deviceArea),
      'kitchen'
    );
  });

  it('falls back to device area_id', () => {
    assert.equal(
      resolveEntityAreaId({ area_id: null, device_id: 'dev1' }, deviceArea),
      'living_room'
    );
  });

  it('returns null when neither entity nor device has an area', () => {
    assert.equal(resolveEntityAreaId({ area_id: null, device_id: 'dev2' }, deviceArea), null);
    assert.equal(resolveEntityAreaId({ area_id: null, device_id: 'missing' }, deviceArea), null);
  });
});
