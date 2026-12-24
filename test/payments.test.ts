import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  app,
  closeAll,
  createUser,
  pool,
  resetDatabase,
  signToken,
  TEST_WEBHOOK_SECRET,
} from './helpers.js';

const TOTAL = 499.87;
let customerToken: string;
let restaurantToken: string;
let orderId: string;

beforeEach(async () => {
  await resetDatabase();
  customerToken = await signToken(await createUser('customer'), 'customer');
  const restaurantId = await createUser('restaurant');
  restaurantToken = await signToken(restaurantId, 'restaurant');
  await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Kitchen', 12.97, 77.59)`, [
    restaurantId,
  ]);
  const placed = await app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { authorization: `Bearer ${customerToken}`, 'idempotency-key': randomUUID() },
    payload: {
      restaurant_id: restaurantId,
      items: [
        { name: 'Paneer Tikka', quantity: 2, price: 249.5 },
        { name: 'Sauce', quantity: 3, price: 0.29 },
      ],
      dropoff: { lat: 12.98, lng: 77.6 },
    },
  });
  orderId = placed.json().id;
  expect(placed.json()).toMatchObject({ total: TOTAL, payment_status: 'UNPAID' });
});

afterAll(closeAll);

const now = () => Math.floor(Date.now() / 1000);
const event = (overrides: object = {}, data: object = {}) => ({
  id: 'evt_1',
  type: 'payment.succeeded',
  data: { order_id: orderId, amount: TOTAL, ...data },
  ...overrides,
});
const signatureFor = (raw: string, t = now(), secret = TEST_WEBHOOK_SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
const deliver = (raw: string, signature?: string, contentType = 'application/json') =>
  app.inject({
    method: 'POST',
    url: '/api/payments/webhook',
    headers: { 'content-type': contentType, ...(signature === undefined ? {} : { 'x-signature': signature }) },
    payload: raw,
  });
const send = (body: object) => {
  const raw = JSON.stringify(body);
  return deliver(raw, signatureFor(raw));
};
const order = async () =>
  (await app.inject({ url: `/api/orders/${orderId}`, headers: { authorization: `Bearer ${customerToken}` } })).json();
const move = (token: string, status: string) =>
  app.inject({
    method: 'POST',
    url: `/api/orders/${orderId}/status`,
    headers: { authorization: `Bearer ${token}` },
    payload: { status },
  });
const eventCount = async () =>
  Number((await pool.query('SELECT count(*) FROM payment_events')).rows[0].count);

describe('payment gate', () => {
  it('lets the restaurant accept only after payment', async () => {
    const early = await move(restaurantToken, 'ACCEPTED');
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('PAYMENT_REQUIRED');

    const paid = await send(event());
    expect(paid.statusCode).toBe(200);
    expect(paid.json()).toEqual({ received: true, duplicate: false });
    expect(await order()).toMatchObject({ status: 'PLACED', payment_status: 'PAID' });

    expect((await move(restaurantToken, 'ACCEPTED')).statusCode).toBe(200);
  });

  it('still lets an unpaid order be cancelled', async () => {
    expect((await move(customerToken, 'CANCELLED')).statusCode).toBe(200);
  });
});

describe('webhook signature', () => {
  it('rejects missing, malformed, forged and stale signatures', async () => {
    const raw = JSON.stringify(event());
    const valid = signatureFor(raw);
    for (const [name, signature] of [
      ['missing', undefined],
      ['empty', ''],
      ['no timestamp', valid.split(',')[1]],
      ['short digest', `t=${now()},v1=abcd`],
      ['wrong secret', signatureFor(raw, now(), 'wrong')],
      ['another body', signatureFor(`${raw} `)],
      ['timestamp swapped', valid.replace(/^t=\d+/, `t=${now() - 1}`)],
      ['too old', signatureFor(raw, now() - 301)],
      ['from the future', signatureFor(raw, now() + 310)],
    ] as const) {
      const res = await deliver(raw, signature);
      expect(res.statusCode, name).toBe(401);
      expect(res.json().error.code, name).toBe('INVALID_SIGNATURE');
    }
    expect((await order()).payment_status).toBe('UNPAID');
    expect(await eventCount()).toBe(0);
  });

  it('checks the exact bytes received, whatever the spacing or content type', async () => {
    const raw = JSON.stringify(event(), null, 4);
    const res = await deliver(raw, signatureFor(raw), 'text/plain');
    expect(res.statusCode).toBe(200);
    expect((await order()).payment_status).toBe('PAID');
  });

  it('checks the signature before the body', async () => {
    expect((await deliver('{oops', 'nope')).statusCode).toBe(401);
    expect((await deliver('{oops', signatureFor('{oops'))).statusCode).toBe(400);
  });
});

describe('webhook processing', () => {
  it('processes a repeated event once', async () => {
    await send(event());
    const { rows: before } = await pool.query('SELECT paid_at FROM orders');
    const again = await send(event());

    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ received: true, duplicate: true });
    expect((await pool.query('SELECT paid_at FROM orders')).rows).toEqual(before);
    expect(await eventCount()).toBe(1);
  });

  it('processes an event once when 20 copies arrive together', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => send(event())));
    expect(results.map((r) => r.statusCode)).toEqual(Array(20).fill(200));
    expect(results.filter((r) => !r.json().duplicate)).toHaveLength(1);
    expect(await eventCount()).toBe(1);
  });

  it('handles different events for one order arriving together', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => send(event({ id: `evt_${i}` }))));
    expect(results.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    expect(await eventCount()).toBe(10);
  });

  it.each([1, 499.86, 49987])('rejects an amount of %s and leaves the order unpaid', async (amount) => {
    const res = await send(event({}, { amount }));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('AMOUNT_MISMATCH');
    expect((await order()).payment_status).toBe('UNPAID');
    expect(await eventCount()).toBe(0);
  });

  it('does not use up the event id when the order is unknown', async () => {
    expect((await send(event({}, { order_id: randomUUID() }))).statusCode).toBe(404);
    expect((await send(event())).json()).toEqual({ received: true, duplicate: false });
  });

  it('records payment for a cancelled order without reviving it', async () => {
    await move(customerToken, 'CANCELLED');
    expect((await send(event())).statusCode).toBe(200);
    expect(await order()).toMatchObject({ status: 'CANCELLED', payment_status: 'PAID' });
  });

  it('acknowledges event types it does not handle', async () => {
    const res = await send({ id: 'evt_x', type: 'payment.failed', data: {} });
    expect(res.statusCode).toBe(200);
    expect((await order()).payment_status).toBe('UNPAID');
  });

  it.each([
    ['a missing id', { id: undefined }, 'id'],
    ['a malformed order id', { data: { order_id: 'x', amount: 1 } }, 'data.order_id'],
    ['a text amount', { data: { order_id: randomUUID(), amount: '1' } }, 'data.amount'],
  ])('rejects %s', async (_name, overrides, field) => {
    const res = await send(event(overrides));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].field).toBe(field);
  });
});
