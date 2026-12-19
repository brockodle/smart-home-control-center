import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  audiobookBookFingerprint,
  audiobookIdentityChanged,
  audiobookOverrideMatchesFingerprint,
} from './audiobookIdentity.js';

describe('audiobookBookFingerprint', () => {
  it('prefers ASIN over chapter titles', () => {
    assert.equal(
      audiobookBookFingerprint({
        mediaContentId: 'B07XYZABCD',
        title: '9: The Delegation',
        durationSec: 722 * 60,
      }),
      'asin:B07XYZABCD'
    );
  });

  it('ignores chapter-only titles without ASIN', () => {
    const fp = audiobookBookFingerprint({
      title: '9: The Delegation',
      artist: 'Andy Greenberg',
      durationSec: 722 * 60,
    });
    assert.ok(fp.includes('andy greenberg'));
    assert.ok(fp.includes('d722'));
    assert.equal(fp.includes('delegation'), false);
  });

  it('uses album as book identity', () => {
    assert.equal(
      audiobookBookFingerprint({
        title: '9: The Delegation',
        album: 'Sandworm',
        artist: 'Andy Greenberg',
      }),
      'sandworm|andy greenberg'
    );
  });
});

describe('audiobookIdentityChanged', () => {
  it('detects ASIN swaps', () => {
    assert.equal(audiobookIdentityChanged('asin:B07AAA', 'asin:B07BBB'), true);
    assert.equal(audiobookIdentityChanged('asin:B07AAA', 'asin:B07AAA'), false);
  });

  it('detects book title changes', () => {
    assert.equal(
      audiobookIdentityChanged(
        'sandworm|andy greenberg|d722',
        'harry potter and the prisoner of azkaban|j.k. rowling|d722'
      ),
      true
    );
  });
});

describe('audiobookOverrideMatchesFingerprint', () => {
  it('keeps a shelf pin when the live cast is duration-only', () => {
    assert.equal(
      audiobookOverrideMatchesFingerprint(
        { absItemId: 'abs-rotk', contentFingerprint: 'abs:abs-rotk' },
        'd1312'
      ),
      true
    );
  });

  it('keeps an ASIN pin when the live cast is duration-only', () => {
    assert.equal(
      audiobookOverrideMatchesFingerprint(
        { audibleAsin: 'B0ROTK0001', contentFingerprint: 'asin:B0ROTK0001' },
        'd1312'
      ),
      true
    );
  });

  it('drops the pin when the duration bucket jumps to another book', () => {
    assert.equal(
      audiobookOverrideMatchesFingerprint(
        { absItemId: 'abs-rotk', contentFingerprint: 'd1312' },
        'd400'
      ),
      false
    );
  });
});
