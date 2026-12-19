import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';
import {
  _resetExternalNowPlayingForTest,
  entityFromExternalNowPlaying,
  getExternalNowPlaying,
  IDLE_CLEAR_GRACE_MS,
  noteHomeCinemaIdleFromPoll,
  setExternalNowPlaying,
} from './externalNowPlaying.js';

describe('externalNowPlaying', () => {
  beforeEach(() => {
    _resetExternalNowPlayingForTest();
  });

  it('treats titled TV/movie notify payloads as playing when playing is omitted', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      title: 'Andor',
      contentType: 'tv',
      path: '/tv/Andor/S01E04.mkv',
    });
    assert.equal(getExternalNowPlaying()?.playing, true);
    assert.equal(entityFromExternalNowPlaying()?.entity_id, 'home_cinema:htpc');
    assert.equal(entityFromExternalNowPlaying()?.state, 'playing');
  });

  it('returns a persistent idle Home Cinema entity with includeIdle', () => {
    const idle = entityFromExternalNowPlaying(null, { includeIdle: true });
    assert.equal(idle?.entity_id, 'home_cinema:htpc');
    assert.equal(idle?.state, 'idle');
    assert.equal(idle?.attributes.device_class, 'tv');
  });

  it('stores a playing Home Cinema snapshot', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      title: 'Dune',
      sessionId: 'cast_1',
      positionSec: 12,
      durationSec: 9000,
      positionMeasuredAt: '2026-01-01T00:00:00.000Z',
    });
    const snap = getExternalNowPlaying();
    assert.equal(snap?.playing, true);
    assert.equal(snap?.title, 'Dune');
    const entity = entityFromExternalNowPlaying();
    assert.equal(entity?.entity_id, 'home_cinema:htpc');
    assert.equal(entity?.attributes.hc_session_id, 'cast_1');
    assert.equal(entity?.state, 'playing');
    assert.equal(entity?.attributes.app_name, 'Home Cinema');
    assert.equal(entity?.attributes.media_position_updated_at, '2026-01-01T00:00:00.000Z');
  });

  it('clears on playing=false', () => {
    setExternalNowPlaying({ source: 'home_cinema', playing: true, title: 'Dune' });
    setExternalNowPlaying({ source: 'home_cinema', playing: false });
    assert.equal(getExternalNowPlaying(), null);
    assert.equal(entityFromExternalNowPlaying(), null);
    const idle = entityFromExternalNowPlaying(null, { includeIdle: true });
    assert.equal(idle?.entity_id, 'home_cinema:htpc');
    assert.equal(idle?.state, 'idle');
    assert.equal(idle?.attributes.hc_last_title, 'Dune');
  });

  it('clears on active=false', () => {
    setExternalNowPlaying({ source: 'home_cinema', playing: true, title: 'Dune' });
    setExternalNowPlaying({ source: 'home_cinema', active: false });
    assert.equal(getExternalNowPlaying(), null);
  });

  it('maps catalog enrichment onto HA entity attributes', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      title: 'Andor',
      seriesTitle: 'Andor',
      episodeTitle: 'Aldhani',
      seasonNumber: 1,
      episodeNumber: 4,
      contentType: 'tv',
      overview: 'A heist begins.',
      tmdbId: 83867,
      sessionId: 'np_1',
    });
    const entity = entityFromExternalNowPlaying();
    assert.equal(entity?.attributes.media_season, 1);
    assert.equal(entity?.attributes.media_episode, 4);
    assert.equal(entity?.attributes.media_episode_title, 'Aldhani');
    assert.equal(entity?.attributes.hc_tmdb_id, 83867);
    assert.equal(entity?.attributes.hc_overview, 'A heist begins.');
  });

  it('keeps position clock on small rewind for same session', () => {
    const measured = new Date(Date.now() - 5000).toISOString();
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 100,
      positionMeasuredAt: measured,
      paused: false,
    });
    // Poll returns slightly older sample with fresh-looking measuredAt — ignore rewind.
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 99,
      positionMeasuredAt: new Date().toISOString(),
      paused: false,
    });
    const snap = getExternalNowPlaying();
    assert.equal(snap?.positionSec, 100);
    assert.equal(snap?.positionMeasuredAt, measured);
  });

  it('accepts large backward seek', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 500,
      positionMeasuredAt: new Date().toISOString(),
    });
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 12,
      positionMeasuredAt: new Date().toISOString(),
    });
    assert.equal(getExternalNowPlaying()?.positionSec, 12);
  });

  it('ignores a collapsed 0:00 sample on the same path', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      path: 'Star Trek/S03E16.mkv',
      positionSec: 51,
      durationSec: 2764,
      positionMeasuredAt: new Date(Date.now() - 2000).toISOString(),
    });
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      path: 'Star Trek/S03E16.mkv',
      positionSec: 0,
      durationSec: 2764,
      positionMeasuredAt: new Date().toISOString(),
    });
    assert.equal(getExternalNowPlaying()?.positionSec, 51);
  });

  it('freezes position clock while paused', () => {
    const measured = new Date(Date.now() - 3000).toISOString();
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 120,
      positionMeasuredAt: measured,
      paused: false,
    });
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 120,
      positionMeasuredAt: new Date().toISOString(),
      paused: true,
    });
    const pausedSnap = getExternalNowPlaying();
    assert.equal(pausedSnap?.paused, true);
    assert.equal(pausedSnap?.positionSec, 120);
    assert.equal(pausedSnap?.positionMeasuredAt, measured);
    const entity = entityFromExternalNowPlaying();
    assert.equal(entity?.state, 'paused');
  });

  it('keeps paused when a poll reports playing at the same playhead', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 200,
      positionMeasuredAt: new Date(Date.now() - 1000).toISOString(),
      paused: true,
    });
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 200.2,
      positionMeasuredAt: new Date().toISOString(),
      paused: false,
    });
    assert.equal(getExternalNowPlaying()?.paused, true);
    assert.equal(entityFromExternalNowPlaying()?.state, 'paused');
  });

  it('clears sticky pause once the playhead advances', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 200,
      paused: true,
    });
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      sessionId: 'np_1',
      positionSec: 205,
      paused: false,
    });
    assert.equal(getExternalNowPlaying()?.paused, false);
    assert.equal(entityFromExternalNowPlaying()?.state, 'playing');
  });

  it('poll idle uses grace before clearing', () => {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: true,
      title: 'Show',
      sessionId: 'np_1',
      positionSec: 50,
    });
    assert.equal(noteHomeCinemaIdleFromPoll(), false);
    assert.equal(getExternalNowPlaying()?.playing, true);
    assert.equal(noteHomeCinemaIdleFromPoll({ force: true }), true);
    assert.equal(getExternalNowPlaying(), null);
  });

  it('exports idle grace constant', () => {
    assert.ok(IDLE_CLEAR_GRACE_MS >= 20_000);
  });
});
