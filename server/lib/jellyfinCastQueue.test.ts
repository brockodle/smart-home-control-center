import { describe, expect, it } from 'vitest';
import { decideJellyfinCastTick } from './jellyfinCastQueue.js';

describe('decideJellyfinCastTick', () => {
  it('waits during startup idle before first play', () => {
    const r = decideJellyfinCastTick({
      state: 'idle',
      position: 0,
      durationSec: 180,
      currentItemId: 't1',
      seenPlaying: false,
      idleTicks: 0,
      wasNearEnd: false,
      hasNext: true,
      trackAgeMs: 2_000,
    });
    expect(r.decision).toEqual({ action: 'wait' });
  });

  it('advances when playing near the end with a next track', () => {
    const r = decideJellyfinCastTick({
      state: 'playing',
      position: 178,
      durationSec: 180,
      contentId: 'http://jf/Audio/t1/universal',
      currentItemId: 't1',
      seenPlaying: true,
      idleTicks: 0,
      wasNearEnd: false,
      hasNext: true,
      trackAgeMs: 60_000,
    });
    expect(r.decision).toEqual({ action: 'advance' });
    expect(r.wasNearEnd).toBe(true);
  });

  it('advances on idle after near-end latch even if position cleared', () => {
    const r = decideJellyfinCastTick({
      state: 'idle',
      position: 0,
      durationSec: 180,
      currentItemId: 't1',
      seenPlaying: true,
      idleTicks: 0,
      wasNearEnd: true,
      hasNext: true,
      trackAgeMs: 60_000,
    });
    expect(r.decision).toEqual({ action: 'advance' });
  });

  it('stops when foreign media appears', () => {
    const r = decideJellyfinCastTick({
      state: 'playing',
      position: 10,
      durationSec: 180,
      contentId: 'https://example.com/other.mp3',
      currentItemId: 't1',
      seenPlaying: true,
      idleTicks: 0,
      wasNearEnd: false,
      hasNext: true,
      trackAgeMs: 20_000,
    });
    expect(r.decision).toEqual({ action: 'stop', reason: 'foreign_media' });
  });

  it('stops mid-track idle after several ticks (user stop)', () => {
    const r = decideJellyfinCastTick({
      state: 'idle',
      position: 40,
      durationSec: 180,
      currentItemId: 't1',
      seenPlaying: true,
      idleTicks: 3,
      wasNearEnd: false,
      hasNext: true,
      trackAgeMs: 30_000,
    });
    expect(r.decision).toEqual({ action: 'stop', reason: 'user_stop' });
  });

  it('advances when duration unknown after idle (cast cleared)', () => {
    const r = decideJellyfinCastTick({
      state: 'idle',
      position: 95,
      durationSec: null,
      currentItemId: 't1',
      seenPlaying: true,
      idleTicks: 1,
      wasNearEnd: false,
      hasNext: true,
      trackAgeMs: 20_000,
    });
    expect(r.decision).toEqual({ action: 'advance' });
  });

  it('does not advance no-duration idle stop early in a track', () => {
    const r = decideJellyfinCastTick({
      state: 'idle',
      position: 8,
      durationSec: null,
      currentItemId: 't1',
      seenPlaying: true,
      idleTicks: 1,
      wasNearEnd: false,
      hasNext: true,
      trackAgeMs: 20_000,
    });
    expect(r.decision).toEqual({ action: 'wait' });
  });
});