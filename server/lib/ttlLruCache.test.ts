import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TtlLruCache } from './ttlLruCache.js';

describe('TtlLruCache', () => {
  it('evicts oldest when over maxEntries', () => {
    const cache = new TtlLruCache<string>({ maxEntries: 2 });
    cache.set('a', '1');
    cache.set('b', '2');
    cache.set('c', '3');
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('b'), '2');
    assert.equal(cache.get('c'), '3');
  });

  it('get refreshes LRU order', () => {
    const cache = new TtlLruCache<string>({ maxEntries: 2 });
    cache.set('a', '1');
    cache.set('b', '2');
    assert.equal(cache.get('a'), '1');
    cache.set('c', '3');
    assert.equal(cache.get('a'), '1');
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('c'), '3');
  });

  it('expires entries on get when ttlMs elapsed', async () => {
    const cache = new TtlLruCache<string>({ maxEntries: 10, ttlMs: 40 });
    cache.set('x', 'ok');
    assert.equal(cache.get('x'), 'ok');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(cache.get('x'), undefined);
  });

  it('clear empties the cache', () => {
    const cache = new TtlLruCache<number>({ maxEntries: 5 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.clear();
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('b'), undefined);
  });

  it('stores null as a valid value', () => {
    const cache = new TtlLruCache<string | null>({ maxEntries: 4 });
    cache.set('n', null);
    assert.equal(cache.get('n'), null);
    assert.equal(cache.has('n'), true);
  });
});
