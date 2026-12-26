import { fitsRoute, type Pickup } from '../common/batching.js';
import { logger } from '../common/logger.js';
import type { DispatchQueue } from '../queues/dispatch.queue.js';
import type { AvailableRider, OfferRepository } from '../repositories/offer.repository.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';

const MAX_CANDIDATES = 500;
const SWEEP_BATCH = 1_000;
const EXPIRY_MARGIN_MS = 50;
export const MIN_RECHECK_MS = 2_000;
const MAX_RECHECK_MS = 60 * 60_000;
const RECOVER_EVERY_MS = 10_000;
const RECOVER_BATCH = 50;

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
  private lastRecoveryAt = -Infinity;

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
    await this.orders.recordNextCheck(orderId, nextCheckMs);
  }

  private async offerToNearest(
    orderId: string,
    order: Pickup,
  ): Promise<'offered' | 'already_offered' | 'no_rider'> {
    const nearby = await this.locations.findNearestOnline(order, this.options.radiusMetres, MAX_CANDIDATES);
    const available = await this.offers.findAvailableRiders(
      orderId,
      nearby.map((rider) => rider.riderId),
    );

    for (const { riderId, isBatched } of rankRiders(order, available)) {
      const result = await this.offers.create(orderId, riderId, this.options.offerTtlMs);
      if (result.outcome === 'rider_full') continue;
      if (result.outcome !== 'created') return 'already_offered';
      logger.info('[DispatchService][offerToNearest] offer created', {
        order_id: orderId,
        rider_id: riderId,
        offer_id: result.offerId,
        batched: isBatched,
      });
      return 'offered';
    }
    logger.debug('[DispatchService][offerToNearest] no rider available', {
      order_id: orderId,
      online_nearby: nearby.length,
    });
    return 'no_rider';
  }

  /** Stands in for the sweeper on hosts where nothing runs between requests. Never throws, and mostly does nothing. */
  async recoverLost(): Promise<void> {
    const startedAt = performance.now();
    if (this.options.hasSweeper || startedAt - this.lastRecoveryAt < RECOVER_EVERY_MS) return;
    this.lastRecoveryAt = startedAt;
    const durationMs = () => Math.round(performance.now() - startedAt);
    try {
      const orderIds = await this.orders.claimOverdue(RECOVER_BATCH);
      if (orderIds.length === 0) return;
      await Promise.all(orderIds.map((id) => this.queue.enqueueAfter(id, 0)));
      logger.warn('[DispatchService][recoverLost] orders with a lost check queued again', {
        count: orderIds.length,
        duration_ms: durationMs(),
      });
    } catch (error) {
      logger.error('[DispatchService][recoverLost] recovery failed', { duration_ms: durationMs(), error });
    }
  }

  async sweep(): Promise<void> {
    const orderIds = await this.orders.findWaitingIds(SWEEP_BATCH);
    if (orderIds.length === 0) return;
    await Promise.all(orderIds.map((id) => this.queue.enqueue(id)));
    logger.info('[DispatchService][sweep] waiting orders queued', { count: orderIds.length });
  }
}

/** Riders asked least often first, then those already collecting here for the same route, then the nearest. */
export function rankRiders(order: Pickup, nearestFirst: AvailableRider[]): { riderId: string; isBatched: boolean }[] {
  return nearestFirst
    .map(({ id, timesOffered, carried }) => ({ riderId: id, timesOffered, isBatched: fitsRoute(order, carried) }))
    .sort((a, b) => a.timesOffered - b.timesOffered || Number(b.isBatched) - Number(a.isBatched));
}

/** Grows with the wait, so an abandoned order costs a few checks an hour rather than thousands a day. */
export function recheckDelay(waitedMs: number): number {
  return Math.min(MAX_RECHECK_MS, Math.max(MIN_RECHECK_MS, waitedMs / 10));
}
