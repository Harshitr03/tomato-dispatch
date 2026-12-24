import type { Pool } from 'pg';
import type { Role } from '../common/roles.js';

export interface NewUser {
  email: string;
  passwordHash: string;
  role: Role;
  restaurant?: { name: string; location: { lat: number; lng: number } };
}

export interface User {
  id: string;
  role: Role;
  passwordHash: string | null;
}

export class UserRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  /** Returns null when the email is already registered. */
  async create(user: NewUser): Promise<User | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [user.email, user.passwordHash, user.role],
      );
      const saved = rows[0];
      if (!saved) {
        await client.query('ROLLBACK');
        return null;
      }
      if (user.role === 'rider') {
        await client.query('INSERT INTO riders (id) VALUES ($1)', [saved.id]);
      }
      if (user.restaurant) {
        const { name, location } = user.restaurant;
        await client.query('INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, $2, $3, $4)', [
          saved.id,
          name,
          location.lat,
          location.lng,
        ]);
      }
      await client.query('COMMIT');
      return { id: saved.id, role: user.role, passwordHash: user.passwordHash };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async createTestRiders(count: number, capacity: number): Promise<string[]> {
    return this.createTestUsers(
      `WITH created AS (
         INSERT INTO users (role) SELECT 'rider' FROM generate_series(1, $1) RETURNING id
       )
       INSERT INTO riders (id, capacity) SELECT id, $2 FROM created RETURNING id`,
      [count, capacity],
    );
  }

  async createTestRestaurants(count: number, at: { lat: number; lng: number }): Promise<string[]> {
    return this.createTestUsers(
      `WITH created AS (
         INSERT INTO users (role) SELECT 'restaurant' FROM generate_series(1, $1) RETURNING id
       )
       INSERT INTO restaurants (id, name, lat, lng) SELECT id, 'Test restaurant', $2, $3 FROM created RETURNING id`,
      [count, at.lat, at.lng],
    );
  }

  async createTestCustomers(count: number): Promise<string[]> {
    return this.createTestUsers(
      `INSERT INTO users (role) SELECT 'customer' FROM generate_series(1, $1) RETURNING id`,
      [count],
    );
  }

  private async createTestUsers(sql: string, params: number[]): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(sql, params);
    return rows.map((row) => row.id);
  }

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query<User>(
      `SELECT id, role, password_hash AS "passwordHash" FROM users WHERE email = $1`,
      [email],
    );
    return rows[0] ?? null;
  }
}
