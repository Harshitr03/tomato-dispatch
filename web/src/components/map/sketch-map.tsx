import { type CSSProperties, type MouseEvent, useRef } from 'react';
import { distanceMetres, type Location } from '../../../../src/common/geo.js';
import { type MapProps, PIN_LABELS, type PinKind, pinSvg } from './pins';

const METRES_PER_DEGREE = 111_195;
const RINGS_KM = [1, 2, 3, 5, 10, 15];
const FURTHEST_METRES = 18_000;

/** Stands in for Google Maps when there is no key: true distances around the kitchen, but no streets. */
export function SketchMap({ pins, onPick }: MapProps) {
  const reach = useRef(2_500);
  const { kitchen } = pins;
  if (!kitchen) return <div className="map" />;

  for (const at of Object.values(pins)) {
    if (at) reach.current = Math.max(reach.current, Math.min(FURTHEST_METRES, distanceMetres(kitchen, at) * 1.15));
  }
  const shrink = Math.cos((kitchen.lat * Math.PI) / 180);
  // Percentages of a square that is centred on the kitchen.
  const place = (at: Location): CSSProperties => ({
    left: `${50 + (((at.lng - kitchen.lng) * shrink * METRES_PER_DEGREE) / reach.current) * 50}%`,
    top: `${50 - (((at.lat - kitchen.lat) * METRES_PER_DEGREE) / reach.current) * 50}%`,
  });
  const pick = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const metresEast = ((event.clientX - box.left) / box.width - 0.5) * 2 * reach.current;
    const metresNorth = (0.5 - (event.clientY - box.top) / box.height) * 2 * reach.current;
    onPick?.({
      lat: kitchen.lat + metresNorth / METRES_PER_DEGREE,
      lng: kitchen.lng + metresEast / METRES_PER_DEGREE / shrink,
    });
  };

  return (
    <div className="map sketch">
      <div className={onPick ? 'sketch-area pickable' : 'sketch-area'} onClick={onPick && pick}>
        {RINGS_KM.filter((km) => km * 1000 <= reach.current).map((km) => (
          <div key={km} className="ring" style={{ width: `${((km * 1000) / reach.current) * 100}%` }}>
            <span>{km} km</span>
          </div>
        ))}
        {(Object.entries(pins) as [PinKind, Location | null][]).map(
          ([kind, at]) =>
            at && (
              <div key={kind} className={`pin pin-${kind}`} style={place(at)} role="img" aria-label={PIN_LABELS[kind]}>
                <i dangerouslySetInnerHTML={{ __html: pinSvg(kind) }} />
              </div>
            ),
        )}
      </div>
    </div>
  );
}
