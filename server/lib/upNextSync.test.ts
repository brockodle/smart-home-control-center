import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  __resetUpNextSyncForTests,
  getUpNextRevision,
  notifyUpNextChanged,
  subscribeUpNext,
} from './upNextSync.js';

describe('upNextSync', () => {
  it('bumps revision and notifies subscribers', () => {
    __resetUpNextSyncForTests();
    const before = getUpNextRevision();
    const seen: number[] = [];
    const unsub = subscribeUpNext((rev) => seen.push(rev));
    const next = notifyUpNextChanged();
    assert.ok(next >= before);
    assert.deepEqual(seen, [next]);
    unsub();
    notifyUpNextChanged();
    assert.deepEqual(seen, [next]);
  });
});
