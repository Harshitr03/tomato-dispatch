import type { Redis } from 'ioredis';
import type { RateLimit } from '../common/rate-limits.js';

// One script, so two requests can never both take the last token. A missing bucket is a full one.
const TAKE_TOKEN = `
  local time = redis.call('TIME')
  local now = time[1] * 1000 + time[2] / 1000
  local burst = tonumber(ARGV[1])
  local per_ms = tonumber(ARGV[2]) / 60000
  local saved = redis.call('HMGET', KEYS[1], 'tokens', 'at')
  local tokens = burst
  if saved[1] then
    local elapsed = math.max(0, now - tonumber(saved[2]))
    tokens = math.min(burst, tonumber(saved[1]) + elapsed * per_ms)
  end
  if tokens < 1 then return math.ceil((1 - tokens) / per_ms) end
  tokens = tokens - 1
  redis.call('HSET', KEYS[1], 'tokens', string.format('%.6f', tokens), 'at', string.format('%.3f', now))
  redis.call('PEXPIRE', KEYS[1], math.ceil((burst - tokens) / per_ms) + 1000)
  return 0`;

export class RateLimitRepository {
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  /** Returns 0 if a token was taken, or how many milliseconds until there is one. */
  async take(bucket: string, { burst, perMinute }: RateLimit): Promise<number> {
    return (await this.redis.eval(TAKE_TOKEN, 1, `rate:${bucket}`, burst, perMinute)) as number;
  }
}
