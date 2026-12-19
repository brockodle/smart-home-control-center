import { TtlLruCache, type TtlLruOptions } from './ttlLruCache';

/**
 * TTL LRU + single-flight inflight map. Concurrent callers for the same key
 * share one promise; result is cached on success.
 */
export class DetailCache<V, K extends string | number = string> {
  private readonly cache: TtlLruCache<V, K>;
  private readonly inflight = new Map<K, Promise<V>>();

  constructor(opts: TtlLruOptions) {
    this.cache = new TtlLruCache<V, K>(opts);
  }

  get(key: K): V | undefined {
    return this.cache.get(key);
  }

  set(key: K, value: V): void {
    this.cache.set(key, value);
  }

  clear(): void {
    this.cache.clear();
    this.inflight.clear();
  }

  async getOrFetch(key: K, fetch: () => Promise<V>): Promise<V> {
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const work = (async () => {
      const value = await fetch();
      this.cache.set(key, value);
      return value;
    })();

    this.inflight.set(key, work);
    try {
      return await work;
    } finally {
      this.inflight.delete(key);
    }
  }
}
