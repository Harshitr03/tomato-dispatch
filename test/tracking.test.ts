import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  app,
  closeAll,
  createUser,
  pool,
  redis,
  resetDatabase,
  services,
  signToken,
  trackingOptions,
} from './helpers.js';

const KITCHEN = { lat: 12.9716, lng: 77.5946 };
const north = (metres: number) => ({ lat: KITCHEN.lat + metres / 111_195, lng: KITCHEN.lng });

interface TrackingMessage {
  type: string;
  order_id: string;
  status: string;
  rider: { id: string; lat: number | null; lng: number | null } | null;
  eta_seconds: number | null;
}

class Tracker {
  readonly messages: TrackingMessage[] = [];
  closed = false;
  private readonly abort = new AbortController();
  response!: Response;

  static async open(url: string, headers: Record<string, string> = {}): Promise<Tracker> {
    const tracker = new Tracker();
    tracker.response = await fetch(url, { headers, signal: tracker.abort.signal });
    if (tracker.response.ok) void tracker.read();
    open.push(tracker);
    return tracker;
  }

  private async read() {
    let buffer = '';
    try {
      for await (const chunk of this.response.body!.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const parts = buffer.split('\n\n');
        buffer = parts.pop()!;
        for (const part of parts) this.messages.push(JSON.parse(part.replace(/^data: /, '')));
      }
    } catch {
      // Aborted by close().
    }
    this.closed = true;
  }

  async waitFor(match: (message: TrackingMessage) => boolean, timeoutMs = 2000): Promise<TrackingMessage> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.messages.find(match);
      if (found) return found;
      await sleep(5);
    }
    throw new Error(`No match in ${JSON.stringify(this.messages)}`);
  }

  close() {
    this.abort.abort();
  }
}

const open: Tracker[] = [];
let base: string;
let customerId: string;
let restaurantId: string;
let riderId: string;
let orderId: string;

beforeAll(async () => {
  base = await app.listen({ port: 0, host: '127.0.0.1' });
});

beforeEach(async () => {
  await resetDatabase();
  trackingOptions.refreshEveryMs = 60_000;
  customerId = await createUser('customer');
  restaurantId = await createUser('restaurant');
  riderId = await createUser('rider');
  await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Kitchen', $2, $3)`, [
    restaurantId,
    KITCHEN.lat,
    KITCHEN.lng,
  ]);
  const { lat, lng } = north(3000);
  const { rows } = await pool.query(
    `INSERT INTO orders (customer_id, restaurant_id, status, total_paise, dropoff_lat, dropoff_lng,
                         idempotency_key, request_hash, paid_at)
     VALUES ($1, $2, 'PLACED', 8000, $3, $4, 'k', '', now()) RETURNING id`,
    [customerId, restaurantId, lat, lng],
  );
  orderId = rows[0].id;
  await pool.query(
    `INSERT INTO order_items (order_id, line_no, name, quantity, price_paise) VALUES ($1, 1, 'Naan', 2, 4000)`,
    [orderId],
  );
});

afterEach(() => {
  for (const tracker of open.splice(0)) tracker.close();
});

afterAll(closeAll);

const track = async (user = customerId, role = 'customer') =>
  Tracker.open(`${base}/api/orders/${orderId}/track`, {
    authorization: `Bearer ${await signToken(user, role)}`,
  });
const post = async (user: string, role: string, url: string, payload?: object) => {
  const res = await app.inject({
    method: 'POST',
    url,
    payload,
    headers: { authorization: `Bearer ${await signToken(user, role)}` },
  });
  expect(res.statusCode, `${url} ${res.body}`).toBe(200);
};
const move = (user: string, role: string, status: string) =>
  post(user, role, `/api/orders/${orderId}/status`, { status });
const ping = (metres: number, rider = riderId) =>
  post(rider, 'rider', `/api/riders/${rider}/location`, north(metres));
const assign = async () => {
  await services.dispatchService.dispatchOrder(orderId);
  const { rows } = await pool.query('SELECT id FROM offers WHERE rider_id = $1', [riderId]);
  await post(riderId, 'rider', `/api/riders/${riderId}/offers/${rows[0].id}/accept`);
};
const subscriberCount = async () =>
  Number((await redis.pubsub('NUMSUB', `order:${orderId}`))[1]) +
  Number((await redis.pubsub('NUMSUB', `rider:${riderId}`))[1]);

