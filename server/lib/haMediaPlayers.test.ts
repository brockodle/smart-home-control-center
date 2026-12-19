import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  haAttrNum,
  haAttrText,
  haPlaybackStateRank,
  haPlayerDeviceTier,
  pickHaNowPlaying,
  type HaPlayerState,
} from './haMediaPlayers.js';

describe('haAttrNum', () => {
  it('audible: allows zero and does not floor', () => {
    assert.equal(haAttrNum(0, { allowZero: true }), 0);
    assert.equal(haAttrNum(12.7, { allowZero: true }), 12.7);
    assert.equal(haAttrNum('0', { allowZero: true }), 0);
  });

  it('up-next: rejects zero and floors', () => {
    assert.equal(haAttrNum(0, { floor: true }), null);
    assert.equal(haAttrNum(12.7, { floor: true }), 12);
    assert.equal(haAttrNum('3.9', { floor: true }), 3);
  });
});

describe('haAttrText', () => {
  it('trims strings and stringifies numbers', () => {
    assert.equal(haAttrText('  hi '), 'hi');
    assert.equal(haAttrText(4), '4');
    assert.equal(haAttrText(null), '');
  });
});

describe('haPlaybackStateRank', () => {
  it('ranks playing above paused and on', () => {
    assert.equal(haPlaybackStateRank('playing'), 3);
    assert.equal(haPlaybackStateRank('paused'), 2);
    assert.equal(haPlaybackStateRank('on'), 1);
    assert.equal(haPlaybackStateRank('idle'), 0);
  });
});

describe('haPlayerDeviceTier', () => {
  it('keeps audible vs up-next Rivendell / cinema drift', () => {
    assert.equal(haPlayerDeviceTier('home_cinema:nas', '', null, 'up-next'), -1);
    assert.ok(haPlayerDeviceTier('home_cinema:nas', '', null, 'audible') !== -1);
    assert.equal(
      haPlayerDeviceTier('media_player.game_room_tv', '', null, 'audible'),
      0
    );
    assert.equal(
      haPlayerDeviceTier('media_player.game_room_tv', '', null, 'up-next'),
      1
    );
  });
});

describe('pickHaNowPlaying', () => {
  it('prefers playing over paused at the same tier', () => {
    const states: HaPlayerState[] = [
      { entity_id: 'media_player.a', state: 'paused', attributes: { media_title: 'X' } },
      { entity_id: 'media_player.b', state: 'playing', attributes: { media_title: 'Y' } },
    ];
    const hit = pickHaNowPlaying(states, [], () => true, 'up-next');
    assert.equal(hit?.entity_id, 'media_player.b');
  });
});
