import type { Location } from '../../../../src/common/geo.js';

export type PinKind = 'kitchen' | 'home' | 'rider';
export type Pins = Partial<Record<PinKind, Location | null>>;

export interface MapProps {
  pins: Pins;
  /** Called with the place someone clicks. Leave out for a map that only shows. */
  onPick?: (at: Location) => void;
}

export const PIN_LABELS: Record<PinKind, string> = { kitchen: 'Kitchen', home: 'Delivery address', rider: 'Rider' };

const ICONS: Record<PinKind, string> = {
  kitchen: 'M8 7v5a2 2 0 0 0 4 0V7M10 7v18M22 25V7c-3 1-4 5-4 9h4',
  home: 'M7 16 16 8l9 8M10 14v10h12V14',
  rider: 'M10 24a3 3 0 1 0 0-6 3 3 0 0 0 0 6M23 24a3 3 0 1 0 0-6 3 3 0 0 0 0 6M10 21h7l4-10h-4M21 11l2 7',
};

export const pinSvg = (kind: PinKind) =>
  `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="${ICONS[kind]}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
