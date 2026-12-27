import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { VercelDispatchQueue } from '../src/queues/vercel-dispatch.queue.js';
import { DispatchService, recheckDelay } from '../src/services/dispatch.service.js';
import { OfferRepository } from '../src/repositories/offer.repository.js';
import { OrderRepository } from '../src/repositories/order.repository.js';
import { type DispatchWorker, startDispatchWorker } from '../src/workers/dispatch.worker.js';
import {
  app,
  closeAll,
  createUser,
  dispatchOptions,
  pool,
  redis,
  resetDatabase,
  services,
  signToken,
} from './helpers.js';

const KITCHEN = { lat: 12.9716, lng: 77.5946 };
const north = (metres: number) => ({ lat: KITCHEN.lat + metres / 111_195, lng: KITCHEN.lng });

let customerId: string;
let restaurantId: string;
let worker: DispatchWorker | undefined;

beforeEach(async () => {
  await resetDatabase();
  dispatchOptions.offerTtlMs = 30_000;
  customerId = await createUser('customer');
  restaurantId = await createUser('restaurant');
  await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Kitchen', $2, $3)`, [
    restaurantId,
    KITCHEN.lat,
    KITCHEN.lng,
  ]);
});

afterEach(async () => {
  await worker?.close();
  worker = undefined;
  vi.restoreAllMocks();
});

afterAll(closeAll);

