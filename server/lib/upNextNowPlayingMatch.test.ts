import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  episodeSortKey,
  matchUpNextItemFromNowPlaying,
  shouldApplyNowPlayingProgress,
} from './upNextNowPlayingMatch.js';

describe('upNextNowPlayingMatch', () => {
  const queue = [
    {
      id: 'koth',
      type: 'tv' as const,
      title: 'King of the Hill',
      tmdbId: 1100,
      watched: false,
      progress: { seasonNumber: 2, episodeNumber: 4 },
    },
    {
      id: 'silo',
      type: 'tv' as const,
      title: 'Silo',
      tmdbId: 125988,
      watched: false,
      progress: null,
    },
    {
      id: 'done',
      type: 'tv' as const,
      title: 'King of the Hill',
      tmdbId: 1100,
      watched: true,
      progress: { seasonNumber: 1, episodeNumber: 1 },
    },
  ];

  it('matches by tmdbId over title', () => {
    const hit = matchUpNextItemFromNowPlaying(queue, {
      seriesTitle: 'Something Else',
      tmdbId: 125988,
      type: 'tv',
      seasonNumber: 3,
      episodeNumber: 6,
      confident: true,
    });
    assert.equal(hit?.id, 'silo');
  });

  it('matches by live title similarity when unique', () => {
    const hit = matchUpNextItemFromNowPlaying(queue, {
      seriesTitle: 'King of the Hill',
      title: 'S2E5 · The Arrowhead',
      type: 'tv',
      seasonNumber: 2,
      episodeNumber: 5,
      confident: true,
    });
    assert.equal(hit?.id, 'koth');
  });

  it('ignores watched duplicates', () => {
    const hit = matchUpNextItemFromNowPlaying(queue, {
      seriesTitle: 'King of the Hill',
      tmdbId: 1100,
      type: 'tv',
      seasonNumber: 2,
      episodeNumber: 5,
      confident: true,
    });
    assert.equal(hit?.id, 'koth');
  });

  it('skips movies and missing episode numbers', () => {
    assert.equal(
      matchUpNextItemFromNowPlaying(queue, {
        seriesTitle: 'Silo',
        type: 'movie',
        seasonNumber: 1,
        episodeNumber: 1,
      }),
      null
    );
    assert.equal(
      matchUpNextItemFromNowPlaying(queue, {
        seriesTitle: 'Silo',
        type: 'tv',
        seasonNumber: 0,
        episodeNumber: 1,
      }),
      null
    );
  });

  it('rejects ambiguous title ties', () => {
    const ambiguous = [
      { id: 'a', type: 'tv' as const, title: 'The Office', watched: false },
      { id: 'b', type: 'tv' as const, title: 'The Office', watched: false },
    ];
    assert.equal(
      matchUpNextItemFromNowPlaying(ambiguous, {
        seriesTitle: 'The Office',
        type: 'tv',
        seasonNumber: 1,
        episodeNumber: 2,
        confident: true,
      }),
      null
    );
  });

  it('episodeSortKey orders seasons before episodes', () => {
    assert.ok(episodeSortKey(2, 1) > episodeSortKey(1, 20));
  });

  it('shouldApplyNowPlayingProgress never rewinds', () => {
    assert.equal(shouldApplyNowPlayingProgress(null, 1, 1), true);
    assert.equal(
      shouldApplyNowPlayingProgress({ seasonNumber: 2, episodeNumber: 4 }, 2, 5),
      true
    );
    assert.equal(
      shouldApplyNowPlayingProgress({ seasonNumber: 2, episodeNumber: 5 }, 2, 5),
      false
    );
    assert.equal(
      shouldApplyNowPlayingProgress({ seasonNumber: 2, episodeNumber: 5 }, 2, 4),
      false
    );
  });
});
