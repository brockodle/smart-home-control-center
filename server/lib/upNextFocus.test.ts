import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatEpisodeLabel,
  isTmdbNewEpisodeWindow,
  resolveUpNextFocus,
} from './upNextFocus.js';

describe('formatEpisodeLabel', () => {
  it('formats with and without episode name', () => {
    assert.equal(formatEpisodeLabel(2, 3), 'S2E3');
    assert.equal(formatEpisodeLabel(2, 3, 'The Relic'), 'S2E3 · The Relic');
    assert.equal(formatEpisodeLabel(1, 1, '  '), 'S1E1');
  });
});

describe('isTmdbNewEpisodeWindow', () => {
  const noonUtc = Date.parse('2026-07-29T12:00:00.000Z');

  it('includes today and recent past within 7 days', () => {
    assert.equal(isTmdbNewEpisodeWindow('2026-07-29', noonUtc), true);
    assert.equal(isTmdbNewEpisodeWindow('2026-07-22', noonUtc), true);
    assert.equal(isTmdbNewEpisodeWindow('2026-07-21', noonUtc), false);
  });

  it('includes tomorrow but not further future', () => {
    assert.equal(isTmdbNewEpisodeWindow('2026-07-30', noonUtc), true);
    assert.equal(isTmdbNewEpisodeWindow('2026-07-31', noonUtc), false);
  });
});

describe('resolveUpNextFocus', () => {
  const nowMs = Date.parse('2026-07-29T12:00:00.000Z');

  it('prefers Now Playing progress over Jellyfin and TMDB', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'tv',
      nowMs,
      jellyfin: {
        kind: 'episode',
        jellyfinId: 'jf-1',
        label: 'S2E2 · From JF',
        seasonNumber: 2,
        episodeNumber: 2,
      },
      manual: { seasonNumber: 11, episodeNumber: 5 },
      tmdbNew: {
        airDate: '2026-07-29',
        seasonNumber: 3,
        episodeNumber: 1,
        name: 'New',
      },
    });
    assert.equal(focus?.source, 'now_playing');
    assert.equal(focus?.seasonNumber, 11);
    assert.equal(focus?.episodeNumber, 5);
    assert.equal(focus?.jellyfinId, 'jf-1');
  });

  it('prefers last Up Next play over Jellyfin when no NP progress', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'tv',
      nowMs,
      jellyfin: {
        kind: 'episode',
        jellyfinId: 'jf-1',
        label: 'S2E2 · From JF',
        seasonNumber: 2,
        episodeNumber: 2,
      },
      lastPlay: { seasonNumber: 11, episodeNumber: 3, provider: 'hulu', at: '2026-07-29T10:00:00Z' },
    });
    assert.equal(focus?.source, 'last_play');
    assert.equal(focus?.seasonNumber, 11);
    assert.equal(focus?.episodeNumber, 3);
  });

  it('uses Jellyfin when NP and last play are absent', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'tv',
      nowMs,
      jellyfin: {
        kind: 'episode',
        jellyfinId: 'jf-1',
        label: 'S2E2 · From JF',
        seasonNumber: 2,
        episodeNumber: 2,
      },
      tmdbNew: {
        airDate: '2026-07-29',
        seasonNumber: 3,
        episodeNumber: 1,
        name: 'New',
      },
    });
    assert.equal(focus?.source, 'jellyfin');
    assert.equal(focus?.seasonNumber, 2);
  });

  it('uses TMDB new episode when in window and no higher signal', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'tv',
      nowMs,
      tmdbNew: {
        airDate: '2026-07-28',
        seasonNumber: 1,
        episodeNumber: 8,
        name: 'Just Aired',
      },
    });
    assert.equal(focus?.source, 'tmdb_new');
    assert.equal(focus?.label, 'S1E8 · Just Aired');
  });

  it('ignores TMDB episodes outside the new window', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'tv',
      nowMs,
      tmdbNew: {
        airDate: '2026-08-10',
        seasonNumber: 1,
        episodeNumber: 9,
        name: 'Later',
      },
    });
    assert.equal(focus, null);
  });

  it('returns movie continue focus from Jellyfin only', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'movie',
      nowMs,
      jellyfin: {
        kind: 'movie',
        jellyfinId: 'mov-1',
        label: 'Continue · Dune',
        progressPercent: 42,
      },
      manual: { seasonNumber: 1, episodeNumber: 1 },
    });
    assert.equal(focus?.kind, 'movie');
    assert.equal(focus?.source, 'jellyfin');
    assert.equal(focus?.progressPercent, 42);
  });

  it('does not apply manual progress to movies', () => {
    const focus = resolveUpNextFocus({
      mediaType: 'movie',
      nowMs,
      manual: { seasonNumber: 1, episodeNumber: 1 },
    });
    assert.equal(focus, null);
  });
});
