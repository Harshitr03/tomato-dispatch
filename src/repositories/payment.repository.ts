import type { Pool } from 'pg';
import type { OrderStatus } from '../common/order-status.js';

export interface Payment {
  eventId: string;
  orderId: string;
  amountPaise: number;
}

export type PaymentResult =
  | { outcome: 'order_not_found' | 'amount_mismatch' | 'duplicate' }
  | { outcome: 'recorded'; orderStatus: OrderStatus; alreadyPaid: boolean };

export class PaymentRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async record(payment: Payment): Promise<PaymentResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.recordInTransaction(client, payment);
      await client.query(result.outcome === 'recorded' ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  private async recordInTransaction(
    client: Pick<Pool, 'query'>,
    { eventId, orderId, amountPaise }: Payment,
  ): Promise<PaymentResult> {
    // Lock the order before inserting the event, so events for one order queue up instead of deadlocking.
    const { rows } = await client.query<{ status: OrderStatus; total_paise: number; paid_at: Date | null }>(
      'SELECT status, total_paise, paid_at FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) return { outcome: 'order_not_found' };
    if (order.total_paise !== amountPaise) return { outcome: 'amount_mismatch' };

    const inserted = await client.query(
      `INSERT INTO payment_events (id, order_id, amount_paise) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO NOTHING`,
      [eventId, orderId, amountPaise],
    );
    if (inserted.rowCount === 0) return { outcome: 'duplicate' };

    await client.query('UPDATE orders SET paid_at = now() WHERE id = $1 AND paid_at IS NULL', [orderId]);
    return { outcome: 'recorded', orderStatus: order.status, alreadyPaid: order.paid_at !== null };
  }
}
