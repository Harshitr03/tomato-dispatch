import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { app, closeAll, createUser, pool, resetDatabase, services, signToken } from './helpers.js';

const KITCHEN = { lat: 12.97, lng: 77.59 };
let customer: string;
let kitchenId: string;

const get = (url: string, token = customer) =>
  app.inject({ url, headers: { authorization: `Bearer ${token}` } });
const post = (url: string, payload: object, token = customer, headers = {}) =>
  app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${token}`, ...headers } });
const place = (items: object[], key: string = randomUUID(), restaurantId = kitchenId, token = customer) =>
  post('/api/orders', { restaurant_id: restaurantId, items, dropoff: KITCHEN }, token, { 'idempotency-key': key });

async function createRestaurant(name: string, menu: [string, number][]) {
  const id = await createUser('restaurant');
  await pool.query('INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, $2, $3, $4)', [
    id,
    name,
    KITCHEN.lat,
    KITCHEN.lng,
  ]);
  for (const [line, [dish, paise]] of menu.entries()) {
    await pool.query(
      `INSERT INTO menu_items (restaurant_id, line_no, name, description, is_veg, price_paise)
       VALUES ($1, $2, $3, 'Tasty', true, $4)`,
      [id, line, dish, paise],
    );
  }
  return id;
}

beforeEach(async () => {
  await resetDatabase();
  customer = await signToken(await createUser('customer'), 'customer');
  kitchenId = await createRestaurant('Spice Room', [
    ['Paneer Tikka', 24_950],
    ['Naan', 4_000],
  ]);
});
afterAll(closeAll);

describe('restaurants', () => {
  it('lists only restaurants that have a menu', async () => {
    await createRestaurant('Test restaurant', []);
    const res = await get('/api/restaurants');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      restaurants: [
        { id: kitchenId, name: 'Spice Room', location: KITCHEN, top_dishes: ['Paneer Tikka', 'Naan'] },
      ],
    });
  });

  it('shows a menu in order, with prices in rupees', async () => {
    const res = await get(`/api/restaurants/${kitchenId}`);
    expect(res.json()).toEqual({
      id: kitchenId,
      name: 'Spice Room',
      location: KITCHEN,
      menu: [
        { name: 'Paneer Tikka', description: 'Tasty', is_veg: true, price: 249.5 },
        { name: 'Naan', description: 'Tasty', is_veg: true, price: 40 },
      ],
    });
    expect((await get(`/api/restaurants/${randomUUID()}`)).statusCode).toBe(404);
    expect((await get('/api/restaurants/nope')).statusCode).toBe(400);
  });

  it.each([
    ['no token', {}],
    ['an expired or broken token', { authorization: 'Bearer nonsense' }],
  ])('shows menus, but not orders, to a visitor with %s', async (_name, headers) => {
    const visit = async (url: string) => (await app.inject({ url, headers })).statusCode;
    expect(await visit('/api/restaurants')).toBe(200);
    expect(await visit(`/api/restaurants/${kitchenId}`)).toBe(200);
    expect(await visit('/api/orders')).toBe(401);
    const order = await app.inject({ method: 'POST', url: '/api/orders', headers, payload: {} });
    expect(order.statusCode).toBe(401);
  });
});

describe('ordering from a menu', () => {
  it('accepts the menu price', async () => {
    const res = await place([{ name: 'Paneer Tikka', quantity: 2, price: 249.5 }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().total).toBe(499);
  });

  it.each([
    ['a made-up price', { name: 'Paneer Tikka', quantity: 1, price: 1 }],
    ['a dish that is not on the menu', { name: 'Free Lunch', quantity: 1, price: 0 }],
  ])('refuses %s', async (_name, item) => {
    const res = await place([{ name: 'Naan', quantity: 1, price: 40 }, item]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('MENU_CHANGED');
    expect((await pool.query('SELECT 1 FROM orders')).rowCount).toBe(0);
  });

  it('still replays an order whose price changed after it was placed', async () => {
    const items = [{ name: 'Naan', quantity: 1, price: 40 }];
    const first = await place(items, 'same-key');
    await pool.query('UPDATE menu_items SET price_paise = 5000');
    const retry = await place(items, 'same-key');
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.json().id).toBe(first.json().id);
    expect((await place(items, 'new-key')).statusCode).toBe(422);
  });

  it('lets a restaurant without a menu be ordered from freely', async () => {
    const bare = await createRestaurant('Test restaurant', []);
    expect((await place([{ name: 'Anything', quantity: 1, price: 3 }], 'k', bare)).statusCode).toBe(201);
  });
});

describe('GET /api/orders', () => {
  it("lists only the caller's orders, newest first", async () => {
    const other = await signToken(await createUser('customer'), 'customer');
    const naan = [{ name: 'Naan', quantity: 1, price: 40 }];
    const first = (await place(naan)).json();
    const second = (await place(naan)).json();
    await place(naan, 'theirs', kitchenId, other);

    const { orders } = (await get('/api/orders')).json();
    expect(orders.map((o: { id: string }) => o.id)).toEqual([second.id, first.id]);
    expect(orders[1]).toEqual(first);
    const admin = await signToken(await createUser('admin'), 'admin');
    expect((await get('/api/orders', admin)).statusCode).toBe(403);
  });

  const naan = [{ name: 'Naan', quantity: 1, price: 40 }];
  const idsOf = async (url: string, token: string) =>
    (await get(url, token)).json().orders.map((order: { id: string }) => order.id);

  it('shows a restaurant and a rider only their own orders', async () => {
    const otherKitchen = await createRestaurant('Other', []);
    const [mine, theirs] = [(await place(naan)).json().id, (await place(naan, 'other', otherKitchen)).json().id];
    const riderId = await createUser('rider');
    await pool.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [theirs, riderId]);

    expect(await idsOf('/api/orders', await signToken(kitchenId, 'restaurant'))).toEqual([mine]);
    expect(await idsOf('/api/orders', await signToken(otherKitchen, 'restaurant'))).toEqual([theirs]);
    expect(await idsOf('/api/orders', await signToken(riderId, 'rider'))).toEqual([theirs]);
    expect(await idsOf('/api/orders', await signToken(await createUser('rider'), 'rider'))).toEqual([]);
  });

  it('filters by one status or several', async () => {
    const [placed, ready, cancelled] = [
      (await place(naan)).json().id,
      (await place(naan)).json().id,
      (await place(naan)).json().id,
    ];
    await pool.query(`UPDATE orders SET status = 'READY', paid_at = now() WHERE id = $1`, [ready]);
    await pool.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = $1`, [cancelled]);
    expect(await idsOf('/api/orders?status=READY', customer)).toEqual([ready]);
    expect(await idsOf('/api/orders?status=READY&status=PLACED', customer)).toEqual([ready, placed]);
    expect(await idsOf('/api/orders?status=DELIVERED', customer)).toEqual([]);
  });

  it('pages through every order once, even those placed at the same moment', async () => {
    for (let i = 0; i < 5; i++) await place(naan);
    await pool.query('UPDATE orders SET created_at = now()');
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: { orders: { id: string }[]; next_cursor: string | null } = (
        await get(`/api/orders?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
      ).json();
      seen.push(...page.orders.map((order) => order.id));
      cursor = page.next_cursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);
  });

  it("gives nothing for a cursor from someone else's order", async () => {
    const other = await signToken(await createUser('customer'), 'customer');
    const theirs = (await place(naan, 'theirs', kitchenId, other)).json().id;
    await place(naan);
    expect(await idsOf(`/api/orders?cursor=${theirs}`, customer)).toEqual([]);
  });

  it.each(['status=COOKING', 'limit=0', 'limit=101', 'limit=', 'cursor=nope'])('refuses ?%s', async (query) => {
    expect((await get(`/api/orders?${query}`)).statusCode).toBe(400);
  });
});

describe('POST /api/eval/payments', () => {
  const pay = (orderId: string, token = customer) => post('/api/eval/payments', { order_id: orderId }, token);

  it('pays an order through the webhook, once', async () => {
    const { id } = (await place([{ name: 'Naan', quantity: 2, price: 40 }])).json();
    expect((await pay(id)).json()).toEqual({ received: true, duplicate: false });
    expect((await get(`/api/orders/${id}`)).json().payment_status).toBe('PAID');
    expect((await pay(id)).json()).toEqual({ received: true, duplicate: true });
  });

  it("cannot pay someone else's order", async () => {
    const { id } = (await place([{ name: 'Naan', quantity: 2, price: 40 }])).json();
    const other = await signToken(await createUser('customer'), 'customer');
    expect((await pay(id, other)).statusCode).toBe(404);
  });

  it.each(['/api/eval/payments', '/api/eval/kitchen'])('%s does not exist when the test hooks are off', async (url) => {
    const plain = buildApp(services, { evalHooks: false });
    const res = await plain.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${customer}` },
      payload: { order_id: randomUUID() },
    });
    await plain.close();
    expect(res.json().error.code).toBe('ROUTE_NOT_FOUND');
  });
});

