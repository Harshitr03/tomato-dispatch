import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app.js';
import { signWebhook } from '../src/common/webhook-signature.js';
import { ROLES } from '../src/common/roles.js';
import { app, closeAll, createUser, pool, resetDatabase, services, signToken, TEST_WEBHOOK_SECRET } from './helpers.js';

interface Operation {
  security?: object[];
  'x-roles'?: string[];
  requestBody?: { content: Record<string, { schema: any; example?: unknown }> };
  parameters?: { name: string; in: string; required: boolean; schema: any }[];
  responses: Record<string, { description: string; content?: Record<string, { schema: any }> }>;
}
type Document = { openapi: string; paths: Record<string, Record<string, Operation>>; components: { schemas: any } };

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
let document: Document;
let operations: { method: string; path: string; operation: Operation }[];

const listOperations = (doc: Document) =>
  Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ method: method.toUpperCase(), path, operation })),
  );
const signed = (body: string) => ({
  'content-type': 'application/json',
  'x-signature': signWebhook(TEST_WEBHOOK_SECRET, Buffer.from(body), Math.floor(Date.now() / 1000)),
});
const nameOf = ({ method, path }: { method: string; path: string }) => `${method} ${path}`;

beforeAll(async () => {
  await resetDatabase();
  const res = await app.inject('/docs/json');
  expect(res.statusCode).toBe(200);
  document = res.json();
  operations = listOperations(document);
});
beforeEach(resetDatabase);
afterAll(closeAll);

