import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeAll, createUser, redis, resetDatabase, signToken } from './helpers.js';

const CENTRE = { lat: 12.9716, lng: 77.5946 };
const METRES_PER_DEGREE_LAT = 111_195;
const north = (metres: number) => ({ lat: CENTRE.lat + metres / METRES_PER_DEGREE_LAT, lng: CENTRE.lng });

let adminToken: string;

beforeEach(async () => {
  await resetDatabase();
  adminToken = await signToken(await createUser('admin'), 'admin');
});

afterAll(closeAll);

const ping = async (riderId: string, payload: object, token?: string) =>
  app.inject({
    method: 'POST',
    url: `/api/riders/${riderId}/location`,
    headers: { authorization: `Bearer ${token ?? (await signToken(riderId, 'rider'))}` },
    payload,
  });
const nearby = (query: Record<string, string | number> = {}, token = adminToken) =>
  app.inject({
    url: '/api/riders/nearby',
    query: Object.fromEntries(Object.entries({ ...CENTRE, ...query }).map(([k, v]) => [k, String(v)])),
    headers: { authorization: `Bearer ${token}` },
  });
const nearbyIds = async (query = {}) =>
  (await nearby(query)).json().riders.map((r: { rider_id: string }) => r.rider_id);
const silentFor = (riderId: string, seconds: number) =>
  redis.zadd('riders:last_seen', Date.now() - seconds * 1000, riderId);

describe('POST /api/riders/:id/location', () => {
  it('puts the rider online at that position', async () => {
    const rider = randomUUID();
    const res = await ping(rider, north(500));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ rider_id: rider, online: true });

    const { riders } = (await nearby()).json();
    expect(riders).toHaveLength(1);
    expect(riders[0].rider_id).toBe(rider);
    expect(riders[0].distance_m).toBeGreaterThan(495);
    expect(riders[0].distance_m).toBeLessThan(505);
    expect(riders[0].lat).toBeCloseTo(north(500).lat, 4);
    expect(riders[0].lng).toBeCloseTo(CENTRE.lng, 4);
  });

  it('keeps only the latest position', async () => {
    const rider = randomUUID();
    for (const metres of [100, 2000, 900]) await ping(rider, north(metres));

    const { riders } = (await nearby()).json();
    expect(riders).toHaveLength(1);
    expect(Math.round(riders[0].distance_m / 10)).toBe(90);
    expect(await redis.zcard('riders:geo')).toBe(1);
  });

  it("rejects another rider's id, other roles and missing tokens", async () => {
    const rider = randomUUID();
    expect((await ping(rider, CENTRE, await signToken(randomUUID(), 'rider'))).statusCode).toBe(403);
    expect((await ping(rider, CENTRE, await signToken(rider, 'customer'))).statusCode).toBe(403);
    expect((await ping(rider, CENTRE, 'garbage')).statusCode).toBe(401);
    expect(await nearbyIds()).toEqual([]);
  });

  it.each([
    [{ lat: 86, lng: 0 }, 'lat'],
    [{ lat: 1, lng: 181 }, 'lng'],
    [{ lat: '1', lng: 1 }, 'lat'],
    [{ lng: 1 }, 'lat'],
  ])('rejects %j', async (body, field) => {
    const res = await ping(randomUUID(), body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].field).toBe(field);
  });

  it('accepts the most extreme position it claims to support', async () => {
    expect((await ping(randomUUID(), { lat: 85.05112878, lng: 180 })).statusCode).toBe(200);
    expect((await ping(randomUUID(), { lat: -85.05112878, lng: -180 })).statusCode).toBe(200);
  });
});

describe('GET /api/riders/nearby', () => {
  it('lists riders nearest first, within the radius and limit', async () => {
    const [far, near, middle, outside] = Array.from({ length: 4 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
    ];
    await ping(far, north(3000));
    await ping(near, north(200));
    await ping(middle, north(1500));
    await ping(outside, north(5200));

    expect(await nearbyIds()).toEqual([near, middle, far]);
    expect(await nearbyIds({ limit: 2 })).toEqual([near, middle]);
    expect(await nearbyIds({ radius_m: 1000 })).toEqual([near]);
  });

  it('drops riders after 60 silent seconds and restores them on the next ping', async () => {
    const [active, quiet, gone] = [randomUUID(), randomUUID(), randomUUID()];
    await ping(active, north(300));
    await ping(quiet, north(200));
    await ping(gone, north(100));
    await silentFor(quiet, 55);
    await silentFor(gone, 61);

    expect(await nearbyIds()).toEqual([quiet, active]);
    expect(await redis.zcard('riders:geo')).toBe(2);

    await ping(gone, north(100));
    expect(await nearbyIds()).toEqual([gone, quiet, active]);
  });

  it('is not crowded out by thousands of offline riders standing closer', async () => {
    const pipeline = redis.pipeline();
    for (let i = 0; i < 2500; i++) {
      pipeline.geoadd('riders:geo', CENTRE.lng, CENTRE.lat, `ghost-${i}`);
      pipeline.zadd('riders:last_seen', Date.now() - 120_000, `ghost-${i}`);
    }
    await pipeline.exec();
    const rider = randomUUID();
    await ping(rider, north(4000));

    expect(await nearbyIds({ limit: 1 })).toEqual([rider]);
    expect(await redis.zcard('riders:geo')).toBe(1);
  });

  it('is only for admins', async () => {
    for (const role of ['customer', 'restaurant', 'rider']) {
      expect((await nearby({}, await signToken(randomUUID(), role))).statusCode).toBe(403);
    }
  });

  it('validates the query', async () => {
    const invalid: Record<string, string | number>[] = [{ lat: 'x' }, { lat: '' }, { radius_m: 0 }, { limit: 1000 }];
    for (const query of invalid) {
      expect((await nearby(query)).statusCode, JSON.stringify(query)).toBe(400);
    }
  });
});
