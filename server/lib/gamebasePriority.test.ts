import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { moveGamebasePriority } from './gamebasePriority.js';
import type { GamebaseItem } from '../routes/gamebase.js';

function stub(partial: Partial<GamebaseItem> & Pick<GamebaseItem, 'id' | 'title' | 'priority'>): GamebaseItem {
  return {
    igdbId: null,
    platforms: [],
    genres: [],
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

describe('moveGamebasePriority', () => {
  it('moves last item to mid slot and shifts the rest +1', () => {
    const items = [
      stub({ id: 'a', title: 'A', priority: 1 }),
      stub({ id: 'b', title: 'B', priority: 2 }),
      stub({ id: 'c', title: 'C', priority: 3 }),
      stub({ id: 'd', title: 'D', priority: 4 }),
      stub({ id: 'e', title: 'E', priority: 5 }),
    ];
    const next = moveGamebasePriority(items, 'e', 2);
    const games = next
      .filter((i) => !i.completed)
      .sort((a, b) => a.priority - b.priority)
      .map((i) => `${i.priority}:${i.id}`);
    assert.deepEqual(games, ['1:a', '2:e', '3:b', '4:c', '5:d']);
  });

  it('moving 10→5 takes slot 5 and shifts former 5…9 down', () => {
    const items = Array.from({ length: 10 }, (_, i) =>
      stub({ id: `g${i + 1}`, title: `G${i + 1}`, priority: i + 1 })
    );
    const next = moveGamebasePriority(items, 'g10', 5);
    const order = next
      .sort((a, b) => a.priority - b.priority)
      .map((i) => i.id);
    assert.deepEqual(order, [
      'g1',
      'g2',
      'g3',
      'g4',
      'g10',
      'g5',
      'g6',
      'g7',
      'g8',
      'g9',
    ]);
    assert.equal(next.find((i) => i.id === 'g10')!.priority, 5);
    assert.equal(next.find((i) => i.id === 'g5')!.priority, 6);
  });

  it('does not mix Coming Soon into Games ranks', () => {
    const items = [
      stub({ id: 'a', title: 'A', priority: 1 }),
      stub({ id: 'b', title: 'B', priority: 2 }),
      stub({
        id: 'soon',
        title: 'Soon',
        priority: 1,
        forceComingSoon: true,
      }),
    ];
    const next = moveGamebasePriority(items, 'b', 1);
    assert.equal(next.find((i) => i.id === 'b')!.priority, 1);
    assert.equal(next.find((i) => i.id === 'a')!.priority, 2);
    assert.equal(next.find((i) => i.id === 'soon')!.priority, 1);
  });
});