const startWorker = async () => {
  worker = await startDispatchWorker({
    service: services.dispatchService,
    redisUrl: process.env.TEST_REDIS_URL!,
    sweepEveryMs: 200,
    rescheduleEveryMs: 300,
  });
};
const createOrder = async (status = 'READY', dropoff = { lat: 12.98, lng: 77.6 }): Promise<string> => {
  const { rows } = await pool.query(
    `INSERT INTO orders (customer_id, restaurant_id, status, total_paise, dropoff_lat, dropoff_lng,
                         idempotency_key, request_hash, paid_at)
     VALUES ($1, $2, $3, 8000, $4, $5, gen_random_uuid(), '', now()) RETURNING id`,
    [customerId, restaurantId, status, dropoff.lat, dropoff.lng],
  );
  await pool.query(
    `INSERT INTO order_items (order_id, line_no, name, quantity, price_paise) VALUES ($1, 1, 'Naan', 2, 4000)`,
    [rows[0].id],
  );
  return rows[0].id;
};
const riderAt = async (metres: number, capacity = 2): Promise<string> => {
  const id = await createUser('rider');
  await pool.query('UPDATE riders SET capacity = $2 WHERE id = $1', [id, capacity]);
  await services.riderLocations.save(id, north(metres));
  return id;
};
const call = async (id: string, role: string, method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${await signToken(id, role)}` } });
const offersOf = async (rider: string): Promise<{ offer_id: string; order_id: string }[]> =>
  (await call(rider, 'rider', 'GET', `/api/riders/${rider}/offers`)).json().offers;
const accept = (rider: string, offerId: string) =>
  call(rider, 'rider', 'POST', `/api/riders/${rider}/offers/${offerId}/accept`);
const move = (id: string, role: string, order: string, status: string) =>
  call(id, role, 'POST', `/api/orders/${order}/status`, { status });
const waitForOffer = async (rider: string, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [offer] = await offersOf(rider);
    if (offer) return offer;
    await sleep(25);
  }
  throw new Error('No offer arrived');
};
const count = async (sql: string, params: unknown[] = []) =>
  Number((await pool.query(`SELECT count(*) FROM ${sql}`, params)).rows[0].count);

describe('dispatch through the queue', () => {
  it('offers a READY order to the nearest rider, who can deliver it', async () => {
    const [near, far] = [await riderAt(300), await riderAt(900)];
    const order = await createOrder('ACCEPTED');

    expect((await move(restaurantId, 'restaurant', order, 'READY')).statusCode).toBe(200);
    expect(await offersOf(near)).toEqual([]);

    await startWorker();
    const offer = await waitForOffer(near);
    expect(offer).toEqual({ offer_id: expect.any(String), order_id: order });
    expect(await offersOf(far)).toEqual([]);

    const accepted = await accept(near, offer.offer_id);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ id: order, status: 'READY', rider_id: near });
    expect(await offersOf(near)).toEqual([]);

    expect((await move(near, 'rider', order, 'PICKED_UP')).statusCode).toBe(200);
    expect((await move(near, 'rider', order, 'DELIVERED')).statusCode).toBe(200);
  });

  it('moves to the next rider when an offer times out, and refuses the late accept', async () => {
    dispatchOptions.offerTtlMs = 400;
    const [near, far] = [await riderAt(300), await riderAt(900)];
    const order = await createOrder('ACCEPTED');
    await startWorker();
    await move(restaurantId, 'restaurant', order, 'READY');

    const first = await waitForOffer(near);
    const second = await waitForOffer(far);
    expect(second.order_id).toBe(order);
    expect(await offersOf(near)).toEqual([]);

    const late = await accept(near, first.offer_id);
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe('OFFER_EXPIRED');
  });

  it('offers again to the only rider after they miss it', async () => {
    dispatchOptions.offerTtlMs = 300;
    const rider = await riderAt(300);
    await createOrder();
    await startWorker();

    const first = await waitForOffer(rider);
    await sleep(320);
    expect((await waitForOffer(rider)).offer_id).not.toBe(first.offer_id);
  });

  it('recovers a READY order whose job was lost', async () => {
    const rider = await riderAt(300);
    const order = await createOrder();
    await startWorker();
    expect((await waitForOffer(rider)).order_id).toBe(order);
  });

  it('waits for a rider to come into range', async () => {
    const rider = await riderAt(6000);
    await createOrder();
    await startWorker();
    await sleep(500);
    expect(await offersOf(rider)).toEqual([]);

    await services.riderLocations.save(rider, north(1000));
    await waitForOffer(rider);
  });

  it('still marks the order READY when the queue is down', async () => {
    vi.spyOn(services.dispatchQueue, 'enqueue').mockRejectedValue(new Error('redis is down'));
    const order = await createOrder('ACCEPTED');
    expect((await move(restaurantId, 'restaurant', order, 'READY')).statusCode).toBe(200);
  });
});

describe('dispatch rules', () => {
  const dispatch = (order: string) => services.dispatchService.dispatchOrder(order);

  it('skips riders who are offline or full', async () => {
    const [offline, full, free] = [await riderAt(100), await riderAt(200, 1), await riderAt(300)];
    await redis.zadd('riders:last_seen', Date.now() - 61_000, offline);
    await pool.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [await createOrder(), full]);

    await dispatch(await createOrder());
    expect(await offersOf(offline)).toEqual([]);
    expect(await offersOf(full)).toEqual([]);
    expect(await offersOf(free)).toHaveLength(1);
  });

  it('frees the slot once an order is delivered', async () => {
    const rider = await riderAt(100, 1);
    const [first, second] = [await createOrder(), await createOrder()];
    await dispatch(first);
    await accept(rider, (await offersOf(rider))[0]!.offer_id);
    await dispatch(second);
    expect(await offersOf(rider)).toEqual([]);

    await move(rider, 'rider', first, 'PICKED_UP');
    await move(rider, 'rider', first, 'DELIVERED');
    await dispatch(second);
    expect(await offersOf(rider)).toHaveLength(1);
  });

  it('refuses a late accept even when no expiry job has run', async () => {
    dispatchOptions.offerTtlMs = 50;
    const rider = await riderAt(100);
    await dispatch(await createOrder());
    const [offer] = await offersOf(rider);
    await sleep(60);

    expect((await accept(rider, offer!.offer_id)).json().error.code).toBe('OFFER_EXPIRED');
    expect(await count('orders WHERE rider_id IS NOT NULL')).toBe(0);
  });

  it('withdraws the offer when the order is cancelled', async () => {
    const rider = await riderAt(100);
    const order = await createOrder();
    await dispatch(order);
    const [offer] = await offersOf(rider);
    await move(await createUser('admin'), 'admin', order, 'CANCELLED');

    expect(await offersOf(rider)).toEqual([]);
    const res = await accept(rider, offer!.offer_id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('OFFER_UNAVAILABLE');
  });

  it('accepts a request with a JSON content type and no body', async () => {
    const rider = await riderAt(100);
    await dispatch(await createOrder());
    const [offer] = await offersOf(rider);
    const res = await app.inject({
      method: 'POST',
      url: `/api/riders/${rider}/offers/${offer!.offer_id}/accept`,
      headers: { authorization: `Bearer ${await signToken(rider, 'rider')}`, 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(200);
  });

  it("hides offers from other riders", async () => {
    const [rider, other] = [await riderAt(100), await riderAt(4000)];
    await dispatch(await createOrder());
    const [offer] = await offersOf(rider);

    expect((await accept(other, offer!.offer_id)).statusCode).toBe(404);
    expect((await call(other, 'rider', 'GET', `/api/riders/${rider}/offers`)).statusCode).toBe(403);
    expect((await call(other, 'rider', 'POST', `/api/riders/${rider}/offers/${offer!.offer_id}/accept`)).statusCode).toBe(403);
  });
});

describe('batching', () => {
  const dispatch = (order: string) => services.dispatchService.dispatchOrder(order);
  const give = async (order: string, rider: string, status = 'READY') =>
    pool.query('UPDATE orders SET rider_id = $2, status = $3 WHERE id = $1', [order, rider, status]);

  it('prefers a rider collecting from the same kitchen for the same route over a nearer one', async () => {
    const [near, collecting] = [await riderAt(100), await riderAt(900)];
    await give(await createOrder('READY', north(3_000)), collecting);
    const second = await createOrder('READY', north(2_000));
    await dispatch(second);
    expect((await offersOf(collecting)).map((offer) => offer.order_id)).toEqual([second]);
    expect(await offersOf(near)).toEqual([]);
  });

  it.each([
    ['is going the other way', north(-3_000), 'READY', 2],
    ['has already left the kitchen', north(3_000), 'PICKED_UP', 2],
    ['is full', north(3_000), 'READY', 1],
  ])('offers to the nearest rider when the other one %s', async (_why, dropoff, status, capacity) => {
    const [near, busy] = [await riderAt(100), await riderAt(900, capacity)];
    await give(await createOrder('READY', dropoff), busy, status);
    await dispatch(await createOrder('READY', north(2_000)));
    expect(await offersOf(near)).toHaveLength(1);
    expect(await offersOf(busy)).toEqual([]);
  });

  it('does not batch orders from two kitchens', async () => {
    const [near, busy] = [await riderAt(100), await riderAt(900)];
    const first = await createOrder('READY', north(3_000));
    const otherKitchen = await createUser('restaurant');
    await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Next door', $2, $3)`, [
      otherKitchen,
      KITCHEN.lat,
      KITCHEN.lng,
    ]);
    await pool.query('UPDATE orders SET restaurant_id = $2 WHERE id = $1', [first, otherKitchen]);
    await give(first, busy);
    await dispatch(await createOrder('READY', north(2_000)));
    expect(await offersOf(near)).toHaveLength(1);
  });

  it('asks someone else once that rider lets the offer expire', async () => {
    dispatchOptions.offerTtlMs = 50;
    const [near, collecting] = [await riderAt(100), await riderAt(900)];
    await give(await createOrder('READY', north(3_000)), collecting);
    const second = await createOrder('READY', north(2_000));
    await dispatch(second);
    await sleep(80);
    dispatchOptions.offerTtlMs = 30_000;
    await dispatch(second);
    expect((await offersOf(near)).map((offer) => offer.order_id)).toEqual([second]);
  });

  it('fills one slot, never more, when 10 matching orders arrive together', async () => {
    const collecting = await riderAt(900, 2);
    await give(await createOrder('READY', north(3_000)), collecting);
    const orders = await Promise.all(Array.from({ length: 10 }, () => createOrder('READY', north(2_000))));
    await Promise.all(orders.map(dispatch));
    expect(await offersOf(collecting)).toHaveLength(1);
  });
});

