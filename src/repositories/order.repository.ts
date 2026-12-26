import type { Pool } from 'pg';
import type { Pickup } from '../common/batching.js';
import type { OrderProgress } from '../common/delay.js';
import type { Location } from '../common/geo.js';
import type { OrderStatus } from '../common/order-status.js';

export interface NewOrder {
  idempotencyKey: string;
  requestHash: string;
  customerId: string;
  restaurantId: string;
  status: OrderStatus;
  totalPaise: number;
  dropoff: { lat: number; lng: number };
  items: { name: string; quantity: number; pricePaise: number }[];
}

export interface Order extends NewOrder {
  id: string;
  riderId: string | null;
  paidAt: Date | null;
  createdAt: Date;
}

export interface TrackedOrder {
  status: OrderStatus;
  riderId: string | null;
  pickup: Location;
  dropoff: Location;
  acceptedAt: Date | null;
}

const SELECT_ORDER = `
  SELECT o.*,
         (SELECT json_agg(json_build_object(
                   'name', i.name, 'quantity', i.quantity, 'pricePaise', i.price_paise
                 ) ORDER BY i.line_no)
          FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o`;

// A check this late is treated as lost.
const OVERDUE_AFTER_MS = 30_000;

const IS_WAITING = `
  o.status = 'READY' AND o.rider_id IS NULL AND NOT EXISTS (
    SELECT 1 FROM offers f
    WHERE f.order_id = o.id AND f.status = 'PENDING' AND f.expires_at > clock_timestamp()
  )`;

const SELECT_PROGRESS = `
  SELECT o.id, o.status, o.rider_id AS "riderId", o.total_paise AS "totalPaise",
         json_build_object('lat', r.lat, 'lng', r.lng) AS pickup,
         json_build_object('lat', o.dropoff_lat, 'lng', o.dropoff_lng) AS dropoff,
         o.created_at AS "placedAt", o.paid_at AS "paidAt", h.*, f.*
  FROM orders o
  JOIN restaurants r ON r.id = o.restaurant_id
  LEFT JOIN LATERAL (
    SELECT max(created_at) FILTER (WHERE to_status = 'ACCEPTED') AS "acceptedAt",
           max(created_at) FILTER (WHERE to_status = 'READY') AS "readyAt",
           max(created_at) FILTER (WHERE to_status = 'PICKED_UP') AS "pickedUpAt",
           max(created_at) FILTER (WHERE to_status = 'DELIVERED') AS "deliveredAt"
    FROM order_status_history WHERE order_id = o.id
  ) h ON true
  LEFT JOIN LATERAL (
    SELECT max(accepted_at) AS "assignedAt",
           count(*) FILTER (WHERE status <> 'ACCEPTED' AND expires_at <= clock_timestamp())::int AS "missedOffers"
    FROM offers WHERE order_id = o.id
  ) f ON true`;

const OWNER_COLUMN = { customer: 'customer_id', restaurant: 'restaurant_id', rider: 'rider_id' } as const;

export interface OrderOwner {
  role: keyof typeof OWNER_COLUMN;
  id: string;
}

export interface OrderPage {
  statuses?: OrderStatus[];
  /** Id of the last order on the page before. */
  cursor?: string;
  limit: number;
}

interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  paid_at: Date | null;
  status: OrderStatus;
  total_paise: number;
  dropoff_lat: number;
  dropoff_lng: number;
  idempotency_key: string;
  request_hash: string;
  created_at: Date;
  items: Order['items'];
}

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    customerId: row.customer_id,
    restaurantId: row.restaurant_id,
    riderId: row.rider_id,
    paidAt: row.paid_at,
    status: row.status,
    totalPaise: row.total_paise,
    dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng },
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    createdAt: row.created_at,
    items: row.items,
  };
}

export interface OrderNeedingRider extends Pickup {
  waitedMs: number;
  /** Null when no rider is deciding right now. */
  offerEndsInMs: number | null;
}

