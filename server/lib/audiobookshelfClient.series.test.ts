import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  inferSeriesFromTitle,
  normalizeSeriesLabel,
  parseAbsSeriesName,
  parseSeriesOrder,
  itemSeriesName,
  itemSeriesSequence,
  type AbsLibraryItem,
} from './audiobookshelfClient.js';

describe('normalizeSeriesLabel', () => {
  it('strips trailing Series', () => {
    assert.equal(
      normalizeSeriesLabel('Fred, the Vampire Accountant Series'),
      'Fred, the Vampire Accountant'
    );
  });
});

describe('parseAbsSeriesName', () => {
  it('parses hash sequence', () => {
    assert.deepEqual(parseAbsSeriesName('The Rampart Trilogy #1'), {
      seriesName: 'The Rampart Trilogy',
      sequence: 1,
    });
  });
});

describe('inferSeriesFromTitle', () => {
  it('parses Fred-style subtitle Series, Book N', () => {
    assert.deepEqual(
      inferSeriesFromTitle(
        'Out of House and Home: Fred, the Vampire Accountant Series, Book 7 (Unabridged)'
      ),
      { seriesName: 'Fred, the Vampire Accountant', sequence: 7 }
    );
  });

  it('returns null when no series marker', () => {
    assert.deepEqual(inferSeriesFromTitle('Deadly Assessments (Unabridged)'), {
      seriesName: null,
      sequence: null,
    });
  });
});

describe('parseSeriesOrder', () => {
  it('parses Libation order strings', () => {
    assert.equal(parseSeriesOrder('5 : Fred, the Vampire Accountant'), 5);
  });
});

describe('itemSeriesName / sequence', () => {
  it('falls back to title inference when ABS seriesName empty', () => {
    const item: AbsLibraryItem = {
      id: '1',
      media: {
        metadata: {
          title:
            'Out of House and Home: Fred, the Vampire Accountant Series, Book 7 (Unabridged)',
          seriesName: '',
          asin: 'B09D1HQBVY',
        },
      },
    };
    assert.equal(itemSeriesName(item), 'Fred, the Vampire Accountant');
    assert.equal(itemSeriesSequence(item), 7);
  });

  it('prefers ABS seriesName when present', () => {
    const item: AbsLibraryItem = {
      id: '2',
      media: {
        metadata: {
          title: 'The Book of Koli',
          seriesName: 'The Rampart Trilogy #1',
        },
      },
    };
    assert.equal(itemSeriesName(item), 'The Rampart Trilogy');
    assert.equal(itemSeriesSequence(item), 1);
  });
});
