import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRokuEcpPlayhead,
  applyRokuEcpPlaybackState,
  ecpIndicatesActivePlayback,
  isGenericRokuShellApp,
  needsRokuAppEnrichment,
  needsRokuAppIdentity,
  needsRokuEcpPoll,
  needsRokuProgressEnrichment,
  needsRokuTitleEnrichment,
  stabilizeRokuPlayhead,
} from './rokuActiveAppEnrichment.js';
import { isWeakCastTitle } from '../lib/jellyfinHaEnrichment.js';

describe('isGenericRokuShellApp', () => {
  it('flags empty and Roku home shell labels', () => {
    assert.equal(isGenericRokuShellApp(''), true);
    assert.equal(isGenericRokuShellApp('Roku'), true);
    assert.equal(isGenericRokuShellApp('Roku Dynamic Menu'), true);
    assert.equal(isGenericRokuShellApp('Hulu'), false);
    assert.equal(isGenericRokuShellApp('Netflix'), false);
  });
});

describe('needsRokuAppEnrichment', () => {
  it('needs enrich when on with empty app/title', () => {
    assert.equal(needsRokuAppEnrichment('on', {}), true);
    assert.equal(needsRokuAppEnrichment('playing', { app_name: '' }), true);
  });

  it('refreshes identity when HA is stuck on generic Roku', () => {
    assert.equal(needsRokuAppIdentity('paused', { app_name: 'Roku' }), true);
    assert.equal(needsRokuAppIdentity('paused', { source: 'Roku' }), true);
    assert.equal(needsRokuAppIdentity('playing', { app_name: 'Roku Dynamic Menu' }), true);
  });

  it('still needs title when app known but title empty', () => {
    assert.equal(needsRokuAppIdentity('on', { app_name: 'Netflix' }), false);
    assert.equal(needsRokuTitleEnrichment('on', { app_name: 'Netflix' }), true);
    assert.equal(needsRokuAppEnrichment('on', { app_name: 'Netflix' }), true);
  });

  it('skips when app and real title present', () => {
    assert.equal(
      needsRokuAppEnrichment('playing', { app_name: 'Netflix', media_title: 'Show' }),
      false
    );
    assert.equal(
      needsRokuAppEnrichment('on', { source: 'Hulu', media_title: 'Show', app_name: 'Hulu' }),
      false
    );
  });

  it('still needs app identity when only title is set', () => {
    assert.equal(needsRokuAppEnrichment('playing', { media_title: 'Show' }), true);
  });

  it('skips off/unavailable', () => {
    assert.equal(needsRokuAppEnrichment('off', {}), false);
    assert.equal(needsRokuAppEnrichment('unavailable', {}), false);
  });
});

describe('needsRokuProgressEnrichment', () => {
  it('polls playhead while the stick is on even if title is known', () => {
    assert.equal(needsRokuProgressEnrichment('playing'), true);
    assert.equal(needsRokuProgressEnrichment('paused'), true);
    assert.equal(needsRokuProgressEnrichment('on'), true);
    assert.equal(needsRokuProgressEnrichment('idle'), false);
    assert.equal(needsRokuProgressEnrichment('off'), false);
    assert.equal(
      needsRokuEcpPoll('playing', { app_name: 'Hulu', media_title: 'Show' }),
      true
    );
    assert.equal(
      needsRokuAppEnrichment('playing', { app_name: 'Hulu', media_title: 'Show' }),
      false
    );
  });

  it('keeps polling idle when a channel app is still open', () => {
    assert.equal(needsRokuProgressEnrichment('idle', { app_name: 'Hulu' }), true);
    assert.equal(needsRokuProgressEnrichment('idle', { app_name: 'Roku' }), false);
    assert.equal(needsRokuProgressEnrichment('idle', {}), false);
  });
});

