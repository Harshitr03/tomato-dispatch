import type { RateLimit } from '../common/rate-limits.js';

const PRUNE_ABOVE = 10_000;

interface Bucket {
  tokens: number;
  at: number;
  fullAt: number;
}

/** Token buckets in this server's memory. Free to check, but each server counts on its own. */
export class LocalRateLimitRepository {
  private readonly buckets = new Map<string, Bucket>();

  /** Returns 0 if a token was taken, or how many milliseconds until there is one. */
  async take(name: string, { burst, perMinute }: RateLimit): Promise<number> {
    const now = performance.now();
    const perMs = perMinute / 60_000;
    const saved = this.buckets.get(name);
    const tokens = saved ? Math.min(burst, saved.tokens + (now - saved.at) * perMs) : burst;
    if (tokens < 1) return Math.ceil((1 - tokens) / perMs);

    if (!saved && this.buckets.size >= PRUNE_ABOVE) this.prune(now);
    const left = tokens - 1;
    this.buckets.set(name, { tokens: left, at: now, fullAt: now + (burst - left) / perMs });
    return 0;
  }

  private prune(now: number): void {
    for (const [name, bucket] of this.buckets) if (bucket.fullAt <= now) this.buckets.delete(name);
  }
}
