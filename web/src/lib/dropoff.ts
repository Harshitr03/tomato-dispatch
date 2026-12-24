import { useState } from 'react';
import type { Location } from '../../../src/common/geo.js';

const KEY = 'tomato.dropoff';
export const FURTHEST_METRES = 15_000;

export function useDropoff() {
  const [dropoff, setDropoff] = useState<Location | null>(
    () => JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Location | null,
  );
  const deliverTo = (at: Location) => {
    sessionStorage.setItem(KEY, JSON.stringify(at));
    setDropoff(at);
  };
  return { dropoff, deliverTo };
}

export const whereAmI = () =>
  new Promise<Location>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      () => reject(new Error('Your browser didn’t share your location. Pick your spot on the map when you order.')),
      { timeout: 10_000 },
    ),
  );
