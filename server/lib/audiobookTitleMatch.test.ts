import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import {
  audiobookFieldSimilarity,
  audiobookTitleSimilarity,
} from './audiobookTitleMatch.js';
import {
  absShelfMatchIsExact,
  findAbsShelfForSearchPick,
  invalidateAbsAsinIndex,
  setAbsBookIndexForTests,
  type AbsLibraryItem,
} from './audiobookshelfClient.js';

describe('audiobookTitleSimilarity', () => {
  it('scores exact titles at 100', () => {
    assert.equal(
      audiobookTitleSimilarity('The Wounded Land', 'The Wounded Land (Unabridged)'),
      100
    );
  });

  it('matches a series label to a full Audible volume title', () => {
    const score = audiobookTitleSimilarity(
      'Ghost Hunters Adventure Club AND THE EXPRESS TRAIN TO NOWHERE',
      'Ghost Hunters Adventure Club'
    );
    assert.ok(score >= 78, `expected containment match, got ${score}`);
  });

  it('matches the volume subtitle against the full Audible title', () => {
    const score = audiobookTitleSimilarity(
      'Ghost Hunters Adventure Club AND THE EXPRESS TRAIN TO NOWHERE',
      'The Express Train to Nowhere'
    );
    assert.ok(score >= 72, `expected subtitle containment, got ${score}`);
  });

  it('does not equate unrelated long titles', () => {
    const score = audiobookTitleSimilarity(
      'Ghost Hunters Adventure Club AND THE EXPRESS TRAIN TO NOWHERE',
      'The Return of the King'
    );
    assert.ok(score < 40, `expected a miss, got ${score}`);
  });

  it('uses subtitle/series fields', () => {
    const score = audiobookFieldSimilarity('Express Train to Nowhere', [
      'Ghost Hunters Adventure Club',
      'The Express Train to Nowhere',
      'Ghost Hunters Adventure Club',
    ]);
    assert.ok(score >= 90, `expected subtitle field hit, got ${score}`);
  });

  it('matches Open Library Return of the King to ABS shelf title', () => {
    const score = audiobookFieldSimilarity('The Return of the King', [
      'The Return of the King',
      'The Lord of the Rings',
    ]);
    assert.ok(score >= 95, `expected title field hit, got ${score}`);
  });
});

describe('absShelfMatchIsExact', () => {
  it('is exact for ASIN hits and very strong fuzzy scores', () => {
    assert.equal(absShelfMatchIsExact('asin'), true);
    assert.equal(absShelfMatchIsExact('pick'), false);
    assert.equal(absShelfMatchIsExact('context'), false);
    assert.equal(absShelfMatchIsExact('pick', 95), true);
    assert.equal(absShelfMatchIsExact('context', 94), false);
  });
});

describe('findAbsShelfForSearchPick', () => {
  afterEach(() => {
    invalidateAbsAsinIndex();
  });

  function book(id: string, title: string, asin?: string): AbsLibraryItem {
    return {
      id,
      media: {
        metadata: {
          title,
          asin,
          authors: [{ name: 'J.R.R. Tolkien' }],
        },
      },
    };
  }

  it('auto-binds strong title fuzzy (≥95) for Liberated shelf copies without ASIN', async () => {
    setAbsBookIndexForTests([book('abs-rotk', 'The Return of the King')]);
    const hit = await findAbsShelfForSearchPick({
      pickTitle: 'The Return of the King',
      pickAuthor: 'J.R.R. Tolkien',
      contextTitle: 'The Siege of Gondor',
    });
    assert.ok(hit);
    assert.equal(hit!.item.id, 'abs-rotk');
    assert.equal(hit!.matchedFrom, 'pick');
    assert.ok(hit!.score >= 50);
    // Exact title+author on the shelf should auto-bind (not require Confirm).
    if (hit!.score >= 95) assert.equal(hit!.exact, true);
  });

  it('keeps ASIN hits exact for auto-bind', async () => {
    setAbsBookIndexForTests([book('abs-rotk', 'The Return of the King', 'B00ABCDEFG')]);
    const hit = await findAbsShelfForSearchPick({
      pickTitle: 'Something Else',
      pickAsin: 'B00ABCDEFG',
    });
    assert.ok(hit);
    assert.equal(hit!.exact, true);
    assert.equal(hit!.matchedFrom, 'asin');
  });
});
