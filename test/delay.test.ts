import { describe, expect, it } from 'vitest';
import { assessDelay, type OrderProgress } from '../src/common/delay.js';

const NOW = new Date('2026-01-01T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const pickup = { lat: 12.9716, lng: 77.5946 };
const dropoff = { lat: pickup.lat + 3000 / 111_195, lng: pickup.lng };

const order = (overrides: Partial<OrderProgress>): OrderProgress => ({
  id: 'o',
  status: 'PLACED',
  riderId: null,
  totalPaise: 8000,
  pickup,
  dropoff,
  placedAt: minutesAgo(1),
  paidAt: minutesAgo(1),
  acceptedAt: null,
  readyAt: null,
  assignedAt: null,
  pickedUpAt: null,
  deliveredAt: null,
  missedOffers: 0,
  ...overrides,
});
const reasons = (overrides: Partial<OrderProgress>, riderLocation: typeof pickup | null = null) => {
  const report = assessDelay(order(overrides), riderLocation, NOW);
  return { late: report.late, codes: report.reasons.map((r) => r.code) };
};

describe('assessDelay', () => {
  it('says a fresh order is on time', () => {
    expect(assessDelay(order({}), null, NOW)).toEqual({ late: false, minutesLate: 0, reasons: [] });
  });

  it('does not call an unpaid or cancelled order late', () => {
    expect(reasons({ paidAt: null, placedAt: minutesAgo(300) }).late).toBe(false);
    expect(reasons({ status: 'CANCELLED', paidAt: minutesAgo(300) }).late).toBe(false);
  });

  it.each<[string, Partial<OrderProgress>, typeof pickup | null]>([
    ['RESTAURANT_SLOW_TO_ACCEPT', { paidAt: minutesAgo(20) }, null],
    ['KITCHEN_SLOW', { status: 'ACCEPTED', paidAt: minutesAgo(42), acceptedAt: minutesAgo(40) }, null],
    [
      'NO_RIDER_AVAILABLE',
      { status: 'READY', paidAt: minutesAgo(40), acceptedAt: minutesAgo(38), readyAt: minutesAgo(25) },
      null,
    ],
    [
      'RIDERS_NOT_ACCEPTING',
      { status: 'READY', paidAt: minutesAgo(40), acceptedAt: minutesAgo(38), readyAt: minutesAgo(25), missedOffers: 3 },
      null,
    ],
    [
      'RIDER_SLOW_TO_PICKUP',
      {
        status: 'READY',
        riderId: 'r',
        paidAt: minutesAgo(50),
        acceptedAt: minutesAgo(48),
        readyAt: minutesAgo(35),
        assignedAt: minutesAgo(34),
      },
      pickup,
    ],
    [
      'RIDER_OFFLINE',
      {
        status: 'PICKED_UP',
        riderId: 'r',
        paidAt: minutesAgo(70),
        acceptedAt: minutesAgo(68),
        readyAt: minutesAgo(55),
        assignedAt: minutesAgo(54),
        pickedUpAt: minutesAgo(50),
      },
      null,
    ],
    [
      'RIDER_SLOW_ON_ROAD',
      {
        status: 'PICKED_UP',
        riderId: 'r',
        paidAt: minutesAgo(70),
        acceptedAt: minutesAgo(68),
        readyAt: minutesAgo(55),
        assignedAt: minutesAgo(54),
        pickedUpAt: minutesAgo(50),
      },
      pickup,
    ],
  ])('blames %s', (code, overrides, location) => {
    expect(reasons(overrides, location)).toEqual({ late: true, codes: [code] });
  });

  it('puts the biggest overrun first', () => {
    const report = assessDelay(
      order({ status: 'ACCEPTED', paidAt: minutesAgo(60), acceptedAt: minutesAgo(45) }),
      null,
      NOW,
    );
    expect(report.reasons).toEqual([
      { code: 'KITCHEN_SLOW', minutesOver: 30 },
      { code: 'RESTAURANT_SLOW_TO_ACCEPT', minutesOver: 10 },
    ]);
  });

  it('blames distance when no stage has overrun but the rider is far away', () => {
    const farAway = { lat: pickup.lat - 10_000 / 111_195, lng: pickup.lng };
    const fast = {
      status: 'PICKED_UP' as const,
      riderId: 'r',
      paidAt: minutesAgo(30),
      acceptedAt: minutesAgo(27),
      readyAt: minutesAgo(13),
      assignedAt: minutesAgo(12),
      pickedUpAt: minutesAgo(6),
    };
    expect(reasons(fast, farAway)).toEqual({ late: true, codes: ['RIDER_FAR_AWAY'] });
  });

  it('judges a delivered order by when it arrived, not by now', () => {
    const times = {
      status: 'DELIVERED' as const,
      riderId: 'r',
      paidAt: minutesAgo(500),
      acceptedAt: minutesAgo(498),
      readyAt: minutesAgo(485),
      assignedAt: minutesAgo(484),
      pickedUpAt: minutesAgo(480),
    };
    expect(reasons({ ...times, deliveredAt: minutesAgo(470) }).late).toBe(false);
    expect(reasons({ ...times, deliveredAt: minutesAgo(400) })).toEqual({
      late: true,
      codes: ['RIDER_SLOW_ON_ROAD'],
    });
  });
});