describe('GET /api/orders/:id/track', () => {
  it('follows an order from placed to delivered, then closes', async () => {
    const tracker = await track();
    expect(tracker.response.headers.get('content-type')).toContain('text/event-stream');
    const snapshot = await tracker.waitFor((m) => m.type === 'snapshot');
    expect(snapshot).toMatchObject({ order_id: orderId, status: 'PLACED', rider: null });
    expect(snapshot.eta_seconds).toBeGreaterThan(600);

    await move(restaurantId, 'restaurant', 'ACCEPTED');
    await move(restaurantId, 'restaurant', 'READY');
    await ping(-1000);
    await assign();
    const assigned = await tracker.waitFor((m) => m.rider !== null);
    expect(assigned.rider!.id).toBe(riderId);
    expect(assigned.rider!.lat).toBeCloseTo(north(-1000).lat, 4);

    await ping(0);
    await move(riderId, 'rider', 'PICKED_UP');
    const etas: number[] = [];
    for (const metres of [500, 1500, 2800]) {
      await ping(metres);
      const { lat } = north(metres);
      const seen = await tracker.waitFor((m) => m.type === 'location' && Math.abs((m.rider?.lat ?? 0) - lat) < 1e-4);
      expect(seen.status).toBe('PICKED_UP');
      etas.push(seen.eta_seconds!);
    }
    expect(etas).toEqual([...etas].sort((a, b) => b - a));
    expect(etas[2]).toBeLessThan(etas[0]! / 2);

    await move(riderId, 'rider', 'DELIVERED');
    expect((await tracker.waitFor((m) => m.status === 'DELIVERED')).eta_seconds).toBe(0);
    await sleep(50);
    expect(tracker.closed).toBe(true);
    expect(await subscriberCount()).toBe(0);

    const statuses = tracker.messages.map((m) => m.status);
    expect(statuses.filter((s, i) => s !== statuses[i - 1])).toEqual([
      'PLACED',
      'ACCEPTED',
      'READY',
      'PICKED_UP',
      'DELIVERED',
    ]);
  });

  it('shows the current state to someone who connects late', async () => {
    await move(restaurantId, 'restaurant', 'ACCEPTED');
    await move(restaurantId, 'restaurant', 'READY');
    await ping(200);
    await assign();

    const snapshot = await (await track()).waitFor((m) => m.type === 'snapshot');
    expect(snapshot).toMatchObject({ status: 'READY', rider: { id: riderId } });
    expect(snapshot.rider!.lat).toBeCloseTo(north(200).lat, 4);
  });

  it('sends one final snapshot for a finished order', async () => {
    await move(customerId, 'customer', 'CANCELLED');
    const tracker = await track();
    expect(await tracker.waitFor(() => true)).toMatchObject({ status: 'CANCELLED', rider: null, eta_seconds: null });
    await sleep(50);
    expect(tracker.closed).toBe(true);
    expect(tracker.messages).toHaveLength(1);
  });

  it('never sends the position of a rider who is not assigned', async () => {
    const tracker = await track();
    await tracker.waitFor((m) => m.type === 'snapshot');
    await ping(100);
    await sleep(100);
    expect(tracker.messages).toHaveLength(1);
  });

  it('keeps the other viewer connected when one leaves', async () => {
    const [first, second] = [await track(), await track(restaurantId, 'restaurant')];
    await first.waitFor((m) => m.type === 'snapshot');
    await second.waitFor((m) => m.type === 'snapshot');
    first.close();
    await sleep(50);
    expect(await subscriberCount()).toBe(1);

    await move(restaurantId, 'restaurant', 'ACCEPTED');
    await second.waitFor((m) => m.status === 'ACCEPTED');
    second.close();
    await sleep(50);
    expect(await subscriberCount()).toBe(0);
  });

  it('catches up by itself when an update is lost', async () => {
    trackingOptions.refreshEveryMs = 100;
    const tracker = await track();
    await tracker.waitFor((m) => m.type === 'snapshot');
    await pool.query(`UPDATE orders SET status = 'ACCEPTED' WHERE id = $1`, [orderId]);
    await tracker.waitFor((m) => m.status === 'ACCEPTED');
  });

  it('checks who is asking', async () => {
    const url = `${base}/api/orders/${orderId}/track`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(`${url}?token=garbage`)).status).toBe(401);
    expect((await track(await createUser('customer'))).response.status).toBe(404);
    expect((await track(riderId, 'rider')).response.status).toBe(404);
  });

  it('accepts a token in the query, on this route only', async () => {
    const token = await signToken(customerId, 'customer');
    const tracker = await Tracker.open(`${base}/api/orders/${orderId}/track?token=${token}`);
    await tracker.waitFor((m) => m.type === 'snapshot');
    expect((await fetch(`${base}/api/orders/${orderId}?token=${token}`)).status).toBe(401);
  });

  it('does not hold up a server shutdown', async () => {
    const other = buildApp(services, { evalHooks: false });
    const address = await other.listen({ port: 0, host: '127.0.0.1' });
    const tracker = await Tracker.open(`${address}/api/orders/${orderId}/track`, {
      authorization: `Bearer ${await signToken(customerId, 'customer')}`,
    });
    await tracker.waitFor((m) => m.type === 'snapshot');

    const startedAt = Date.now();
    await other.close();
    expect(Date.now() - startedAt).toBeLessThan(1000);
    await vi.waitFor(async () => expect(await subscriberCount()).toBe(0));
  });
});

it('ends the stream cleanly before a host with a time limit would cut it, and lets the viewer back in', async () => {
  trackingOptions.maxStreamMs = 300;
  try {
    const first = await track();
    await first.waitFor((message) => message.type === 'snapshot');
    await sleep(500);
    expect(first.closed).toBe(true);
    const second = await track();
    await second.waitFor((message) => message.type === 'snapshot');
  } finally {
    delete trackingOptions.maxStreamMs;
  }
});
