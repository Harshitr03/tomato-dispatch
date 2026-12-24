import { logger } from '../common/logger.js';
import type { RateLimitName, RateLimits } from '../common/rate-limits.js';
import { LocalRateLimitRepository } from '../repositories/local-rate-limit.repository.js';
import type { RateLimitRepository } from '../repositories/rate-limit.repository.js';

export class RateLimiter {
  private readonly buckets: RateLimitRepository;
  private readonly localBuckets = new LocalRateLimitRepository();
  private readonly limits: RateLimits;

  constructor(buckets: RateLimitRepository, limits: RateLimits) {
    this.buckets = buckets;
    this.limits = limits;
  }

  /** Returns 0 if the caller may go ahead, or how many milliseconds to wait. */
  async take(name: RateLimitName, caller: string): Promise<number> {
    const startedAt = performance.now();
    try {
      const limit = this.limits[name];
      const buckets = limit.perServer ? this.localBuckets : this.buckets;
      return await buckets.take(`${name}:${caller}`, limit);
    } catch (error) {
      // A Redis outage should not also stop people from ordering or logging in.
      logger.error('[RateLimiter][take] limit not checked, letting the request through', {
        limit: name,
        duration_ms: Math.round(performance.now() - startedAt),
        error,
      });
      return 0;
    }
  }
}
