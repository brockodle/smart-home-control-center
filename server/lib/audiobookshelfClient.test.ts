import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrackForPosition } from './audiobookshelfClient.js';

describe('resolveTrackForPosition', () => {
  const tracks = [
    { index: 1, startOffset: 0, duration: 100, contentUrl: '/s/a/1.mp3' },
    { index: 2, startOffset: 100, duration: 120, contentUrl: '/s/a/2.mp3' },
    { index: 3, startOffset: 220, duration: 80, contentUrl: '/s/a/3.mp3' },
  ];

  it('picks first track at start', () => {
    const r = resolveTrackForPosition(tracks, 0);
    assert.equal(r?.track.contentUrl, '/s/a/1.mp3');
    assert.equal(r?.seekWithinTrack, 0);
  });

  it('seeks within first track', () => {
    const r = resolveTrackForPosition(tracks, 45);
    assert.equal(r?.track.contentUrl, '/s/a/1.mp3');
    assert.equal(r?.seekWithinTrack, 45);
  });

  it('picks later track by startOffset', () => {
    const r = resolveTrackForPosition(tracks, 150);
    assert.equal(r?.track.contentUrl, '/s/a/2.mp3');
    assert.equal(r?.seekWithinTrack, 50);
  });

  it('returns null for empty tracks', () => {
    assert.equal(resolveTrackForPosition([], 10), null);
  });
});
