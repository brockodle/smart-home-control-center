import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAudiobookApp } from './openLibraryClient.js';

describe('isAudiobookApp', () => {
  it('detects Audible / Audiobookshelf / content type', () => {
    assert.equal(isAudiobookApp('Audible'), true);
    assert.equal(isAudiobookApp('com.audible.playersdk.app'), true);
    assert.equal(isAudiobookApp('Audiobookshelf'), true);
    assert.equal(isAudiobookApp(null, 'audiobook'), true);
    assert.equal(isAudiobookApp('YouTube'), false);
    assert.equal(isAudiobookApp('Netflix', 'movie'), false);
  });

  it('detects speaker casts with book metadata', () => {
    assert.equal(
      isAudiobookApp(null, 'music', {
        title: 'The Shore of the Inland Sea',
        artist: 'Michael Crichton',
        album: 'Jurassic Park',
        durationSec: 15 * 3600,
        deviceName: 'JBL Charge 5 Wi-Fi',
      }),
      true
    );
  });
});
