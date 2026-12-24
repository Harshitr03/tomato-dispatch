import type { OrderResponseDto } from './api';

export type Status = OrderResponseDto['status'];

export const STAGES = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Cooking' },
  { status: 'READY', label: 'Packed' },
  { status: 'PICKED_UP', label: 'On the way' },
  { status: 'DELIVERED', label: 'Delivered' },
] as const;

export const isFinished = (status: Status) => status === 'DELIVERED' || status === 'CANCELLED';

export const shortStatus = (status: Status) =>
  status === 'CANCELLED' ? 'Cancelled' : STAGES.find((stage) => stage.status === status)!.label;

export function headline(status: Status, paid: boolean, hasRider: boolean): string {
  switch (status) {
    case 'PLACED':
      return paid ? 'Waiting for the kitchen' : 'Pay to send this to the kitchen';
    case 'ACCEPTED':
      return 'Your food is cooking';
    case 'READY':
      return hasRider ? 'A rider is heading to the kitchen' : 'Packed, finding you a rider';
    case 'PICKED_UP':
      return 'Your food is on the way';
    case 'DELIVERED':
      return 'Delivered. Enjoy your meal';
    case 'CANCELLED':
      return 'This order was cancelled';
  }
}
