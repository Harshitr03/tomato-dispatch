import { useEffect, useState } from 'react';
import { distanceMetres, type Location } from '../../../src/common/geo.js';
import { type Actor, actorApi, api, ApiError, type OrderResponseDto } from '../lib/api';
import { isAt, pointNear, repeat, sleep, stepTowards } from '../lib/riding';
import { Problem } from './problem';

const ACCEPT_AFTER_MS = 3_000;
const COOK_MS = 8_000;
const STEP_MS = 2_000;
const RIDER_STARTS_METRES_AWAY = 700;

interface Saved {
  rider?: Actor;
  at?: Location;
}

const keyOf = (orderId: string) => `tomato.simulation.${orderId}`;
const load = (orderId: string) => JSON.parse(sessionStorage.getItem(keyOf(orderId)) ?? 'null') as Saved | null;

/** Plays the kitchen and the rider from this page, so an order moves on a site where nobody works. */
export function Simulation({ order, kitchen, riderId }: { order: OrderResponseDto; kitchen: Location; riderId?: string }) {
  const [running, setRunning] = useState(() => load(order.id) !== null);
  const [problem, setProblem] = useState<Error | null>(null);

  useEffect(() => {
    if (!running) return;
    const abort = new AbortController();
    void play(order, kitchen, abort.signal, setProblem).then((stopped) => {
      if (!abort.signal.aborted && stopped) setRunning(false);
    });
    return () => abort.abort();
  }, [running, order.id]);

  if (!running && riderId) return null;
  return (
    <section className="simulation">
      {running ? (
        <p className="hint" role="status">
          Simulating the kitchen and rider. Keep this page open until it’s delivered.
        </p>
      ) : (
        <>
          <button
            type="button"
            className="primary"
            onClick={() => {
              sessionStorage.setItem(keyOf(order.id), '{}');
              setProblem(null);
              setRunning(true);
            }}
          >
            Simulate the kitchen and rider
          </button>
          <p className="hint">Nobody works at these kitchens. This plays both parts, so you can follow your order to the door.</p>
        </>
      )}
      {problem && <Problem error={problem} />}
    </section>
  );
}

async function play(
  { id, dropoff }: OrderResponseDto,
  kitchen: Location,
  signal: AbortSignal,
  onProblem: (problem: Error | null) => void,
): Promise<boolean> {
  let saved = load(id) ?? {};
  const save = (change: Saved) => {
    // Leaving the page or signing out ends this run, and a late reply must not bring it back.
    if (signal.aborted) return;
    saved = { ...saved, ...change };
    sessionStorage.setItem(keyOf(id), JSON.stringify(saved));
  };
  const stop = () => {
    sessionStorage.removeItem(keyOf(id));
    return false;
  };

  async function hireRider(): Promise<Actor> {
    if (saved.rider) return saved.rider;
    const { riders } = await api.createActors(kitchen, { riders: 1 });
    save({ rider: { id: riders[0]!.id, token: riders[0]!.token }, at: pointNear(kitchen, RIDER_STARTS_METRES_AWAY) });
    return saved.rider ?? riders[0]!;
  }

  /** Returns true on arrival. */
  async function rideTo(rider: Actor, to: Location, tripMetres: number): Promise<boolean> {
    if (isAt(saved.at!, to)) return true;
    const at = stepTowards(saved.at!, to, tripMetres);
    await actorApi.ping(rider, at);
    save({ at });
    return false;
  }

  async function step(): Promise<boolean> {
    const order = await api.order(id, signal);
    switch (order.status) {
      case 'PLACED':
        await sleep(ACCEPT_AFTER_MS, signal);
        if (!signal.aborted) await api.playKitchen(id);
        return true;
      case 'ACCEPTED': {
        await sleep(COOK_MS, signal);
        if (signal.aborted) return true;
        const rider = await hireRider();
        await actorApi.ping(rider, saved.at!);
        if (!signal.aborted) await api.playKitchen(id);
        return true;
      }
      case 'READY': {
        const rider = await hireRider();
        if (order.rider_id === null) {
          await actorApi.ping(rider, saved.at!);
          const offer = (await actorApi.offers(rider)).find((one) => one.order_id === id);
          if (offer) await actorApi.accept(rider, offer.offer_id);
          return true;
        }
        if (order.rider_id !== rider.id) return stop();
        if (await rideTo(rider, kitchen, RIDER_STARTS_METRES_AWAY)) await actorApi.moveOrder(rider, id, 'PICKED_UP');
        return true;
      }
      case 'PICKED_UP': {
        if (!saved.rider || order.rider_id !== saved.rider.id) return stop();
        if (await rideTo(saved.rider, dropoff, distanceMetres(kitchen, dropoff))) {
          await actorApi.moveOrder(saved.rider, id, 'DELIVERED');
        }
        return true;
      }
      default:
        return stop();
    }
  }

  const goesOn = await repeat(step, STEP_MS, signal, (error) =>
    onProblem(
      error instanceof ApiError && error.code === 'ROUTE_NOT_FOUND'
        ? new Error('Simulation is switched off on this server.')
        : error,
    ),
  );
  if (!goesOn && !signal.aborted) sessionStorage.removeItem(keyOf(id));
  return !goesOn;
}
