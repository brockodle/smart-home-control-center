import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  nowPlayingDeviceTier,
  readNowPlayingOverride,
  selectNowPlaying,
  writeNowPlayingOverride,
  isIdleHomeApp,
  isNowPlayingCandidate,
  type HaMediaEntity,
} from './nowPlaying.tsx';

function player(
  entityId: string,
  opts: {
    state?: string;
    name?: string;
    title?: string;
    app?: string;
  } = {}
): HaMediaEntity {
  return {
    entity_id: entityId,
    domain: 'media_player',
    state: opts.state || 'playing',
    name: opts.name || entityId,
    attributes: {
      media_title: opts.title || 'Track',
      app_name: opts.app,
    },
  };
}

describe('nowPlayingDeviceTier', () => {
  it('ranks Home Cinema above Rivendell', () => {
    assert.equal(nowPlayingDeviceTier(player('home_cinema:htpc')), -1);
    assert.equal(nowPlayingDeviceTier(player('media_player.game_room_rivendell')), 0);
  });

  it('ranks Rivendell first among HA devices', () => {
    assert.equal(nowPlayingDeviceTier(player('media_player.game_room_rivendell')), 0);
    assert.equal(nowPlayingDeviceTier(player('media_player.game_room_tv')), 0);
  });

  it('ranks Power Crystal second', () => {
    assert.equal(nowPlayingDeviceTier(player('media_player.power_crystal')), 1);
    assert.equal(nowPlayingDeviceTier(player('media_player.power_crystal_2')), 1);
  });

  it('ranks other TVs / Jellyfin third and Rock U demoted', () => {
    assert.equal(
      nowPlayingDeviceTier(player('media_player.basement_android_tv', { name: 'Basement Google TV' })),
      2
    );
    assert.equal(nowPlayingDeviceTier(player('jellyfin:session')), 2);
    assert.equal(nowPlayingDeviceTier(player('media_player.game_room_rock_u')), 3);
  });

  it('ranks Nebula / smart screens after TVs', () => {
    assert.equal(nowPlayingDeviceTier(player('media_player.nebula', { name: 'Nebula' })), 4);
  });

  it('ranks speakers last', () => {
    assert.equal(nowPlayingDeviceTier(player('media_player.fog_cloud', { name: 'Fog Cloud' })), 5);
  });
});

