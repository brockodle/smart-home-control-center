import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canonicalizeAppKey, normalizeAppKey } from './nowPlayingHistory.js';

describe('normalizeAppKey', () => {
  it('normalizes Hulu / package-like ids', () => {
    assert.equal(normalizeAppKey('Hulu'), 'hulu');
    assert.equal(normalizeAppKey('com.hulu.livingroomplus'), 'hulu_livingroomplus');
    assert.equal(normalizeAppKey('Prime Video'), 'prime_video');
  });

  it('returns empty for blank', () => {
    assert.equal(normalizeAppKey(''), '');
    assert.equal(normalizeAppKey(null), '');
  });
});

describe('canonicalizeAppKey', () => {
  it('merges Max package and display names', () => {
    assert.equal(canonicalizeAppKey('com.wbd.stream'), 'max');
    assert.equal(canonicalizeAppKey('Max'), 'max');
    assert.equal(canonicalizeAppKey('HBO Max'), 'max');
  });

  it('merges YouTube packages', () => {
    assert.equal(canonicalizeAppKey('com.google.android.youtube.tv'), 'youtube');
    assert.equal(canonicalizeAppKey('YouTube'), 'youtube');
  });
});
