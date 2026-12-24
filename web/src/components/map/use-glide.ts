import { useEffect, useRef, useState } from 'react';
import type { Location } from '../../../../src/common/geo.js';

const LONGEST_MS = 5_000;

/** Moves smoothly between position updates, taking about as long as they are apart. */
export function useGlide(target: Location | null | undefined): Location | null {
  const [shown, setShown] = useState<Location | null>(target ?? null);
  const shownRef = useRef(shown);
  const updatedAt = useRef(0);
  const { lat, lng } = target ?? {};

  useEffect(() => {
    const show = (at: Location | null) => {
      shownRef.current = at;
      setShown(at);
    };
    if (lat === undefined || lng === undefined) return show(null);

    const from = shownRef.current;
    const startedAt = performance.now();
    const duration = Math.min(LONGEST_MS, startedAt - updatedAt.current);
    updatedAt.current = startedAt;
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return show({ lat, lng });
    if (from.lat === lat && from.lng === lng) return;

    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, (now - startedAt) / duration));
      show({ lat: from.lat + (lat - from.lat) * t, lng: from.lng + (lng - from.lng) * t });
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [lat, lng]);

  return shown;
}
