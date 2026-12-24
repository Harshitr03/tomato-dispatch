import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeAll, createUser, pool, resetDatabase, signToken } from './helpers.js';

let customerId: string;
let customerToken: string;
let restaurantId: string;

beforeEach(async () => {
  await resetDatabase();
  customerId = await createUser('customer');
  customerToken = await signToken(customerId, 'customer');
  restaurantId = await createUser('restaurant');
  await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Test Kitchen', 12.97, 77.59)`, [
    restaurantId,
  ]);
});

afterAll(closeAll);

const validBody = () => ({
  restaurant_id: restaurantId,
  items: [
    { name: 'Paneer Tikka', quantity: 2, price: 249.5 },
    { name: 'Naan', quantity: 3, price: 0.29 },
  ],
  dropoff: { lat: 12.98, lng: 77.6 },
});

const place = (payload: unknown, key: string = randomUUID(), token = customerToken) =>
  app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { 'idempotency-key': key, authorization: `Bearer ${token}` },
    payload: payload as object,
  });

const orderCount = async () =>
  Number((await pool.query('SELECT count(*) FROM orders')).rows[0].count);

describe('POST /api/orders', () => {
  it('places an order and totals it on the server', async () => {
    const res = await place({ ...validBody(), total: 1, status: 'DELIVERED' });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      id: expect.any(String),
      status: 'PLACED',
      total: 499.87,
      customer_id: customerId,
      restaurant_id: restaurantId,
      items: validBody().items,
      dropoff: { lat: 12.98, lng: 77.6 },
    });
  });

  it('persists the order and its items', async () => {
    const { id } = (await place(validBody())).json();

    const order = await pool.query('SELECT status, total_paise FROM orders WHERE id = $1', [id]);
    expect(order.rows).toEqual([{ status: 'PLACED', total_paise: 49987 }]);
    const items = await pool.query('SELECT name FROM order_items WHERE order_id = $1 ORDER BY line_no', [id]);
    expect(items.rows.map((r) => r.name)).toEqual(['Paneer Tikka', 'Naan']);
  });

  it('rejects an unknown restaurant without saving anything', async () => {
    const res = await place({ ...validBody(), restaurant_id: randomUUID() });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('RESTAURANT_NOT_FOUND');
    expect(await orderCount()).toBe(0);
  });

  it.each([
    ['no items', { items: [] }, 'items'],
    ['zero quantity', { items: [{ name: 'Naan', quantity: 0, price: 10 }] }, 'items.0.quantity'],
    ['negative price', { items: [{ name: 'Naan', quantity: 1, price: -1 }] }, 'items.0.price'],
    ['fractions of a paisa', { items: [{ name: 'Naan', quantity: 1, price: 1.999 }] }, 'items.0.price'],
    ['a NUL byte in a name', { items: [{ name: 'Na\0an', quantity: 1, price: 1 }] }, 'items.0.name'],
    ['latitude out of range', { dropoff: { lat: 91, lng: 0 } }, 'dropoff.lat'],
    ['a malformed restaurant id', { restaurant_id: 'abc' }, 'restaurant_id'],
  ])('rejects %s and names the field', async (_name, override, field) => {
    const res = await place({ ...validBody(), ...override });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(res.json().error.details.map((d: { field: string }) => d.field)).toContain(field);
    expect(await orderCount()).toBe(0);
  });

  it('rolls the order back when saving an item fails', async () => {
    await pool.query(`ALTER TABLE order_items ADD CONSTRAINT force_failure CHECK (name <> 'Naan')`);
    try {
      const res = await place(validBody());
      expect(res.statusCode).toBe(500);
      expect(res.json().error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'Something went wrong' });
      expect(await orderCount()).toBe(0);
    } finally {
      await pool.query('ALTER TABLE order_items DROP CONSTRAINT force_failure');
    }
  });

  it('rejects an empty body as a validation error', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${customerToken}`,
        'idempotency-key': 'empty',
        'content-type': 'application/json',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('uses the same error format for malformed JSON and unknown routes', async () => {
    const badJson = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${customerToken}` },
      payload: '{oops',
    });
    expect(badJson.statusCode).toBe(400);
    const missing = await app.inject({ method: 'GET', url: '/nope', headers: { 'x-request-id': 'req-123' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['x-request-id']).toBe('req-123');

    for (const res of [badJson, missing]) {
      expect(res.json().error).toEqual({
        code: expect.any(String),
        message: expect.any(String),
        details: [],
        request_id: res.headers['x-request-id'],
      });
    }
  });
});

describe('POST /api/orders idempotency', () => {
  it('returns the original order when a request is retried', async () => {
    const first = await place(validBody(), 'retry-1');
    const second = await place(validBody(), 'retry-1');

    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(await orderCount()).toBe(1);
  });

  it('creates one order when 20 identical requests arrive together', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => place(validBody(), 'race-1')));

    expect(responses.map((r) => r.statusCode)).toEqual(Array(20).fill(201));
    expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);
    expect(responses.filter((r) => !r.headers['idempotent-replayed'])).toHaveLength(1);
    expect(await orderCount()).toBe(1);
  });

  it('reports the current status on a retry, not the original one', async () => {
    const { id } = (await place(validBody(), 'status-1')).json();
    await pool.query(`UPDATE orders SET status = 'ACCEPTED', paid_at = now() WHERE id = $1`, [id]);

    expect((await place(validBody(), 'status-1')).json()).toMatchObject({ id, status: 'ACCEPTED' });
  });

  it('rejects a key reused with a different body', async () => {
    await place(validBody(), 'reused-1');
    const res = await place({ ...validBody(), dropoff: { lat: 1, lng: 1 } }, 'reused-1');

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await orderCount()).toBe(1);
  });

  it('treats the same body with reordered fields as a retry', async () => {
    const first = await place(validBody(), 'reordered-1');
    const reordered = Object.fromEntries(Object.entries(validBody()).reverse());

    expect((await place(reordered, 'reordered-1')).json().id).toBe(first.json().id);
  });

  it('keeps keys separate per customer', async () => {
    const mine = await place(validBody(), 'shared-1');
    const theirs = await place(
      validBody(),
      'shared-1',
      await signToken(await createUser('customer'), 'customer'),
    );

    expect(theirs.statusCode).toBe(201);
    expect(theirs.json().id).not.toBe(mine.json().id);
  });

  it('lets the same key succeed after a failed attempt', async () => {
    await pool.query(`ALTER TABLE order_items ADD CONSTRAINT force_failure CHECK (name <> 'Naan')`);
    try {
      expect((await place(validBody(), 'failed-1')).statusCode).toBe(500);
    } finally {
      await pool.query('ALTER TABLE order_items DROP CONSTRAINT force_failure');
    }
    const retry = await place(validBody(), 'failed-1');
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
  });

  it.each([
    ['missing', undefined],
    ['blank', '  '],
    ['too long', 'k'.repeat(256)],
  ])('rejects a %s key', async (_name, key) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${customerToken}`,
        ...(key === undefined ? {} : { 'idempotency-key': key }),
      },
      payload: validBody(),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].field).toBe('idempotency-key');
    expect(await orderCount()).toBe(0);
  });
});