export class OrderRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  /** Returns null when this customer already used the idempotency key. */
  async create(order: NewOrder): Promise<Order | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO orders (customer_id, restaurant_id, status, total_paise, dropoff_lat, dropoff_lng,
                             idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (customer_id, idempotency_key) DO NOTHING
         RETURNING id, created_at`,
        [
          order.customerId,
          order.restaurantId,
          order.status,
          order.totalPaise,
          order.dropoff.lat,
          order.dropoff.lng,
          order.idempotencyKey,
          order.requestHash,
        ],
      );
      const saved = rows[0];
      if (!saved) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query(
        `INSERT INTO order_items (order_id, line_no, name, quantity, price_paise)
         SELECT $1, line_no, name, quantity, price_paise
         FROM unnest($2::text[], $3::int[], $4::int[])
           WITH ORDINALITY AS item (name, quantity, price_paise, line_no)`,
        [
          saved.id,
          order.items.map((i) => i.name),
          order.items.map((i) => i.quantity),
          order.items.map((i) => i.pricePaise),
        ],
      );
      await client.query('COMMIT');
      return { ...order, id: saved.id, riderId: null, paidAt: null, createdAt: saved.created_at };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async findByIdempotencyKey(customerId: string, idempotencyKey: string): Promise<Order | null> {
    const { rows } = await this.pool.query<OrderRow>(
      `${SELECT_ORDER} WHERE o.customer_id = $1 AND o.idempotency_key = $2`,
      [customerId, idempotencyKey],
    );
    return rows[0] ? toOrder(rows[0]) : null;
  }

  async findById(id: string): Promise<Order | null> {
    const { rows } = await this.pool.query<OrderRow>(`${SELECT_ORDER} WHERE o.id = $1`, [id]);
    return rows[0] ? toOrder(rows[0]) : null;
  }

  /** Newest first. A cursor that is not one of the owner's orders gives an empty page. */
  async findPage(owner: OrderOwner, { statuses, cursor, limit }: OrderPage): Promise<Order[]> {
    const column = OWNER_COLUMN[owner.role];
    const { rows } = await this.pool.query<OrderRow>(
      `${SELECT_ORDER}
       WHERE o.${column} = $1
         AND ($2::text[] IS NULL OR o.status = ANY($2))
         AND ($3::uuid IS NULL OR (o.created_at, o.id) < (
           SELECT c.created_at, c.id FROM orders c WHERE c.id = $3 AND c.${column} = $1
         ))
       ORDER BY o.created_at DESC, o.id DESC LIMIT $4`,
      [owner.id, statuses ?? null, cursor ?? null, limit],
    );
    return rows.map(toOrder);
  }

  /** Where to collect the order, or null unless it is READY with no rider and no live offer. */
  async findNeedingRider(id: string): Promise<OrderNeedingRider | null> {
    const { rows } = await this.pool.query<OrderNeedingRider>(
      `SELECT r.id AS "restaurantId", r.lat, r.lng,
              json_build_object('lat', o.dropoff_lat, 'lng', o.dropoff_lng) AS dropoff,
              extract(epoch FROM clock_timestamp() - coalesce(
                (SELECT max(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'READY'),
                o.created_at
              ))::float8 * 1000 AS "waitedMs",
              (SELECT extract(epoch FROM f.expires_at - clock_timestamp())::float8 * 1000 FROM offers f
               WHERE f.order_id = o.id AND f.status = 'PENDING' AND f.expires_at > clock_timestamp()) AS "offerEndsInMs"
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1 AND o.status = 'READY' AND o.rider_id IS NULL`,
      [id],
    );
    return rows[0] ?? null;
  }

  async findTracked(id: string): Promise<TrackedOrder | null> {
    const { rows } = await this.pool.query(
      `SELECT o.status, o.rider_id, o.dropoff_lat, o.dropoff_lng, r.lat, r.lng,
              (SELECT min(h.created_at) FROM order_status_history h
               WHERE h.order_id = o.id AND h.to_status = 'ACCEPTED') AS accepted_at
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      status: row.status,
      riderId: row.rider_id,
      pickup: { lat: row.lat, lng: row.lng },
      dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng },
      acceptedAt: row.accepted_at,
    };
  }

  async findProgress(id: string): Promise<OrderProgress | null> {
    const { rows } = await this.pool.query<OrderProgress>(`${SELECT_PROGRESS} WHERE o.id = $1`, [id]);
    return rows[0] ?? null;
  }

  async findActiveProgress(limit: number): Promise<OrderProgress[]> {
    const { rows } = await this.pool.query<OrderProgress>(
      `${SELECT_PROGRESS}
       WHERE o.status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP') AND o.paid_at IS NOT NULL
       ORDER BY o.paid_at LIMIT $1`,
      [limit],
    );
    return rows;
  }

  /** The customer's newest active order, or their newest order if none is active. */
  async findCurrentId(customerId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM orders WHERE customer_id = $1
       ORDER BY status IN ('DELIVERED', 'CANCELLED'), created_at DESC LIMIT 1`,
      [customerId],
    );
    return rows[0]?.id ?? null;
  }

  async findWaitingIds(limit: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT o.id FROM orders o WHERE ${IS_WAITING} ORDER BY o.created_at LIMIT $1`,
      [limit],
    );
    return rows.map((row) => row.id);
  }

  async recordNextCheck(id: string, afterMs: number): Promise<void> {
    await this.pool.query(
      `UPDATE orders SET dispatch_due_at = clock_timestamp() + $2 * interval '1 millisecond'
       WHERE id = $1 AND status = 'READY' AND rider_id IS NULL`,
      [id, afterMs + OVERDUE_AFTER_MS],
    );
  }

  /** Waiting orders whose check never ran. Each is given to one caller only, and again later if it stays waiting. */
  async claimOverdue(limit: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `UPDATE orders SET dispatch_due_at = clock_timestamp() + $2 * interval '1 millisecond'
       WHERE id IN (
         SELECT o.id FROM orders o
         WHERE ${IS_WAITING} AND (o.dispatch_due_at IS NULL OR o.dispatch_due_at <= clock_timestamp())
         ORDER BY o.created_at LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
      [limit, OVERDUE_AFTER_MS],
    );
    return rows.map((row) => row.id);
  }

  /** Returns false when the order is no longer in the `from` status. */
  async updateStatus(id: string, from: OrderStatus, to: OrderStatus, actorId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `WITH updated AS (
         UPDATE orders
         SET status = $3,
             dispatch_due_at = CASE WHEN $3 = 'READY' THEN clock_timestamp() + $5 * interval '1 millisecond' END
         WHERE id = $1 AND status = $2 RETURNING id
       )
       INSERT INTO order_status_history (order_id, from_status, to_status, actor_id)
       SELECT id, $2, $3, $4 FROM updated`,
      [id, from, to, actorId, OVERDUE_AFTER_MS],
    );
    return rowCount === 1;
  }
}