describe('dispatch races', () => {
  const dispatch = (order: string) => services.dispatchService.dispatchOrder(order);

  it('creates one live offer when 40 workers dispatch the same order', async () => {
    for (let i = 0; i < 5; i++) await riderAt(100 + i);
    const order = await createOrder();
    await Promise.all(Array.from({ length: 40 }, () => dispatch(order)));
    expect(await count('offers')).toBe(1);
  });

  it('never exceeds capacity when 40 orders compete for 5 riders', async () => {
    const riders = await Promise.all(Array.from({ length: 5 }, (_, i) => riderAt(100 + i)));
    const orders = await Promise.all(Array.from({ length: 40 }, () => createOrder()));
    await Promise.all(orders.map(dispatch));

    for (const rider of riders) expect(await offersOf(rider)).toHaveLength(2);
    expect(await count('offers')).toBe(10);
  });

  it('assigns once when an accept is sent 20 times together', async () => {
    const rider = await riderAt(100);
    const order = await createOrder();
    await dispatch(order);
    const [offer] = await offersOf(rider);

    const results = await Promise.all(Array.from({ length: 20 }, () => accept(rider, offer!.offer_id)));
    expect(results.map((r) => r.statusCode)).toEqual(Array(20).fill(200));
    expect(await count(`offers WHERE status = 'ACCEPTED'`)).toBe(1);
  });

  it('keeps the slot of an accept that passed the time check but commits after expiry', async () => {
    dispatchOptions.offerTtlMs = 400;
    const rider = await riderAt(100, 1);
    const [first, second] = [await createOrder(), await createOrder()];
    await dispatch(first);
    const [offer] = await offersOf(rider);

    // Holding the offer row stalls the accept at its first write, just after it checked the time.
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM offers WHERE id = $1 FOR UPDATE', [offer!.offer_id]);
    const accepting = accept(rider, offer!.offer_id);
    await sleep(450);
    const dispatching = dispatch(second);
    await sleep(150);
    await blocker.query('COMMIT');
    blocker.release();

    expect((await accepting).statusCode).toBe(200);
    await dispatching;
    expect(await offersOf(rider)).toEqual([]);
  });

  it('holds both limits when accepts land exactly as offers expire', async () => {
    dispatchOptions.offerTtlMs = 400;
    const riders = await Promise.all(Array.from({ length: 4 }, (_, i) => riderAt(100 + i, 1)));
    let won = 0;
    for (let round = 0; round < 15; round++) {
      await pool.query('TRUNCATE orders CASCADE');
      const orders = await Promise.all(Array.from({ length: 4 }, () => createOrder()));
      await Promise.all(orders.map(dispatch));
      const { rows: offers } = await pool.query('SELECT id, rider_id, order_id FROM offers');
      const { rows: left } = await pool.query(
        'SELECT extract(epoch FROM min(expires_at) - clock_timestamp())::float * 1000 AS ms FROM offers',
      );
      await sleep(Math.max(0, left[0].ms - 15));

      const [accepts] = await Promise.all([
        Promise.all(
          offers.map(async (offer, i) => {
            await sleep(i * 3);
            return { offer, status: (await accept(offer.rider_id, offer.id)).statusCode };
          }),
        ),
        Promise.all(
          Array.from({ length: 24 }, async (_, i) => {
            await sleep(i);
            await dispatch(orders[i % 4]!);
          }),
        ),
      ]);

      for (const { offer, status } of accepts) {
        const { rows } = await pool.query('SELECT rider_id FROM orders WHERE id = $1', [offer.order_id]);
        if (status === 200) {
          won++;
          expect(rows[0].rider_id).toBe(offer.rider_id);
        }
      }
      expect(
        await count(`(SELECT order_id FROM offers WHERE status IN ('PENDING', 'ACCEPTED')
                      GROUP BY order_id HAVING count(*) > 1) AS doubled`),
      ).toBe(0);
      for (const rider of riders) {
        const load =
          (await count(`orders WHERE rider_id = $1`, [rider])) +
          (await count(`offers WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()`, [rider]));
        expect(load).toBeLessThanOrEqual(1);
      }
    }
    expect(won).toBeGreaterThan(0);
  }, 60_000);
});

