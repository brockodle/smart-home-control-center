import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  entityFromJellyfinSession,
  jellyfinSessionMatchesHaEntity,
  mediaDeviceLabel,
  mergeJellyfinIntoEntity,
  metaFromHomeCinemaEntity,
  pickJellyfinRoomSession,
  type HaMediaEntity,
  type JellyfinSession,
} from './nowPlaying.tsx';

function session(
  deviceName: string,
  opts: { id?: string; title?: string; series?: string; season?: number; episode?: number } = {}
): JellyfinSession {
  return {
    Id: opts.id || 'sess-1',
    DeviceName: deviceName,
    NowPlayingItem: {
      Id: 'item-1',
      Name: opts.title || 'Episode',
      SeriesName: opts.series || 'Show',
      Type: 'Episode',
      ParentIndexNumber: opts.season ?? 1,
      IndexNumber: opts.episode ?? 2,
    },
    PlayState: { IsPaused: false, PositionTicks: 50_000_000 },
  };
}

function ha(
  entityId: string,
  opts: { name?: string; state?: string; title?: string } = {}
): HaMediaEntity {
  return {
    entity_id: entityId,
    domain: 'media_player',
    state: opts.state || 'playing',
    name: opts.name || entityId,
    attributes: {
      media_title: opts.title || 'HA Title',
      app_name: 'Hulu',
    },
  };
}

describe('jellyfin device routing', () => {
  it('matches Rock U HA entity to preferred JF device', () => {
    const s = session('Rock U');
    const e = ha('media_player.game_room_rock_u', { name: 'Rock U' });
    assert.equal(jellyfinSessionMatchesHaEntity(s, e, 'Rock U'), true);
  });

  it('matches Rivendell HA entity to preferred JF device', () => {
    const s = session('Rivendell Living Room');
    const e = ha('media_player.game_room_rivendell', { name: 'Rivendell' });
    assert.equal(jellyfinSessionMatchesHaEntity(s, e, 'Rivendell'), true);
  });

  it('does not match Nebula HA to Rivendell JF session', () => {
    const s = session('Rivendell');
    const e = ha('media_player.nebula', { name: 'Nebula' });
    assert.equal(jellyfinSessionMatchesHaEntity(s, e, 'Rivendell'), false);
  });

  it('pickJellyfinRoomSession skips blind fallback when disabled', () => {
    const phone = session('iPhone', { id: 'phone' });
    const room = session('Rivendell', { id: 'room' });
    assert.equal(
      pickJellyfinRoomSession([phone], 'Rivendell', { allowAnyFallback: false }),
      null
    );
    assert.equal(
      pickJellyfinRoomSession([phone, room], 'Rivendell', { allowAnyFallback: false })?.Id,
      'room'
    );
    assert.equal(
      pickJellyfinRoomSession([phone], 'Rivendell', { allowAnyFallback: true })?.Id,
      'phone'
    );
  });

  it('pickJellyfinRoomSession prefers video and skips audio', () => {
    const audio: JellyfinSession = {
      Id: 'audio',
      DeviceName: 'Rock U',
      NowPlayingItem: { Id: 'a1', Name: 'Track', Type: 'Audio' },
      PlayState: { IsPaused: false },
    };
    const video = session('Browser', { id: 'vid', title: 'Film' });
    video.NowPlayingItem!.Type = 'Movie';
    video.NowPlayingItem!.SeriesName = undefined;
    assert.equal(
      pickJellyfinRoomSession([audio], 'Rock U', { allowAnyFallback: true, videoOnly: true }),
      null
    );
    assert.equal(
      pickJellyfinRoomSession([audio, video], 'Rock U', {
        allowAnyFallback: true,
        videoOnly: true,
      })?.Id,
      'vid'
    );
  });

  it('synthesize uses jellyfin: id for non-room devices', () => {
    const s = session('Bedroom Fire Tablet', { id: 'abc123' });
    const entity = entityFromJellyfinSession(s, 'media_player.game_room_rivendell', 'Rivendell');
    assert.ok(entity);
    assert.equal(entity!.entity_id, 'jellyfin:abc123');
    assert.equal(mediaDeviceLabel(entity!), 'Bedroom Fire Tablet');
  });

  it('synthesize maps preferred room to cast target entity', () => {
    const s = session('Rivendell', { id: 'room' });
    const entity = entityFromJellyfinSession(s, 'media_player.game_room_rivendell', 'Rivendell');
    assert.equal(entity?.entity_id, 'media_player.game_room_rivendell');
    assert.equal(mediaDeviceLabel(entity!), 'Rivendell');
  });

  it('merge copies PlayState pause/position onto matching HA entity', () => {
    const e = ha('media_player.game_room_rivendell');
    const s = session('Rivendell');
    s.PlayState = { IsPaused: true, PositionTicks: 120_000_000 };
    const merged = mergeJellyfinIntoEntity(e, s.NowPlayingItem!, s.PlayState);
    assert.equal(merged.state, 'paused');
    assert.equal(merged.attributes?.media_position, 12);
    assert.equal(merged.attributes?.media_series_title, 'Show');
  });

  it('builds meta from Home Cinema catalog attributes', () => {
    const meta = metaFromHomeCinemaEntity({
      entity_id: 'home_cinema:np_1',
      domain: 'media_player',
      state: 'playing',
      name: 'desk',
      attributes: {
        media_title: 'Andor',
        media_series_title: 'Andor',
        media_content_type: 'tvshow',
        media_season: 1,
        media_episode: 4,
        media_episode_title: 'Aldhani',
        hc_overview: 'A heist begins.',
        hc_tmdb_id: 83867,
        hc_poster_url: 'https://example/poster.jpg',
        hc_logo_url: 'https://example/logo.png',
      },
    });
    assert.ok(meta);
    assert.equal(meta!.source, 'home_cinema');
    assert.equal(meta!.type, 'tv');
    assert.equal(meta!.seasonNumber, 1);
    assert.equal(meta!.episodeNumber, 4);
    assert.equal(meta!.episodeName, 'Aldhani');
    assert.equal(meta!.tmdbId, 83867);
    assert.equal(meta!.logoUrl, 'https://example/logo.png');
  });
});
