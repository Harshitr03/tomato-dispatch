import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { signWebhook } from '../common/webhook-signature.js';
import type { CreateActorsResponseDto } from '../dtos/eval.dto.js';
import type { OrderResponseDto } from '../dtos/order.dto.js';
import type { TrackingMessageDto } from '../dtos/tracking.dto.js';
import { http1Fetch } from './http1-fetch.js';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: `http://localhost:${process.env.PORT ?? 3000}` },
    orders: { type: 'string', default: '200' },
    riders: { type: 'string', default: '100' },
    seconds: { type: 'string', default: '60' },
  },
});
const ORDERS = Number(values.orders);
const PLACE_OVER_MS = Number(values.seconds) * 1000;
const GIVE_UP_AFTER_MS = PLACE_OVER_MS + 120_000;
const GIVE_UP_AFTER_PROBLEMS = 20;
const CAPACITY = 2;
const IGNORED_OFFER_RATE = 0.03;
const KITCHEN = { lat: 12.9716, lng: 77.5946 };

const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
if (!webhookSecret) throw new Error('PAYMENT_WEBHOOK_SECRET is required');

const startedAt = performance.now();
const readyAt = new Map<string, number>();
const offeredAfterMs = new Map<string, number>();
const assignedTo = new Map<string, string>();
const delivered = new Set<string>();
const problems: string[] = [];
let ignoredOffers = 0;
const deliveredAt = new Map<string, number>();
const deliveryLagMs: number[] = [];
let streamsFinished = 0;
let locationUpdates = 0;

async function call<T>(method: string, path: string, options: { token?: string; body?: object } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'idempotency-key': randomUUID() };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const response = await http1Fetch(values.url + path, { method, headers, body: JSON.stringify(options.body) });
  if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')} returned ${response.status}`);
  return (await response.json()) as T;
}

