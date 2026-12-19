import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  __setMyListPathForTests,
  addMyListItem,
  insertMyListItem,
  myListDedupeKey,
  normalizeMyListPriorities,
  promoteMyListItem,
  removeMyListItem,
  reorderMyListItems,
  type MyListItem,
} from './myList.js';

function sampleItem(partial: Partial<MyListItem> & Pick<MyListItem, 'id' | 'title' | 'type'>): MyListItem {
  return {
    year: null,
    overview: '',
    posterUrl: null,
    tmdbId: null,
    tvdbId: null,
    priority: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

describe('myListDedupeKey', () => {
  it('prefers type + tmdbId', () => {
    assert.equal(myListDedupeKey({ type: 'tv', tmdbId: 42, title: 'A' }), 'tv:tmdb:42');
    assert.equal(myListDedupeKey({ type: 'movie', tmdbId: 7 }), 'movie:tmdb:7');
  });

  it('falls back to title + year', () => {
    assert.equal(
      myListDedupeKey({ type: 'tv', title: '  Star Trek  ', year: 1987 }),
      'tv:title:star trek:1987'
    );
  });
});

describe('insertMyListItem', () => {
  it('prepends and renumbers', () => {
    const existing = [
      sampleItem({ id: 'a', title: 'Old', type: 'tv', tmdbId: 1, priority: 1 }),
    ];
    const result = insertMyListItem(existing, {
      type: 'tv',
      title: 'New',
      tmdbId: 2,
    });
    assert.equal(result.duplicate, false);
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].title, 'New');
    assert.equal(result.items[0].priority, 1);
    assert.equal(result.items[1].priority, 2);
  });

  it('dedupes by tmdbId within type', () => {
    const existing = [
      sampleItem({ id: 'a', title: 'Old Title', type: 'tv', tmdbId: 99, priority: 1 }),
    ];
    const result = insertMyListItem(existing, {
      type: 'tv',
      title: 'New Title',
      tmdbId: 99,
    });
    assert.equal(result.duplicate, true);
    assert.equal(result.item.id, 'a');
    assert.equal(result.items.length, 1);
  });

  it('allows same tmdbId across movie vs tv', () => {
    const existing = [
      sampleItem({ id: 'a', title: 'Film', type: 'movie', tmdbId: 5, priority: 1 }),
    ];
    const result = insertMyListItem(existing, {
      type: 'tv',
      title: 'Show',
      tmdbId: 5,
    });
    assert.equal(result.duplicate, false);
    assert.equal(result.items.length, 2);
  });
});

describe('reorderMyListItems', () => {
  it('applies ordered ids and fills remainder', () => {
    const items = [
      sampleItem({ id: 'a', title: 'A', type: 'tv', priority: 1 }),
      sampleItem({ id: 'b', title: 'B', type: 'tv', priority: 2 }),
      sampleItem({ id: 'c', title: 'C', type: 'tv', priority: 3 }),
    ];
    const next = reorderMyListItems(items, ['c', 'a']);
    assert.deepEqual(
      next.map((i) => i.id),
      ['c', 'a', 'b']
    );
    assert.deepEqual(
      next.map((i) => i.priority),
      [1, 2, 3]
    );
  });
});

describe('normalizeMyListPriorities', () => {
  it('sorts by priority then createdAt', () => {
    const items = [
      sampleItem({ id: 'b', title: 'B', type: 'tv', priority: 2, createdAt: '2026-01-02T00:00:00.000Z' }),
      sampleItem({ id: 'a', title: 'A', type: 'tv', priority: 1, createdAt: '2026-01-01T00:00:00.000Z' }),
    ];
    const next = normalizeMyListPriorities(items);
    assert.equal(next[0].id, 'a');
    assert.equal(next[1].id, 'b');
  });
});

describe('promoteMyListItem', () => {
  let tmpDir = '';
  let tmpFile = '';

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-list-'));
    tmpFile = path.join(tmpDir, 'my-list.json');
    __setMyListPathForTests(tmpFile);
  });

  after(() => {
    __setMyListPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates Up Next via injector and removes from My List', () => {
    const { item } = addMyListItem('operator', {
      type: 'tv',
      title: 'Star Trek: TNG',
      tmdbId: 655,
      year: 1987,
    });
    assert.ok(item.id);

    let created: { id: string; title: string } | null = null;
    const result = promoteMyListItem('operator', item.id, (input) => {
      created = { id: 'up-next-1', title: input.title };
      return {
        id: 'up-next-1',
        type: input.type,
        title: input.title,
        year: input.year ?? null,
        overview: input.overview || '',
        posterUrl: input.posterUrl || null,
        tmdbId: input.tmdbId ?? null,
        tvdbId: input.tvdbId ?? null,
        priority: 1,
        watched: false,
        createdAt: new Date().toISOString(),
        completedAt: null,
      };
    });

    assert.ok(result);
    assert.equal(result!.upNext.id, 'up-next-1');
    assert.equal(result!.removedId, item.id);
    assert.equal(created?.title, 'Star Trek: TNG');
    assert.equal(removeMyListItem('operator', item.id), false);
  });

  it('returns null for missing id', () => {
    assert.equal(promoteMyListItem('operator', 'missing', () => {
      throw new Error('should not create');
    }), null);
  });
});
