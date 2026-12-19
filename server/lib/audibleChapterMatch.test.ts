import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chapterSearchNeedle,
  matchLibraryBooksByChapter,
  pickUniqueChapterHit,
} from './audibleChapterMatch.js';
import { audiobookChapterLabel, parseAudiobookChapter } from './audiobookChapter.js';
import { matchAudibleLibraryBook, type AudibleLibraryBook } from './audibleLibraryMatch.js';

describe('chapter search needle', () => {
  it('strips Chapter N: so Identify can search the chapter name', () => {
    assert.equal(parseAudiobookChapter('Chapter 4: The Siege of Gondor'), 4);
    assert.equal(audiobookChapterLabel('Chapter 4: The Siege of Gondor'), 'The Siege of Gondor');
    assert.equal(chapterSearchNeedle('Chapter 4: The Siege of Gondor'), 'The Siege of Gondor');
    assert.equal(chapterSearchNeedle('The Return of the King'), 'The Return of the King');
  });
});

describe('matchAudibleLibraryBook duration', () => {
  const books: AudibleLibraryBook[] = [
    {
      asin: 'B07XYZ0001',
      title: 'Sandworm',
      author: 'Andy Greenberg',
      coverUrl: null,
      seriesName: null,
      lengthInMinutes: 722,
    },
    {
      asin: 'B00HP00001',
      title: 'Harry Potter and the Prisoner of Azkaban',
      author: 'J.K. Rowling',
      coverUrl: null,
      seriesName: 'Harry Potter',
      lengthInMinutes: 722,
    },
    {
      asin: 'B00OTHER01',
      title: 'Unrelated',
      author: 'Someone',
      coverUrl: null,
      seriesName: null,
      lengthInMinutes: 120,
    },
    {
      asin: 'B0ROTK0001',
      title: 'The Return of the King',
      author: 'J.R.R. Tolkien',
      coverUrl: null,
      seriesName: 'The Lord of the Rings',
      lengthInMinutes: 1310,
    },
    {
      asin: 'B0FOTR0001',
      title: 'The Fellowship of the Ring',
      author: 'J.R.R. Tolkien',
      coverUrl: null,
      seriesName: 'The Lord of the Rings',
      lengthInMinutes: 1160,
    },
  ];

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
    assert.equal(hit?.book.asin, 'B00OTHER01');
  });

  it('matches a 21h chapter-only cast when runtime is unique among long books', () => {
    const hit = matchAudibleLibraryBook(books, {
      title: 'Chapter 4: The Siege of Gondor',
      durationSec: 21 * 3600 + 52 * 60 + 22,
    });
    assert.equal(hit?.book.asin, 'B0ROTK0001');
  });
});

describe('matchLibraryBooksByChapter', () => {
  it('binds a chapter name to the book that owns it', async () => {
    const hits = await matchLibraryBooksByChapter(
      {
        books: [
          {
            asin: 'B0ROTK0001',
            title: 'The Return of the King',
            author: 'J.R.R. Tolkien',
            lengthSec: 1310 * 60,
          },
          {
            asin: 'B0FOTR0001',
            title: 'The Fellowship of the Ring',
            author: 'J.R.R. Tolkien',
            lengthSec: 1160 * 60,
          },
        ],
        query: 'Chapter 4: The Siege of Gondor',
        durationSec: 21 * 3600 + 52 * 60 + 22,
      },
      async (asin) => {
        if (asin === 'B0ROTK0001') {
          return [
            { index: 1, title: 'Minas Tirith' },
            { index: 4, title: 'The Siege of Gondor' },
          ];
        }
        return [
          { index: 1, title: 'A Long-expected Party' },
          { index: 2, title: 'The Shadow of the Past' },
        ];
      }
    );
    const unique = pickUniqueChapterHit(hits);
    assert.equal(unique?.asin, 'B0ROTK0001');
    assert.equal(unique?.chapterTitle, 'The Siege of Gondor');
  });
});
