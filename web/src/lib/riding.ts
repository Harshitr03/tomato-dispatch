import { distanceMetres, type Location } from '../../../src/common/geo.js';
import { ApiError } from './api';

const STEPS_PER_TRIP = 14;

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

export const isAt = (at: Location, place: Location) => distanceMetres(at, place) < 5;

/** One step of a trip. Every trip takes about as many steps, however long it is. */
export function stepTowards(at: Location, to: Location, tripMetres: number): Location {
  const left = distanceMetres(at, to);
  const part = Math.max(60, tripMetres / STEPS_PER_TRIP) / left;
  if (!(part < 1)) return to;
  return { lat: at.lat + (to.lat - at.lat) * part, lng: at.lng + (to.lng - at.lng) * part };
}

/** A point this far away in a random direction. */
export function pointNear(place: Location, metres: number): Location {
  const angle = Math.random() * 2 * Math.PI;
  const degrees = metres / 111_195;
  return {
    lat: place.lat + degrees * Math.cos(angle),
    lng: place.lng + (degrees * Math.sin(angle)) / Math.cos((place.lat * Math.PI) / 180),
  };
}

/** Repeats a step until it returns false. Connection problems and lost races are tried again; anything else ends it. */
export async function repeat(
  step: () => Promise<boolean>,
  everyMs: number,
  signal: AbortSignal,
  onProblem: (problem: Error | null) => void,
): Promise<boolean> {
  while (!signal.aborted) {
    try {
      const goOn = await step();
      if (signal.aborted) return true;
      onProblem(null);
      if (!goOn) return false;
    } catch (error) {
      if (signal.aborted) return true;
      const lostRace = error instanceof ApiError && error.status === 409;
      const temporary = error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);
      if (!lostRace) onProblem(error as Error);
      if (!lostRace && !temporary) return false;
    }
    await sleep(everyMs, signal);
  }
  return true;
}
