import type { GamebaseItem } from '../routes/gamebase.js';

/** Coming Soon: forced, or future release date (unless forceQueue). */
export function isGamebaseComingSoon(item: GamebaseItem): boolean {
  if (item.forceQueue) return false;
  if (item.forceComingSoon) return true;
  if (!item.releaseDate) return false;
  const t = Date.parse(item.releaseDate);
  if (!Number.isFinite(t)) return false;
  return t > Date.now();
}

/**
 * Move `id` to 1-based `targetPriority` within its queue (Games or Coming Soon).
 * The item takes that slot; former occupants at target…end shift +1.
 */
export function moveGamebasePriority(
  items: GamebaseItem[],
  id: string,
  targetPriority: number
): GamebaseItem[] {
  const item = items.find((i) => i.id === id);
  if (!item || item.completed) return items;
  const n = Math.floor(Number(targetPriority));
  if (!Number.isFinite(n) || n < 1) return items;

  const inComing = isGamebaseComingSoon(item);
  const others = items
    .filter((i) => i.id !== id && !i.completed && isGamebaseComingSoon(i) === inComing)
    .sort((a, b) => a.priority - b.priority);
  const clamped = Math.min(Math.max(1, n), others.length + 1);
  const ordered = [...others];
  ordered.splice(clamped - 1, 0, item);
  const byNew = new Map(ordered.map((it, i) => [it.id, { ...it, priority: i + 1 }]));
  return items.map((i) => byNew.get(i.id) || i);
}
