import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { loadConfig } from '../common/config.js';
import type { Location } from '../common/geo.js';
import { createPool } from '../db/pool.js';
import type { CreateActorsResponseDto } from '../dtos/eval.dto.js';
import type { OrderResponseDto } from '../dtos/order.dto.js';
import { TokenService } from '../services/token.service.js';
import { DEMO_RESTAURANTS } from './demo-restaurants.js';
import { http1Fetch } from './http1-fetch.js';

const RIDERS_PER_KITCHEN = 2;
const ACCEPT_AFTER_MS = 4_000;
const COOK_MS = 10_000;
const PING_EVERY_MS = 2_000;
const PINGS_PER_TRIP = 12;

const config = loadConfig();
const { values: args } = parseArgs({ options: { url: { type: 'string', default: `http://localhost:${config.port}` } } });
const pool = createPool(config.databaseUrl);
const tokens = new TokenService(config.jwtSecret);
const kitchens = new Map(DEMO_RESTAURANTS.map((kitchen) => [kitchen.id, kitchen]));

async function call<T>(method: string, path: string, token?: string, body?: object): Promise<T> {
  const request = {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  };
  let response: Response | undefined;
  while (!response) {
    // The dev server restarts on every save, and giving up then would strand an order halfway.
    response = await http1Fetch(`${args.url}${path}`, request).catch(() => undefined);
    if (!response) await sleep(1_000);
  }
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

const move = (orderId: string, status: string, token: string) =>
  call('POST', `/api/orders/${orderId}/status`, token, { status });
const report = (error: Error) => console.error(`  ${error.message}`);

async function cook(orderId: string, restaurantId: string, status: string) {
  const token = await tokens.issue({ id: restaurantId, role: 'restaurant' });
  const { name } = kitchens.get(restaurantId)!;
  if (status === 'PLACED') {
    await sleep(ACCEPT_AFTER_MS);
    await move(orderId, 'ACCEPTED', token);
    console.log(`${name} is cooking order ${orderId.slice(0, 8)}`);
  }
  await sleep(COOK_MS);
  await move(orderId, 'READY', token);
  console.log(`${name} packed order ${orderId.slice(0, 8)}`);
}

async function runKitchens() {
  const started = new Set<string>();
  while (true) {
    const { rows } = await pool.query<{ id: string; restaurant_id: string; status: string }>(
      `SELECT id, restaurant_id, status FROM orders
       WHERE status IN ('PLACED', 'ACCEPTED') AND paid_at > now() - interval '1 hour' AND restaurant_id = ANY($1)`,
      [[...kitchens.keys()]],
    );
    for (const { id, restaurant_id, status } of rows) {
      if (started.has(id)) continue;
      started.add(id);
      cook(id, restaurant_id, status).catch(report);
    }
    await sleep(1_000);
  }
}

async function runRider({ id, token }: { id: string; token: string }, start: Location) {
  let at = start;
  const ping = () => call('POST', `/api/riders/${id}/location`, token, at);
  async function rideTo(to: Location) {
    const from = at;
    for (let step = 1; step <= PINGS_PER_TRIP; step++) {
      await sleep(PING_EVERY_MS);
      const t = step / PINGS_PER_TRIP;
      at = { lat: from.lat + (to.lat - from.lat) * t, lng: from.lng + (to.lng - from.lng) * t };
      await ping();
    }
  }

  while (true) {
    try {
      await ping();
      const { offers } = await call<{ offers: { offer_id: string; order_id: string }[] }>(
        'GET',
        `/api/riders/${id}/offers`,
        token,
      );
      const offer = offers[0];
      if (offer) {
        const path = `/api/riders/${id}/offers/${offer.offer_id}/accept`;
        const order = await call<OrderResponseDto>('POST', path, token);
        console.log(`Rider ${id.slice(0, 8)} took order ${order.id.slice(0, 8)}`);
        const kitchen = kitchens.get(order.restaurant_id);
        if (kitchen) await rideTo({ lat: kitchen.lat, lng: kitchen.lng });
        await move(order.id, 'PICKED_UP', token);
        await rideTo(order.dropoff);
        await move(order.id, 'DELIVERED', token);
        console.log(`Rider ${id.slice(0, 8)} delivered order ${order.id.slice(0, 8)}`);
      }
    } catch (error) {
      report(error as Error);
    }
    await sleep(PING_EVERY_MS);
  }
}

const riders = DEMO_RESTAURANTS.map(async ({ lat, lng }) => {
  const near = { lat, lng };
  const actors = await call<CreateActorsResponseDto>('POST', '/api/eval/actors', undefined, {
    riders: RIDERS_PER_KITCHEN,
    near,
    rider_capacity: 1,
  });
  return actors.riders.map((rider, i) => runRider(rider, { lat: lat + 0.008 * (i ? -1 : 1), lng: lng + 0.009 }));
});
console.log(`Playing ${kitchens.size} kitchens and ${kitchens.size * RIDERS_PER_KITCHEN} riders. Press Ctrl+C to stop.`);
await Promise.all([runKitchens(), ...riders]);
