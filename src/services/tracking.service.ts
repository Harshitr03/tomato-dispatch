import type { Readable } from 'node:stream';
import type { OrderEvents } from '../realtime/order-events.js';
import { TrackingSession } from '../realtime/tracking-session.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';
import type { OrderService } from './order.service.js';
import type { AuthUser } from './token.service.js';

export interface TrackingOptions {
  refreshEveryMs: number;
  /** Ends each stream after this long, for hosts that would cut it off. The viewer reconnects. */
  maxStreamMs?: number;
}

export class TrackingService {
  private readonly orderService: OrderService;
  private readonly orders: OrderRepository;
  private readonly locations: RiderLocationRepository;
  private readonly events: OrderEvents;
  private readonly options: TrackingOptions;
  private readonly streams = new Set<Readable>();

  constructor(
    orderService: OrderService,
    orders: OrderRepository,
    locations: RiderLocationRepository,
    events: OrderEvents,
    options: TrackingOptions,
  ) {
    this.orderService = orderService;
    this.orders = orders;
    this.locations = locations;
    this.events = events;
    this.options = options;
  }

  async track(user: AuthUser, orderId: string): Promise<Readable> {
    await this.orderService.getOrder(user, orderId);

    const session = new TrackingSession(
      orderId,
      this.orders,
      this.locations,
      this.events,
      this.options.refreshEveryMs,
    );
    this.streams.add(session.stream);
    const { maxStreamMs } = this.options;
    const timer = maxStreamMs === undefined ? undefined : setTimeout(() => session.stream.end(), maxStreamMs);
    session.stream.once('close', () => {
      clearTimeout(timer);
      this.streams.delete(session.stream);
    });
    await session.start();
    return session.stream;
  }

  closeAll(): void {
    for (const stream of this.streams) stream.destroy();
  }
}
