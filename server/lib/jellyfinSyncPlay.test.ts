import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeAlignTargetTicks,
  computeSafeAlignTargetTicks,
  dedupeSessionsByDeviceFamily,
  haEntitiesForSession,
  jellyfinSyncDeviceFamily,
  mediaTypeForRokuDeepLink,
  resolveAlignSessions,
  sessionNeedsRokuResumeSeek,
  sessionsAllPaused,
  sessionsPlayingItem,
  SyncPlayError,
  secondsToTicks,
} from './jellyfinSyncPlay.js';

describe('jellyfinSyncPlay target math', () => {
  it('returns 0 when all near start', () => {
    assert.equal(computeAlignTargetTicks([0, 1_000_000]), 0);
  });

  it('picks furthest-ahead otherwise', () => {
    const a = secondsToTicks(120);
    const b = secondsToTicks(90);
    assert.equal(computeAlignTargetTicks([a, b]), a);
  });
});

describe('jellyfinSyncPlay session resolve', () => {
  const sessions = [
    {
      Id: 's1',
      DeviceName: 'Rock U',
      NowPlayingItem: { Id: 'movie-1', Name: 'Film' },
      PlayState: { PositionTicks: secondsToTicks(100), IsPaused: false },
    },
    {
      Id: 's2',
      DeviceName: 'Power Crystal',
      NowPlayingItem: { Id: 'movie-1', Name: 'Film' },
      PlayState: { PositionTicks: secondsToTicks(95), IsPaused: false },
    },
    {
      Id: 's3',
      DeviceName: 'Phone',
      NowPlayingItem: { Id: 'other', Name: 'Other' },
      PlayState: { PositionTicks: 0, IsPaused: false },
    },
  ];

  it('lists sessions playing an item', () => {
    assert.equal(sessionsPlayingItem(sessions, 'movie-1').length, 2);
  });

  it('verifies selected sessions share an item', () => {
    const r = resolveAlignSessions(sessions, {
      targets: [{ sessionId: 's1' }, { sessionId: 's2' }],
      autoDetect: false,
    });
    assert.equal(r.itemId, 'movie-1');
    assert.equal(r.sessions.length, 2);
  });

  it('rejects mismatched selected items', () => {
    assert.throws(
      () =>
        resolveAlignSessions(sessions, {
          targets: [{ sessionId: 's1' }, { sessionId: 's3' }],
          autoDetect: false,
        }),
      (err: unknown) => err instanceof SyncPlayError && err.code === 'item_mismatch'
    );
  });

  it('auto-detects two sessions on the same item', () => {
    const r = resolveAlignSessions(sessions, { autoDetect: true });
    assert.equal(r.itemId, 'movie-1');
    assert.equal(r.sessions.length, 2);
  });

  it('prefers explicit itemId when auto-detecting', () => {
    const r = resolveAlignSessions(sessions, { itemId: 'movie-1', autoDetect: true });
    assert.equal(r.sessions.every((s) => s.NowPlayingItem?.Id === 'movie-1'), true);
  });

  it('requires every session paused on the same item before seek', () => {
    const playing = sessionsAllPaused(sessions, ['s1', 's2'], 'movie-1');
    assert.equal(playing.ok, false);

    const pausedSessions = [
      { ...sessions[0], PlayState: { ...sessions[0].PlayState, IsPaused: true } },
      { ...sessions[1], PlayState: { ...sessions[1].PlayState, IsPaused: true } },
    ];
    const paused = sessionsAllPaused(pausedSessions, ['s1', 's2'], 'movie-1');
    assert.equal(paused.ok, true);
    assert.equal(paused.paused.length, 2);
  });

  it('maps Streaming Stick 4K to the Rock U family', () => {
    assert.equal(jellyfinSyncDeviceFamily('Streaming Stick 4K'), 'rock-u');
    assert.equal(jellyfinSyncDeviceFamily('Rock U'), 'rock-u');
    assert.equal(jellyfinSyncDeviceFamily('rock-u'), 'rock-u');
  });

  it('dedupes Streaming Stick + Rock U into one session (furthest ahead)', () => {
    const dupes = [
      {
        Id: 'stick',
        DeviceName: 'Streaming Stick 4K',
        NowPlayingItem: { Id: 'movie-1' },
        PlayState: { PositionTicks: secondsToTicks(80), IsPaused: false },
      },
      {
        Id: 'rock',
        DeviceName: 'Rock U',
        NowPlayingItem: { Id: 'movie-1' },
        PlayState: { PositionTicks: secondsToTicks(100), IsPaused: false },
      },
      sessions[1],
    ];
    const unique = dedupeSessionsByDeviceFamily(dupes);
    assert.equal(unique.length, 2);
    assert.equal(unique.some((s) => s.Id === 'rock'), true);
    assert.equal(unique.some((s) => s.Id === 'stick'), false);
  });
});

describe('jellyfinSyncPlay client family helpers', () => {
  it('computeAlignTargetTicks uses furthest live NP position', () => {
    const a = secondsToTicks(40);
    const b = secondsToTicks(95);
    assert.equal(computeAlignTargetTicks([a, b]), b);
  });

  it('maps Jellyfin item types to Roku deep-link MediaType', () => {
    assert.equal(mediaTypeForRokuDeepLink('Movie'), 'movie');
    assert.equal(mediaTypeForRokuDeepLink('Episode'), 'episode');
    assert.equal(mediaTypeForRokuDeepLink(undefined), 'movie');
  });

  it('never seeks Rock U even when Jellyfin claims CanSeek', () => {
    assert.equal(
      sessionNeedsRokuResumeSeek({
        DeviceName: 'Streaming Stick 4K',
        PlayState: { CanSeek: true },
        SupportsRemoteControl: true,
      }),
      true
    );
    assert.equal(
      sessionNeedsRokuResumeSeek({
        DeviceName: 'Rock U',
        PlayState: { CanSeek: true },
        SupportsRemoteControl: true,
      }),
      true
    );
    assert.equal(
      sessionNeedsRokuResumeSeek({
        DeviceName: 'Power Crystal',
        PlayState: { CanSeek: true },
        SupportsRemoteControl: true,
      }),
      false
    );
  });

  it('clamps align target to Rock U even when stick reports CanSeek', () => {
    const stick = {
      DeviceName: 'Streaming Stick 4K',
      PlayState: { CanSeek: true as boolean, PositionTicks: secondsToTicks(80) },
      SupportsRemoteControl: true,
    };
    const crystal = {
      DeviceName: 'Power Crystal',
      PlayState: { CanSeek: true, PositionTicks: secondsToTicks(400) },
      SupportsRemoteControl: true,
    };
    const target = computeSafeAlignTargetTicks(
      [stick, crystal],
      [secondsToTicks(80), secondsToTicks(400)]
    );
    assert.equal(target, secondsToTicks(80));
  });

  it('maps power-crystal fallback away from cast-only entities', () => {
    const ids = haEntitiesForSession({
      DeviceName: 'Power Crystal',
      NowPlayingItem: { Id: 'x', Name: 'Film' },
    });
    assert.equal(ids.includes('media_player.power_crystal'), false);
    assert.equal(ids.includes('media_player.power_crystal_2'), false);
  });
});
