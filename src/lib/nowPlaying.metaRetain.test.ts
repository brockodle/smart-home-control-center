import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRemainingLeftPhrase,
  nowPlayingDurationSec,
  retainNowPlayingMeta,
  type NowPlayingMeta,
} from './nowPlaying.tsx';

const witcher: NowPlayingMeta = {
  matched: true,
  confident: true,
  source: 'override',
  type: 'tv',
  tmdbId: 71912,
  title: 'The Witcher',
  seasonNumber: 1,
  episodeNumber: 3,
  runtimeSec: 3600,
  correction: { hasOverride: true, dismissedCount: 0 },
};

describe('retainNowPlayingMeta', () => {
  it('keeps override meta when the NP entity is gone', () => {
    assert.equal(retainNowPlayingMeta(witcher, null, { entityGone: true })?.title, 'The Witcher');
  });

  it('keeps override meta when a later GET is unmatched', () => {
    const next = retainNowPlayingMeta(witcher, {
      matched: false,
      confident: false,
      correction: { hasOverride: false, dismissedCount: 0 },
    });
    assert.equal(next?.title, 'The Witcher');
    assert.equal(next?.source, 'override');
  });

  it('clears non-override meta when the entity is gone', () => {
    const auto: NowPlayingMeta = { matched: true, confident: true, source: 'tmdb', title: 'Hulu' };
    assert.equal(retainNowPlayingMeta(auto, null, { entityGone: true }), null);
  });

  it('keeps episode still when a refetch drops visual URLs', () => {
    const prev: NowPlayingMeta = {
      matched: true,
      confident: true,
      source: 'tmdb',
      type: 'tv',
      tmdbId: 655,
      seasonNumber: 3,
      episodeNumber: 20,
      episodeStillUrl: '/api/image-proxy?url=still.webp',
      logoUrl: '/api/image-proxy?url=logo.png',
    };
    const incoming: NowPlayingMeta = {
      matched: true,
      confident: true,
      source: 'tmdb',
      type: 'tv',
      tmdbId: 655,
      seasonNumber: 3,
      episodeNumber: 20,
      title: 'Tin Man',
    };
    const next = retainNowPlayingMeta(prev, incoming);
    assert.equal(next?.episodeStillUrl, prev.episodeStillUrl);
    assert.equal(next?.logoUrl, prev.logoUrl);
    assert.equal(next?.title, 'Tin Man');
  });
});

describe('nowPlayingDurationSec', () => {
  it('prefers ECP duration', () => {
    assert.equal(nowPlayingDurationSec({ media_duration: 2400, media_position: 12 }, witcher), 2400);
  });

  it('fills TMDB runtime when ECP has position but no duration', () => {
    assert.equal(nowPlayingDurationSec({ media_position: 90 }, witcher), 3600);
  });

  it('does not invent a bar without an ECP position tick', () => {
    assert.equal(nowPlayingDurationSec({ media_title: 'Hulu' }, witcher), 0);
  });
});

describe('formatRemainingLeftPhrase', () => {
  it('tracks the playhead instead of the 2-minute trigger', () => {
    assert.equal(formatRemainingLeftPhrase(33), 'has 33 seconds left');
    assert.equal(formatRemainingLeftPhrase(1), 'has 1 second left');
    assert.equal(formatRemainingLeftPhrase(0), 'is ending now');
    assert.equal(formatRemainingLeftPhrase(120), 'has 2 minutes left');
    assert.equal(formatRemainingLeftPhrase(90), 'has 1 minute 30 seconds left');
  });
});
