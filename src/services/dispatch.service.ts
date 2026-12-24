import type { Location } from '../common/geo.js';
import { logger } from '../common/logger.js';
import type { DispatchQueue } from '../queues/dispatch.queue.js';
import type { OfferRepository } from '../repositories/offer.repository.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';

const MAX_CANDIDATES = 500;
const SWEEP_BATCH = 1_000;
const EXPIRY_MARGIN_MS = 50;
export const MIN_RECHECK_MS = 2_000;
const MAX_RECHECK_MS = 60 * 60_000;

export interface DispatchOptions {
  offerTtlMs: number;
  radiusMetres: number;
  /** True where a worker keeps calling sweep(). Otherwise each waiting order schedules its own next check. */
  hasSweeper: boolean;
}

export class DispatchService {
  private readonly orders: OrderRepository;
  private readonly offers: OfferRepository;
  private readonly locations: RiderLocationRepository;
  private readonly queue: DispatchQueue;
  private readonly options: DispatchOptions;

  constructor(
    orders: OrderRepository,
    offers: OfferRepository,
    locations: RiderLocationRepository,
    queue: DispatchQueue,
    options: DispatchOptions,
  ) {
    this.orders = orders;
    this.offers = offers;
    this.locations = locations;
    this.queue = queue;
    this.options = options;
  }

  /** Safe to call any number of times: it does nothing unless the order is waiting for a rider. */
  async dispatchOrder(orderId: string): Promise<void> {
    const order = await this.orders.findNeedingRider(orderId);
    if (!order) return;

    const outcome = order.offerEndsInMs === null ? await this.offerToNearest(orderId, order) : 'already_offered';
    if (outcome !== 'offered' && this.options.hasSweeper) return;

    const nextCheckMs =
      outcome === 'no_rider' ? recheckDelay(order.waitedMs) : (order.offerEndsInMs ?? this.options.offerTtlMs);
    await this.queue.enqueueAfter(orderId, nextCheckMs + EXPIRY_MARGIN_MS);
  }

  private async offerToNearest(
    orderId: string,
    pickup: Location,
  ): Promise<'offered' | 'already_offered' | 'no_rider'> {
    const nearby = await this.locations.findNearestOnline(pickup, this.options.radiusMetres, MAX_CANDIDATES);
    const riders = await this.offers.rankAvailableRiders(
      orderId,
      nearby.map((rider) => rider.riderId),
    );

    for (const riderId of riders) {
      const result = await this.offers.create(orderId, riderId, this.options.offerTtlMs);
      if (result.outcome === 'rider_full') continue;
      if (result.outcome !== 'created') return 'already_offered';
      logger.info('[DispatchService][offerToNearest] offer created', {
        order_id: orderId,
        rider_id: riderId,
        offer_id: result.offerId,
      });
      return 'offered';
    }
    logger.debug('[DispatchService][offerToNearest] no rider available', {
      order_id: orderId,
      online_nearby: nearby.length,
    });
    return 'no_rider';
  }

  async sweep(): Promise<void> {
    const orderIds = await this.orders.findWaitingIds(SWEEP_BATCH);
    if (orderIds.length === 0) return;
    await Promise.all(orderIds.map((id) => this.queue.enqueue(id)));
    logger.info('[DispatchService][sweep] waiting orders queued', { count: orderIds.length });
  }
}

/** Grows with the wait, so an abandoned order costs a few checks an hour rather than thousands a day. */
export function recheckDelay(waitedMs: number): number {
  return Math.min(MAX_RECHECK_MS, Math.max(MIN_RECHECK_MS, waitedMs / 10));
}
