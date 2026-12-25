import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { RATE_LIMITS, type RateLimits } from '../src/common/rate-limits.js';
import { LocalRateLimitRepository } from '../src/repositories/local-rate-limit.repository.js';
import { RateLimitRepository } from '../src/repositories/rate-limit.repository.js';
import { createServices } from '../src/services.js';
import { RateLimiter } from '../src/services/rate-limiter.js';
import { app, closeAll, createUser, pool, redis, resetDatabase, serviceOptions, signToken } from './helpers.js';

const PLACE = { lat: 12.97, lng: 77.59 };
const cleanups: (() => Promise<unknown>)[] = [];

beforeEach(resetDatabase);
afterAll(async () => {
  for (const cleanup of cleanups) await cleanup();
  await closeAll();
});

const everyLimit = (limit: { burst: number; perMinute: number }) =>
  Object.fromEntries(Object.keys(RATE_LIMITS).map((name) => [name, limit])) as RateLimits;

function startApp({ rateLimits = RATE_LIMITS, trustedProxies }: { rateLimits?: RateLimits; trustedProxies?: string | true } = {}) {
  const services = createServices({ ...serviceOptions, rateLimits });
  const other = buildApp(services, { evalHooks: true, trustedProxies });
  cleanups.push(() => other.close(), () => services.close());
  return other;
}

async function createRider() {
  const id = await createUser('rider');
  return { id, authorization: `Bearer ${await signToken(id, 'rider')}` };
}
const ping = (target: typeof app, rider: { id: string; authorization: string }) =>
  target.inject({
    method: 'POST',
    url: `/api/riders/${rider.id}/location`,
    headers: { authorization: rider.authorization },
    payload: PLACE,
  });
const login = (target: typeof app, remoteAddress: string) =>
  target.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress,
    payload: { email: 'a@example.com', password: 'wrong-password' },
  });
const registerBadly = (target: typeof app, remoteAddress: string, forwardedFor: string) =>
  target.inject({
    method: 'POST',
    url: '/api/auth/register',
    remoteAddress,
    headers: { 'x-forwarded-for': forwardedFor },
    payload: {},
  });
const statuses = (responses: { statusCode: number }[]) => responses.map((r) => r.statusCode);
const count = (responses: { statusCode: number }[], status: number) =>
  statuses(responses).filter((s) => s === status).length;

describe('per-user limits', () => {
  it('answers 429 with a Retry-After once the burst is used up', async () => {
    const slow = startApp({ rateLimits: everyLimit({ burst: 2, perMinute: 6 }) });
    const rider = await createRider();
    expect(statuses([await ping(slow, rider), await ping(slow, rider)])).toEqual([200, 200]);

    const res = await ping(slow, rider);
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe('RATE_LIMITED');
    const wait = Number(res.headers['retry-after']);
    expect(wait).toBeGreaterThanOrEqual(9);
    expect(wait).toBeLessThanOrEqual(10);
  });

  it('counts each user and each action separately', async () => {
    const strict = startApp({ rateLimits: everyLimit({ burst: 1, perMinute: 1 }) });
    const [first, second] = [await createRider(), await createRider()];
    expect(statuses([await ping(strict, first), await ping(strict, first)])).toEqual([200, 429]);
    expect((await ping(strict, second)).statusCode).toBe(200);

    const ask = await strict.inject({
      method: 'POST',
      url: '/api/support/ask',
      headers: { authorization: first.authorization },
      payload: { question: 'Where is it?', order_id: randomUUID() },
    });
    expect(ask.statusCode).toBe(404);
  });

  it('lets exactly the burst through when requests arrive together on two servers', async () => {
    const rateLimits = everyLimit({ burst: 5, perMinute: 1 });
    const servers = [startApp({ rateLimits }), startApp({ rateLimits })];
    const rider = await createRider();
    const responses = await Promise.all(Array.from({ length: 40 }, (_, i) => ping(servers[i % 2]!, rider)));
    expect(count(responses, 200)).toBe(5);
    expect(count(responses, 429)).toBe(35);
  });

  it.each([
    ['Redis', () => new RateLimitRepository(redis)],
    ["the server's memory", () => new LocalRateLimitRepository()],
  ])('lets a caller back in after waiting, without saving up more than the burst, in %s', async (_name, create) => {
    const limits = create();
    const limit = { burst: 2, perMinute: 600 };
    const take = () => limits.take('refill', limit);
    expect([await take(), await take()]).toEqual([0, 0]);
    expect(await take()).toBeGreaterThan(0);
    await sleep(1_000);
    const later = await Promise.all([take(), take(), take(), take()]);
    expect(later.filter((wait) => wait === 0)).toHaveLength(2);
  });

  it('counts pings without asking Redis', async () => {
    const normal = startApp();
    const rider = await createRider();
    const evals = vi.spyOn(Redis.prototype, 'eval');
    const responses = await Promise.all(Array.from({ length: 40 }, () => ping(normal, rider)));
    expect(count(responses, 200)).toBeGreaterThanOrEqual(20);
    expect(count(responses, 429)).toBeGreaterThan(10);
    expect(evals).not.toHaveBeenCalled();
    evals.mockRestore();
  });

  it('forgets a bucket once it would be full again', async () => {
    await new RateLimitRepository(redis).take('short', { burst: 1, perMinute: 60 });
    const [key] = await redis.keys('rate:*');
    const ttl = await redis.pttl(key!);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(2_000);
  });
});

