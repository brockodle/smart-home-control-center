import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildNowPlayingMetaQueryFromHa,
  pickArtUrlFromHa,
} from './nowPlayingMetaQuery.js';

describe('buildNowPlayingMetaQueryFromHa', () => {
  it('maps native TV attrs including season and episode', () => {
    const q = buildNowPlayingMetaQueryFromHa({
      entity_id: 'media_player.game_room_rivendell',
      state: 'playing',
      attributes: {
        media_title: 'Praxeus',
        media_series_title: 'Doctor Who',
        media_season: 12,
        media_episode: 6,
        media_content_type: 'episode',
        app_name: 'Netflix',
        media_content_id: 'abc',
        media_duration: 3600,
        media_position: 120,
      },
    });
    assert.equal(q.title, 'Praxeus');
    assert.equal(q.seriesTitle, 'Doctor Who');
    assert.equal(q.season, 12);
    assert.equal(q.episode, 6);
    assert.equal(q.appName, 'Netflix');
    assert.equal(q.mediaContentId, 'abc');
    assert.equal(q.durationSec, 3600);
    assert.equal(q.positionSec, 120);
    assert.equal(q.entityId, 'media_player.game_room_rivendell');
  });
});

describe('pickArtUrlFromHa', () => {
  it('prefers episode still over series poster from HA attrs', () => {
    const url = pickArtUrlFromHa(
      {
        entity_id: 'media_player.game_room_rivendell',
        attributes: {
          hc_episode_still_url: 'https://image.tmdb.org/still.jpg',
          hc_poster_url: 'https://image.tmdb.org/poster.jpg',
        },
      },
      {
        posterUrl: 'https://image.tmdb.org/meta-poster.jpg',
        backdropUrl: null,
        logoUrl: null,
        episodeStillUrl: 'https://image.tmdb.org/meta-still.jpg',
      }
    );
    assert.equal(url, 'https://image.tmdb.org/still.jpg');
  });

  it('falls back to meta episode still then poster', () => {
    const fromMeta = pickArtUrlFromHa(
      { entity_id: 'media_player.x', attributes: {} },
      {
        episodeStillUrl: 'https://image.tmdb.org/meta-still.jpg',
        posterUrl: 'https://image.tmdb.org/meta-poster.jpg',
        backdropUrl: null,
        logoUrl: null,
      }
    );
    assert.equal(fromMeta, 'https://image.tmdb.org/meta-still.jpg');

    const posterOnly = pickArtUrlFromHa(
      { entity_id: 'media_player.x', attributes: {} },
      {
        episodeStillUrl: null,
        posterUrl: 'https://image.tmdb.org/meta-poster.jpg',
        backdropUrl: 'https://image.tmdb.org/backdrop.jpg',
        logoUrl: null,
      }
    );
    assert.equal(posterOnly, 'https://image.tmdb.org/meta-poster.jpg');
  });
});
