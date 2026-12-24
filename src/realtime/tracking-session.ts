import { PassThrough } from 'node:stream';
import { estimateSecondsToDelivery } from '../common/eta.js';
import type { Location } from '../common/geo.js';
import { logger } from '../common/logger.js';
import { ORDER_STATUSES } from '../common/order-status.js';
import type { TrackingMessageDto } from '../dtos/tracking.dto.js';
import type { OrderRepository, TrackedOrder } from '../repositories/order.repository.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';
import type { OrderChange, OrderEvents, Unsubscribe } from './order-events.js';

/** One viewer's live connection to one order. */
export class TrackingSession {
  readonly stream = new PassThrough();
  private readonly orderId: string;
  private readonly orders: OrderRepository;
  private readonly locations: RiderLocationRepository;
  private readonly events: OrderEvents;
  private readonly refreshEveryMs: number;

  private order!: TrackedOrder;
  private riderLocation: Location | null = null;
  private readonly unsubscribes: Unsubscribe[] = [];
  private refreshTimer: NodeJS.Timeout | undefined;
  private started: Promise<void>;
  private work: Promise<void>;

  constructor(
    orderId: string,
    orders: OrderRepository,
    locations: RiderLocationRepository,
    events: OrderEvents,
    refreshEveryMs: number,
  ) {
    this.orderId = orderId;
    this.orders = orders;
    this.locations = locations;
    this.events = events;
    this.refreshEveryMs = refreshEveryMs;
    this.stream.once('close', () => this.cleanUp());
    this.started = this.begin();
    this.work = this.started.catch(() => {});
  }

  /** Resolves once the first snapshot is written. */
  async start(): Promise<void> {
    try {
      await this.started;
    } catch (error) {
      this.stream.destroy();
      throw error;
    }
  }

  private async begin(): Promise<void> {
    // Subscribe before reading, so a change made in between is queued behind the snapshot, not missed.
    const unsubscribe = await this.events.onOrderChange(this.orderId, (change) =>
      this.enqueue(() => this.applyChange(change)),
    );
    this.keep(unsubscribe);
    this.order = await this.load();
    if (this.order.riderId) await this.watchRider(this.order.riderId);
    this.send('snapshot');
    this.scheduleRefresh();
  }

  private enqueue(task: () => Promise<void>): void {
    this.work = this.work.then(async () => {
      if (this.isOver()) return;
      try {
        await task();
      } catch (error) {
        logger.error('[TrackingSession][enqueue] update failed', { order_id: this.orderId, error });
      }
    });
  }

  private async applyChange(change: OrderChange): Promise<void> {
    if (!this.isNews(change)) return;
    if (change.status === 'ACCEPTED') this.order.acceptedAt = new Date();
    await this.adopt(change);
    this.send('status');
  }

  private async refresh(): Promise<void> {
    const latest = await this.load();
    const change = { status: latest.status, rider_id: latest.riderId };
    if (this.isNews(change)) {
      this.order.acceptedAt = latest.acceptedAt;
      await this.adopt(change);
    }
    if (this.order.riderId) this.riderLocation = await this.locations.findOnline(this.order.riderId);
    this.send('snapshot');
  }

  private async adopt(change: OrderChange): Promise<void> {
    const newRider = change.rider_id !== null && this.order.riderId === null ? change.rider_id : null;
    this.order.status = change.status;
    this.order.riderId = change.rider_id;
    if (newRider) await this.watchRider(newRider);
  }

  // Servers can publish out of order, so anything that would move the order backwards is old news.
  private isNews(change: OrderChange): boolean {
    const step = ORDER_STATUSES.indexOf(change.status) - ORDER_STATUSES.indexOf(this.order.status);
    return step > 0 || (step === 0 && this.order.riderId === null && change.rider_id !== null);
  }

  private async watchRider(riderId: string): Promise<void> {
    const unsubscribe = await this.events.onRiderMove(riderId, (location) => {
      this.riderLocation = location;
      // A viewer too slow to keep up skips positions; the next one replaces them anyway.
      if (!this.isOver() && !this.stream.writableNeedDrain) this.send('location');
    });
    this.keep(unsubscribe);
    this.riderLocation ??= await this.locations.findOnline(riderId);
  }

  private send(type: TrackingMessageDto['type']): void {
    if (this.isOver()) return;
    const { status, riderId } = this.order;
    const finished = status === 'DELIVERED' || status === 'CANCELLED';
    const now = new Date();
    const message: TrackingMessageDto = {
      type,
      order_id: this.orderId,
      status,
      rider:
        riderId && !finished
          ? { id: riderId, lat: this.riderLocation?.lat ?? null, lng: this.riderLocation?.lng ?? null }
          : null,
      eta_seconds: estimateSecondsToDelivery({ ...this.order, riderLocation: this.riderLocation }, now),
      at: now.toISOString(),
    };
    this.stream.write(`data: ${JSON.stringify(message)}\n\n`);
    if (finished) this.stream.end();
  }

  private scheduleRefresh(): void {
    if (this.isOver()) return;
    this.refreshTimer = setTimeout(() => {
      this.enqueue(() => this.refresh());
      void this.work.then(() => this.scheduleRefresh());
    }, this.refreshEveryMs);
  }

  private async load(): Promise<TrackedOrder> {
    const order = await this.orders.findTracked(this.orderId);
    if (!order) throw new Error('Tracked order no longer exists');
    return order;
  }

  private isOver(): boolean {
    return this.stream.writableEnded || this.stream.destroyed;
  }

  // The viewer may have left while a subscribe was still in flight.
  private keep(unsubscribe: Unsubscribe): void {
    if (this.stream.destroyed) unsubscribe();
    else this.unsubscribes.push(unsubscribe);
  }

  private cleanUp(): void {
    clearTimeout(this.refreshTimer);
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
  }
}
