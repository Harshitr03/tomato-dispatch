import type { Redis } from 'ioredis';
import { WorkersAiClient } from './ai/workers-ai.client.js';
import { loadConfig } from './common/config.js';
import { RATE_LIMITS } from './common/rate-limits.js';
import { createPool } from './db/pool.js';
import { createRedis } from './db/redis.js';
import type { DispatchQueue } from './queues/dispatch.queue.js';
import { createServices } from './services.js';

const OFFER_TTL_MS = 30_000;
const TRACKING_REFRESH_MS = 15_000;
const SUPPORT_AI_TIMEOUT_MS = 12_000;

export interface RuntimeOptions {
  createDispatchQueue: (redis: Redis) => DispatchQueue;
  hasSweeper: boolean;
  maxStreamMs?: number;
  poolSize?: number;
}

/** What every way of hosting the app shares: settings, connections and services. */
export function createRuntime({ createDispatchQueue, hasSweeper, maxStreamMs, poolSize }: RuntimeOptions) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, poolSize);
  const redis = createRedis(config.redisUrl);
  const services = createServices({
    pool,
    redis,
    jwtSecret: config.jwtSecret,
    webhookSecret: config.webhookSecret,
    createDispatchQueue,
    dispatch: { offerTtlMs: OFFER_TTL_MS, radiusMetres: config.dispatchRadiusMetres, hasSweeper },
    tracking: { refreshEveryMs: TRACKING_REFRESH_MS, maxStreamMs },
    support: { aiTimeoutMs: SUPPORT_AI_TIMEOUT_MS },
    rateLimits: RATE_LIMITS,
    chatModel: config.workersAi && new WorkersAiClient(config.workersAi),
  });
  return { config, pool, redis, services };
}
