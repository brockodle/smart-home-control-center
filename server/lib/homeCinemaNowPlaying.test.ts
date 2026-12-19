import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pickBestSession, sessionLooksLive, titleFromLibraryPath, pickLiveProgress, applyCinemaFeed } from './homeCinemaNowPlaying.js';
import { _resetExternalNowPlayingForTest, entityFromExternalNowPlaying } from './externalNowPlaying.js';

describe('Home Cinema session picker', () => {
  it('keeps a TV show without playing=true or positionSec', () => {
    const session = {
      title: 'The Witcher',
      contentType: 'tv',
      path: '/tv/The Witcher/S01E03.mkv',
    };
    assert.equal(sessionLooksLive(session), true);
    assert.equal(pickBestSession([session])?.title, 'The Witcher');
  });

  it('keeps payload-active titled sessions', () => {
    const session = { title: 'Ambient playlist' };
    assert.equal(sessionLooksLive(session), false);
    assert.equal(sessionLooksLive(session, { payloadActive: true }), true);
  });

  it('keeps paused titled sessions', () => {
    assert.equal(
      sessionLooksLive({ paused: true, title: 'The Witcher', contentType: 'tv' }),
      true
    );
  });

  it('keeps media paths even without playing or contentType', () => {
    assert.equal(
      sessionLooksLive({ title: 'Dune', path: '/movies/Dune.mkv' }),
      true
    );
  });

  it('drops untitled ghosts even when playing is undefined', () => {
    assert.equal(sessionLooksLive({ playing: undefined }), false);
    assert.equal(pickBestSession([{ updatedAt: '2026-01-01T00:00:00Z' }]), null);
  });

  it('drops explicit playing=false', () => {
    assert.equal(
      sessionLooksLive({ playing: false, title: 'Dune', contentType: 'movie' }),
      false
    );
  });

  it('prefers movie/tv over music', () => {
    const best = pickBestSession([
      { title: 'Album', contentType: 'music', playing: true },
      { title: 'Andor', contentType: 'tv', playing: true },
    ]);
    assert.equal(best?.title, 'Andor');
  });
});

describe('Home Cinema progress uniqueness helper', () => {
  it('titles TV paths from the show folder', () => {
    assert.equal(
      titleFromLibraryPath('Doctor Who (2005)/Series 12/S12E06.mkv'),
      'Doctor Who (2005)'
    );
    assert.equal(titleFromLibraryPath('Batman Begins/Batman Begins (2005).mkv'), 'Batman Begins');
  });

  it('does not treat bulk same-timestamp progress as live', () => {
    const at = new Date().toISOString();
    const live = pickLiveProgress([
      { path: 'Batman Begins/Batman Begins (2005).mkv', positionSec: 3, updatedAt: at },
      { path: 'Doctor Who (2005)/Series 12/S12E06.mkv', positionSec: 270, updatedAt: at },
      { path: 'SpongeBob Squarepants/Season 4/S04E21.mkv', positionSec: 88, updatedAt: at },
    ]);
    assert.equal(live, null);
  });

  it('identifies a uniquely recent in-progress row (not used as Now Playing)', () => {
    const live = pickLiveProgress([
      {
        path: 'Doctor Who (2005)/Series 12/S12E06.mkv',
        positionSec: 270,
        updatedAt: new Date().toISOString(),
      },
    ]);
    assert.equal(live?.path, 'Doctor Who (2005)/Series 12/S12E06.mkv');
  });
});

