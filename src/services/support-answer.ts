import type { DelayReason, DelayReport, OrderProgress } from '../common/delay.js';
import type { Role } from '../common/roles.js';

export interface OrderSituation {
  order: OrderProgress;
  riderIsOnline: boolean;
  etaMinutes: number | null;
  delay: DelayReport;
}

export const REASON_TEXT: Record<DelayReason, string> = {
  RESTAURANT_SLOW_TO_ACCEPT: 'the restaurant is taking longer than usual to accept',
  KITCHEN_SLOW: 'the kitchen is taking longer than usual',
  NO_RIDER_AVAILABLE: 'no rider was free nearby',
  RIDERS_NOT_ACCEPTING: 'nearby riders did not take the order in time',
  RIDER_SLOW_TO_PICKUP: 'the rider is taking longer than usual to collect it',
  RIDER_SLOW_ON_ROAD: 'the trip is taking longer than usual',
  RIDER_OFFLINE: "we have lost contact with the rider's phone",
  RIDER_FAR_AWAY: 'the rider is further away than usual',
};

export function describeStage({ order }: OrderSituation): string {
  switch (order.status) {
    case 'PLACED':
      return order.paidAt ? 'is waiting for the restaurant to accept it' : 'is waiting for payment';
    case 'ACCEPTED':
      return 'is being prepared by the restaurant';
    case 'READY':
      return order.riderId
        ? 'is ready, and a rider has been assigned to collect it'
        : 'is ready, and we are looking for a rider';
    case 'PICKED_UP':
      return 'has been picked up and is on its way';
    case 'DELIVERED':
      return 'has been delivered';
    case 'CANCELLED':
      return 'was cancelled';
  }
}

export function writeTemplateAnswer(situation: OrderSituation, question: string, role: Role): string {
  const { etaMinutes, delay } = situation;
  const sentences = [`${role === 'customer' ? 'Your' : 'The'} order ${describeStage(situation)}.`];
  if (etaMinutes !== null) sentences.push(`It should arrive in about ${etaMinutes} min.`);

  const finished = situation.order.status === 'DELIVERED';
  const main = delay.reasons[0];
  if (main) {
    const lead = finished ? 'It arrived' : 'It is running';
    sentences.push(`${lead} ${delay.minutesLate} minutes late, mainly because ${REASON_TEXT[main.code]}.`);
  } else if (etaMinutes !== null && /\b(?:late|delay\w*|slow|long)\b/i.test(question)) {
    sentences.push('It is not running late.');
  }
  return sentences.join(' ');
}
