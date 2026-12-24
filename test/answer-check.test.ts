import { describe, expect, it } from 'vitest';
import { type AnswerFacts, findUnsupportedClaim } from '../src/common/answer-check.js';

const facts = (overrides: Partial<AnswerFacts> = {}): AnswerFacts => ({
  status: 'READY',
  reached: ['PLACED', 'ACCEPTED', 'READY'],
  hasRider: false,
  late: false,
  numbers: [12, 499.5],
  ...overrides,
});
const delivered = facts({
  status: 'DELIVERED',
  reached: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'],
  hasRider: true,
});
const pickedUp = facts({
  status: 'PICKED_UP',
  reached: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'],
  hasRider: true,
});

describe('findUnsupportedClaim', () => {
  it.each<[string, AnswerFacts]>([
    ['Your order is ready and should be delivered in about 12 minutes.', facts()],
    ["It hasn't been picked up yet; we are looking for a rider.", facts()],
    ['Your order has been delivered.', delivered],
    ['It was picked up and is on its way, about 12 minutes to go.', pickedUp],
    ['Your rider is on the way to the restaurant.', facts({ hasRider: true })],
    ['The total is ₹499.50.', facts()],
    ['Your order is running 12 minutes late.', facts({ late: true })],
    ['Your order is not late.', facts()],
  ])('allows: %s', (answer, given) => {
    expect(findUnsupportedClaim(answer, given)).toBeNull();
  });

  it.each<[string, string, AnswerFacts]>([
    ['STATUS', 'Your order has already been delivered!', facts()],
    ['STATUS', 'Status: DELIVERED', facts()],
    ["STATUS", "Don't worry, it was delivered.", facts()],
    ['STATUS', 'Your order is out for delivery.', facts()],
    ['STATUS', 'Your order is on its way.', delivered],
    ['STATUS', 'Current status: PICKED_UP.', facts()],
    ['STATUS', 'The order was cancelled.', facts()],
    ['STATUS', 'The kitchen is still preparing it.', facts()],
    ['STATUS', 'It has not been accepted yet.', facts()],
    ['STATUS', 'A rider has been assigned.', facts()],
    ['STATUS', 'Your rider is on the way to the restaurant.', facts()],
    ['NUMBER', 'It should reach you in 7 minutes.', facts()],
    ['NUMBER', 'It should reach you in ten minutes.', facts()],
    ['NUMBER', 'It should reach you in half an hour.', facts()],
    ['LATENESS', 'Sorry, your order is running late.', facts()],
    ['LATENESS', 'Your order is on time.', facts({ late: true })],
    ['CAUSE', 'Heavy traffic is slowing things down.', facts({ late: true })],
    ['CAUSE', 'You will get a refund.', facts({ late: true })],
    ['EMPTY', '   ', facts()],
  ])('rejects with %s: %s', (code, answer, given) => {
    expect(findUnsupportedClaim(answer, given)).toBe(code);
  });
});