describe('/docs', () => {
  it('serves an interactive page without a login', async () => {
    const res = await app.inject('/docs/');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect((await app.inject('/docs')).statusCode).toBeLessThan(400);
  });

  it('documents every route in the code, and nothing else', () => {
    const inCode = readdirSync('src/controllers').flatMap((file) =>
      [...readFileSync(`src/controllers/${file}`, 'utf8').matchAll(/\b(?:app|scope)\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)].map(
        ([, method, path]) => `${method!.toUpperCase()} ${path!.replace(/:(\w+)/g, '{$1}')}`,
      ),
    );
    expect(inCode.length).toBeGreaterThan(10);
    expect(operations.map(nameOf).sort()).toEqual(inCode.sort());
  });

  it('leaves the test hook out when it is switched off', async () => {
    const plain = buildApp(services, { evalHooks: false });
    const doc: Document = (await plain.inject('/docs/json')).json();
    await plain.close();
    expect(Object.keys(doc.paths)).not.toContain('/api/eval/actors');
    expect(Object.keys(doc.paths)).toContain('/api/orders');
  });

  it('lists exactly the roles that each route lets in', async () => {
    const users = await Promise.all(ROLES.map(async (role) => [role, await createUser(role)] as const));
    for (const { method, path, operation } of operations) {
      const url = path.replace(/\{\w+\}/g, UNKNOWN_ID);
      const call = async (headers = {}) =>
        (await app.inject({ method: method as 'GET', url, headers })).json().error as
          | { code: string; message: string }
          | undefined;
      if (!operation.security) {
        expect((await call())?.code, nameOf({ method, path })).not.toBe('UNAUTHENTICATED');
        continue;
      }
      expect((await call())?.code, nameOf({ method, path })).toBe('UNAUTHENTICATED');
      const letIn: string[] = [];
      for (const [role, id] of users) {
        const error = await call({ authorization: `Bearer ${await signToken(id, role)}` });
        if (!/^Role '\w+' cannot do this$/.test(error?.message ?? '')) letIn.push(role);
      }
      expect(letIn.sort(), nameOf({ method, path })).toEqual([...operation['x-roles']!].sort());
    }
  });

  it('describes limits, defaults and required fields', () => {
    const nearby = document.paths['/api/riders/nearby']!.get!.parameters!;
    expect(nearby.find((p) => p.name === 'lat')).toMatchObject({ in: 'query', required: true, schema: { type: 'number' } });
    expect(nearby.find((p) => p.name === 'limit')).toMatchObject({ required: false, schema: { default: 10, maximum: 100 } });
    const key = document.paths['/api/orders']!.post!.parameters!.find((p) => p.name.toLowerCase() === 'idempotency-key');
    expect(key).toMatchObject({ in: 'header', required: true });
  });

  it('describes what the API really returns', async () => {
    const seen = new Set<string>();
    const call = async (method: 'GET' | 'POST', template: string, options: {
      params?: Record<string, string>; query?: string; token?: string; payload?: object | string; headers?: object;
    } = {}) => {
      const { params = {}, query = '', token, payload, headers } = options;
      const res = await app.inject({
        method,
        url: template.replace(/\{(\w+)\}/g, (_, name) => params[name]!) + query,
        payload,
        headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
      });
      const label = `${method} ${template} ${res.statusCode}`;
      const documented = document.paths[template]![method.toLowerCase()]!.responses[res.statusCode];
      expect(documented, `${label} ${res.body}`).toBeDefined();
      const media = documented!.content!;
      if (media['application/json']) {
        const { $ref } = media['application/json'].schema;
        const schema = z.fromJSONSchema(document.components.schemas[$ref.split('/').pop()]);
        const result = schema.safeParse(res.json());
        expect(result.error, label).toBeUndefined();
      }
      if (res.statusCode < 300) seen.add(`${method} ${template}`);
      return media['application/json'] ? res.json() : res.body;
    };

    await call('GET', '/health');
    const email = { email: 'a@example.com', password: 'correct-horse' };
    await call('POST', '/api/auth/register', { payload: { role: 'customer', ...email } });
    await call('POST', '/api/auth/register', { payload: { role: 'customer', ...email } });
    await call('POST', '/api/auth/login', { payload: email });
    await call('POST', '/api/auth/login', { payload: { ...email, password: 'wrong-one' } });

    const near = { lat: 12.97, lng: 77.59 };
    const actors = await call('POST', '/api/eval/actors', { payload: { riders: 1, restaurants: 1, customers: 1, near } });
    const [customer, restaurant, rider] = [actors.customers[0], actors.restaurants[0], actors.riders[0]];
    const admin = await signToken(await createUser('admin'), 'admin');

    const order = {
      token: customer.token,
      headers: { 'idempotency-key': 'k' },
      payload: { restaurant_id: restaurant.id, items: [{ name: 'Naan', quantity: 2, price: 40 }], dropoff: near },
    };
    const { id } = await call('POST', '/api/orders', order);
    await call('POST', '/api/orders', { ...order, payload: { ...order.payload, dropoff: { lat: 1, lng: 1 } } });
    await call('POST', '/api/orders', { ...order, headers: {} });
    const params = { id };
    await call('GET', '/api/orders', { token: customer.token });
    await call('GET', '/api/restaurants', { token: customer.token });
    await call('GET', '/api/restaurants/{id}', { params: { id: restaurant.id }, token: customer.token });
    await call('POST', '/api/eval/payments', { token: customer.token, payload: { order_id: '00000000-0000-4000-8000-000000000000' } });
    await call('POST', '/api/eval/kitchen', { token: customer.token, payload: { order_id: id } });
    await call('GET', '/api/orders/{id}', { params, token: customer.token });
    await call('GET', '/api/orders/{id}', { params, token: rider.token });

    const status = '/api/orders/{id}/status';
    await call('POST', status, { params, token: restaurant.token, payload: { status: 'ACCEPTED' } });
    const event = JSON.stringify({ id: 'e1', type: 'payment.succeeded', data: { order_id: id, amount: 80 } });
    await call('POST', '/api/payments/webhook', { payload: event, headers: signed(event) });
    await call('POST', '/api/payments/webhook', { payload: event, headers: { 'content-type': 'application/json' } });
    await call('POST', status, { params, token: restaurant.token, payload: { status: 'ACCEPTED' } });
    await call('POST', '/api/eval/payments', { token: customer.token, payload: { order_id: id } });
    await call('POST', '/api/eval/kitchen', { token: customer.token, payload: { order_id: id } });

    const self = { params: { id: rider.id }, token: rider.token };
    await call('POST', '/api/riders/{id}/location', { ...self, payload: near });
    await call('GET', '/api/riders/nearby', { token: admin, query: '?lat=12.97&lng=77.59' });
    await call('GET', '/api/riders/nearby', { token: admin });
    await services.dispatchService.dispatchOrder(id);
    const { offers } = await call('GET', '/api/riders/{id}/offers', self);
    await call('POST', '/api/riders/{id}/offers/{offerId}/accept', {
      ...self,
      params: { id: rider.id, offerId: offers[0].offer_id },
    });

    await call('POST', '/api/support/ask', { token: customer.token, payload: { question: 'Where is it?' } });
    await call('POST', '/api/support/ask', { token: admin, payload: { question: 'Where is it?' } });
    await pool.query(`UPDATE orders SET paid_at = now() - interval '3 hours'`);
    const delays = await call('GET', '/api/support/delays', { token: admin });
    expect(delays.orders).toHaveLength(1);

    for (const to of ['PICKED_UP', 'DELIVERED']) {
      await call('POST', status, { params, token: rider.token, payload: { status: to } });
    }
    const stream: string = await call('GET', '/api/orders/{id}/track', { params, token: customer.token });
    const message = z.fromJSONSchema(document.components.schemas.TrackingMessage).safeParse(JSON.parse(stream.slice(6)));
    expect(message.error).toBeUndefined();

    expect([...seen].sort()).toEqual(operations.map(nameOf).sort());
  });

  it('gives examples that pass validation', async () => {
    const withExamples = operations.filter(({ operation }) => operation.requestBody);
    for (const { method, path, operation } of withExamples) {
      const { schema, example } = operation.requestBody!.content['application/json']!;
      expect(example, nameOf({ method, path })).toBeDefined();
      const name = schema.$ref.split('/').pop();
      expect(z.fromJSONSchema(document.components.schemas[name]).safeParse(example).error, name).toBeUndefined();
    }
    expect(withExamples.length).toBeGreaterThan(6);
  });
});
