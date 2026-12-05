/**
 * Bounded in-memory TTL cache with in-flight request deduplication.
 * Protects CoinGecko 500 RPM / 500,000 monthly credit limits across live demos.
 */
export class TtlCache {
  constructor({ maxEntries = 1000 } = {}) {
    this.maxEntries = maxEntries;
    this.store = new Map();
    this.inFlight = new Map();
    this.stats = { hits: 0, misses: 0, coalesced: 0 };
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    this.stats.hits += 1;
    return entry.value;
  }

  set(key, value, ttlMs) {
    if (ttlMs <= 0) return value;
    if (this.store.size >= this.maxEntries) {
      // Evict oldest key (insertion order)
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
      storedAt: Date.now(),
    });
    return value;
  }

  async getOrFetch(key, ttlMs, fetcher) {
    const cached = this.get(key);
    if (cached !== undefined) {
      return { data: cached, cacheHit: true };
    }

    if (this.inFlight.has(key)) {
      this.stats.coalesced += 1;
      const data = await this.inFlight.get(key);
      return { data, cacheHit: true };
    }

    this.stats.misses += 1;
    const promise = (async () => {
      try {
        const data = await fetcher();
        this.set(key, data, ttlMs);
        return data;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    const data = await promise;
    return { data, cacheHit: false };
  }

  clear() {
    this.store.clear();
    this.inFlight.clear();
  }

  getStats() {
    return { ...this.stats, size: this.store.size };
  }
}
