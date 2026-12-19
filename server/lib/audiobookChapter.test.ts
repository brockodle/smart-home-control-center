import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  audiobookChapterLabel,
  isChapterLikeTitle,
  parseAudiobookChapter,
} from './audiobookChapter.js';
import { buildAudiobookSearchQuery } from './openLibraryClient.js';
import { matchAudibleLibraryBook, type AudibleLibraryBook } from './audibleLibraryMatch.js';

describe('audiobookChapter', () => {
  it('parses numbered chapter titles', () => {
    assert.equal(parseAudiobookChapter('9: The Delegation'), 9);
    assert.equal(parseAudiobookChapter('12. Nightfall'), 12);
    assert.equal(parseAudiobookChapter('Chapter 3'), 3);
    assert.equal(parseAudiobookChapter('Chapter 4: The Siege of Gondor'), 4);
    assert.equal(parseAudiobookChapter('33'), 33);
    assert.equal(parseAudiobookChapter('Sandworm'), null);
  });

  it('extracts chapter labels for NP episode line', () => {
    assert.equal(audiobookChapterLabel('9: The Delegation'), 'The Delegation');
    assert.equal(audiobookChapterLabel('Chapter 12: Arrival'), 'Arrival');
    assert.equal(audiobookChapterLabel('Chapter 4: The Siege of Gondor'), 'The Siege of Gondor');
    assert.equal(audiobookChapterLabel('33'), 'Chapter 33');
  });

  it('never searches Open Library with a chapter-only title', () => {
    assert.equal(
      buildAudiobookSearchQuery({ title: '9: The Delegation', artist: null, album: null }),
      ''
    );
    assert.equal(
      buildAudiobookSearchQuery({
        title: '9: The Delegation',
        artist: 'Andy Greenberg',
        album: null,
      }),
      'Andy Greenberg'
    );
    assert.equal(
      buildAudiobookSearchQuery({
        title: '9: The Delegation',
        artist: null,
        album: 'Sandworm',
      }),
      'Sandworm'
    );
  });
});

describe('matchAudibleLibraryBook duration', () => {
  const books: AudibleLibraryBook[] = [
    {
      asin: 'B07XYZ',
      title: 'Sandworm',
      author: 'Andy Greenberg',
      coverUrl: 'https://example.com/cover.jpg',
      seriesName: null,
      lengthInMinutes: 722,
    },
    {
      asin: 'B00HP',
      title: 'Harry Potter and the Prisoner of Azkaban',
      author: 'J.K. Rowling',
      coverUrl: null,
      seriesName: 'Harry Potter',
      lengthInMinutes: 722,
    },
    {
      asin: 'B00OTHER',
      title: 'Unrelated',
      author: 'Someone',
      coverUrl: null,
      seriesName: null,
      lengthInMinutes: 120,
    },
  ];

  it('does not pick a same-length unrelated title when searching by name', () => {
    const hit = matchAudibleLibraryBook(books, {
      title: 'Sandworm',
      durationSec: 722 * 60,
    });
    assert.equal(hit?.book.asin, 'B07XYZ');
  });

  it('refuses ambiguous duration-only matches (same runtime, different books)', () => {
    const hit = matchAudibleLibraryBook(books, {
      title: '9: The Delegation',
      durationSec: 722 * 60,
    });
    assert.equal(hit, null);
  });

  it('duration-only works when a single library book matches length', () => {
    const hit = matchAudibleLibraryBook(books, {
      title: '9: The Delegation',
      durationSec: 120 * 60,
    });
    assert.equal(hit?.book.asin, 'B00OTHER');
  });

  it('still prefers title when present', () => {
    const hit = matchAudibleLibraryBook(books, {
      title: 'Sandworm',
      artist: 'Andy Greenberg',
    });
    assert.equal(hit?.book.asin, 'B07XYZ');
  });

  it('ignores chapter-like titles as search titles', () => {
    assert.equal(isChapterLikeTitle('9: The Delegation'), true);
  });
});
