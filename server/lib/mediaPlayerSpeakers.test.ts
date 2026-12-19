import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  categorizeMediaPlayer,
  isSpeakerMediaPlayer,
  mediaPlayerVisibleInControls,
} from './mediaPlayerSpeakers.js';

describe('isSpeakerMediaPlayer', () => {
  it('matches Nest / Home / Echo speakers', () => {
    assert.equal(isSpeakerMediaPlayer('media_player.kitchen_nest_mini'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.nest_audio'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.google_home'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.office_echo', 'Office Echo'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.alexa_bedroom'), true);
  });

  it('trusts HA device_class=speaker for custom names', () => {
    assert.equal(isSpeakerMediaPlayer('media_player.gwent', 'Gwent', 'speaker'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.everywhere', 'Everywhere', 'speaker'), true);
  });

  it('excludes Nest Hub / smart displays / phones / cast junk', () => {
    assert.equal(isSpeakerMediaPlayer('media_player.nest_hub'), false);
    assert.equal(isSpeakerMediaPlayer('media_player.nebula', 'Nebula'), false);
    assert.equal(
      isSpeakerMediaPlayer('media_player.living_room_display', 'Nest Hub Max'),
      false
    );
    assert.equal(isSpeakerMediaPlayer('media_player.pixel_8a', 'Pixel 8a'), false);
    assert.equal(
      isSpeakerMediaPlayer('media_player.streaming_stick_4k', 'Streaming Stick 4K'),
      false
    );
  });

  it('does not match TVs', () => {
    assert.equal(isSpeakerMediaPlayer('media_player.game_room_rivendell'), false);
    assert.equal(isSpeakerMediaPlayer('media_player.basement_android_tv'), false);
  });
});

describe('mediaPlayerVisibleInControls', () => {
  const allow = ['media_player.game_room_rivendell'];

  it('shows all non-junk players even when allowlist is set', () => {
    assert.equal(
      mediaPlayerVisibleInControls('media_player.game_room_rivendell', allow),
      true
    );
    assert.equal(mediaPlayerVisibleInControls('media_player.kitchen_nest_mini', allow), true);
    assert.equal(
      mediaPlayerVisibleInControls('media_player.random_receiver', allow, 'AVR'),
      true
    );
  });

  it('hides cast junk unless allowlisted', () => {
    assert.equal(mediaPlayerVisibleInControls('media_player.pixel_8a', allow, 'Pixel 8a'), false);
    assert.equal(
      mediaPlayerVisibleInControls('media_player.pixel_8a', ['media_player.pixel_8a'], 'Pixel 8a'),
      true
    );
  });

  it('shows all media players when allowlist is empty', () => {
    assert.equal(mediaPlayerVisibleInControls('media_player.anything', []), true);
  });
});

describe('categorizeMediaPlayer', () => {
  it('classifies tv / speaker / display / junk', () => {
    assert.equal(categorizeMediaPlayer('media_player.game_room_rivendell'), 'tv');
    assert.equal(categorizeMediaPlayer('media_player.kitchen_nest_mini'), 'speaker');
    assert.equal(categorizeMediaPlayer('media_player.nebula', 'Nebula'), 'smart_display');
    assert.equal(categorizeMediaPlayer('media_player.pixel_8a', 'Pixel'), 'junk');
    assert.equal(categorizeMediaPlayer('home_cinema:htpc', 'Home Cinema'), 'tv');
  });
});
