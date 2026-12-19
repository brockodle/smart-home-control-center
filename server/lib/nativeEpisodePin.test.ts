import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isWithinLaunchAutoApplyWindow,
  LAUNCH_EXPECTATION_AUTO_APPLY_MS,
  launchExpectationAgeMs,
  type UpNextLaunchExpectation,
} from './upNextLaunchExpectation.js';
import {
  assumeNextEpisodeAfterGap,
  detectNativeEpisodeChange,
  haNativeAttrConfidence,
  isNearEndPlayback,
  nativeContentFingerprint,
  nextEpisodeSlot,
} from './nativeEpisodePin.js';

function expectation(atMs: number): UpNextLaunchExpectation {
  return {
    at: new Date(atMs).toISOString(),
    expiresAt: new Date(atMs + 12 * 60_000).toISOString(),
    deviceId: 'game-room-tv',
    haEntityIds: ['media_player.game_room_rivendell'],
    provider: 'hulu',
    mediaId: 'x',
    mediaType: 'tv',
    title: 'Abbott Elementary',
    tmdbId: 123,
    seasonNumber: 2,
    episodeNumber: 18,
  };
}

describe('launch expectation auto-apply window', () => {
  it('is within 5 minutes', () => {
    const now = Date.now();
    const exp = expectation(now - 2 * 60_000);
    assert.equal(isWithinLaunchAutoApplyWindow(exp, now), true);
    assert.ok(launchExpectationAgeMs(exp, now) < LAUNCH_EXPECTATION_AUTO_APPLY_MS);
  });

  it('rejects after 5 minutes (prompt-only until TTL)', () => {
    const now = Date.now();
    const exp = expectation(now - 6 * 60_000);
    assert.equal(isWithinLaunchAutoApplyWindow(exp, now), false);
  });
});

describe('native episode pin', () => {
  it('scores HA attr confidence', () => {
    assert.equal(
      haNativeAttrConfidence({ title: 'Ep', seriesTitle: 'Show', season: 1, episode: 2 }),
      'high'
    );
    assert.equal(haNativeAttrConfidence({ title: 'Something', mediaContentId: 'abc' }), 'medium');
    assert.equal(haNativeAttrConfidence({ title: 'Something' }), 'low');
  });

  it('detects S/E advance vs stable sticky override', () => {
    const override = {
      seasonNumber: 2,
      episodeNumber: 18,
      contentFingerprint: nativeContentFingerprint({
        seriesTitle: 'Abbott Elementary',
        title: 'Teacher Appreciation',
        season: 2,
        episode: 18,
      }),
      title: 'Abbott Elementary',
    };
    assert.equal(
      detectNativeEpisodeChange({
        override,
        castSeason: 2,
        castEpisode: 18,
        fingerprint: override.contentFingerprint!,
      }),
      'stable'
    );
    assert.equal(
      detectNativeEpisodeChange({
        override,
        castSeason: 2,
        castEpisode: 19,
        fingerprint: nativeContentFingerprint({
          seriesTitle: 'Abbott Elementary',
          title: 'Next Ep',
          season: 2,
          episode: 19,
        }),
      }),
      'se_advance'
    );
  });

  it('detects fingerprint change when title flips without S/E', () => {
    const override = {
      seasonNumber: 2,
      episodeNumber: 18,
      contentFingerprint: '||teacher appreciation|2|18',
      title: 'Abbott Elementary',
    };
    assert.equal(
      detectNativeEpisodeChange({
        override,
        castSeason: null,
        castEpisode: null,
        fingerprint: '||samaritan snare||',
      }),
      'fingerprint_change'
    );
  });

  it('assumes next episode after brief near-end gap', () => {
    const now = Date.now();
    const session = {
      entityId: 'media_player.game_room_rivendell',
      seriesKey: 'abbott elementary',
      appName: 'hulu',
      season: 2,
      episode: 18,
      contentId: '',
      fingerprint: 'x',
      nearEnd: true,
      lastSeenAt: now - 30_000,
      lostAt: now - 10_000,
    };
    const hit = assumeNextEpisodeAfterGap({
      session,
      now,
      entityId: 'media_player.game_room_rivendell',
      seriesKey: 'abbott elementary',
      appName: 'hulu',
      castSeason: null,
      castEpisode: null,
    });
    assert.deepEqual(hit, { season: 2, episode: 19, assumed: true });
  });

  it('near-end helper', () => {
    assert.equal(isNearEndPlayback(1700, 1800), true);
    assert.equal(isNearEndPlayback(1680, 1800), true);
    assert.equal(isNearEndPlayback(100, 1800), false);
  });

  it('wraps to the next season when the current one is exhausted', () => {
    assert.deepEqual(nextEpisodeSlot(1, 8, 8, true), { season: 2, episode: 1 });
    assert.deepEqual(nextEpisodeSlot(1, 3, 8, true), { season: 1, episode: 4 });
  });

  it('assumes next episode by tmdb id when the cast title is an episode name', () => {
    const now = Date.now();
    const session = {
      entityId: 'media_player.game_room_rock_u',
      seriesKey: 'a grain of truth',
      seriesTitle: 'The Witcher',
      tmdbId: 71912,
      appName: 'netflix',
      season: 1,
      episode: 3,
      contentId: '',
      fingerprint: 'x',
      nearEnd: true,
      lastSeenAt: now - 20_000,
      lostAt: now - 8_000,
    };
    const hit = assumeNextEpisodeAfterGap({
      session,
      now,
      entityId: 'media_player.game_room_rock_u',
      seriesKey: 'of banquets, bastards and burials',
      appName: 'netflix',
      castSeason: null,
      castEpisode: null,
      tmdbId: 71912,
      seriesTitle: 'The Witcher',
    });
    assert.deepEqual(hit, { season: 1, episode: 4, assumed: true });
  });
});
