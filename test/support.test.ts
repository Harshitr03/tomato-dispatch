import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ChatReply } from '../src/ai/chat-model.js';
import { buildApp } from '../src/app.js';
import { createServices } from '../src/services.js';
import {
  app,
  closeAll,
  createUser,
  pool,
  redis,
  resetDatabase,
  serviceOptions,
  services,
  signToken,
  supportOptions,
} from './helpers.js';

const KITCHEN = { lat: 12.9716, lng: 77.5946 };
const north = (metres: number) => ({ lat: KITCHEN.lat + metres / 111_195, lng: KITCHEN.lng });

type Step = (messages: ChatMessage[]) => ChatReply | Promise<ChatReply>;
let script: Step[] = [];
let conversations: ChatMessage[][] = [];
const callTool = (...names: string[]): Step => () => ({
  content: '',
  toolCalls: names.map((name, i) => ({ id: `call-${i}`, name })),
});
const say = (content: string): Step => () => ({ content, toolCalls: [] });
const chatModel = {
  async chat(messages: ChatMessage[], _tools: unknown, signal: AbortSignal): Promise<ChatReply> {
    conversations.push(structuredClone(messages));
    const step = script.shift();
    if (!step) throw new Error('Script ran out');
    return Promise.race([
      step(messages),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ]);
  },
};
const aiServices = createServices({ ...serviceOptions, chatModel });
const aiApp = buildApp(aiServices, { evalHooks: false });

let customerId: string;
let restaurantId: string;
let riderId: string;
let orderId: string;

async function createOrder(customer = customerId, paidMinutesAgo: number | null = 1) {
  const { lat, lng } = north(3000);
  const { rows } = await pool.query(
    `INSERT INTO orders (customer_id, restaurant_id, status, total_paise, dropoff_lat, dropoff_lng,
                         idempotency_key, request_hash, created_at, paid_at)
     VALUES ($1, $2, 'PLACED', 8000, $3, $4, gen_random_uuid(), '',
             now() - coalesce($5::int, 1) * interval '1 minute', now() - $5::int * interval '1 minute')
     RETURNING id`,
    [customer, restaurantId, lat, lng, paidMinutesAgo],
  );
  await pool.query(
    `INSERT INTO order_items (order_id, line_no, name, quantity, price_paise) VALUES ($1, 1, 'Naan', 2, 4000)`,
    [rows[0].id],
  );
  return rows[0].id as string;
}

beforeAll(async () => {
  await aiApp.ready();
});
beforeEach(async () => {
  await resetDatabase();
  script = [];
  conversations = [];
  supportOptions.aiTimeoutMs = 5_000;
  customerId = await createUser('customer');
  restaurantId = await createUser('restaurant');
  riderId = await createUser('rider');
  await pool.query(`INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, 'Secret Kitchen', $2, $3)`, [
    restaurantId,
    KITCHEN.lat,
    KITCHEN.lng,
  ]);
  orderId = await createOrder();
});
afterAll(async () => {
  await aiApp.close();
  await aiServices.close();
  await closeAll();
});

const request = async (target: typeof app, user: string, role: string, method: 'GET' | 'POST', url: string, payload?: object) =>
  target.inject({ method, url, payload, headers: { authorization: `Bearer ${await signToken(user, role)}` } });
const ask = (target: typeof app, body: object = {}, user = customerId, role = 'customer') =>
  request(target, user, role, 'POST', '/api/support/ask', { question: 'Where is my order?', ...body });
const move = async (user: string, role: string, status: string) => {
  const res = await request(app, user, role, 'POST', `/api/orders/${orderId}/status`, { status });
  expect(res.statusCode, res.body).toBe(200);
};
const assign = async () => {
  await services.riderLocations.save(riderId, KITCHEN);
  await services.dispatchService.dispatchOrder(orderId);
  const { rows } = await pool.query('SELECT id FROM offers WHERE rider_id = $1', [riderId]);
  const res = await request(app, riderId, 'rider', 'POST', `/api/riders/${riderId}/offers/${rows[0].id}/accept`);
  expect(res.statusCode, res.body).toBe(200);
};

