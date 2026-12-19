import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { amazonImageAtSize, parseAudibleAsin } from './audnexusClient.js';
import {
  buildAudiobookSearchQuery,
  isAudiobookApp,
  parseAudiobookChapter,
} from './openLibraryClient.js';

describe('parseAudibleAsin', () => {
  it('extracts B0… ASINs from cast media_content_id', () => {
    assert.equal(parseAudibleAsin('B09S194S4Q'), 'B09S194S4Q');
    assert.equal(parseAudibleAsin('asin:B09S194S4Q'), 'B09S194S4Q');
    assert.equal(parseAudibleAsin('dQw4w9WgXcQ'), null);
    assert.equal(parseAudibleAsin('33'), null);
  });

  it('accepts ISBN-10-style Audible product ids', () => {
    assert.equal(parseAudibleAsin('1705047599'), '1705047599');
    assert.equal(parseAudibleAsin('198268979X'), '198268979X');
    assert.equal(parseAudibleAsin('asin:1705047580'), '1705047580');
  });
});

describe('amazonImageAtSize', () => {
  it('rewrites Amazon CDN covers to SL variants', () => {
    assert.equal(
      amazonImageAtSize('https://m.media-amazon.com/images/I/91NQ5gNkEJL.jpg', 320),
      'https://m.media-amazon.com/images/I/91NQ5gNkEJL._SL320_.jpg'
    );
    assert.equal(
      amazonImageAtSize(
        'https://m.media-amazon.com/images/I/51BADhaqO6L._SL500_.jpg',
        160
      ),
      'https://m.media-amazon.com/images/I/51BADhaqO6L._SL160_.jpg'
    );
  });
});

describe('audiobook chapter + search query', () => {
  it('parses chapter-only cast titles', () => {
    assert.equal(parseAudiobookChapter('33'), 33);
    assert.equal(parseAudiobookChapter('Chapter 12'), 12);
    assert.equal(parseAudiobookChapter('The Quantum Chain'), null);
  });

  it('builds search from author when title is a chapter', () => {
    assert.equal(
      buildAudiobookSearchQuery({ title: '33', artist: 'Nick Jones' }),
      'Nick Jones'
    );
    assert.equal(
      buildAudiobookSearchQuery({
        title: '33',
        artist: 'Nick Jones',
        album: 'The Quantum Chain',
      }),
      'The Quantum Chain Nick Jones'
    );
  });

  it('detects Audible even when content type is music', () => {
    assert.equal(isAudiobookApp('Audible for Android on Chromecast', 'music'), true);
  });
});
