import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  clearAudibleProgress,
  getAudibleProgress,
  listAudibleProgress,
  markAudibleProgressApplied,
  upsertAudibleProgress,
} from './audibleProgressStore.js';

const TEST_ASIN = 'B0TESTPRO1';

describe('audibleProgressStore', () => {
  after(() => {
    clearAudibleProgress(TEST_ASIN);
  });

  it('upserts, lists, marks applied, and clears by ASIN', () => {
    // parseAudibleAsin requires B0 + 8 alphanumerics — TEST_ASIN fits.
    const entry = upsertAudibleProgress({
      asin: TEST_ASIN,
      title: 'Test Book',
      author: 'Author',
      currentTimeSec: 9120,
      durationSec: 30000,
    });
    assert.ok(entry);
    assert.equal(entry!.asin, TEST_ASIN);
    assert.equal(entry!.currentTimeSec, 9120);

    const got = getAudibleProgress(`asin:${TEST_ASIN}`);
    assert.equal(got?.title, 'Test Book');

    const list = listAudibleProgress();
    assert.equal(list.some((e) => e.asin === TEST_ASIN), true);

    const marked = markAudibleProgressApplied(TEST_ASIN);
    assert.ok(marked?.appliedToAbsAt);

    assert.equal(clearAudibleProgress(TEST_ASIN), true);
    assert.equal(getAudibleProgress(TEST_ASIN), null);
  });

  it('rejects invalid asin / zero time', () => {
    assert.equal(upsertAudibleProgress({ asin: 'nope', currentTimeSec: 10 }), null);
    assert.equal(upsertAudibleProgress({ asin: TEST_ASIN, currentTimeSec: 0 }), null);
  });
});
