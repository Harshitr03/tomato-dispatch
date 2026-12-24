import { logger } from '../common/logger.js';
import type { HealthResponse } from '../dtos/health.dto.js';
import type { HealthRepository } from '../repositories/health.repository.js';

// Hosts give up on a health check after about 5 seconds, so answer well before that.
const PING_TIMEOUT_MS = 2_000;

export class HealthService {
  private readonly health: HealthRepository;

  constructor(health: HealthRepository) {
    this.health = health;
  }

  /** Orders can still be placed without Redis, so only Postgres decides whether this server should get traffic. */
  async check(): Promise<HealthResponse> {
    const [postgres, redis] = await Promise.all([
      this.isUp('postgres', this.health.pingPostgres()),
      this.isUp('redis', this.health.pingRedis()),
    ]);
    const status = !postgres ? 'unavailable' : !redis ? 'degraded' : 'ok';
    return { status, postgres, redis };
  }

  private async isUp(dependency: string, ping: Promise<void>): Promise<boolean> {
    const startedAt = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No answer in time')), PING_TIMEOUT_MS);
    });
    try {
      await Promise.race([ping, timeout]);
      return true;
    } catch (error) {
      logger.error('[HealthService][isUp] dependency is down', {
        dependency,
        duration_ms: Math.round(performance.now() - startedAt),
        error,
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
