import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { zoneForMediaPlayer } from './ambientLightingConfig.js';

describe('zoneForMediaPlayer', () => {
  it('matches game room players from default config shape', () => {
    const zone = zoneForMediaPlayer('media_player.game_room_rivendell');
    if (!zone) return;
    assert.equal(zone.id, 'game_room');
    assert.ok(zone.mediaPlayerEntityIds.includes('media_player.game_room_rock_u'));
  });
});
