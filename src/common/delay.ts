import {
  COOKING_SECONDS,
  estimateSecondsToDelivery,
  HANDOVER_SECONDS,
  RIDER_ARRIVAL_SECONDS,
  travelSeconds,
} from './eta.js';
import type { Location } from './geo.js';
import type { OrderStatus } from './order-status.js';

const ACCEPT_SECONDS = 5 * 60;
const ASSIGN_SECONDS = 2 * 60;
const PICKUP_SECONDS = RIDER_ARRIVAL_SECONDS + HANDOVER_SECONDS;
const LATE_AFTER_MINUTES = 5;

export const DELAY_REASONS = [
  'RESTAURANT_SLOW_TO_ACCEPT',
  'KITCHEN_SLOW',
  'NO_RIDER_AVAILABLE',
  'RIDERS_NOT_ACCEPTING',
  'RIDER_SLOW_TO_PICKUP',
  'RIDER_SLOW_ON_ROAD',
  'RIDER_OFFLINE',
  'RIDER_FAR_AWAY',
] as const;
export type DelayReason = (typeof DELAY_REASONS)[number];

export interface OrderProgress {
  id: string;
  status: OrderStatus;
  riderId: string | null;
  totalPaise: number;
  pickup: Location;
  dropoff: Location;
  placedAt: Date;
  paidAt: Date | null;
  acceptedAt: Date | null;
  readyAt: Date | null;
  assignedAt: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  /** Offers that riders let expire. */
  missedOffers: number;
}

export interface DelayReport {
  late: boolean;
  minutesLate: number;
  /** Biggest overrun first. Empty unless the order is late. */
  reasons: { code: DelayReason; minutesOver: number }[];
}

const ON_TIME: DelayReport = { late: false, minutesLate: 0, reasons: [] };

/** Compares the order with a normal delivery, counted from payment. */
export function assessDelay(order: OrderProgress, riderLocation: Location | null, now: Date): DelayReport {
  const secondsLeft = estimateSecondsToDelivery({ ...order, riderLocation }, now);
  if (!order.paidAt || secondsLeft === null) return ON_TIME;

  const travel = travelSeconds(order.pickup, order.dropoff);
  const normal = ACCEPT_SECONDS + COOKING_SECONDS + ASSIGN_SECONDS + PICKUP_SECONDS + travel;
  const end = order.deliveredAt ?? now;
  const minutesLate = Math.round((secondsBetween(order.paidAt, end) + secondsLeft - normal) / 60);
  if (minutesLate < LATE_AFTER_MINUTES) return ON_TIME;

  const reasons: DelayReport['reasons'] = [];
  const check = (code: DelayReason, from: Date | null, to: Date | null, allowedSeconds: number) => {
    if (!from) return;
    const minutesOver = Math.round((secondsBetween(from, to ?? end) - allowedSeconds) / 60);
    if (minutesOver >= 1) reasons.push({ code, minutesOver });
  };
  const riderIsSilent = order.riderId !== null && !order.deliveredAt && !riderLocation;
  const blameRider = (code: DelayReason, stageIsOver: boolean) =>
    riderIsSilent && !stageIsOver ? 'RIDER_OFFLINE' : code;

  check('RESTAURANT_SLOW_TO_ACCEPT', order.paidAt, order.acceptedAt, ACCEPT_SECONDS);
  check('KITCHEN_SLOW', order.acceptedAt, order.readyAt, COOKING_SECONDS);
  check(
    order.missedOffers > 0 ? 'RIDERS_NOT_ACCEPTING' : 'NO_RIDER_AVAILABLE',
    order.readyAt,
    order.assignedAt ?? order.pickedUpAt,
    ASSIGN_SECONDS,
  );
  check(
    blameRider('RIDER_SLOW_TO_PICKUP', order.pickedUpAt !== null),
    order.assignedAt,
    order.pickedUpAt,
    PICKUP_SECONDS,
  );
  check(blameRider('RIDER_SLOW_ON_ROAD', false), order.pickedUpAt, order.deliveredAt, travel);

  if (reasons.length === 0) reasons.push({ code: 'RIDER_FAR_AWAY', minutesOver: minutesLate });
  reasons.sort((a, b) => b.minutesOver - a.minutesOver);
  return { late: true, minutesLate, reasons };
}

function secondsBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 1000;
}