describe('POST /api/eval/kitchen', () => {
  const cook = (orderId: string, token = customer) => post('/api/eval/kitchen', { order_id: orderId }, token);
  const placeOne = async () => (await place([{ name: 'Naan', quantity: 1, price: 40 }])).json().id as string;

  it('accepts a paid order, then marks it ready, then has nothing left to do', async () => {
    const id = await placeOne();
    expect((await cook(id)).json().error.code).toBe('PAYMENT_REQUIRED');
    await post('/api/eval/payments', { order_id: id }, customer);
    expect((await cook(id)).json().status).toBe('ACCEPTED');
    expect((await cook(id)).json().status).toBe('READY');
    const extra = await cook(id);
    expect([extra.statusCode, extra.json().error.code]).toEqual([409, 'ILLEGAL_TRANSITION']);
  });

  it("cannot touch someone else's order, or be used by another role", async () => {
    const id = await placeOne();
    await post('/api/eval/payments', { order_id: id }, customer);
    expect((await cook(id, await signToken(await createUser('customer'), 'customer'))).statusCode).toBe(404);
    expect((await cook(id, await signToken(await createUser('rider'), 'rider'))).statusCode).toBe(403);
    expect((await get(`/api/orders/${id}`)).json().status).toBe('PLACED');
  });
});

