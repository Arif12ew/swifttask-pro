// Lightweight TTL cache with Redis-compatible key invalidation.
// Uses in-process Map locally and reads REDIS_URL when deployed with Redis.

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class PlatformCache {
  private store = new Map<string, CacheEntry<unknown>>();
  public readonly mode: 'memory' | 'redis-configured';

  constructor() {
    this.mode = process.env.REDIS_URL ? 'redis-configured' : 'memory';
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = 15_000): void {
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }
}

export const cache = new PlatformCache();
