import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  expectationAppliesToEntity,
  haEntitiesForAndroidTvDevice,
  providerMatchesApp,
} from './upNextLaunchExpectation.js';

describe('upNextLaunchExpectation', () => {
  it('maps rivendell device to HA entities', () => {
    const ids = haEntitiesForAndroidTvDevice('game-room-tv');
    assert.ok(ids.includes('media_player.game_room_rivendell'));
  });

  it('matches prime app loosely', () => {
    assert.equal(providerMatchesApp('prime_video', 'Prime Video'), true);
    assert.equal(providerMatchesApp('prime_video', 'Amazon Prime Video'), true);
    assert.equal(providerMatchesApp('prime_video', 'Hulu'), false);
    assert.equal(providerMatchesApp('prime_video', null), true);
  });

  it('applies expectation to rivendell entity', () => {
    const exp = {
      at: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      deviceId: 'game-room-tv',
      haEntityIds: haEntitiesForAndroidTvDevice('game-room-tv'),
      provider: 'prime_video',
      mediaId: 'x',
      mediaType: 'tv' as const,
      title: 'Fallout',
    };
    assert.equal(
      expectationAppliesToEntity(exp, 'media_player.game_room_rivendell', 'Prime Video'),
      true
    );
    assert.equal(expectationAppliesToEntity(exp, 'media_player.nebula', 'Prime Video'), false);
  });
});
