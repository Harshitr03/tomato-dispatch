import { distanceMetres, type Location } from './geo.js';
import type { OrderStatus } from './order-status.js';

const METRES_PER_SECOND = 5.5;
const ROAD_FACTOR = 1.4;
export const COOKING_SECONDS = 15 * 60;
export const RIDER_ARRIVAL_SECONDS = 5 * 60;
export const HANDOVER_SECONDS = 2 * 60;

export interface EtaInput {
  status: OrderStatus;
  pickup: Location;
  dropoff: Location;
  riderLocation: Location | null;
  acceptedAt: Date | null;
}

export const travelSeconds = (from: Location, to: Location) =>
  (distanceMetres(from, to) * ROAD_FACTOR) / METRES_PER_SECOND;

/** Returns null when the order will never arrive. */
export function estimateSecondsToDelivery(order: EtaInput, now: Date): number | null {
  const { status, pickup, dropoff, riderLocation, acceptedAt } = order;
  const afterPickup = HANDOVER_SECONDS + travelSeconds(pickup, dropoff);

  switch (status) {
    case 'PLACED':
    case 'ACCEPTED': {
      const cookingFor = acceptedAt ? (now.getTime() - acceptedAt.getTime()) / 1000 : 0;
      const cookingLeft = Math.min(COOKING_SECONDS, Math.max(0, COOKING_SECONDS - cookingFor));
      return Math.round(cookingLeft + RIDER_ARRIVAL_SECONDS + afterPickup);
    }
    case 'READY': {
      const riderArrives = riderLocation ? travelSeconds(riderLocation, pickup) : RIDER_ARRIVAL_SECONDS;
      return Math.round(riderArrives + afterPickup);
    }
    case 'PICKED_UP':
      return Math.round(travelSeconds(riderLocation ?? pickup, dropoff));
    case 'DELIVERED':
      return 0;
    case 'CANCELLED':
      return null;
  }
}