describe('per-address limits', () => {
  const rateLimits = everyLimit({ burst: 1, perMinute: 1 });

  it('slows password guessing from one address only', async () => {
    const strict = startApp({ rateLimits });
    expect(statuses([await login(strict, '10.0.0.1'), await login(strict, '10.0.0.1')])).toEqual([401, 429]);
    expect((await login(strict, '10.0.0.2')).statusCode).toBe(401);
  });

  it('limits browsing by address, with the list and the menus sharing one allowance', async () => {
    const strict = startApp({ rateLimits });
    const browse = async (url: string, remoteAddress: string) => (await strict.inject({ url, remoteAddress })).statusCode;
    expect(await browse('/api/restaurants', '10.0.0.1')).toBe(200);
    expect(await browse(`/api/restaurants/${randomUUID()}`, '10.0.0.1')).toBe(429);
    expect(await browse('/api/restaurants', '10.0.0.2')).toBe(200);
  });

  it('ignores a forwarded address when there is no trusted proxy', async () => {
    const strict = startApp({ rateLimits });
    const responses = [
      await registerBadly(strict, '10.0.0.1', '1.1.1.1'),
      await registerBadly(strict, '10.0.0.1', '2.2.2.2'),
    ];
    expect(statuses(responses)).toEqual([400, 429]);
  });

  it('believes only the address a trusted proxy saw', async () => {
    const proxied = startApp({ rateLimits, trustedProxies: 'uniquelocal' });
    const responses = [
      await registerBadly(proxied, '10.0.0.1', 'fake-1, 7.7.7.7'),
      await registerBadly(proxied, '10.0.0.1', 'fake-2, 7.7.7.7'),
      await registerBadly(proxied, '10.0.0.1', '8.8.8.8'),
      await registerBadly(proxied, '6.6.6.6', '9.9.9.8'),
      await registerBadly(proxied, '6.6.6.6', '9.9.9.9'),
    ];
    expect(statuses(responses)).toEqual([400, 429, 400, 400, 429]);
  });

  it('believes the header from anywhere on a host that always overwrites it', async () => {
    const hosted = startApp({ rateLimits, trustedProxies: true });
    const responses = [
      await registerBadly(hosted, '3.3.3.3', '7.7.7.7'),
      await registerBadly(hosted, '4.4.4.4', '7.7.7.7'),
      await registerBadly(hosted, '3.3.3.3', '8.8.8.8'),
    ];
    expect(statuses(responses)).toEqual([400, 429, 400]);
  });
});

describe('the real limits', () => {
  it('take 300 orders at once from one customer, then refuse more', async () => {
    const customer = await signToken(await createUser('customer'), 'customer');
    const restaurantId = await createUser('restaurant');
    await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Kitchen', 12.97, 77.59)`, [restaurantId]);
    const place = () =>
      app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customer}`, 'idempotency-key': randomUUID() },
        payload: {
          restaurant_id: restaurantId,
          items: [{ name: 'Naan', quantity: 1, price: 40 }],
          dropoff: PLACE,
        },
      });
    const first = await Promise.all(Array.from({ length: 300 }, place));
    expect(count(first, 201)).toBe(300);
    const more = await Promise.all(Array.from({ length: 200 }, place));
    expect(count(more, 429)).toBeGreaterThan(0);
  });

  it('leave room for a rider pinging every second', () => {
    expect(RATE_LIMITS.rider_location.perMinute).toBeGreaterThanOrEqual(60);
  });
});

it('documents 429 on exactly the routes that are limited', async () => {
  const strict = startApp({ rateLimits: everyLimit({ burst: 1, perMinute: 1 }) });
  const { paths } = (await strict.inject('/docs/json')).json();
  const documented: string[] = [];
  const limited: string[] = [];
  for (const [path, methods] of Object.entries<Record<string, any>>(paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      const name = `${method} ${path}`;
      if (operation.responses[429]) documented.push(name);
      const role = operation['x-roles']?.[0];
      const headers = role ? { authorization: `Bearer ${await signToken(await createUser(role), role)}` } : {};
      const url = path.replace(/\{\w+\}/g, randomUUID());
      const call = () => strict.inject({ method: method as 'GET', url, headers });
      await call();
      if ((await call()).statusCode === 429) limited.push(name);
    }
  }
  expect(limited.length).toBe(7);
  expect(documented.sort()).toEqual(limited.sort());
});

it('lets requests through when Redis is unreachable', async () => {
  const offline = new Redis('redis://127.0.0.1:1', { maxRetriesPerRequest: 0, retryStrategy: () => null, lazyConnect: true });
  offline.on('error', () => {});
  cleanups.push(async () => offline.disconnect());
  const limiter = new RateLimiter(new RateLimitRepository(offline), everyLimit({ burst: 1, perMinute: 1 }));
  expect(await limiter.take('login', 'someone')).toBe(0);
  expect(await limiter.take('login', 'someone')).toBe(0);
});
