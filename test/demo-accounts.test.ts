import { afterAll, beforeEach, expect, it } from 'vitest';
import { DEMO_ACCOUNTS, DEMO_PASSWORD, seedDemoAccounts } from '../src/scripts/demo-accounts.js';
import { app, closeAll, pool, resetDatabase } from './helpers.js';

const logIn = async (email: string) => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: DEMO_PASSWORD } });
  return { status: res.statusCode, role: res.json().role };
};

beforeEach(resetDatabase);
afterAll(closeAll);

it('makes a login for each demo role, however often it runs', async () => {
  await seedDemoAccounts(pool, true);
  await seedDemoAccounts(pool, true);
  for (const { email, role } of DEMO_ACCOUNTS) expect(await logIn(email)).toEqual({ status: 200, role });
});

it('locks the logins once the test hooks are off', async () => {
  await seedDemoAccounts(pool, true);
  await seedDemoAccounts(pool, false);
  for (const { email } of DEMO_ACCOUNTS) expect((await logIn(email)).status).toBe(401);
});
