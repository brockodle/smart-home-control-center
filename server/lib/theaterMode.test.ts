import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isActiveMediaPlayback, isJellyfinPlayingState } from './theaterMode.js';

describe('isActiveMediaPlayback', () => {
  it('accepts playing and paused states', () => {
    assert.equal(isActiveMediaPlayback({ state: 'playing' }), true);
    assert.equal(isActiveMediaPlayback({ state: 'paused' }), true);
  });

  it('accepts on state when media metadata is present', () => {
    assert.equal(
      isActiveMediaPlayback({
        state: 'on',
        attributes: { app_name: 'Netflix', media_title: 'Show' },
      }),
      true
    );
  });

  it('rejects idle on state without media metadata', () => {
    assert.equal(isActiveMediaPlayback({ state: 'on', attributes: {} }), false);
    assert.equal(isActiveMediaPlayback({ state: 'idle' }), false);
  });
});

describe('isJellyfinPlayingState', () => {
  it('detects jellyfin app labels', () => {
    assert.equal(
      isJellyfinPlayingState({ state: 'playing', attributes: { app_name: 'Jellyfin' } }),
      true
    );
  });
});