async function pay(order: OrderResponseDto): Promise<void> {
  const body = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const signature = signWebhook(webhookSecret!, Buffer.from(body), Math.floor(Date.now() / 1000));
  const response = await http1Fetch(`${values.url}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body,
  });
  if (!response.ok) throw new Error(`webhook returned ${response.status}`);
}

const report = (error: Error) => void problems.push(error.message);
const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)]!;
const between = (min: number, max: number) => min + Math.random() * (max - min);
const nearKitchen = () => ({ lat: KITCHEN.lat + between(-0.02, 0.02), lng: KITCHEN.lng + between(-0.02, 0.02) });
const finished = () =>
  delivered.size === ORDERS ||
  problems.length >= GIVE_UP_AFTER_PROBLEMS ||
  performance.now() - startedAt > GIVE_UP_AFTER_MS;

async function followOrder(orderId: string, token: string): Promise<void> {
  const response = await http1Fetch(`${values.url}/api/orders/${orderId}/track`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(GIVE_UP_AFTER_MS),
  });
  if (!response.ok || !response.body) throw new Error(`track returned ${response.status}`);

  let buffer = '';
  let last: TrackingMessageDto | undefined;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const event of events) {
      last = JSON.parse(event.replace(/^data: /, '')) as TrackingMessageDto;
      if (last.type === 'location') locationUpdates++;
      if (last.status === 'DELIVERED') deliveryLagMs.push(performance.now() - deliveredAt.get(orderId)!);
    }
  }
  if (last?.status !== 'DELIVERED') throw new Error(`stream ended while the order was ${last?.status}`);
  streamsFinished++;
}

async function runOrder(actors: CreateActorsResponseDto): Promise<void> {
  await sleep(Math.random() * PLACE_OVER_MS);
  if (finished()) return;
  const restaurant = pick(actors.restaurants);
  const customer = pick(actors.customers);
  const order = await call<OrderResponseDto>('POST', '/api/orders', {
    token: customer.token,
    body: {
      restaurant_id: restaurant.id,
      items: [{ name: 'Thali', quantity: 1, price: 180.5 }],
      dropoff: nearKitchen(),
    },
  });
  const following = followOrder(order.id, customer.token).catch(report);
  await pay(order);
  for (const status of ['ACCEPTED', 'READY']) {
    if (status === 'READY') readyAt.set(order.id, performance.now());
    await call('POST', `/api/orders/${order.id}/status`, { token: restaurant.token, body: { status } });
  }
  await following;
}

async function runRider(rider: CreateActorsResponseDto['riders'][number]): Promise<void> {
  const carrying = new Set<string>();
  const ignored = new Set<string>();
  const position = nearKitchen();
  let target = KITCHEN;
  let nextPingAt = 0;

  const deliver = async (orderId: string) => {
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      await sleep(between(1_000, 3_000));
      if (status === 'DELIVERED') {
        carrying.delete(orderId);
        deliveredAt.set(orderId, performance.now());
      }
      await call('POST', `/api/orders/${orderId}/status`, { token: rider.token, body: { status } });
      target = status === 'PICKED_UP' ? nearKitchen() : KITCHEN;
    }
    delivered.add(orderId);
  };

  await sleep(Math.random() * 1_000);
  while (!finished()) {
    if (performance.now() >= nextPingAt) {
      nextPingAt = performance.now() + 5_000;
      position.lat += (target.lat - position.lat) * 0.4;
      position.lng += (target.lng - position.lng) * 0.4;
      await call('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: position });
    }
    const { offers } = await call<{ offers: { offer_id: string; order_id: string }[] }>(
      'GET',
      `/api/riders/${rider.id}/offers`,
      { token: rider.token },
    );
    for (const { offer_id, order_id } of offers) {
      if (ignored.has(offer_id)) continue;
      if (!offeredAfterMs.has(order_id)) offeredAfterMs.set(order_id, performance.now() - readyAt.get(order_id)!);
      if (Math.random() < IGNORED_OFFER_RATE) {
        ignored.add(offer_id);
        ignoredOffers++;
        continue;
      }
      await call('POST', `/api/riders/${rider.id}/offers/${offer_id}/accept`, { token: rider.token });
      const previous = assignedTo.get(order_id);
      if (previous) problems.push(`order ${order_id} went to both ${previous} and ${rider.id}`);
      assignedTo.set(order_id, rider.id);
      carrying.add(order_id);
      if (carrying.size > rider.capacity) problems.push(`rider ${rider.id} is carrying ${carrying.size}`);
      deliver(order_id).catch((error: Error) => problems.push(error.message));
    }
    await sleep(500);
  }
}

const percentile = (sorted: number[], p: number) =>
  ((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? NaN) / 1000).toFixed(2);

const actors = await call<CreateActorsResponseDto>('POST', '/api/eval/actors', {
  body: { riders: Number(values.riders), restaurants: 10, customers: 20, near: KITCHEN, rider_capacity: CAPACITY },
});
console.log(`${ORDERS} orders over ${values.seconds}s, ${values.riders} riders carrying up to ${CAPACITY}`);

const progress = setInterval(() => {
  console.log(`  ready ${readyAt.size}, assigned ${assignedTo.size}, delivered ${delivered.size}`);
}, 10_000);
await Promise.all([
  ...Array.from({ length: ORDERS }, () => runOrder(actors).catch(report)),
  ...actors.riders.map((rider) => runRider(rider).catch(report)),
]);
clearInterval(progress);

const waits = [...offeredAfterMs.values()].sort((a, b) => a - b);
console.log(`delivered ${delivered.size}/${ORDERS} in ${Math.round((performance.now() - startedAt) / 1000)}s`);
console.log(`offers ignored on purpose: ${ignoredOffers}`);
console.log(`READY to first offer seen: p50 ${percentile(waits, 0.5)}s, p95 ${percentile(waits, 0.95)}s, max ${percentile(waits, 1)}s`);
deliveryLagMs.sort((a, b) => a - b);
console.log(`live streams that ended with DELIVERED: ${streamsFinished}/${ORDERS}, location updates: ${locationUpdates}`);
console.log(`rider taps delivered to customer sees it: p50 ${percentile(deliveryLagMs, 0.5)}s, max ${percentile(deliveryLagMs, 1)}s`);
console.log(`problems: ${problems.length}`);
for (const problem of problems.slice(0, 10)) console.log(`  ${problem}`);
process.exitCode = problems.length === 0 && streamsFinished === ORDERS ? 0 : 1;