describe('ecpIndicatesActivePlayback / applyRokuEcpPlaybackState', () => {
  it('requires a VOD duration — app menu play/close without duration is not active', () => {
    assert.equal(
      ecpIndicatesActivePlayback({
        playerState: 'play',
        positionMs: null,
        durationMs: null,
        isLive: false,
      }),
      false
    );
    assert.equal(
      ecpIndicatesActivePlayback({
        playerState: 'close',
        positionMs: null,
        durationMs: null,
        isLive: false,
      }),
      false
    );
    assert.equal(
      ecpIndicatesActivePlayback({
        playerState: 'play',
        positionMs: 12_000,
        durationMs: 60_000,
        isLive: false,
      }),
      true
    );
    assert.equal(
      ecpIndicatesActivePlayback({
        playerState: 'play',
        positionMs: 12_000,
        durationMs: null,
        isLive: false,
      }),
      true
    );
    assert.equal(
      ecpIndicatesActivePlayback(
        {
          playerState: 'play',
          positionMs: null,
          durationMs: null,
          isLive: false,
        },
        { allowWithoutDuration: true }
      ),
      true
    );
  });

  it('demotes HA playing to idle when Hulu is open without a playhead', () => {
    const ent = { state: 'playing' };
    applyRokuEcpPlaybackState(ent, {
      playerState: 'close',
      positionMs: null,
      durationMs: null,
      isLive: false,
      appName: 'Hulu',
      appType: 'appl',
    });
    assert.equal(ent.state, 'idle');
  });

  it('keeps an Identify session in the NP pool without a playhead', () => {
    const playing = { state: 'playing' };
    applyRokuEcpPlaybackState(playing, {
      playerState: 'play',
      positionMs: null,
      durationMs: null,
      isLive: false,
      appName: 'Hulu',
      appType: 'appl',
      hasSessionOverride: true,
    });
    assert.equal(playing.state, 'playing');

    const idle = { state: 'idle' };
    applyRokuEcpPlaybackState(idle, {
      playerState: 'close',
      positionMs: null,
      durationMs: null,
      isLive: false,
      appName: 'Netflix',
      appType: 'appl',
      hasSessionOverride: true,
    });
    assert.equal(idle.state, 'on');
  });

  it('still demotes home shell even with a session override', () => {
    const ent = { state: 'playing' };
    applyRokuEcpPlaybackState(ent, {
      playerState: 'close',
      positionMs: null,
      durationMs: null,
      isLive: false,
      appName: 'Roku',
      appType: 'home',
      hasSessionOverride: true,
    });
    assert.equal(ent.state, 'idle');
  });

  it('promotes to playing when ECP reports a trackable playhead', () => {
    const ent = { state: 'on' };
    applyRokuEcpPlaybackState(ent, {
      playerState: 'play',
      positionMs: 33_000,
      durationMs: 1_337_000,
      isLive: false,
      appName: 'Hulu',
      appType: 'appl',
    });
    assert.equal(ent.state, 'playing');
  });

  it('promotes to paused when ECP reports pause + duration', () => {
    const ent = { state: 'playing' };
    applyRokuEcpPlaybackState(ent, {
      playerState: 'pause',
      positionMs: 33_000,
      durationMs: 1_337_000,
      isLive: false,
      appName: 'Hulu',
      appType: 'appl',
    });
    assert.equal(ent.state, 'paused');
  });
});