describe('POST /api/eval/actors', () => {
  const body = { riders: 3, restaurants: 2, customers: 1, near: KITCHEN, rider_capacity: 4 };

  it('returns working actors in the documented shape', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/eval/actors', payload: body });
    expect(res.statusCode).toBe(201);
    const actors = res.json();
    const actor = { id: expect.any(String), token: expect.any(String) };
    expect(actors).toEqual({
      riders: Array(3).fill({ ...actor, capacity: 4 }),
      restaurants: Array(2).fill(actor),
      customers: [actor],
    });

    const placed = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { authorization: `Bearer ${actors.customers[0].token}`, 'idempotency-key': 'k' },
      payload: {
        restaurant_id: actors.restaurants[0].id,
        items: [{ name: 'Naan', quantity: 1, price: 40 }],
        dropoff: north(1000),
      },
    });
    expect(placed.statusCode).toBe(201);
    expect(await services.riderLocations.findNearestOnline(KITCHEN, 5000, 10)).toHaveLength(3);
  });

  it('does not exist unless enabled', async () => {
    const closed = buildApp(services, { evalHooks: false });
    const res = await closed.inject({ method: 'POST', url: '/api/eval/actors', payload: body });
    expect(res.statusCode).toBe(404);
    await closed.close();
  });
});

