import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeAll, createUser, pool, resetDatabase, signToken } from './helpers.js';

beforeEach(resetDatabase);
afterAll(closeAll);

const PASSWORD = 'correct-horse';
const post = (url: string, payload: object, headers = {}) =>
  app.inject({ method: 'POST', url, payload, headers });
const register = (overrides = {}) =>
  post('/api/auth/register', { role: 'customer', email: 'a@example.com', password: PASSWORD, ...overrides });
const login = (email: string, password: string) => post('/api/auth/login', { email, password });
const kitchen = { role: 'restaurant', name: 'Kitchen', location: { lat: 12.97, lng: 77.59 } };

const orderFor = (restaurantId: string) => ({
  restaurant_id: restaurantId,
  items: [{ name: 'Naan', quantity: 1, price: 40 }],
  dropoff: { lat: 12.98, lng: 77.6 },
});
const placeOrder = (authorization: string | undefined, payload: object) =>
  post('/api/orders', payload, {
    'idempotency-key': randomUUID(),
    ...(authorization === undefined ? {} : { authorization }),
  });

describe('register and login', () => {
  it('returns the same account on login, ignoring email case', async () => {
    const registered = await register();
    expect(registered.statusCode).toBe(201);
    expect(registered.json()).toEqual({
      id: expect.any(String),
      role: 'customer',
      token: expect.any(String),
    });

    const loggedIn = await login('A@Example.com', PASSWORD);
    expect(loggedIn.statusCode).toBe(200);
    expect(loggedIn.json()).toMatchObject({ id: registered.json().id, role: 'customer' });
  });

  it('never stores the plain password', async () => {
    await register();
    const { rows } = await pool.query('SELECT password_hash FROM users');
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(rows[0].password_hash).not.toContain(PASSWORD);
  });

  it('allows an email once, even when registered twice at the same moment', async () => {
    const results = await Promise.all([register(), register({ email: 'A@example.com' })]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    await register();
    const wrong = await login('a@example.com', 'wrong-password');
    const unknown = await login('nobody@example.com', PASSWORD);

    expect([wrong.statusCode, unknown.statusCode]).toEqual([401, 401]);
    const strip = (r: typeof wrong) => ({ ...r.json().error, request_id: null });
    expect(strip(wrong)).toEqual(strip(unknown));
  });

  it('refuses to log in an account that has no password', async () => {
    await pool.query(`INSERT INTO users (email, role) VALUES ('nopass@example.com', 'customer')`);
    expect((await login('nopass@example.com', PASSWORD)).statusCode).toBe(401);
  });

  it.each([
    ['the admin role', { role: 'admin' }, 'role'],
    ['a short password', { password: 'short' }, 'password'],
    ['a malformed email', { email: 'nope' }, 'email'],
    ['a restaurant without a location', { role: 'restaurant', name: 'Kitchen' }, 'location'],
  ])('rejects registering with %s', async (_name, overrides, field) => {
    const res = await register(overrides);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].field).toBe(field);
  });

  it('lets a registered customer order from a registered restaurant', async () => {
    const customer = (await register()).json();
    const restaurant = (await register({ ...kitchen, email: 'k@example.com' })).json();

    const res = await placeOrder(`Bearer ${customer.token}`, orderFor(restaurant.id));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ customer_id: customer.id, restaurant_id: restaurant.id });
  });
});

describe('guarding POST /api/orders', () => {
  it('rejects missing, malformed, forged, expired and unsigned tokens', async () => {
    const id = await createUser('customer');
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'none' })}.${encode({ sub: id, role: 'customer', exp: 9999999999 })}.`;
    const forged = await signToken(id, 'customer', { secret: 'another-secret-that-is-32-characters-long' });
    const expired = await signToken(id, 'customer', { expiresAt: 1 });
    const unknownRole = await signToken(id, 'superuser');

    for (const header of [
      undefined,
      'Bearer',
      'Bearer garbage',
      `Basic ${await signToken(id, 'customer')}`,
      `Bearer ${unsigned}`,
      `Bearer ${forged}`,
      `Bearer ${expired}`,
      `Bearer ${unknownRole}`,
    ]) {
      const res = await placeOrder(header, {});
      expect(res.statusCode, header).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHENTICATED');
      expect(res.headers['www-authenticate']).toBe('Bearer');
    }
  });

  it.each(['restaurant', 'rider', 'admin'])('forbids a %s from placing orders', async (role) => {
    const token = await signToken(await createUser(role), role);
    const res = await placeOrder(`Bearer ${token}`, {});
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
  });

  it('ignores a customer_id sent in the body', async () => {
    const customer = (await register()).json();
    const restaurant = (await register({ ...kitchen, email: 'k@example.com' })).json();
    const victim = await createUser('customer');

    const res = await placeOrder(`Bearer ${customer.token}`, {
      ...orderFor(restaurant.id),
      customer_id: victim,
    });
    expect(res.json().customer_id).toBe(customer.id);
  });
});
