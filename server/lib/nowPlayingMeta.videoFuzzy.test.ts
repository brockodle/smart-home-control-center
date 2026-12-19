import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  VIDEO_MIN_TITLE_SIM,
  acceptUniqueEpisodeSearchHit,
  episodeSearchNeedles,
  isConfidentTmdbMatch,
  scoreTmdbHit,
  titleSimilarity,
  type NowPlayingSearchHit,
} from './nowPlayingMeta.js';

describe('episodeSearchNeedles', () => {
  it('adds Part↔(N) variants and strips base title for Max-style casts', () => {
    assert.deepEqual(episodeSearchNeedles('Mountain of Madness Part 2'), [
      'Mountain of Madness Part 2',
      'Mountain of Madness (2)',
      'Mountain of Madness',
    ]);
    assert.deepEqual(episodeSearchNeedles('Ozymandias'), ['Ozymandias']);
  });
});

describe('video fuzzy accept band (≥80%)', () => {
  it('exports VIDEO_MIN_TITLE_SIM at 80', () => {
    assert.equal(VIDEO_MIN_TITLE_SIM, 80);
  });

  it('scores near-miss episode titles into the 80–89 band', () => {
    // Containment: cast "… Part 2" vs episode "Mountain of Madness"
    const sim = titleSimilarity('Mountain of Madness Part 2', 'Mountain of Madness');
    assert.ok(sim >= VIDEO_MIN_TITLE_SIM, `expected ≥${VIDEO_MIN_TITLE_SIM}, got ${sim}`);
    assert.ok(sim < 90, `expected <90 (video-only band), got ${sim}`);
  });

  it('accepts TMDB hits at ≥80 for video minSim while default stays 90', () => {
    const hit = {
      id: 1,
      media_type: 'tv',
      name: 'Mountain of Madness',
      popularity: 10,
    };
    const q = 'Mountain of Madness Part 2';
    const sim = titleSimilarity(q, hit.name!);
    assert.ok(sim >= VIDEO_MIN_TITLE_SIM && sim < 90);

    assert.equal(isConfidentTmdbMatch(q, hit as never), false);
    assert.equal(isConfidentTmdbMatch(q, hit as never, VIDEO_MIN_TITLE_SIM), true);

    assert.equal(Number.isFinite(scoreTmdbHit(q, hit as never, { prefer: 'tv' })), false);
    assert.ok(
      Number.isFinite(
        scoreTmdbHit(q, hit as never, { prefer: 'tv', minSim: VIDEO_MIN_TITLE_SIM })
      )
    );
  });

  it('accepts a unique TVDB episode→show search hit at ≥80', () => {
    const hits: NowPlayingSearchHit[] = [
      {
        tmdbId: 60625,
        type: 'tv',
        title: 'Futurama',
        year: '1999',
        posterUrl: 'https://example.com/futurama.jpg',
        overview: null,
        source: 'tvdb',
        matchedAs: 'S2E12 · Mountain of Madness',
        seasonNumber: 2,
        episodeNumber: 12,
      },
    ];
    const match = acceptUniqueEpisodeSearchHit(
      'Mountain of Madness Part 2',
      hits,
      VIDEO_MIN_TITLE_SIM
    );
    assert.ok(match);
    assert.equal(match!.tmdbShowId, 60625);
    assert.equal(match!.seasonNumber, 2);
    assert.equal(match!.episodeNumber, 12);
    assert.ok(match!.similarity >= 80);
  });

  it('refuses ambiguous episode hits across different shows', () => {
    const hits: NowPlayingSearchHit[] = [
      {
        tmdbId: 1,
        type: 'tv',
        title: 'Show A',
        year: null,
        posterUrl: 'https://a.example/p.jpg',
        overview: null,
        matchedAs: 'S1E1 · Mystery Title',
        seasonNumber: 1,
        episodeNumber: 1,
      },
      {
        tmdbId: 2,
        type: 'tv',
        title: 'Show B',
        year: null,
        posterUrl: 'https://b.example/p.jpg',
        overview: null,
        matchedAs: 'S1E1 · Mystery Title',
        seasonNumber: 1,
        episodeNumber: 1,
      },
    ];
    assert.equal(
      acceptUniqueEpisodeSearchHit('Mystery Title', hits, VIDEO_MIN_TITLE_SIM),
      null
    );
  });

  it('keeps exact high-confidence titles at 100', () => {
    assert.equal(titleSimilarity('Breaking Bad', 'Breaking Bad'), 100);
    assert.equal(
      isConfidentTmdbMatch('Breaking Bad', {
        id: 1,
        media_type: 'tv',
        name: 'Breaking Bad',
      } as never),
      true
    );
  });
});

describe('unmatched suggestion soft-art shape', () => {
  it('documents soft unmatched payload without tmdbId (Correct stays open)', () => {
    // Shape contract for unmatchedKnownVideoMeta — no network.
    const soft = {
      matched: false as const,
      confident: false as const,
      posterUrl: 'https://example.com/poster.jpg',
      title: 'Futurama',
      type: 'tv' as const,
      suggestions: [
        {
          tmdbId: 60625,
          type: 'tv' as const,
          title: 'Futurama',
          posterUrl: 'https://example.com/poster.jpg',
          matchedAs: 'S2E12 · Mountain of Madness',
          seasonNumber: 2,
          episodeNumber: 12,
        },
      ],
      error: 'unmatched_suggestions',
    };
    assert.equal(soft.matched, false);
    assert.ok(soft.posterUrl);
    assert.ok(soft.suggestions?.length);
    // Soft art must not set a top-level tmdbId or Correct treats it as known.
    assert.equal('tmdbId' in soft && (soft as { tmdbId?: number }).tmdbId != null, false);
  });
});
