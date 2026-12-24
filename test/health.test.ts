import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db/pool.js';
import { createServices } from '../src/services.js';
import { app, closeAll, pool, resetDatabase, serviceOptions, services } from './helpers.js';

beforeAll(resetDatabase);
afterAll(closeAll);

describe('GET /health', () => {
  it('is ok when Postgres and Redis answer, without a login', async () => {
    const res = await app.inject('/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', postgres: true, redis: true });
  });

  it('refuses traffic when Postgres is down', async () => {
    const deadPool = createPool('postgres://nobody:nothing@127.0.0.1:1/none');
    const broken = createServices({ ...serviceOptions, pool: deadPool });
    const other = buildApp(broken, { evalHooks: false });
    const res = await other.inject('/health');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable', postgres: false, redis: true });
    await other.close();
    await broken.close();
    await deadPool.end();
  });

  it('keeps taking traffic when only Redis is down', async () => {
    const ping = vi.spyOn(Redis.prototype, 'ping').mockRejectedValue(new Error('down'));
    const res = await app.inject('/health');
    ping.mockRestore();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'degraded', postgres: true, redis: false });
  });

  it('answers in time when Postgres accepts the query but never replies', async () => {
    const query = vi.spyOn(pool, 'query').mockReturnValue(new Promise(() => {}) as never);
    const startedAt = performance.now();
    const health = await services.healthService.check();
    query.mockRestore();
    expect(health.status).toBe('unavailable');
    expect(performance.now() - startedAt).toBeLessThan(4_000);
  });
});
