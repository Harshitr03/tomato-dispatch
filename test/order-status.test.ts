import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeAll, createUser, pool, resetDatabase, signToken } from './helpers.js';

const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
const ROLES = ['customer', 'restaurant', 'rider', 'admin'] as const;
type Role = (typeof ROLES)[number];

let ids: Record<Role, string>;
let tokens: Record<Role, string>;
let orderId: string;

beforeEach(async () => {
  await resetDatabase();
  ids = {} as typeof ids;
  tokens = {} as typeof tokens;
  for (const role of ROLES) {
    ids[role] = await createUser(role);
    tokens[role] = await signToken(ids[role], role);
  }
  await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Kitchen', 12.97, 77.59)`, [
    ids.restaurant,
  ]);
  const placed = await app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { authorization: `Bearer ${tokens.customer}`, 'idempotency-key': randomUUID() },
    payload: {
      restaurant_id: ids.restaurant,
      items: [{ name: 'Naan', quantity: 2, price: 40 }],
      dropoff: { lat: 12.98, lng: 77.6 },
    },
  });
  orderId = placed.json().id;
  await pool.query('UPDATE orders SET paid_at = now()');
});

afterAll(closeAll);

const get = (token: string, id = orderId) =>
  app.inject({ url: `/api/orders/${id}`, headers: { authorization: `Bearer ${token}` } });
const move = (token: string, status: unknown, id = orderId) =>
  app.inject({
    method: 'POST',
    url: `/api/orders/${id}/status`,
    headers: { authorization: `Bearer ${token}` },
    payload: { status },
  });
const setOrder = (status: string, riderId: string | null = ids.rider) =>
  pool.query('UPDATE orders SET status = $2, rider_id = $3 WHERE id = $1', [orderId, status, riderId]);
const currentStatus = async () =>
  (await pool.query('SELECT status FROM orders WHERE id = $1', [orderId])).rows[0].status;
const history = async () =>
  (
    await pool.query(
      'SELECT from_status, to_status, actor_id FROM order_status_history WHERE order_id = $1 ORDER BY id',
      [orderId],
    )
  ).rows;

describe('GET /api/orders/:id', () => {
  it('shows the order to everyone involved and to admins', async () => {
    await setOrder('READY');
    for (const role of ROLES) {
      const res = await get(tokens[role]);
      expect(res.statusCode, role).toBe(200);
      expect(res.json()).toMatchObject({
        id: orderId,
        status: 'READY',
        total: 80,
        rider_id: ids.rider,
        items: [{ name: 'Naan', quantity: 2, price: 40 }],
      });
    }
  });

  it('hides the order from strangers exactly as if it did not exist', async () => {
    for (const role of ['customer', 'restaurant', 'rider']) {
      const stranger = await signToken(await createUser(role), role);
      const hidden = await get(stranger);
      const missing = await get(stranger, randomUUID());
      expect(hidden.statusCode, role).toBe(404);
      expect(hidden.json().error).toEqual({ ...missing.json().error, request_id: expect.any(String) });
    }
  });

  it('rejects a malformed id and a missing token', async () => {
    expect((await get(tokens.customer, 'abc')).statusCode).toBe(400);
    expect((await app.inject({ url: `/api/orders/${orderId}` })).statusCode).toBe(401);
  });
});

describe('POST /api/orders/:id/status', () => {
  it('walks an order from PLACED to DELIVERED and records each step', async () => {
    for (const status of ['ACCEPTED', 'READY']) {
      const res = await move(tokens.restaurant, status);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: orderId, status, total: 80 });
    }
    await setOrder('READY');
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      expect((await move(tokens.rider, status)).json().status).toBe(status);
    }

    expect(await history()).toEqual([
      { from_status: 'PLACED', to_status: 'ACCEPTED', actor_id: ids.restaurant },
      { from_status: 'ACCEPTED', to_status: 'READY', actor_id: ids.restaurant },
      { from_status: 'READY', to_status: 'PICKED_UP', actor_id: ids.rider },
      { from_status: 'PICKED_UP', to_status: 'DELIVERED', actor_id: ids.rider },
    ]);
  });

  it('allows exactly the listed moves across every status and role', async () => {
    const allowed = new Set([
      'PLACED>ACCEPTED restaurant',
      'PLACED>CANCELLED customer',
      'PLACED>CANCELLED restaurant',
      'PLACED>CANCELLED admin',
      'ACCEPTED>READY restaurant',
      'ACCEPTED>CANCELLED restaurant',
      'ACCEPTED>CANCELLED admin',
      'READY>PICKED_UP rider',
      'READY>CANCELLED admin',
      'PICKED_UP>DELIVERED rider',
    ]);
    const legal = new Set([...allowed].map((entry) => entry.split(' ')[0]));

    for (const from of STATUSES) {
      for (const to of STATUSES) {
        for (const role of ROLES) {
          await setOrder(from);
          const res = await move(tokens[role], to);
          const step = `${from}>${to}`;
          const expected = allowed.has(`${step} ${role}`) ? 200 : legal.has(step) ? 403 : 409;
          expect(res.statusCode, `${step} ${role}`).toBe(expected);
          expect(await currentStatus(), `${step} ${role}`).toBe(expected === 200 ? to : from);
        }
      }
    }
  });

  it('does not let strangers change an order', async () => {
    for (const [role, from, to] of [
      ['restaurant', 'PLACED', 'ACCEPTED'],
      ['customer', 'PLACED', 'CANCELLED'],
      ['rider', 'READY', 'PICKED_UP'],
    ] as const) {
      await setOrder(from);
      const stranger = await signToken(await createUser(role), role);
      expect((await move(stranger, to)).statusCode, role).toBe(404);
      expect(await currentStatus()).toBe(from);
    }
  });

  it('does not let any rider pick up an unassigned order', async () => {
    await setOrder('READY', null);
    expect((await move(tokens.rider, 'PICKED_UP')).statusCode).toBe(404);
  });

  it('lets only one of a simultaneous accept and cancel win', async () => {
    for (let round = 0; round < 20; round++) {
      await setOrder('PLACED', null);
      await pool.query('DELETE FROM order_status_history');
      const [accept, cancel] = await Promise.all([
        move(tokens.restaurant, 'ACCEPTED'),
        move(tokens.customer, 'CANCELLED'),
      ]);
      expect([accept, cancel].filter((r) => r.statusCode === 200)).toHaveLength(1);
      expect(await currentStatus()).toBe(accept.statusCode === 200 ? 'ACCEPTED' : 'CANCELLED');
      expect(await history()).toHaveLength(1);
    }
  });

  it('rejects an unknown status', async () => {
    const res = await move(tokens.restaurant, 'COOKING');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].field).toBe('status');
  });
});
