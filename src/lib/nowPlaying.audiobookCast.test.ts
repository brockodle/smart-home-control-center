import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { castLooksLikeAudiobook } from './nowPlaying.tsx';
import { looksLikeMusicCast } from '../components/NowPlayingControls.tsx';
import type { HaMediaEntity } from './nowPlaying.tsx';

function audibleCast(): HaMediaEntity {
  return {
    entity_id: 'media_player.shape_water',
    domain: 'media_player',
    state: 'playing',
    name: 'Shape Water',
    attributes: {
      media_title: 'Chapter 4: The Siege of Gondor',
      media_content_type: 'music',
      app_name: 'Audible for Android on Chromecast',
      media_duration: 21 * 3600 + 52 * 60 + 22,
    },
  };
}

function bluetoothAudiobookCast(): HaMediaEntity {
  return {
    entity_id: 'media_player.jbl_charge_5',
    domain: 'media_player',
    state: 'playing',
    name: 'JBL Charge 5 Wi-Fi',
    attributes: {
      friendly_name: 'JBL Charge 5 Wi-Fi',
      media_title: 'The Shore of the Inland Sea',
      media_album_name: 'Jurassic Park',
      media_artist: 'Michael Crichton',
      media_content_type: 'music',
      media_duration: 15 * 3600 + 10 * 60 + 13,
    },
  };
}

describe('Audible is not music', () => {
  it('treats Audible Chromecast as an audiobook even when content_type is music', () => {
    assert.equal(
      castLooksLikeAudiobook({
        appName: 'Audible for Android on Chromecast',
        contentType: 'music',
      }),
      true
    );
    assert.equal(looksLikeMusicCast(audibleCast(), null), false);
  });

  it('treats Bluetooth speaker audiobook casts as audiobooks, not music', () => {
    const cast = bluetoothAudiobookCast();
    assert.equal(
      castLooksLikeAudiobook({
        contentType: 'music',
        title: 'The Shore of the Inland Sea',
        artist: 'Michael Crichton',
        album: 'Jurassic Park',
        durationSec: 15 * 3600 + 10 * 60 + 13,
        deviceName: 'JBL Charge 5 Wi-Fi',
      }),
      true
    );
    assert.equal(looksLikeMusicCast(cast, null), false);
  });
});
