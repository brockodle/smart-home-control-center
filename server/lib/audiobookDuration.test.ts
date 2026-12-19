import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  audiobookDurationMatch,
  usableAudiobookArtist,
} from './audiobookDuration.js';

describe('audiobookDurationMatch', () => {
  it('keeps short titles inside a 90s tight window', () => {
    const m = audiobookDurationMatch(120 * 60, 122 * 60);
    assert.equal(m.tight, false);
    assert.equal(m.close, true);
  });

  it('accepts a few minutes of drift on a 21-hour book', () => {
    const cast = 21 * 3600 + 52 * 60 + 22;
    const library = 1310 * 60;
    const m = audiobookDurationMatch(cast, library);
    assert.equal(m.tight, true);
    assert.ok(m.deltaSec < 3 * 60);
  });

  it('does not treat Fellowship-length as Return of the King', () => {
    const rotk = 21 * 3600 + 52 * 60;
    const fellowship = 19 * 3600 + 20 * 60;
    const m = audiobookDurationMatch(rotk, fellowship);
    assert.equal(m.tight, false);
    assert.equal(m.close, false);
  });
});

describe('usableAudiobookArtist', () => {
  it('drops Chromecast device names stuffed into media_artist', () => {
    assert.equal(usableAudiobookArtist('Shape Water', 'Shape Water'), '');
    assert.equal(usableAudiobookArtist('J.R.R. Tolkien', 'Shape Water'), 'J.R.R. Tolkien');
  });
});
