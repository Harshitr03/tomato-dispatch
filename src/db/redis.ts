import { Redis } from 'ioredis';
import { logger } from '../common/logger.js';

export function createRedis(url: string): Redis {
  // Fail a request quickly when Redis is down instead of queueing it behind reconnects.
  const redis = new Redis(url, { maxRetriesPerRequest: 1, commandTimeout: 2_000 });
  redis.on('error', (error) => {
    logger.error('[Redis][onError] connection failed', { error });
  });
  return redis;
}
