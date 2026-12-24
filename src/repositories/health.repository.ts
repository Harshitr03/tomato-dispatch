import type { Redis } from 'ioredis';
import type { Pool } from 'pg';

export class HealthRepository {
  private readonly pool: Pool;
  private readonly redis: Redis;

  constructor(pool: Pool, redis: Redis) {
    this.pool = pool;
    this.redis = redis;
  }

  async pingPostgres(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async pingRedis(): Promise<void> {
    await this.redis.ping();
  }
}
