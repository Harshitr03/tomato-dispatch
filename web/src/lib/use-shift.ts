import { useEffect, useRef, useState } from 'react';
import { distanceMetres, type Location } from '../../../src/common/geo.js';
import { type Actor, actorApi, api, ApiError, type OrderResponseDto } from './api';
import { isAt, pointNear, repeat, sleep, stepTowards } from './riding';

// Far from the seeded kitchens, so these orders never reach riders someone is testing with there.
const AREA: Location = { lat: 12.9698, lng: 77.75 };
const AREA_METRES = 1_500;
const START_METRES = 700;
const DROPOFF_METRES = 1_800;
const STEP_MS = 1_500;
const PING_EVERY_MS = 5_000;
const CUSTOMER_PAYS_AFTER_MS = 1_500;
const COOK_MS = 4_000;
const MISSES_BEFORE_OFFLINE = 3;
const OFFER_MS = 30_000;
const KEY = 'tomato.shift';

const DISHES = [
  { name: 'Benne Masala Dosa', price: 95 },
  { name: 'Butter Chicken', price: 349 },
  { name: 'Chicken Biryani', price: 320 },
  { name: 'Paneer Tikka', price: 249.5 },
];

interface Shift {
  rider: Actor;
  restaurant: Actor;
  customer: Actor;
  kitchen: Location;
  home: Location;
  at: Location;
  dish: (typeof DISHES)[number];
  /** Also the idempotency key, so a retry cannot order twice. */
  orderKey: string;
  orderId?: string;
  misses: number;
}

export interface Offer {
  id: string;
  /** Counted from when this page first saw it, so it can run out slightly earlier. */
  endsAt: number;
}

const newOrder = () => ({
  orderKey: crypto.randomUUID(),
  orderId: undefined,
  misses: 0,
  dish: DISHES[Math.floor(Math.random() * DISHES.length)]!,
});

async function startShift(): Promise<Shift> {
  const kitchen = pointNear(AREA, Math.random() * AREA_METRES);
  const { riders, restaurants, customers } = await api.createActors(kitchen, { riders: 1, restaurants: 1, customers: 1 });
  return {
    rider: riders[0]!,
    restaurant: restaurants[0]!,
    customer: customers[0]!,
    kitchen,
    home: pointNear(kitchen, DROPOFF_METRES),
    at: pointNear(kitchen, START_METRES),
    ...newOrder(),
  };
}

/** The visitor is the rider. This page plays the customer and the kitchen, and the server dispatches for real. */
export function useShift() {
  const [shift, setShift] = useState(() => JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Shift | null);
  const [order, setOrder] = useState<OrderResponseDto | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef(shift);

  const save = (next: Shift | null) => {
    current.current = next;
    if (next) sessionStorage.setItem(KEY, JSON.stringify(next));
    else sessionStorage.removeItem(KEY);
    setShift(next);
  };
  const change = (part: Partial<Shift>) => {
    if (current.current) save({ ...current.current, ...part });
  };

  function goOffline(why: string | null = null) {
    save(null);
    setOrder(null);
    setOffer(null);
    setProblem(null);
    setNotice(why);
  }

  useEffect(() => {
    if (!current.current) return;
    const abort = new AbortController();
    const { signal } = abort;
    let nextPingAt = 0;
    let seen: Offer | null = null;

    const show = (next: OrderResponseDto) => {
      if (!signal.aborted) setOrder(next);
    };

    function noteOffer(id: string | undefined) {
      if (seen && seen.id !== id) {
        const misses = current.current!.misses + 1;
        if (misses >= MISSES_BEFORE_OFFLINE) {
          goOffline(`You missed ${misses} offers, so you’re offline.`);
          return false;
        }
        change({ misses });
        setNotice('That offer ran out, so dispatch is offering the order again.');
      }
      if (seen?.id !== id) {
        seen = id ? { id, endsAt: Date.now() + OFFER_MS } : null;
        setOffer(seen);
      }
      return true;
    }

    async function ride(to: Location, tripMetres: number) {
      const { rider, at } = current.current!;
      const next = stepTowards(at, to, tripMetres);
      await actorApi.ping(rider, next);
      if (!signal.aborted) change({ at: next });
    }

    async function step(): Promise<boolean> {
      const { rider, restaurant, customer, kitchen, home, at, dish, orderKey, orderId } = current.current!;
      if (!orderId) {
        const placed = await actorApi.placeOrder(
          customer,
          { restaurant_id: restaurant.id, items: [{ ...dish, quantity: 1 }], dropoff: home },
          orderKey,
        );
        if (!signal.aborted) change({ orderId: placed.id });
        show(placed);
        return true;
      }
      if (performance.now() >= nextPingAt) {
        nextPingAt = performance.now() + PING_EVERY_MS;
        await actorApi.ping(rider, at);
      }
      const now = await actorApi.order(customer, orderId);
      show(now);
      if (signal.aborted) return true;

      switch (now.status) {
        case 'PLACED':
          await sleep(CUSTOMER_PAYS_AFTER_MS, signal);
          if (signal.aborted) return true;
          if (now.payment_status === 'UNPAID') await actorApi.payOrder(customer, orderId);
          show(await actorApi.moveOrder(restaurant, orderId, 'ACCEPTED'));
          return true;
        case 'ACCEPTED':
          await sleep(COOK_MS, signal);
          if (!signal.aborted) show(await actorApi.moveOrder(restaurant, orderId, 'READY'));
          return true;
        case 'READY': {
          if (now.rider_id === rider.id) {
            seen = null;
            setOffer(null);
            if (!isAt(at, kitchen)) await ride(kitchen, DROPOFF_METRES);
            return true;
          }
          const offers = await actorApi.offers(rider);
          if (signal.aborted) return true;
          const offerId = offers.find((one) => one.order_id === orderId)?.offer_id;
          // The offer also disappears when it is accepted, which is not a miss.
          if (seen && seen.id !== offerId && (await actorApi.order(customer, orderId)).rider_id) return true;
          if (signal.aborted) return true;
          return noteOffer(offerId);
        }
        case 'PICKED_UP':
          if (!isAt(at, home)) await ride(home, distanceMetres(kitchen, home));
          return true;
        default:
          return false;
      }
    }

    void repeat(step, STEP_MS, signal, (error) =>
      setProblem(
        error instanceof ApiError && error.status === 401
          ? new Error('This shift is too old to continue. Go offline, then start a new one.')
          : error,
      ),
    );
    return () => abort.abort();
  }, [shift?.rider.id, shift?.orderKey]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'OFFER_EXPIRED') setNotice('Too late, that offer had run out. Dispatch will offer the order again.');
      else if (code === 'ROUTE_NOT_FOUND') setProblem(new Error('Test rides are switched off on this server.'));
      else setProblem(error as Error);
    }
    setBusy(false);
  }

  return {
    shift,
    order,
    offer,
    notice,
    problem,
    busy,
    goOnline: () => run(async () => save(await startShift())),
    goOffline: () => goOffline(),
    accept: () =>
      run(async () => {
        const { rider } = current.current!;
        const taken = await actorApi.accept(rider, offer!.id);
        setOrder(taken);
        change({ misses: 0 });
      }),
    move: (status: 'PICKED_UP' | 'DELIVERED') =>
      run(async () => {
        const { rider, orderId } = current.current!;
        setOrder(await actorApi.moveOrder(rider, orderId!, status));
      }),
    nextOrder: () =>
      run(async () => {
        setOrder(null);
        change({ ...newOrder(), home: pointNear(current.current!.kitchen, DROPOFF_METRES) });
      }),
  };
}
