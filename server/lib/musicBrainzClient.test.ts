import { describe, expect, it } from 'vitest';
import { buildMusicSearchQuery, isMusicCast } from './musicBrainzClient.js';

describe('isMusicCast', () => {
  it('detects HA music content type', () => {
    expect(isMusicCast({ contentType: 'music' })).toBe(true);
    expect(isMusicCast({ contentType: 'audio' })).toBe(true);
  });

  it('detects Jellyfin Audio stream URLs', () => {
    expect(
      isMusicCast({
        contentType: null,
        mediaContentId: 'http://nas.example:8096/Audio/abc/universal?api_key=x',
      })
    ).toBe(true);
  });

  it('excludes Audible even when content_type is music', () => {
    expect(
      isMusicCast({
        appName: 'Audible',
        contentType: 'music',
        mediaContentId: 'B0ABCDEF12',
      })
    ).toBe(false);
  });
});

describe('buildMusicSearchQuery', () => {
  it('prefers album + artist over track title', () => {
    expect(
      buildMusicSearchQuery({
        title: 'Track 1',
        album: 'Lantern',
        artist: 'Some Band',
      })
    ).toBe('Lantern Some Band');
  });
});
