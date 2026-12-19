/**
 * Bounded Map with optional TTL. Insertion order is LRU: successful get
 * refreshes order; set evicts expired entries then oldest when over max.
 */
export type TtlLruOptions = {
  maxEntries: number;
  /** When set, expired entries are treated as misses and pruned on set. */
  ttlMs?: number;
};

type Entry<V> = { at: number; value: V };

export class TtlLruCache<V, K extends string | number = string> {
  private readonly map = new Map<K, Entry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number | undefined;

  constructor(opts: TtlLruOptions) {
    this.maxEntries = Math.max(1, opts.maxEntries);
    this.ttlMs = opts.ttlMs;
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  has(key: K): boolean {
    const hit = this.map.get(key);
    if (!hit) return false;
    if (this.isExpired(hit)) {
      this.map.delete(key);
      return false;
    }
    return true;
  }

  /** Return value if present and not expired; refreshes LRU order. */
  get(key: K): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.isExpired(hit)) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { at: Date.now(), value });
    this.evict();
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  private isExpired(hit: Entry<V>): boolean {
    return this.ttlMs != null && Date.now() - hit.at >= this.ttlMs;
  }

  private evict(): void {
    if (this.ttlMs != null) {
      const now = Date.now();
      for (const [k, v] of this.map) {
        if (now - v.at >= this.ttlMs) this.map.delete(k);
      }
    }
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
}
