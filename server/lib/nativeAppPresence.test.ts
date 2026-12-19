import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';
import {
  NATIVE_PRESENCE_REGAIN_MIN_MS,
  noteNativeAppPresence,
  noteNoNowPlaying,
  getNativeAppPresenceGeneration,
  resetNativeAppPresenceForTests,
} from './nativeAppPresence.js';
import { nativeContentFingerprint, detectNativeEpisodeChange } from './nativeEpisodePin.js';
import { castCorrectionKey } from './nowPlayingCorrections.js';

describe('native app presence generation', () => {
  beforeEach(() => {
    resetNativeAppPresenceForTests();
  });

  it('starts at generation 1', () => {
    const r = noteNativeAppPresence({
      entityId: 'media_player.game_room_rock_u',
      appName: 'Hulu',
      present: true,
      now: 1_000,
    });
    assert.equal(r.generation, 1);
    assert.equal(r.bumped, false);
    assert.equal(getNativeAppPresenceGeneration('media_player.game_room_rock_u'), 1);
  });

  it('bumps when same app loses NP then returns after min gap', () => {
    const entityId = 'media_player.game_room_rock_u';
    noteNativeAppPresence({ entityId, appName: 'Hulu', present: true, now: 10_000 });
    noteNoNowPlaying(20_000);
    const r = noteNativeAppPresence({
      entityId,
      appName: 'Hulu',
      present: true,
      now: 20_000 + NATIVE_PRESENCE_REGAIN_MIN_MS + 500,
    });
    assert.equal(r.generation, 2);
    assert.equal(r.bumped, true);
  });

  it('does not bump while the same app stays present', () => {
    const entityId = 'media_player.game_room_rock_u';
    noteNativeAppPresence({ entityId, appName: 'Hulu', present: true, now: 10_000 });
    const r = noteNativeAppPresence({
      entityId,
      appName: 'Hulu',
      present: true,
      now: 10_000 + NATIVE_PRESENCE_REGAIN_MIN_MS + 60_000,
    });
    assert.equal(r.generation, 1);
    assert.equal(r.bumped, false);
  });

  it('does not bump on brief flicker under min gap', () => {
    const entityId = 'media_player.game_room_rock_u';
    noteNativeAppPresence({ entityId, appName: 'Hulu', present: true, now: 10_000 });
    noteNativeAppPresence({ entityId, appName: 'Hulu', present: false, now: 10_500 });
    const r = noteNativeAppPresence({
      entityId,
      appName: 'Hulu',
      present: true,
      now: 11_000,
    });
    assert.equal(r.generation, 1);
    assert.equal(r.bumped, false);
  });

  it('resets to gen 1 when app changes', () => {
    const entityId = 'media_player.game_room_rock_u';
    noteNativeAppPresence({ entityId, appName: 'Hulu', present: true, now: 10_000 });
    const r = noteNativeAppPresence({
      entityId,
      appName: 'Netflix',
      present: true,
      now: 11_000,
    });
    assert.equal(r.generation, 1);
    assert.equal(r.bumped, true);
  });

  it('isolates correction keys and fingerprints across generations', () => {
    const fp1 = nativeContentFingerprint({
      seriesTitle: 'Abbott Elementary',
      title: 'Ep',
      season: 2,
      episode: 18,
      presenceGeneration: 1,
    });
    const fp2 = nativeContentFingerprint({
      seriesTitle: 'Abbott Elementary',
      title: 'Ep',
      season: 2,
      episode: 18,
      presenceGeneration: 2,
    });
    assert.notEqual(fp1, fp2);
    assert.equal(
      detectNativeEpisodeChange({
        override: {
          seasonNumber: 2,
          episodeNumber: 18,
          contentFingerprint: fp1,
          title: 'Abbott Elementary',
        },
        castSeason: null,
        castEpisode: null,
        fingerprint: fp2,
      }),
      'fingerprint_change'
    );

    const k1 = castCorrectionKey({
      seriesTitle: 'Abbott Elementary',
      appName: 'Hulu',
      presenceGeneration: 1,
    });
    const k2 = castCorrectionKey({
      seriesTitle: 'Abbott Elementary',
      appName: 'Hulu',
      presenceGeneration: 2,
    });
    assert.equal(k1.endsWith('|pres:1'), true);
    assert.equal(k2.endsWith('|pres:2'), true);
    assert.notEqual(k1, k2);
    // Presence-scoped keys ignore title so mid-play title fills stay sticky.
    assert.equal(
      castCorrectionKey({
        title: 'Episode Name',
        appName: 'Hulu',
        presenceGeneration: 1,
      }),
      k1
    );
    assert.equal(
      castCorrectionKey({
        appName: 'com.hulu.livingroomplus',
        presenceGeneration: 1,
      }),
      k1
    );
  });
});
