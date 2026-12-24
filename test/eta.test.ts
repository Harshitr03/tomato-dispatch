import { describe, expect, it } from 'vitest';
import { estimateSecondsToDelivery, type EtaInput } from '../src/common/eta.js';

const PICKUP = { lat: 12.9716, lng: 77.5946 };
const north = (metres: number) => ({ lat: PICKUP.lat + metres / 111_195, lng: PICKUP.lng });
const NOW = new Date('2026-01-01T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const eta = (overrides: Partial<EtaInput>) =>
  estimateSecondsToDelivery(
    { status: 'READY', pickup: PICKUP, dropoff: north(3000), riderLocation: null, acceptedAt: minutesAgo(20), ...overrides },
    NOW,
  );

describe('estimateSecondsToDelivery', () => {
  it('gives a believable time for a 3 km trip', () => {
    const minutes = eta({ status: 'PICKED_UP', riderLocation: PICKUP })! / 60;
    expect(minutes).toBeGreaterThan(8);
    expect(minutes).toBeLessThan(18);
  });

  it('falls as a rider with the food gets closer', () => {
    const times = [0, 1000, 2000, 2900].map((m) => eta({ status: 'PICKED_UP', riderLocation: north(m) })!);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(times.at(-1)).toBeLessThan(120);
  });

  it('counts the ride to the restaurant before pickup', () => {
    const close = eta({ riderLocation: north(-200) })!;
    const far = eta({ riderLocation: north(-2000) })!;
    expect(far).toBeGreaterThan(close);
    expect(close).toBeGreaterThan(eta({ status: 'PICKED_UP', riderLocation: PICKUP })!);
  });

  it('counts down the cooking time but never below zero', () => {
    const justAccepted = eta({ status: 'ACCEPTED', acceptedAt: NOW })!;
    const later = eta({ status: 'ACCEPTED', acceptedAt: minutesAgo(5) })!;
    expect(justAccepted - later).toBe(300);
    expect(eta({ status: 'ACCEPTED', acceptedAt: minutesAgo(90) })).toBe(eta({ status: 'READY' }));
  });

  it('is longest when the order was only just placed', () => {
    expect(eta({ status: 'PLACED', acceptedAt: null })).toBe(eta({ status: 'ACCEPTED', acceptedAt: NOW }));
  });

  it('still answers when the rider has gone silent', () => {
    expect(eta({ status: 'PICKED_UP' })).toBe(eta({ status: 'PICKED_UP', riderLocation: PICKUP }));
  });

  it('is zero once delivered and unknown once cancelled', () => {
    expect(eta({ status: 'DELIVERED' })).toBe(0);
    expect(eta({ status: 'CANCELLED' })).toBeNull();
  });
});
