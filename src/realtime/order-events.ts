import type { Redis } from 'ioredis';
import type { Location } from '../common/geo.js';
import { logger } from '../common/logger.js';
import type { OrderStatus } from '../common/order-status.js';

export interface OrderChange {
  status: OrderStatus;
  rider_id: string | null;
}

export type Unsubscribe = () => void;
type Listener = (message: string) => void;
interface Channel {
  listeners: Set<Listener>;
  subscribed: Promise<unknown>;
}

export const orderChannel = (orderId: string) => `order:${orderId}`;
export const riderChannel = (riderId: string) => `rider:${riderId}`;

/** Order and rider updates shared between servers. Each server subscribes to a channel once, however many viewers it has. */
export class OrderEvents {
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  private readonly channels = new Map<string, Channel>();

  constructor(redis: Redis) {
    this.publisher = redis;
    // Redis allows no other commands on a subscribed connection.
    this.subscriber = redis.duplicate({ lazyConnect: true });
    this.subscriber.on('error', (error) => {
      logger.error('[OrderEvents][onError] subscriber connection failed', { error });
    });
    this.subscriber.on('message', (channel: string, message: string) => {
      for (const listener of this.channels.get(channel)?.listeners ?? []) listener(message);
    });
  }

  /** Never throws: the change is already saved, and open streams re-read the database regularly. */
  async publishOrderChange(orderId: string, change: OrderChange): Promise<void> {
    try {
      await this.publisher.publish(orderChannel(orderId), JSON.stringify(change));
    } catch (error) {
      logger.error('[OrderEvents][publishOrderChange] publish failed', { order_id: orderId, error });
    }
  }

  onOrderChange(orderId: string, listener: (change: OrderChange) => void): Promise<Unsubscribe> {
    return this.subscribe(orderChannel(orderId), (message) => listener(JSON.parse(message)));
  }

  onRiderMove(riderId: string, listener: (location: Location) => void): Promise<Unsubscribe> {
    return this.subscribe(riderChannel(riderId), (message) => listener(JSON.parse(message)));
  }

  async close(): Promise<void> {
    if (this.subscriber.status === 'wait') this.subscriber.disconnect();
    else await this.subscriber.quit();
  }

  private async subscribe(name: string, listener: Listener): Promise<Unsubscribe> {
    let channel = this.channels.get(name);
    if (!channel) {
      channel = { listeners: new Set(), subscribed: this.subscriber.subscribe(name) };
      this.channels.set(name, channel);
    }
    channel.listeners.add(listener);

    const unsubscribe = () => {
      if (!channel.listeners.delete(listener) || channel.listeners.size > 0) return;
      if (this.channels.get(name) === channel) this.channels.delete(name);
      this.subscriber.unsubscribe(name).catch((error: unknown) => {
        logger.warn('[OrderEvents][unsubscribe] unsubscribe failed', { error });
      });
    };
    try {
      await channel.subscribed;
    } catch (error) {
      unsubscribe();
      throw error;
    }
    return unsubscribe;
  }
}
