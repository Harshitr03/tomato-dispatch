import { SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { RATE_LIMITS } from '../src/common/rate-limits.js';
import { createPool } from '../src/db/pool.js';
import { createRedis } from '../src/db/redis.js';
import { BullDispatchQueue } from '../src/queues/bull-dispatch.queue.js';
import { createServices } from '../src/services.js';
import type { TrackingOptions } from '../src/services/tracking.service.js';

export const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-characters';
export const TEST_WEBHOOK_SECRET = 'whsec_test';

export const pool = createPool(process.env.TEST_DATABASE_URL!);
export const redis = createRedis(process.env.TEST_REDIS_URL!);
export const dispatchOptions = { offerTtlMs: 30_000, radiusMetres: 5_000, hasSweeper: true };
export const trackingOptions: TrackingOptions = { refreshEveryMs: 60_000 };
export const supportOptions = { aiTimeoutMs: 5_000 };
export const serviceOptions = {
  pool,
  redis,
  jwtSecret: TEST_JWT_SECRET,
  webhookSecret: TEST_WEBHOOK_SECRET,
  createDispatchQueue: (connection: typeof redis) => new BullDispatchQueue(connection),
  dispatch: dispatchOptions,
  tracking: trackingOptions,
  support: supportOptions,
  rateLimits: RATE_LIMITS,
  chatModel: null,
};
export const services = createServices(serviceOptions);
export const app = buildApp(services, { evalHooks: true });

export async function resetDatabase() {
  await runMigrations(pool);
  await pool.query('TRUNCATE users CASCADE');
  await redis.flushdb();
}

export async function closeAll() {
  await app.close();
  await services.close();
  await pool.end();
  await redis.quit();
}

export async function createUser(role: string): Promise<string> {
  const { rows } = await pool.query('INSERT INTO users (role) VALUES ($1) RETURNING id', [role]);
  if (role === 'rider') await pool.query('INSERT INTO riders (id) VALUES ($1)', [rows[0].id]);
  return rows[0].id;
}

export function signToken(
  id: string,
  role: string,
  { secret = TEST_JWT_SECRET, expiresAt = '1h' as string | number } = {},
): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(id)
    .setExpirationTime(expiresAt)
    .sign(new TextEncoder().encode(secret));
}
