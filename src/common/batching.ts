import { distanceMetres, type Location } from './geo.js';
import type { OrderStatus } from './order-status.js';

const MAX_DETOUR_METRES = 1_000;

export interface CarriedOrder {
  restaurantId: string;
  status: OrderStatus;
  dropoff: Location;
}

export interface Pickup extends Location {
  restaurantId: string;
  dropoff: Location;
}

/** How much longer one trip to both drop-offs is than going straight to the further one. */
export function detourMetres(kitchen: Location, a: Location, b: Location): number {
  const [toA, toB, between] = [distanceMetres(kitchen, a), distanceMetres(kitchen, b), distanceMetres(a, b)];
  return Math.min(toA, toB) + between - Math.max(toA, toB);
}

/** True for a rider who still has to collect from this kitchen and can drop this order on the same route. */
export function fitsRoute(order: Pickup, carried: CarriedOrder[]): boolean {
  return (
    carried.length > 0 &&
    carried.every(
      ({ restaurantId, status, dropoff }) =>
        restaurantId === order.restaurantId &&
        status === 'READY' &&
        detourMetres(order, order.dropoff, dropoff) <= MAX_DETOUR_METRES,
    )
  );
}