describe('Home Cinema Jellyfin-shaped feed', () => {
  it('applies episode metadata, playhead, and ending onto the HC entity', () => {
    _resetExternalNowPlayingForTest();
    const applied = applyCinemaFeed({
      active: true,
      state: 'ending',
      deviceName: 'Home Cinema',
      path: 'Doctor Who (2005)/Series 12/S12E06.mkv',
      root: 6,
      remainingSec: 90,
      PlayState: { IsPaused: false, PositionTicks: 3034 * 10_000_000 },
      NowPlayingItem: {
        Type: 'Episode',
        Name: 'Praxeus',
        SeriesName: 'Doctor Who (2005)',
        ParentIndexNumber: 12,
        IndexNumber: 6,
        Overview: 'The Doctor investigates a mysterious plague.',
        RunTimeTicks: 3124 * 10_000_000,
        ImageUrl: 'https://example/poster.jpg',
        ProviderIds: { Tmdb: '57243' },
      },
    });
    assert.equal(applied, true);
    const entity = entityFromExternalNowPlaying();
    assert.equal(entity?.state, 'playing');
    assert.equal(entity?.attributes.media_title, 'Doctor Who (2005)');
    assert.equal(entity?.attributes.media_series_title, 'Doctor Who (2005)');
    assert.equal(entity?.attributes.media_season, 12);
    assert.equal(entity?.attributes.media_episode, 6);
    assert.equal(entity?.attributes.media_episode_title, 'Praxeus');
    assert.equal(entity?.attributes.hc_tmdb_id, 57243);
    assert.equal(entity?.attributes.hc_overview, 'The Doctor investigates a mysterious plague.');
    assert.equal(entity?.attributes.hc_ending, true);
    assert.equal(entity?.attributes.media_content_type, 'tvshow');
  });

  it('does not treat idle last-watched as current media', () => {
    _resetExternalNowPlayingForTest();
    const applied = applyCinemaFeed({
      active: false,
      state: 'idle',
      PlayState: { IsPaused: true, PositionTicks: 270 * 10_000_000 },
      NowPlayingItem: {
        Type: 'Episode',
        Name: 'Praxeus',
        SeriesName: 'Doctor Who (2005)',
        ParentIndexNumber: 12,
        IndexNumber: 6,
        RunTimeTicks: 3124 * 10_000_000,
      },
    });
    assert.equal(applied, false);
    const idle = entityFromExternalNowPlaying(null, { includeIdle: true });
    assert.equal(idle?.state, 'idle');
    assert.equal(idle?.attributes.media_title, undefined);
    assert.equal(entityFromExternalNowPlaying(), null);
  });

  it('applies a live cinema feed', () => {
    _resetExternalNowPlayingForTest();
    const applied = applyCinemaFeed({
      active: true,
      state: 'paused',
      deviceName: 'operator-desktop',
      path: 'Star Trek The Next Generation/Season 3/S03E15.mkv',
      PlayState: { IsPaused: true, PositionTicks: 2731 * 10_000_000 },
      NowPlayingItem: {
        Type: 'Episode',
        Name: "Yesterday's Enterprise",
        SeriesName: 'Star Trek The Next Generation',
        ParentIndexNumber: 3,
        IndexNumber: 15,
        RunTimeTicks: 2764 * 10_000_000,
      },
    });
    assert.equal(applied, true);
    const live = entityFromExternalNowPlaying();
    assert.equal(live?.state, 'paused');
    assert.equal(live?.attributes.media_title, 'Star Trek The Next Generation');
    assert.equal(live?.attributes.media_duration, 2764);
  });

  it('keeps a live feed with a library path even if item names are missing', () => {
    _resetExternalNowPlayingForTest();
    const applied = applyCinemaFeed({
      active: true,
      state: 'playing',
      path: 'Star Trek The Next Generation/Season 3/S03E16.mkv',
      PlayState: { IsPaused: false, PositionTicks: 1601 * 10_000_000 },
      NowPlayingItem: { Type: 'Episode', Name: '', SeriesName: null },
    });
    assert.equal(applied, true);
    const entity = entityFromExternalNowPlaying();
    assert.equal(entity?.state, 'playing');
    assert.equal(entity?.attributes.media_title, 'Star Trek The Next Generation');
  });

  it('uses the library path episode when the feed item is one episode behind', () => {
    _resetExternalNowPlayingForTest();
    const applied = applyCinemaFeed({
      active: true,
      state: 'paused',
      path: 'Star Trek The Next Generation/Season 3/S03E17.mkv',
      PlayState: { IsPaused: true, PositionTicks: 78 * 10_000_000 },
      NowPlayingItem: {
        Type: 'Episode',
        Name: 'The Offspring',
        SeriesName: 'Star Trek The Next Generation',
        ParentIndexNumber: 3,
        IndexNumber: 16,
        Overview: 'Data becomes a father.',
        RunTimeTicks: 2764 * 10_000_000,
        EpisodeStillUrl: 'https://example/offspring.jpg',
      },
    });
    assert.equal(applied, true);
    const entity = entityFromExternalNowPlaying();
    assert.equal(entity?.attributes.media_season, 3);
    assert.equal(entity?.attributes.media_episode, 17);
    assert.equal(entity?.attributes.media_episode_title, undefined);
    assert.equal(entity?.attributes.hc_episode_still_url, undefined);
  });
});