describe('serving the web app', () => {
  it('serves files and page addresses without hiding API errors', async () => {
    const webRoot = mkdtempSync(join(tmpdir(), 'tomato-web-'));
    mkdirSync(join(webRoot, 'assets'));
    writeFileSync(join(webRoot, 'index.html'), '<title>Tomato</title>');
    writeFileSync(join(webRoot, 'assets/app-abc.js'), 'hello()');
    const site = buildApp(services, { evalHooks: false, webRoot });
    const page = (url: string, accept = 'text/html') => site.inject({ url, headers: { accept } });
    try {
      for (const url of ['/', '/orders/123', '/restaurants/9']) {
        const res = await page(url);
        expect(res.statusCode, url).toBe(200);
        expect(res.body).toContain('Tomato');
        expect(res.headers['cache-control']).toBe('no-cache');
      }
      const script = await page('/assets/app-abc.js', '*/*');
      expect(script.body).toBe('hello()');
      expect(script.headers['cache-control']).toContain('immutable');

      expect((await page('/assets/gone.js', '*/*')).statusCode).toBe(404);
      expect((await page('/api/nope')).json().error.code).toBe('ROUTE_NOT_FOUND');
      expect((await page('/docs/')).body).toContain('swagger');
      expect((await page('/..%2f..%2fpackage.json', '*/*')).statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await site.close();
      rmSync(webRoot, { recursive: true });
    }
  });
});
