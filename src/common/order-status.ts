import type { Role } from './roles.js';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderStatus, readonly Role[]>>> = {
  PLACED: { ACCEPTED: ['restaurant'], CANCELLED: ['customer', 'restaurant', 'admin'] },
  ACCEPTED: { READY: ['restaurant'], CANCELLED: ['restaurant', 'admin'] },
  READY: { PICKED_UP: ['rider'], CANCELLED: ['admin'] },
  PICKED_UP: { DELIVERED: ['rider'] },
  DELIVERED: {},
  CANCELLED: {},
};

/** Roles that may make this move, or null when the move is illegal for everyone. */
export function rolesAllowedToMove(from: OrderStatus, to: OrderStatus): readonly Role[] | null {
  return TRANSITIONS[from][to] ?? null;
}