describe('when Redis restarts empty', () => {
  it('starts sweeping again', async () => {
    await startWorker();
    const sweep = vi.spyOn(services.dispatchService, 'sweep');
    await vi.waitFor(() => expect(sweep).toHaveBeenCalled(), 3_000);
    await redis.flushdb();
    await sleep(100);
    sweep.mockClear();
    await vi.waitFor(() => expect(sweep.mock.calls.length).toBeGreaterThan(2), 3_000);
    sweep.mockRestore();
  });
});

describe('without a sweeper, as on Vercel', () => {
  const queue = { enqueue: vi.fn(), enqueueAfter: vi.fn(), close: vi.fn() };
  const service = new DispatchService(new OrderRepository(pool), new OfferRepository(pool), services.riderLocations, queue, {
    offerTtlMs: 30_000,
    radiusMetres: 5_000,
    hasSweeper: false,
  });
  const nextCheckMs = () => queue.enqueueAfter.mock.calls.at(-1)![1] as number;
  beforeEach(() => queue.enqueueAfter.mockReset());

  it('checks again when the offer ends', async () => {
    await riderAt(100);
    const order = await createOrder();
    await service.dispatchOrder(order);
    expect(queue.enqueueAfter).toHaveBeenCalledExactlyOnceWith(order, 30_050);
  });

  it('keeps checking when its message is redelivered while an offer is open', async () => {
    const rider = await riderAt(100);
    const order = await createOrder();
    queue.enqueueAfter.mockRejectedValueOnce(new Error('queue is down'));
    await expect(service.dispatchOrder(order)).rejects.toThrow('queue is down');

    await service.dispatchOrder(order);
    expect(await offersOf(rider)).toHaveLength(1);
    expect(nextCheckMs()).toBeGreaterThan(28_000);
    expect(nextCheckMs()).toBeLessThanOrEqual(30_050);
  });

  it('keeps checking while no rider is free, and stops once the order is taken or cancelled', async () => {
    const order = await createOrder();
    await service.dispatchOrder(order);
    expect(nextCheckMs()).toBe(2_050);

    queue.enqueueAfter.mockReset();
    await pool.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [order, await riderAt(100)]);
    await service.dispatchOrder(order);
    await pool.query(`UPDATE orders SET rider_id = NULL, status = 'CANCELLED' WHERE id = $1`, [order]);
    await service.dispatchOrder(order);
    expect(queue.enqueueAfter).not.toHaveBeenCalled();
  });

  describe('recovering lost orders', () => {
    const newServer = () =>
      new DispatchService(new OrderRepository(pool), new OfferRepository(pool), services.riderLocations, queue, {
        ...dispatchOptions,
        hasSweeper: false,
      });
    const makeOverdue = (order: string) =>
      pool.query(`UPDATE orders SET dispatch_due_at = now() - interval '1 second' WHERE id = $1`, [order]);

    it('queues an order whose first message was never sent, but not before it is overdue', async () => {
      const order = await createOrder('ACCEPTED');
      vi.spyOn(services.dispatchQueue, 'enqueue').mockRejectedValue(new Error('queue is down'));
      expect((await move(restaurantId, 'restaurant', order, 'READY')).statusCode).toBe(200);

      await newServer().recoverLost();
      expect(queue.enqueueAfter).not.toHaveBeenCalled();

      await makeOverdue(order);
      await newServer().recoverLost();
      expect(queue.enqueueAfter).toHaveBeenCalledExactlyOnceWith(order, 0);
    });

    it('leaves orders alone while their next check is on time, offered, taken or cancelled', async () => {
      const waiting = await createOrder();
      await newServer().dispatchOrder(waiting);
      const rider = await riderAt(300, 5);
      const [offered, taken, cancelled] = [await createOrder(), await createOrder(), await createOrder('CANCELLED')];
      await newServer().dispatchOrder(offered);
      await pool.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [taken, rider]);
      for (const order of [offered, taken, cancelled]) await makeOverdue(order);

      queue.enqueueAfter.mockReset();
      await newServer().recoverLost();
      expect(queue.enqueueAfter).not.toHaveBeenCalled();
    });

    it('queues each lost order once when 20 servers look together', async () => {
      const orders = await Promise.all(Array.from({ length: 5 }, () => createOrder()));
      await Promise.all(orders.map(makeOverdue));
      await Promise.all(Array.from({ length: 20 }, () => newServer().recoverLost()));
      expect(queue.enqueueAfter.mock.calls.map(([id]) => id).sort()).toEqual([...orders].sort());
    });

    it('looks at most once every 10 seconds, and tries again after a failure', async () => {
      const order = await createOrder();
      await makeOverdue(order);
      const server = newServer();
      queue.enqueueAfter.mockRejectedValueOnce(new Error('queue is down'));
      await expect(server.recoverLost()).resolves.toBeUndefined();
      await makeOverdue(order);
      await server.recoverLost();
      expect(queue.enqueueAfter).toHaveBeenCalledTimes(1);
      await newServer().recoverLost();
      expect(queue.enqueueAfter).toHaveBeenCalledTimes(2);
    });
  });

  it('checks an abandoned order less than 150 times on its first day', () => {
    let waited = 0;
    let checks = 0;
    for (; waited < 24 * 60 * 60_000; checks++) waited += recheckDelay(waited);
    expect(checks).toBeLessThan(150);
  });
});

