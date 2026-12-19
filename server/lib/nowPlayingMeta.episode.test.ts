import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseSeasonEpisode,
  parseWikidataEpisodeDescription,
  titleSimilarity,
  mediaTypeHint,
  scoreTmdbHit,
  searchScopeForApp,
} from './nowPlayingMeta.js';

describe('parseSeasonEpisode', () => {
  it('parses SxxExx and NxNN', () => {
    assert.deepEqual(parseSeasonEpisode('S03E20 Tin Man'), { season: 3, episode: 20 });
    assert.deepEqual(parseSeasonEpisode("3x19 Captain's Holiday"), { season: 3, episode: 19 });
  });
});

describe('parseWikidataEpisodeDescription', () => {
  it('parses S/E and series from Wikidata descriptions', () => {
    assert.deepEqual(
      parseWikidataEpisodeDescription('episode of Rick and Morty (S2 E2)'),
      { seriesHint: 'Rick and Morty', season: 2, episode: 2 }
    );
    assert.deepEqual(
      parseWikidataEpisodeDescription('episode of Breaking Bad (S5 E14)'),
      { seriesHint: 'Breaking Bad', season: 5, episode: 14 }
    );
  });

  it('rejects non-episode descriptions', () => {
    assert.equal(parseWikidataEpisodeDescription('American animated sitcom'), null);
    assert.equal(parseWikidataEpisodeDescription('episode of Lost'), null);
  });
});

describe('episode title confidence band', () => {
  it('scores exact episode titles at 100', () => {
    assert.equal(titleSimilarity('Mortynight Run', 'Mortynight Run'), 100);
    assert.equal(titleSimilarity('Ozymandias', 'Ozymandias'), 100);
  });

  it('keeps partial token overlap below 90', () => {
    assert.ok(titleSimilarity('Mortynight Run', 'Morty') < 90);
  });
});

describe('mediaTypeHint', () => {
  it('treats generic cast video/empty as unknown (not TV)', () => {
    assert.equal(mediaTypeHint('video', null, 'Netflix'), 'unknown');
    assert.equal(mediaTypeHint('', null, 'Prime Video'), 'unknown');
    assert.equal(mediaTypeHint(null, null, 'Disney+'), 'unknown');
  });

  it('uses strong TV / movie signals', () => {
    assert.equal(mediaTypeHint('tvshow', null, null), 'tv');
    assert.equal(mediaTypeHint('episode', null, null), 'tv');
    assert.equal(mediaTypeHint('movie', null, 'Netflix'), 'movie');
    assert.equal(mediaTypeHint('video', 'The Bear', null), 'tv');
    assert.equal(mediaTypeHint('video', null, null, 1, 2), 'tv');
  });
});

describe('searchScopeForApp', () => {
  it('scopes streaming apps to TV/movie only', () => {
    assert.equal(searchScopeForApp('com.wbd.stream', 'video'), 'video');
    assert.equal(searchScopeForApp('Max', null), 'video');
    assert.equal(searchScopeForApp('Netflix', 'video'), 'video');
  });

  it('scopes YouTube / audiobook / music', () => {
    assert.equal(searchScopeForApp('YouTube', null), 'youtube');
    assert.equal(searchScopeForApp('com.google.android.youtube.tv', null), 'youtube');
    assert.equal(searchScopeForApp('837', null), 'youtube');
    assert.equal(searchScopeForApp(null, null, 'dQw4w9WgXcQ'), 'youtube');
    assert.equal(searchScopeForApp('Audible', 'music'), 'audiobook');
    assert.equal(
      searchScopeForApp(null, 'music', 'http://jellyfin/Audio/abc/universal'),
      'music'
    );
    assert.equal(
      searchScopeForApp(null, 'music', null, {
        title: 'The Shore of the Inland Sea',
        artist: 'Michael Crichton',
        album: 'Jurassic Park',
        durationSec: 15 * 3600,
        deviceName: 'JBL Charge 5 Wi-Fi',
      }),
      'audiobook'
    );
  });

  it('stays open when no app is known', () => {
    assert.equal(searchScopeForApp(null, null), 'all');
    assert.equal(searchScopeForApp('', 'video'), 'all');
  });
});

describe('scoreTmdbHit type preference', () => {
  const movie = { id: 1, media_type: 'movie', title: 'Dune', popularity: 100 };
  const tv = { id: 2, media_type: 'tv', name: 'Dune', popularity: 100 };

  it('does not penalize movies when preference is neutral', () => {
    const movieScore = scoreTmdbHit('Dune', movie, { prefer: null });
    const tvScore = scoreTmdbHit('Dune', tv, { prefer: null });
    assert.ok(Number.isFinite(movieScore));
    assert.ok(Number.isFinite(tvScore));
    assert.equal(movieScore, tvScore);
  });

  it('still prefers movies when prefer=movie', () => {
    assert.ok(scoreTmdbHit('Dune', movie, { prefer: 'movie' }) > scoreTmdbHit('Dune', tv, { prefer: 'movie' }));
  });
});
