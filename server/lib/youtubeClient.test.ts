import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isYoutubeApp,
  parseYoutubeVideoId,
  pickYoutubeThumb,
  youtubeHqThumbUrl,
} from './youtubeClient.js';

describe('isYoutubeApp', () => {
  it('detects package ids and labels', () => {
    assert.equal(isYoutubeApp('com.google.android.youtube.tv'), true);
    assert.equal(isYoutubeApp('YouTube'), true);
    assert.equal(isYoutubeApp('YouTube Music'), true);
    assert.equal(isYoutubeApp('837'), true);
    assert.equal(isYoutubeApp('Netflix'), false);
    assert.equal(isYoutubeApp(null, 'video'), false);
  });
});

describe('parseYoutubeVideoId', () => {
  it('parses bare ids and common URL shapes', () => {
    assert.equal(parseYoutubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(
      parseYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      'dQw4w9WgXcQ'
    );
    assert.equal(parseYoutubeVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(
      parseYoutubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'),
      'dQw4w9WgXcQ'
    );
    assert.equal(
      parseYoutubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
      'dQw4w9WgXcQ'
    );
    assert.equal(parseYoutubeVideoId('nope'), null);
    assert.equal(parseYoutubeVideoId('not-a-valid-youtube-id'), null);
  });
});

describe('YouTube thumbnails', () => {
  it('builds a stable hqdefault URL', () => {
    assert.equal(
      youtubeHqThumbUrl('dQw4w9WgXcQ'),
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
    );
  });

  it('prefers high over maxres (maxres often 404s)', () => {
    assert.equal(
      pickYoutubeThumb('dQw4w9WgXcQ', {
        maxres: { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg' },
        high: { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' },
      }),
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
    );
  });

  it('falls back to hqdefault when API only lists maxres', () => {
    assert.equal(
      pickYoutubeThumb('dQw4w9WgXcQ', {
        maxres: { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg' },
      }),
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
    );
  });
});
