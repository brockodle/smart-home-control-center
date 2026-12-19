import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  dedupeMediaPlayersForControls,
  isSpeakerMediaPlayer,
  mediaPlayerInNowPlayingPool,
  mediaPlayerVisibleInControls,
} from './mediaPlayerSpeakers.js';
import { mediaDeviceLabel, type HaMediaEntity } from './nowPlaying.tsx';

describe('mediaPlayerSpeakers (client)', () => {
  it('treats HA device_class=speaker as speakers (custom names)', () => {
    assert.equal(isSpeakerMediaPlayer('media_player.gwent', 'Gwent', 'speaker'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.downstairs', 'Downstairs', 'speaker'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.shape_water', 'Shape Water', 'speaker'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.everywhere', 'Everywhere', 'speaker'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.sending_stone', 'Sending Stone', 'speaker'), true);
  });

  it('matches pattern speakers and excludes hubs / cast junk', () => {
    assert.equal(isSpeakerMediaPlayer('media_player.home_mini'), true);
    assert.equal(isSpeakerMediaPlayer('media_player.nest_hub_2nd_gen'), false);
    assert.equal(isSpeakerMediaPlayer('media_player.pixel_8a', 'Pixel 8a'), false);
    assert.equal(isSpeakerMediaPlayer('media_player.firefox', 'Firefox'), false);
  });

  it('surfaces speakers and TVs in Controls / NP pool without allowlist entry', () => {
    const allow = ['media_player.game_room_rivendell'];
    assert.equal(
      mediaPlayerVisibleInControls('media_player.gwent', allow, 'Gwent', 'speaker'),
      true
    );
    assert.equal(
      mediaPlayerInNowPlayingPool('media_player.gwent', allow, 'Gwent', 'speaker'),
      true
    );
    assert.equal(
      mediaPlayerVisibleInControls('media_player.power_crystal_2', allow, 'Power Crystal', 'tv'),
      true
    );
    assert.equal(
      mediaPlayerVisibleInControls('media_player.pixel_8a', allow, 'Pixel 8a'),
      false
    );
    assert.equal(mediaPlayerVisibleInControls('home_cinema:htpc', allow, 'Home Cinema'), true);
  });

  it('dedupes Rivendell / Game Room TV and Power Crystal duplicates', () => {
    const entities: HaMediaEntity[] = [
      {
        entity_id: 'media_player.game_room_tv',
        domain: 'media_player',
        state: 'off',
        name: 'Game Room TV',
      },
      {
        entity_id: 'media_player.game_room_rivendell',
        domain: 'media_player',
        state: 'off',
        name: 'Rivendell',
      },
      {
        entity_id: 'media_player.power_crystal',
        domain: 'media_player',
        state: 'off',
        name: 'Power Crystal',
      },
      {
        entity_id: 'media_player.power_crystal_2',
        domain: 'media_player',
        state: 'on',
        name: 'Power Crystal',
      },
      {
        entity_id: 'media_player.nebula',
        domain: 'media_player',
        state: 'playing',
        name: 'Nebula',
      },
      {
        entity_id: 'media_player.nesthub6f6d',
        domain: 'media_player',
        state: 'playing',
        name: 'NestHub6F6D',
      },
    ];
    const allow = [
      'media_player.game_room_tv',
      'media_player.game_room_rivendell',
      'media_player.power_crystal_2',
      'media_player.power_crystal',
      'media_player.nebula',
    ];
    const out = dedupeMediaPlayersForControls(entities, {
      preferredId: 'media_player.game_room_rivendell',
      allowlist: allow,
      labelFor: mediaDeviceLabel,
    });
    assert.deepEqual(
      out.map((e) => e.entity_id),
      [
        'media_player.game_room_rivendell',
        'media_player.power_crystal_2',
        'media_player.nebula',
      ]
    );
  });
});
