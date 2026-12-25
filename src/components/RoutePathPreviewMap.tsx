import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Bus, LocateFixed } from 'lucide-react';
import type { AppLanguage } from '../shared/i18n.ts';
import type { BusTelemetry, TransitRoute } from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';
import { easeMapFitBounds } from '../utils/mapCamera.ts';
import { CARTO_KEY, hasValidCartoKey } from './BusMapCanvas.tsx';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface RoutePathPreviewMapProps {
  route: TransitRoute;
  buses?: BusTelemetry[];
  isDarkMode?: boolean;
  lang?: AppLanguage;
}

/**
 * Lightweight lazy-mounted Leaflet mini-map previewing a route corridor path, stops, and live buses.
 */
export function RoutePathPreviewMap({
  route,
  buses = [],
  isDarkMode = true,
  lang = 'en',
}: RoutePathPreviewMapProps) {
  const isTe = lang === 'te';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const busLayerRef = useRef<L.LayerGroup | null>(null);
  const boundsRef = useRef<L.LatLngBounds | null>(null);
  const [showBuses, setShowBuses] = useState(true);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const coords: [number, number][] =
      route.path.length >= 2
        ? route.path.map((p) => [p.lat, p.lng])
        : route.stops.map((s) => [s.position.lat, s.position.lng]);

    if (coords.length === 0) return;

    const map = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      scrollWheelZoom: false,
      dragging: true,
      doubleClickZoom: true,
    });
    mapRef.current = map;

    const useCarto = hasValidCartoKey();
    const tileUrl = useCarto
      ? isDarkMode
        ? `https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`
        : `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`
      : '/api/tiles/osm/{z}/{x}/{y}.png';

    L.tileLayer(tileUrl, {
      maxZoom: 18,
      className: !useCarto && isDarkMode ? 'busbro-dark-tiles' : '',
    }).addTo(map);

    const line = L.polyline(coords, {
      color: route.color || '#DC2626',
      weight: 4,
      opacity: 0.9,
      lineJoin: 'round',
      lineCap: 'round',
    }).addTo(map);

    route.stops.forEach((stop, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === route.stops.length - 1;
      const isEndpoint = isStart || isEnd;
      const marker = L.circleMarker([stop.position.lat, stop.position.lng], {
        radius: isEndpoint ? 6.5 : 3.5,
        color: '#FFFFFF',
        weight: isEndpoint ? 2 : 1,
        fillColor: isStart ? '#10B981' : isEnd ? '#EF4444' : route.color || '#14B8A6',
        fillOpacity: 1,
      });

      if (isEndpoint) {
        const tag = isStart ? (isTe ? 'ప్రారంభం' : 'Start') : isTe ? 'ముగింపు' : 'End';
        marker.bindTooltip(`${escapeHtml(tag)}: ${escapeHtml(stop.name)}`, {
          direction: isStart ? 'left' : 'right',
          offset: [isStart ? -6 : 6, 0],
          permanent: true,
          className:
            'text-[10px] font-semibold !px-1.5 !py-0.5 !rounded !shadow-sm !border-slate-700 !bg-slate-900/90 !text-white',
        });
      } else {
        marker.bindTooltip(escapeHtml(stop.name), { direction: 'top', offset: [0, -4] });
      }
      marker.addTo(map);
    });

    busLayerRef.current = L.layerGroup().addTo(map);

    try {
      const bounds = line.getBounds();
      if (bounds.isValid()) {
        boundsRef.current = bounds;
        map.fitBounds(bounds, { padding: [26, 26], maxZoom: 14 });
      }
    } catch {
      boundsRef.current = null;
      map.setView(coords[0], 12);
    }

    return () => {
      boundsRef.current = null;
      busLayerRef.current = null;
      mapRef.current = null;
      map.remove();
    };
  }, [route, isDarkMode, isTe]);

  useEffect(() => {
    const layer = busLayerRef.current;
    if (!layer || !mapRef.current) return;
    layer.clearLayers();
    if (!showBuses) return;

    buses.forEach((bus) => {
      const isLive = bus.dataSource === 'live';
      const fillColor = !isLive
        ? '#94A3B8'
        : bus.status === 'delayed' || bus.delayMinutes >= 5
          ? '#F59E0B'
          : '#10B981';
      const speedText = bus.speedKmh !== null ? `${bus.speedKmh} km/h` : '—';
      const label = `${escapeHtml(bus.fleetNumber)} · ${escapeHtml(speedText)} · ${escapeHtml(formatEta(bus.etaSeconds))}`;

      L.circleMarker([bus.position.lat, bus.position.lng], {
        radius: 6,
        color: '#FFFFFF',
        weight: 2,
        fillColor,
        fillOpacity: 1,
      })
        .bindTooltip(label, { direction: 'top', offset: [0, -6] })
        .addTo(layer);
    });
  }, [buses, showBuses]);

  const handleFitRoute = () => {
    const map = mapRef.current;
    const bounds = boundsRef.current;
    if (map && bounds && bounds.isValid()) {
      easeMapFitBounds(map, bounds, { padding: [26, 26], maxZoom: 14 });
    }
  };

  const liveCount = buses.filter((b) => b.dataSource === 'live').length;

  return (
    <div className="w-full h-44 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700/80 bg-slate-100 dark:bg-slate-900 relative">
      <div ref={containerRef} className="w-full h-full" />
      <div className="pointer-events-none absolute top-1.5 left-2 z-[400] flex items-center gap-1.5">
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-[10px] font-medium text-emerald-300">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          {isTe ? 'ప్రారంభం' : 'Start'}
        </span>
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-[10px] font-medium text-red-300">
          <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
          {isTe ? 'ముగింపు' : 'End'}
        </span>
      </div>
      <div className="absolute top-1.5 right-2 z-[400] flex items-center gap-1">
        {buses.length > 0 && (
          <button
            type="button"
            onClick={() => setShowBuses((prev) => !prev)}
            aria-pressed={showBuses}
            title={
              showBuses
                ? isTe
                  ? 'బస్సులను దాచు'
                  : 'Hide live buses'
                : isTe
                  ? 'బస్సులను చూపు'
                  : 'Show live buses'
            }
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer ${
              showBuses
                ? 'bg-emerald-600/90 text-white'
                : 'bg-slate-950/75 text-slate-300 hover:text-white'
            }`}
          >
            <Bus className="w-3 h-3" />
            <span>{isTe ? 'బస్సులు' : 'Buses'}</span>
          </button>
        )}
        <button
          type="button"
          onClick={handleFitRoute}
          title={isTe ? 'రూట్‌ను సరిపోయేలా జూమ్ చేయండి' : 'Fit route corridor'}
          aria-label={isTe ? 'రూట్‌ను సరిపోయేలా జూమ్ చేయండి' : 'Fit route corridor'}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/75 hover:bg-slate-900 text-slate-200 hover:text-white text-[10px] font-semibold transition-colors cursor-pointer"
        >
          <LocateFixed className="w-3 h-3" />
          <span>{isTe ? 'ఫిట్' : 'Fit'}</span>
        </button>
      </div>
      <div className="pointer-events-none absolute bottom-1.5 right-2 z-[400] flex items-center gap-1.5">
        {buses.length > 0 && showBuses && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-[10px] font-mono text-emerald-300">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                liveCount > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
              }`}
            />
            {liveCount > 0
              ? `${liveCount} ${isTe ? 'లైవ్' : 'live'}`
              : `${buses.length} ${isTe ? 'బస్సు' : 'bus'}`}
          </span>
        )}
        <span className="px-1.5 py-0.5 rounded bg-slate-950/75 text-[10px] font-mono text-slate-200">
          {route.stops.length} {isTe ? 'స్టాప్‌లు' : 'stops'} · {route.distanceKm.toFixed(1)} km
        </span>
      </div>
    </div>
  );
}