describe('selectNowPlaying tiers + override', () => {
  const allow = [
    'media_player.game_room_rock_u',
    'media_player.game_room_rivendell',
    'media_player.game_room_tv',
    'media_player.power_crystal',
    'media_player.fog_cloud',
    'media_player.nebula',
    'media_player.basement_android_tv',
  ];

  it('bumps Home Cinema over Rivendell when both playing', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.game_room_rivendell', { title: 'Cast show' }),
        player('home_cinema:htpc', { title: 'Local movie', name: 'Home Cinema', app: 'Home Cinema' }),
      ],
      { allowlist: allow, preferredId: 'media_player.game_room_rivendell' }
    );
    assert.equal(picked?.entity_id, 'home_cinema:htpc');
  });

  it('treats playing Home Cinema as a candidate even with Home Cinema app labels', () => {
    const hc = player('home_cinema:htpc', {
      title: 'Star Trek The Next Generation',
      name: 'Home Cinema',
      app: 'Home Cinema',
    });
    hc.attributes = {
      ...hc.attributes,
      app_id: 'home_cinema',
      source: 'Home Cinema',
    };
    assert.equal(isIdleHomeApp(hc.attributes), false);
    assert.equal(isNowPlayingCandidate(hc), true);
  });

  it('does not pick idle Home Cinema over a playing TV', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.game_room_rivendell', { title: 'Cast show' }),
        { ...player('home_cinema:htpc', { title: '', name: 'Home Cinema' }), state: 'idle' },
      ],
      { allowlist: [...allow, 'home_cinema:htpc'], preferredId: 'media_player.game_room_rivendell' }
    );
    assert.equal(picked?.entity_id, 'media_player.game_room_rivendell');
  });

  it('bumps Home Cinema over sticky Rivendell', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.game_room_rivendell', { title: 'Cast show' }),
        player('home_cinema:htpc', { title: 'Local movie', name: 'Home Cinema' }),
      ],
      {
        allowlist: allow,
        preferredId: 'media_player.game_room_rivendell',
        stickyId: 'media_player.game_room_rivendell',
      }
    );
    assert.equal(picked?.entity_id, 'home_cinema:htpc');
  });

  it('prefers Rivendell over Power Crystal and Rock U when all playing', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.fog_cloud'),
        player('media_player.nebula'),
        player('media_player.power_crystal'),
        player('media_player.game_room_rock_u'),
        player('media_player.game_room_rivendell'),
      ],
      { allowlist: allow }
    );
    assert.equal(picked?.entity_id, 'media_player.game_room_rivendell');
  });

  it('prefers Power Crystal over Rock U when Rivendell idle', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.power_crystal'),
        player('media_player.game_room_rock_u'),
        player('media_player.game_room_rivendell', { state: 'off', title: '' }),
      ],
      { allowlist: allow }
    );
    assert.equal(picked?.entity_id, 'media_player.power_crystal');
  });

  it('prefers Google TV over smart screen when Rivendell idle', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.nebula'),
        player('media_player.basement_android_tv', { name: 'Android TV' }),
        player('media_player.fog_cloud'),
        player('media_player.game_room_rivendell', { state: 'off', title: '' }),
      ],
      { allowlist: allow }
    );
    assert.equal(picked?.entity_id, 'media_player.basement_android_tv');
  });

  it('prefers smart screen over speaker', () => {
    const picked = selectNowPlaying(
      [player('media_player.fog_cloud'), player('media_player.nebula')],
      { allowlist: allow }
    );
    assert.equal(picked?.entity_id, 'media_player.nebula');
  });

  it('manual override wins over higher-tier auto pick', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.game_room_rivendell'),
        player('media_player.fog_cloud'),
        player('media_player.nebula'),
      ],
      { allowlist: allow, overrideId: 'media_player.fog_cloud' }
    );
    assert.equal(picked?.entity_id, 'media_player.fog_cloud');
  });

  it('ignores override when that device is not a candidate', () => {
    const picked = selectNowPlaying(
      [
        player('media_player.game_room_rivendell'),
        { ...player('media_player.fog_cloud'), state: 'off', attributes: {} },
      ],
      { allowlist: allow, overrideId: 'media_player.fog_cloud' }
    );
    assert.equal(picked?.entity_id, 'media_player.game_room_rivendell');
  });

  it('hides cast junk outside the allowlist', () => {
    const phone = player('media_player.pixel_8a', { name: 'Pixel 8a', title: 'Cast' });
    const picked = selectNowPlaying([phone, player('media_player.nebula')], {
      allowlist: ['media_player.nebula'],
    });
    assert.equal(picked?.entity_id, 'media_player.nebula');
  });

  it('includes HA device_class=speaker outside the allowlist', () => {
    const speaker: HaMediaEntity = {
      entity_id: 'media_player.gwent',
      domain: 'media_player',
      state: 'playing',
      name: 'Gwent',
      attributes: { media_title: 'Podcast', device_class: 'speaker' },
    };
    const picked = selectNowPlaying(
      [speaker, player('media_player.game_room_rivendell', { state: 'off', title: '' })],
      { allowlist: ['media_player.game_room_rivendell'] }
    );
    assert.equal(picked?.entity_id, 'media_player.gwent');
  });
});

describe('nowPlaying override storage', () => {
  it('reads and writes session override id', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    writeNowPlayingOverride('media_player.nebula', storage);
    assert.equal(readNowPlayingOverride(storage), 'media_player.nebula');
    writeNowPlayingOverride(null, storage);
    assert.equal(readNowPlayingOverride(storage), null);
  });
});
