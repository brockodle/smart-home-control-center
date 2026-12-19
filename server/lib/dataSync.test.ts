import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shouldApplyPeer } from './dataSync.ts';

describe('shouldApplyPeer', () => {
  it('applies when local is empty', () => {
    assert.equal(shouldApplyPeer({ updatedAt: 0, revision: 0 }, { updatedAt: 1, revision: 1 }), true);
  });

  it('applies newer updatedAt', () => {
    assert.equal(shouldApplyPeer({ updatedAt: 100, revision: 9 }, { updatedAt: 200, revision: 1 }), true);
  });

  it('rejects older updatedAt', () => {
    assert.equal(shouldApplyPeer({ updatedAt: 200, revision: 1 }, { updatedAt: 100, revision: 9 }), false);
  });

  it('breaks ties with revision', () => {
    assert.equal(shouldApplyPeer({ updatedAt: 100, revision: 1 }, { updatedAt: 100, revision: 2 }), true);
    assert.equal(shouldApplyPeer({ updatedAt: 100, revision: 2 }, { updatedAt: 100, revision: 2 }), false);
  });
});
