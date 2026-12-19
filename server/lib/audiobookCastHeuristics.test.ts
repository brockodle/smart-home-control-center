import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  looksLikeAudiobookCast,
  looksLikeBluetoothAudiobookCast,
} from './audiobookCastHeuristics.js';

describe('looksLikeBluetoothAudiobookCast', () => {
  it('detects long-form author casts on speakers (Audible → JBL)', () => {
    assert.equal(
      looksLikeBluetoothAudiobookCast({
        contentType: 'music',
        title: 'The Shore of the Inland Sea',
        artist: 'Michael Crichton',
        album: 'Jurassic Park',
        durationSec: 15 * 3600 + 10 * 60 + 13,
        deviceName: 'JBL Charge 5 Wi-Fi',
      }),
      true
    );
  });

  it('detects book + chapter metadata without Audible app label', () => {
    assert.equal(
      looksLikeBluetoothAudiobookCast({
        contentType: 'music',
        title: '9: The Delegation',
        artist: 'Brandon Sanderson',
        album: 'Rhythm of War',
        durationSec: 42 * 60,
        deviceName: 'Downstairs speaker',
      }),
      true
    );
  });

  it('ignores short music tracks on speakers', () => {
    assert.equal(
      looksLikeBluetoothAudiobookCast({
        contentType: 'music',
        title: 'Track 03',
        artist: 'Aphex Twin',
        album: 'Selected Ambient Works',
        durationSec: 6 * 60,
        deviceName: 'Kitchen speaker',
      }),
      false
    );
  });

  it('still accepts Audible app labels', () => {
    assert.equal(
      looksLikeAudiobookCast({
        appName: 'Audible for Android on Chromecast',
        contentType: 'music',
      }),
      true
    );
  });
});
