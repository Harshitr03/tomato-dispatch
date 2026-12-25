import type { Pool } from 'pg';
import { hashPassword } from '../common/password.js';
import type { Role } from '../common/roles.js';
import { DEMO_RESTAURANTS } from './demo-restaurants.js';

export const DEMO_PASSWORD = 'tomato-demo-2026';

const RIDER_ID = '66666666-6666-4666-8666-666666666666';

export const DEMO_ACCOUNTS: { id: string; role: Role; email: string }[] = [
  { id: '55555555-5555-4555-8555-555555555555', role: 'customer', email: 'customer@tomato.example' },
  { id: DEMO_RESTAURANTS[0]!.id, role: 'restaurant', email: 'restaurant@tomato.example' },
  { id: RIDER_ID, role: 'rider', email: 'rider@tomato.example' },
];

/** The password is public, so turning the logins off also locks accounts made earlier. */
export async function seedDemoAccounts(pool: Pool, canLogIn: boolean): Promise<void> {
  const passwordHash = canLogIn ? await hashPassword(DEMO_PASSWORD) : null;
  for (const { id, role, email } of DEMO_ACCOUNTS) {
    await pool.query(
      `INSERT INTO users (id, role, email, password_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET email = $3, password_hash = $4`,
      [id, role, email, passwordHash],
    );
  }
  await pool.query('INSERT INTO riders (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [RIDER_ID]);
}
