import { useEffect, useRef } from 'react';
import type { Location } from '../../../../src/common/geo.js';
import { type MapProps, PIN_LABELS, type PinKind, pinSvg } from './pins';

// Google requires a map id for custom markers and provides this one for maps without their own style.
const MAP_ID = 'DEMO_MAP_ID';

/** Only render this once Google Maps has loaded. */
export function GoogleMap({ pins, onPick }: MapProps) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<google.maps.Map>(null);
  const markers = useRef(new Map<PinKind, google.maps.marker.AdvancedMarkerElement>());
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    const created = new google.maps.Map(element.current!, {
      mapId: MAP_ID,
      center: pins.kitchen ?? pins.home,
      zoom: 13,
      maxZoom: 18,
      disableDefaultUI: true,
      zoomControl: true,
      clickableIcons: false,
      gestureHandling: 'cooperative',
    });
    created.addListener('click', (event: google.maps.MapMouseEvent) => {
      if (event.latLng) pick.current?.(event.latLng.toJSON());
    });
    map.current = created;
    return () => {
      google.maps.event.clearInstanceListeners(created);
      markers.current.clear();
    };
  }, []);

  useEffect(() => {
    for (const [kind, at] of Object.entries(pins) as [PinKind, Location | null][]) {
      let marker = markers.current.get(kind);
      if (!marker) {
        const content = document.createElement('div');
        content.className = `pin pin-${kind} on-google`;
        content.innerHTML = `<i>${pinSvg(kind)}</i>`;
        marker = new google.maps.marker.AdvancedMarkerElement({ content, title: PIN_LABELS[kind] });
        markers.current.set(kind, marker);
      }
      marker.position = at;
      marker.map = at ? map.current : null;
    }
  });

  const { kitchen, home, rider } = pins;
  useEffect(() => {
    const places = [kitchen, home, rider].filter((at) => at != null);
    // While someone is choosing a place, the map only moves if their place is out of view.
    if (places.length < 2 || (pick.current && map.current!.getBounds()?.contains(home!))) return;
    const bounds = new google.maps.LatLngBounds();
    for (const at of places) bounds.extend(at);
    map.current!.fitBounds(bounds, pick.current ? 36 : 72);
  }, [kitchen?.lat, kitchen?.lng, home?.lat, home?.lng, Boolean(rider)]);

  return <div ref={element} className="map" />;
}
