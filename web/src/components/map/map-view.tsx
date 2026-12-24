import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import { useSyncExternalStore } from 'react';
import { GoogleMap } from './google-map';
import type { MapProps } from './pins';
import { SketchMap } from './sketch-map';
import { useGlide } from './use-glide';

type State = 'loading' | 'google' | 'sketch';

const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
let state: State = key ? 'loading' : 'sketch';
let started = false;
const listeners = new Set<() => void>();

function become(next: State) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (key && !started) {
    started = true;
    // Google calls this global when it refuses the key, which can be after the map has loaded.
    Object.assign(window, { gm_authFailure: () => become('sketch') });
    setOptions({ key, v: 'weekly' });
    Promise.all([importLibrary('maps'), importLibrary('marker')]).then(
      () => state === 'loading' && become('google'),
      () => become('sketch'),
    );
  }
  return () => void listeners.delete(listener);
}

export function MapView({ pins, onPick }: MapProps) {
  const current = useSyncExternalStore(subscribe, () => state);
  const rider = useGlide(pins.rider);
  const shown = 'rider' in pins ? { ...pins, rider } : pins;

  if (current === 'loading') return <div className="map" aria-busy="true" />;
  const Map = current === 'google' ? GoogleMap : SketchMap;
  return <Map pins={shown} onPick={onPick} />;
}
