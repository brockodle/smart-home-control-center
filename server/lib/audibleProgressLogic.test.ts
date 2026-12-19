import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatExactTimestamp,
  isOfficialAudibleApp,
  resolveAudibleBookTime,
  shouldCatchAbsUpToAudible,
} from './audibleProgressLogic.js';

describe('isOfficialAudibleApp', () => {
  it('matches Audible cast labels and package ids', () => {
    assert.equal(isOfficialAudibleApp('Audible for Android on Chromecast'), true);
    assert.equal(isOfficialAudibleApp(null, 'com.audible.playersdk.app'), true);
    assert.equal(isOfficialAudibleApp('Audible'), true);
  });

  it('rejects Audiobookshelf and unrelated apps', () => {
    assert.equal(isOfficialAudibleApp('Audiobookshelf'), false);
    assert.equal(isOfficialAudibleApp('YouTube'), false);
    assert.equal(isOfficialAudibleApp('Netflix'), false);
    assert.equal(isOfficialAudibleApp(''), false);
  });
});

describe('shouldCatchAbsUpToAudible', () => {
  it('advances ABS only when Audible is ahead by more than epsilon', () => {
    assert.equal(shouldCatchAbsUpToAudible(3600, 1000), true);
    assert.equal(shouldCatchAbsUpToAudible(1000, 3600), false);
    assert.equal(shouldCatchAbsUpToAudible(3600, 3600), false);
    assert.equal(shouldCatchAbsUpToAudible(3601, 3600), false); // within 2s epsilon
    assert.equal(shouldCatchAbsUpToAudible(3605, 3600), true);
    assert.equal(shouldCatchAbsUpToAudible(0, 100), false);
    assert.equal(shouldCatchAbsUpToAudible(500, null), true);
  });
});

describe('resolveAudibleBookTime', () => {
  it('uses absolute position when not chapter-like', () => {
    assert.equal(
      resolveAudibleBookTime({ withinTrackSec: 9120, bookDurationSec: 30000 }),
      9120
    );
  });

  it('treats chapter title as book-absolute when HA duration is the full book even without a chapter map', () => {
    assert.equal(
      resolveAudibleBookTime({
        withinTrackSec: 4 * 3600 + 9 * 60 + 40,
        mediaDurationSec: 21 * 3600 + 52 * 60 + 22,
        chapterNumber: 4,
        chapters: [],
        bookDurationSec: 21 * 3600 + 52 * 60 + 22,
      }),
      4 * 3600 + 9 * 60 + 40
    );
  });

  it('treats chapter-titled Chromecast as book-absolute when duration is the full book', () => {
    assert.equal(
      resolveAudibleBookTime({
        withinTrackSec: 4 * 3600 + 9 * 60 + 40,
        mediaDurationSec: 21 * 3600 + 52 * 60 + 22,
        chapterNumber: 4,
        chapters: [
          { index: 1, startOffsetSec: 0, lengthSec: 3600 },
          { index: 4, startOffsetSec: 8000, lengthSec: 3600 },
        ],
        bookDurationSec: 21 * 3600 + 50 * 60,
      }),
      4 * 3600 + 9 * 60 + 40
    );
  });

  it('converts chapter-local position with chapter map', () => {
    const chapters = [
      { index: 1, startOffsetSec: 0, lengthSec: 600 },
      { index: 2, startOffsetSec: 600, lengthSec: 800 },
      { index: 3, startOffsetSec: 1400, lengthSec: 900 },
    ];
    assert.equal(
      resolveAudibleBookTime({
        withinTrackSec: 120,
        chapterNumber: 3,
        chapters,
      }),
      1520
    );
  });

  it('refuses chapter titles without a chapter map', () => {
    assert.equal(
      resolveAudibleBookTime({
        withinTrackSec: 120,
        chapterNumber: 3,
        chapters: [],
      }),
      null
    );
  });

  it('refuses short within-chapter duration without chapter index', () => {
    assert.equal(
      resolveAudibleBookTime({
        withinTrackSec: 100,
        mediaDurationSec: 600,
        bookDurationSec: 20000,
        chapters: [{ index: 1, startOffsetSec: 0, lengthSec: 600 }],
      }),
      null
    );
  });

  it('accepts book-absolute position when ASIN-less cast has short track duration vs ABS runtime', () => {
    // Liberated / pinned ABS: no chapter map; HA reports a short track duration.
    // Sync aligns mediaDurationSec to bookDurationSec for book-title casts.
    assert.equal(
      resolveAudibleBookTime({
        withinTrackSec: 9120,
        mediaDurationSec: 16 * 3600,
        bookDurationSec: 16 * 3600,
        chapters: [],
      }),
      9120
    );
  });
});

describe('formatExactTimestamp', () => {
  it('formats H:MM:SS and M:SS', () => {
    assert.equal(formatExactTimestamp(0), '0:00');
    assert.equal(formatExactTimestamp(65), '1:05');
    assert.equal(formatExactTimestamp(9120), '2:32:00');
    assert.equal(formatExactTimestamp(9125), '2:32:05');
  });
});