describe('applyRokuEcpPlayhead', () => {
  const now = new Date('2026-08-12T01:00:00.000Z');

  it('copies seconds from ECP play/pause', () => {
    const attrs: Record<string, unknown> = {};
    applyRokuEcpPlayhead(
      attrs,
      { playerState: 'play', positionMs: 12_000, durationMs: 60_000, isLive: false },
      now
    );
    assert.equal(attrs.media_duration, 60);
    assert.equal(attrs.media_position, 12);
    assert.equal(attrs.media_position_updated_at, now.toISOString());
  });

  it('keeps position clock when ECP republishes the same playhead', () => {
    const attrs: Record<string, unknown> = {};
    applyRokuEcpPlayhead(
      attrs,
      { playerState: 'play', positionMs: 1_804_000, durationMs: 1_980_000, isLive: false },
      now
    );
    const stamped = attrs.media_position_updated_at;
    applyRokuEcpPlayhead(
      attrs,
      { playerState: 'play', positionMs: 1_804_000, durationMs: 1_980_000, isLive: false },
      new Date('2026-08-12T01:00:04.000Z')
    );
    assert.equal(attrs.media_position, 1804);
    assert.equal(attrs.media_position_updated_at, stamped);
  });

  it('bumps position clock when ECP advances', () => {
    const attrs: Record<string, unknown> = {};
    applyRokuEcpPlayhead(
      attrs,
      { playerState: 'play', positionMs: 1_800_000, durationMs: 1_980_000, isLive: false },
      now
    );
    const later = new Date('2026-08-12T01:00:04.000Z');
    applyRokuEcpPlayhead(
      attrs,
      { playerState: 'play', positionMs: 1_804_000, durationMs: 1_980_000, isLive: false },
      later
    );
    assert.equal(attrs.media_position, 1804);
    assert.equal(attrs.media_position_updated_at, later.toISOString());
  });

  it('keeps position when ECP omits duration', () => {
    const attrs: Record<string, unknown> = { media_duration: 99 };
    applyRokuEcpPlayhead(
      attrs,
      { playerState: 'play', positionMs: 45_000, durationMs: null, isLive: false },
      now
    );
    assert.equal(attrs.media_position, 45);
    assert.equal('media_duration' in attrs, false);
    assert.equal(attrs.media_position_updated_at, now.toISOString());
  });

  it('clears leftover bar when idle or live or missing duration', () => {
    const idle: Record<string, unknown> = {
      media_duration: 60,
      media_position: 12,
      media_position_updated_at: now.toISOString(),
    };
    applyRokuEcpPlayhead(
      idle,
      { playerState: 'close', positionMs: 12_000, durationMs: 60_000, isLive: false },
      now
    );
    assert.equal('media_duration' in idle, false);

    const live: Record<string, unknown> = {};
    applyRokuEcpPlayhead(
      live,
      { playerState: 'play', positionMs: 187_000, durationMs: 220_000, isLive: true },
      now
    );
    assert.equal('media_duration' in live, false);

    const youtube: Record<string, unknown> = { media_duration: 99 };
    applyRokuEcpPlayhead(
      youtube,
      { playerState: 'play', positionMs: null, durationMs: null, isLive: false },
      now
    );
    assert.equal('media_duration' in youtube, false);
  });
});

describe('stabilizeRokuPlayhead', () => {
  it('keeps episode duration through a short Hulu ad sample', () => {
    const stable = stabilizeRokuPlayhead(
      { durationMs: 1_337_000, positionMs: 80_000 },
      { playerState: 'play', positionMs: 12_000, durationMs: 109_000, isLive: false }
    );
    assert.equal(stable.durationMs, 1_337_000);
    assert.equal(stable.positionMs, 80_000);
  });

  it('adopts a longer duration when ECP finally reports the episode', () => {
    const stable = stabilizeRokuPlayhead(
      { durationMs: 109_000, positionMs: 20_000 },
      { playerState: 'play', positionMs: 40_000, durationMs: 1_337_000, isLive: false }
    );
    assert.equal(stable.durationMs, 1_337_000);
    assert.equal(stable.positionMs, 40_000);
  });

  it('ignores a mid-play backward position jump', () => {
    const stable = stabilizeRokuPlayhead(
      { durationMs: 1_337_000, positionMs: 400_000 },
      { playerState: 'play', positionMs: 80_000, durationMs: 1_337_000, isLive: false }
    );
    assert.equal(stable.positionMs, 400_000);
  });

  it('clears on idle', () => {
    const stable = stabilizeRokuPlayhead(
      { durationMs: 1_337_000, positionMs: 80_000 },
      { playerState: 'close', positionMs: 80_000, durationMs: 1_337_000, isLive: false }
    );
    assert.equal(stable.durationMs, null);
    assert.equal(stable.positionMs, null);
  });
});

describe('isWeakCastTitle', () => {
  it('treats empty and app-name titles as weak', () => {
    assert.equal(isWeakCastTitle({}), true);
    assert.equal(isWeakCastTitle({ media_title: 'Netflix', app_name: 'Netflix' }), true);
    assert.equal(isWeakCastTitle({ media_title: 'YouTube' }), true);
    assert.equal(isWeakCastTitle({ media_title: 'Real Show', app_name: 'Netflix' }), false);
  });
});
