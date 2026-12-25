import type { Pool, PoolClient } from 'pg';
import type { CarriedOrder } from '../common/batching.js';

export type CreateOfferResult =
  | { outcome: 'created'; offerId: string }
  | { outcome: 'rider_full' | 'order_unavailable' };

export type AcceptOfferResult =
  | { outcome: 'accepted' | 'already_accepted'; orderId: string }
  | { outcome: 'not_found' | 'expired' | 'order_unavailable' };

export interface AvailableRider {
  id: string;
  timesOffered: number;
  carried: CarriedOrder[];
}

export interface PendingOffer {
  offerId: string;
  orderId: string;
}

// A pending offer reserves a slot, so accepting it can never push the rider over capacity.
const RIDER_LOAD = `(
  (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))
  + (SELECT count(*) FROM offers f
     WHERE f.rider_id = r.id AND f.status = 'PENDING' AND f.expires_at > clock_timestamp())
)`;

export class OfferRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  /** Riders with a free slot, in the given order. */
  async findAvailableRiders(orderId: string, riderIds: string[]): Promise<AvailableRider[]> {
    const { rows } = await this.pool.query<AvailableRider>(
      `SELECT r.id,
              (SELECT count(*)::int FROM offers f WHERE f.order_id = $1 AND f.rider_id = r.id) AS "timesOffered",
              (SELECT coalesce(json_agg(json_build_object(
                        'restaurantId', o.restaurant_id, 'status', o.status,
                        'dropoff', json_build_object('lat', o.dropoff_lat, 'lng', o.dropoff_lng)
                      )), '[]')
               FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP')) AS carried
       FROM unnest($2::uuid[]) WITH ORDINALITY AS candidate (id, position)
       JOIN riders r ON r.id = candidate.id
       WHERE ${RIDER_LOAD} < r.capacity
       ORDER BY candidate.position`,
      [orderId, riderIds],
    );
    return rows;
  }

  async create(orderId: string, riderId: string, ttlMs: number): Promise<CreateOfferResult> {
    return this.inTransaction(async (client) => {
      if (!(await lockWaitingOrder(client, orderId))) return { outcome: 'order_unavailable' };

      await client.query(
        `UPDATE offers SET status = 'EXPIRED'
         WHERE order_id = $1 AND status = 'PENDING' AND expires_at <= clock_timestamp()`,
        [orderId],
      );
      const live = await client.query(
        `SELECT 1 FROM offers WHERE order_id = $1 AND status IN ('PENDING', 'ACCEPTED')`,
        [orderId],
      );
      if (live.rowCount !== 0) return { outcome: 'order_unavailable' };

      await lockRider(client, riderId);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         SELECT $1, r.id, clock_timestamp() + $3 * interval '1 millisecond'
         FROM riders r
         WHERE r.id = $2 AND ${RIDER_LOAD} < r.capacity
         RETURNING id`,
        [orderId, riderId, ttlMs],
      );
      return rows[0] ? { outcome: 'created', offerId: rows[0].id } : { outcome: 'rider_full' };
    });
  }

  async accept(offerId: string, riderId: string): Promise<AcceptOfferResult> {
    return this.inTransaction(async (client) => {
      const found = await client.query<{ order_id: string }>(
        'SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2',
        [offerId, riderId],
      );
      const orderId = found.rows[0]?.order_id;
      if (!orderId) return { outcome: 'not_found' };

      // Same lock order as create(), and the rider lock matters: without it, another order could
      // count this offer as expired and take its slot while this accept is still committing.
      const orderIsWaiting = await lockWaitingOrder(client, orderId);
      await lockRider(client, riderId);
      const { rows } = await client.query<{ status: string; in_time: boolean }>(
        'SELECT status, expires_at > clock_timestamp() AS in_time FROM offers WHERE id = $1',
        [offerId],
      );
      const offer = rows[0]!;
      if (offer.status === 'ACCEPTED') return { outcome: 'already_accepted', orderId };
      if (offer.status === 'EXPIRED' || !offer.in_time) return { outcome: 'expired' };
      if (!orderIsWaiting) return { outcome: 'order_unavailable' };

      await client.query(`UPDATE offers SET status = 'ACCEPTED', accepted_at = clock_timestamp() WHERE id = $1`, [
        offerId,
      ]);
      await client.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [orderId, riderId]);
      return { outcome: 'accepted', orderId };
    });
  }

  async listPending(riderId: string): Promise<PendingOffer[]> {
    const { rows } = await this.pool.query<PendingOffer>(
      `SELECT f.id AS "offerId", f.order_id AS "orderId"
       FROM offers f JOIN orders o ON o.id = f.order_id
       WHERE f.rider_id = $1 AND f.status = 'PENDING' AND f.expires_at > clock_timestamp()
         AND o.status = 'READY'
       ORDER BY f.created_at`,
      [riderId],
    );
    return rows;
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

async function lockWaitingOrder(client: PoolClient, orderId: string): Promise<boolean> {
  const { rows } = await client.query<{ waiting: boolean }>(
    `SELECT status = 'READY' AND rider_id IS NULL AS waiting FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return rows[0]?.waiting ?? false;
}

async function lockRider(client: PoolClient, riderId: string): Promise<void> {
  await client.query('SELECT 1 FROM riders WHERE id = $1 FOR UPDATE', [riderId]);
}