describe('VercelDispatchQueue', () => {
  it('sends whole seconds, and gives checks due together the same key', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const queue = new VercelDispatchQueue(send);
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await queue.enqueue('o1');
    await queue.enqueueAfter('o1', 30_050);
    await queue.enqueueAfter('o1', 30_900);
    await queue.enqueueAfter('o1', 33_000);
    const options = send.mock.calls.map(([, , sent]) => sent);
    expect(options[0]).toEqual({ idempotencyKey: 'o1:ready' });
    expect(options[1].delaySeconds).toBe(31);
    expect(options[1]).toEqual(options[2]);
    expect(options[3].idempotencyKey).not.toBe(options[2].idempotencyKey);
  });

  it('never reuses the key of the check that is running now', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const queue = new VercelDispatchQueue(send);
    const clock = vi.spyOn(Date, 'now');
    const keys = new Set<string>();
    let now = 1_000_000;
    for (let i = 0; i < 50; i++) {
      clock.mockReturnValue(now);
      await queue.enqueueAfter('o1', 2_050);
      const { delaySeconds, idempotencyKey } = send.mock.calls.at(-1)![2];
      keys.add(idempotencyKey);
      now += delaySeconds * 1000;
    }
    expect(keys.size).toBe(50);
  });

  it('tries three times before giving up', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    await new VercelDispatchQueue(send).enqueue('o1');
    expect(send).toHaveBeenCalledTimes(2);
    send.mockReset().mockRejectedValue(new Error('down'));
    await expect(new VercelDispatchQueue(send).enqueue('o1')).rejects.toThrow('down');
    expect(send).toHaveBeenCalledTimes(3);
  });
});