describe('POST /api/support/ask without AI', () => {
  it('follows the real status at every step', async () => {
    const answer = async () => (await ask(app, { order_id: orderId })).json();
    expect(await answer()).toMatchObject({
      order_id: orderId,
      status: 'PLACED',
      source: 'template',
      answer: expect.stringContaining('waiting for the restaurant to accept'),
      delay: { late: false, minutes_late: 0, reasons: [] },
    });
    await move(restaurantId, 'restaurant', 'ACCEPTED');
    expect((await answer()).answer).toContain('being prepared');
    await move(restaurantId, 'restaurant', 'READY');
    expect((await answer()).answer).toContain('looking for a rider');
    await assign();
    expect((await answer()).answer).toContain('rider has been assigned');
    await move(riderId, 'rider', 'PICKED_UP');
    expect((await answer()).answer).toContain('on its way');
    await move(riderId, 'rider', 'DELIVERED');
    expect(await answer()).toMatchObject({
      status: 'DELIVERED',
      eta_minutes: null,
      answer: expect.stringContaining('has been delivered'),
    });
  });

  it('explains a cancelled order and an unpaid one', async () => {
    const unpaid = await createOrder(customerId, null);
    expect((await ask(app, { order_id: unpaid })).json().answer).toContain('waiting for payment');
    await move(customerId, 'customer', 'CANCELLED');
    expect((await ask(app, { order_id: orderId })).json()).toMatchObject({
      status: 'CANCELLED',
      answer: expect.stringContaining('cancelled'),
    });
  });

  it('explains why an order is late', async () => {
    const late = await createOrder(customerId, 30);
    const body = (await ask(app, { order_id: late, question: 'Why is it late?' })).json();
    expect(body.delay).toEqual({
      late: true,
      minutes_late: 23,
      primary_reason: 'RESTAURANT_SLOW_TO_ACCEPT',
      reasons: [{ code: 'RESTAURANT_SLOW_TO_ACCEPT', minutes_over: 25 }],
    });
    expect(body.answer).toContain('23 minutes late');
    expect(body.answer).toContain('restaurant is taking longer than usual to accept');
  });

  it('corrects someone who wrongly thinks the order is late', async () => {
    const body = (await ask(app, { question: 'Why is it late?' })).json();
    expect(body.answer).toContain('not running late');
  });

  it('uses the newest active order when none is named', async () => {
    const newest = await createOrder();
    await pool.query(`UPDATE orders SET created_at = now() - interval '1 hour' WHERE id = $1`, [orderId]);
    expect((await ask(app)).json().order_id).toBe(newest);
    await pool.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = $1`, [newest]);
    expect((await ask(app)).json().order_id).toBe(orderId);
  });

  it('uses an order id written in the question', async () => {
    await createOrder();
    expect((await ask(app, { question: `Where is ${orderId}?` })).json().order_id).toBe(orderId);
  });

  it("hides other people's orders", async () => {
    const stranger = await createUser('customer');
    expect((await ask(app, { order_id: orderId }, stranger)).statusCode).toBe(404);
    expect((await ask(app, { question: `Where is ${orderId}?` }, stranger)).statusCode).toBe(404);
    expect((await ask(app, {}, stranger)).json().error.code).toBe('ORDER_NOT_FOUND');
    expect((await ask(app, { order_id: orderId }, await createUser('admin'), 'admin')).statusCode).toBe(200);
  });

  it('rejects bad requests', async () => {
    expect((await ask(app, { question: ' ' })).statusCode).toBe(400);
    expect((await ask(app, { question: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await ask(app, { order_id: 'nope' })).statusCode).toBe(400);
    expect((await ask(app, {}, await createUser('admin'), 'admin')).json().error.code).toBe('ORDER_ID_REQUIRED');
    expect((await app.inject({ method: 'POST', url: '/api/support/ask', payload: {} })).statusCode).toBe(401);
  });
});

describe('POST /api/support/ask with AI', () => {
  it('answers from what the tools returned', async () => {
    script = [callTool('get_order_status'), say('Your order is waiting for the restaurant to accept it.')];
    const body = (await ask(aiApp)).json();
    expect(body).toMatchObject({
      source: 'ai',
      status: 'PLACED',
      tools_used: ['get_order_status'],
      answer: 'Your order is waiting for the restaurant to accept it.',
    });
    const result = conversations[1]!.find((m) => m.role === 'tool')!;
    expect(JSON.parse(result.content)).toMatchObject({ status: 'PLACED', payment: 'PAID', is_late: false });
  });

  it('never sends ids, names or positions to the model', async () => {
    await move(restaurantId, 'restaurant', 'ACCEPTED');
    await move(restaurantId, 'restaurant', 'READY');
    await assign();
    script = [callTool('get_order_status', 'get_delay_report'), say('Your order is ready.')];
    expect((await ask(aiApp, { question: `Where is ${orderId}?` })).json().source).toBe('ai');
    const sent = JSON.stringify(conversations);
    for (const secret of [orderId, customerId, restaurantId, riderId, 'Secret Kitchen', '12.97', '77.59']) {
      expect(sent).not.toContain(secret);
    }
  });

  it.each<[string, () => Step[]]>([
    ['invents a status', () => [callTool('get_order_status'), say('Your order has been delivered.')]],
    ['invents an ETA', () => [callTool('get_order_status'), say('It will arrive in 3 minutes.')]],
    ['answers without looking the order up', () => [say('Your order is with the restaurant.')]],
    ['calls only a tool that does not exist', () => [callTool('refund_order'), say('All good.')]],
    ['never stops calling tools', () => Array.from({ length: 20 }, () => callTool('get_order_status'))],
    ['is down', () => [() => { throw new Error('Workers AI returned 429'); }]],
  ])('falls back to the template when the model %s', async (_name, steps) => {
    script = steps();
    const res = await ask(aiApp);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      source: 'template',
      status: 'PLACED',
      answer: expect.stringContaining('waiting for the restaurant to accept'),
    });
    expect(conversations.length).toBeLessThanOrEqual(4);
  });

  it('gives up on a slow model', async () => {
    supportOptions.aiTimeoutMs = 50;
    script = [() => new Promise<never>(() => {})];
    expect((await ask(aiApp)).json().source).toBe('template');
  });

  it('drops the AI answer if the order moved on while it was being written', async () => {
    script = [
      callTool('get_order_status'),
      async () => {
        await move(restaurantId, 'restaurant', 'ACCEPTED');
        return { content: 'Your order is waiting for the restaurant to accept it.', toolCalls: [] };
      },
    ];
    expect((await ask(aiApp)).json()).toMatchObject({
      source: 'template',
      status: 'ACCEPTED',
      answer: expect.stringContaining('being prepared'),
    });
  });
});

describe('GET /api/support/delays', () => {
  const delays = async (query = '') =>
    request(app, await createUser('admin'), 'admin', 'GET', `/api/support/delays${query}`);

  it('lists late orders, worst first, and counts the main reasons', async () => {
    const slow = await createOrder(customerId, 30);
    const slower = await createOrder(customerId, 60);
    await createOrder(customerId, null);
    const kitchen = await createOrder(customerId, 50);
    await pool.query(`UPDATE orders SET status = 'ACCEPTED' WHERE id = $1`, [kitchen]);
    await pool.query(
      `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, created_at)
       VALUES ($1, 'PLACED', 'ACCEPTED', $2, now() - interval '49 minutes')`,
      [kitchen, restaurantId],
    );

    const body = (await delays()).json();
    expect(body.active_orders).toBe(4);
    expect(body.late_orders).toBe(3);
    expect(body.by_reason).toEqual({ RESTAURANT_SLOW_TO_ACCEPT: 2, KITCHEN_SLOW: 1 });
    expect(body.orders.map((o: { order_id: string }) => o.order_id)).toEqual([slower, kitchen, slow]);
    expect(body.orders[1]).toMatchObject({ status: 'ACCEPTED', primary_reason: 'KITCHEN_SLOW' });

    const limited = (await delays('?limit=1')).json();
    expect(limited.late_orders).toBe(3);
    expect(limited.orders).toHaveLength(1);
  });

  it('records when a rider accepted, so a slow pickup is blamed on the rider', async () => {
    await move(restaurantId, 'restaurant', 'ACCEPTED');
    await move(restaurantId, 'restaurant', 'READY');
    await assign();
    await pool.query(`UPDATE orders SET paid_at = now() - interval '90 minutes' WHERE id = $1`, [orderId]);
    await pool.query(`UPDATE order_status_history SET created_at = now() - interval '88 minutes' WHERE to_status = 'ACCEPTED'`);
    await pool.query(`UPDATE order_status_history SET created_at = now() - interval '75 minutes' WHERE to_status = 'READY'`);
    const { rowCount } = await pool.query(
      `UPDATE offers SET accepted_at = accepted_at - interval '74 minutes' WHERE accepted_at IS NOT NULL`,
    );
    expect(rowCount).toBe(1);
    expect((await delays()).json().by_reason).toEqual({ RIDER_SLOW_TO_PICKUP: 1 });
    await redis.flushdb();
    expect((await delays()).json().by_reason).toEqual({ RIDER_OFFLINE: 1 });
  });

  it('is for admins only', async () => {
    expect((await request(app, customerId, 'customer', 'GET', '/api/support/delays')).statusCode).toBe(403);
    expect((await delays('?limit=0')).statusCode).toBe(400);
  });
});

describe('the daily AI allowance', () => {
  it('switches one user to template answers without touching others', async () => {
    const limited = createServices({
      ...serviceOptions,
      chatModel,
      rateLimits: { ...serviceOptions.rateLimits, support_ai: { burst: 1, perMinute: 0.01 } },
    });
    const limitedApp = buildApp(limited, { evalHooks: false });
    const good = [callTool('get_order_status'), say('Your order has been placed.')];
    script = [...good, ...good];

    expect((await ask(limitedApp)).json().source).toBe('ai');
    const second = await ask(limitedApp);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ source: 'template', status: 'PLACED' });

    const other = await createUser('customer');
    await createOrder(other);
    expect((await ask(limitedApp, {}, other)).json().source).toBe('ai');
    await limitedApp.close();
    await limited.close();
  });
});
