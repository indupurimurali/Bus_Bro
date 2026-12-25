import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Compass,
  Crosshair,
  GitCompareArrows,
  List,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Maximize2,
  Menu,
  Minimize2,
  Moon,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Route,
  Satellite,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { StreamStatus } from '../services/busApiClient.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import {
  ROUTE_COMPARE_COLORS,
  type SharedCompareStop,
  buildRoutePolylinePoints,
  findSharedStopsBetweenRoutes,
  pickDefaultComparePair,
} from '../shared/routeCompare.ts';
import { computeDistanceMeters } from '../shared/transitEngine.ts';
import type {
  BusStop,
  BusTelemetry,
  CrowdReport,
  FeedMeta,
  LatLng,
  SimulationState,
  TransitRoute,
} from '../shared/types.ts';
import {
  formatCompass,
  formatDistance,
  formatEta,
  formatRelativeEpoch,
  getBusStatusMeta,
  getCrowdLabel,
} from '../utils/formatters.ts';
import { easeMapTo } from '../utils/mapCamera.ts';
import type { LiveGeolocationController } from '../utils/useLiveGeolocation.ts';
import { VIZAG_QUICK_HUBS } from './CommandPaletteModal.tsx';
import { RouteComparePanel } from './RouteComparePanel.tsx';
import type { DashboardTab } from './TopNav.tsx';

const CARTO_KEY = "PASTE_MY_KEY_HERE";
export { CARTO_KEY };

export function hasValidCartoKey(): boolean {
  const k = CARTO_KEY.trim();
  return k.length > 0 && k !== "PASTE_MY_KEY_HERE";
}

const VIZAG_CENTER: [number, number] = [17.735, 83.29];
const VIZAG_ZOOM = 12;

type BasemapStyle = 'voyager' | 'osm' | 'satellite' | 'dark';

const USE_CARTO = hasValidCartoKey();

const BASEMAP_CONFIG: Record<
  BasemapStyle,
  { url: string; attribution: string; label: string; maxZoom: number; tileClassName?: string }
> = {
  voyager: USE_CARTO
    ? {
        url: `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a>',
        label: 'Voyager',
        maxZoom: 19,
      }
    : {
        url: '/api/tiles/osm/{z}/{x}/{y}.png',
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
        label: 'Voyager',
        maxZoom: 19,
      },
  osm: {
    url: '/api/tiles/osm/{z}/{x}/{y}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    label: 'OSM Street',
    maxZoom: 19,
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
    label: 'Satellite',
    maxZoom: 18,
  },
  dark: USE_CARTO
    ? {
        url: `https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a>',
        label: 'Night',
        maxZoom: 19,
      }
    : {
        url: '/api/tiles/osm/{z}/{x}/{y}.png',
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
        label: 'Night',
        maxZoom: 19,
        tileClassName: 'busbro-dark-tiles',
      },
};

const VIZAG_HUBS: Array<{ name: string; position: LatLng; zoom: number }> = [
  { name: 'Dwaraka Bus Station (RTC)', position: { lat: 17.7252, lng: 83.3065 }, zoom: 15 },
  { name: 'Maddilapalem Depot', position: { lat: 17.7374, lng: 83.3212 }, zoom: 15 },
  { name: 'Visakhapatnam Railway Stn', position: { lat: 17.7219, lng: 83.2896 }, zoom: 15 },
  { name: 'NAD Kotha Road Junction', position: { lat: 17.7445, lng: 83.2314 }, zoom: 15 },
  { name: 'Gajuwaka Main Centre', position: { lat: 17.6889, lng: 83.2089 }, zoom: 14 },
  { name: 'RK Beach / Beach Road', position: { lat: 17.7143, lng: 83.3236 }, zoom: 15 },
  { name: 'Simhachalam Junction', position: { lat: 17.7664, lng: 83.2504 }, zoom: 15 },
];

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getBusRingColor(status: BusTelemetry['status']): string {
  if (status === 'alert') return '#DC2626';
  if (status === 'delayed') return '#D97706';
  if (status === 'boarding') return '#0D9488';
  return '#16A34A';
}

function isBusStaleOrScheduled(bus: BusTelemetry): boolean {
  if (bus.dataSource && bus.dataSource !== 'live') return true;
  if (bus.fixTimestampEpoch && Number.isFinite(bus.fixTimestampEpoch)) {
    const ageSec = Date.now() / 1000 - bus.fixTimestampEpoch;
    if (ageSec > 300) return true;
  }
  return false;
}

function getBusStyleSig(bus: BusTelemetry, isSelected: boolean): string {
  const safeCode = escapeHtml(bus.routeCode.slice(0, 6));
  const safeFleet = escapeHtml(bus.fleetNumber);
  const dimmed = !isSelected && isBusStaleOrScheduled(bus) ? '1' : '0';
  return `${isSelected ? '1' : '0'}:${dimmed}:${bus.status}:${safeCode}:${safeFleet}`;
}

function getBusTelemetrySig(bus: BusTelemetry): string {
  const heading = Number.isFinite(bus.heading) ? Math.round(bus.heading) : 0;
  return `${bus.position.lat.toFixed(5)}:${bus.position.lng.toFixed(5)}:${heading}:${bus.fixTimestampEpoch ?? ''}`;
}

function unwrapHeadingAngle(prevAngle: number, targetHeading: number): number {
  const normalized = ((targetHeading % 360) + 360) % 360;
  const prevMod = ((prevAngle % 360) + 360) % 360;
  let delta = normalized - prevMod;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return prevAngle + delta;
}

function createBusMarkerIcon(
  bus: BusTelemetry,
  isSelected: boolean,
  unwrappedHeading: number,
  pingPhase: 'a' | 'b' | '' = ''
): L.DivIcon {
  const isAlert = bus.status === 'alert';
  const isDelayed = bus.status === 'delayed';
  const isDimmed = !isSelected && isBusStaleOrScheduled(bus);
  const badgeBg = isAlert
    ? '#DC2626'
    : isDelayed
      ? '#D97706'
      : isSelected
        ? '#0F172A'
        : isDimmed
          ? '#475569'
          : '#14532D';
  const ringColor = getBusRingColor(bus.status);
  const safeCode = escapeHtml(bus.routeCode.slice(0, 6));
  const safeFleet = escapeHtml(bus.fleetNumber);
  const busWidth = isSelected ? 24 : 19;
  const busHeight = isSelected ? 40 : 32;
  const ringSize = isSelected ? 48 : 38;

  const showAmbientPulse = isSelected || isAlert || isDelayed;
  const haloHtml = isSelected
    ? `<span style="position:absolute;left:50%;top:50%;width:${ringSize}px;height:${ringSize}px;transform:translate(-50%,-50%);border-radius:9999px;background:${ringColor};opacity:0.2;pointer-events:none;"></span>`
    : '';
  const ambientPulseHtml = showAmbientPulse
    ? `<span class="busbro-pulse-ring" style="width:${ringSize}px;height:${ringSize}px;border:2px solid ${ringColor};background:${ringColor}22;"></span>`
    : '';
  const telemetryPingHtml = `<span class="busbro-telemetry-ping" data-ping="${pingPhase}" style="width:${ringSize}px;height:${ringSize}px;border:2.5px solid ${ringColor};"></span>`;

  const fleetTagHtml = isSelected
    ? `<div style="position:absolute;top:calc(100% + 3px);left:50%;transform:translateX(-50%);padding:2px 6px;border-radius:4px;background:#0F172A;color:#FFFFFF;font-family:var(--font-mono);font-size:10px;font-weight:600;line-height:1.1;white-space:nowrap;box-shadow:0 1px 4px rgba(15,23,42,0.35);">${safeFleet}</div>`
    : '';

  // Top-down green bus SVG facing North (0 deg), rotated smoothly by GPS bearing
  const busSvg = `
    <svg width="${busWidth}" height="${busHeight}" viewBox="0 0 28 46" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;filter:drop-shadow(0 2px 3px rgba(15,23,42,0.32));">
      <!-- Side mirrors -->
      <rect x="0.5" y="9" width="3" height="4.5" rx="1" fill="#14532D"/>
      <rect x="24.5" y="9" width="3" height="4.5" rx="1" fill="#14532D"/>
      <!-- Main green bus chassis -->
      <rect x="3" y="2" width="22" height="42" rx="6" fill="#16A34A" stroke="#14532D" stroke-width="1.6"/>
      <!-- Yellow headlights (front corners) -->
      <ellipse cx="7.5" cy="3.8" rx="2.6" ry="1.5" fill="#FDE047" stroke="#CA8A04" stroke-width="0.6"/>
      <ellipse cx="20.5" cy="3.8" rx="2.6" ry="1.5" fill="#FDE047" stroke="#CA8A04" stroke-width="0.6"/>
      <!-- Light-blue panoramic front windshield -->
      <path d="M5.6 7.5C5.6 6.2 6.8 5.4 8.4 5.4H19.6C21.2 5.4 22.4 6.2 22.4 7.5L21.5 13.6C21.3 14.5 20.5 15 19.5 15H8.5C7.5 15 6.7 14.5 6.5 13.6L5.6 7.5Z" fill="#7DD3FC" stroke="#0284C7" stroke-width="0.9"/>
      <!-- Subtle windshield sheen -->
      <path d="M8.2 7.2H15.5L13.5 13.2H7.6L8.2 7.2Z" fill="#BAE6FD" opacity="0.65"/>
      <!-- Roof deck & AC units -->
      <rect x="6.5" y="17.5" width="15" height="20" rx="3" fill="#22C55E" stroke="#15803D" stroke-width="0.9"/>
      <rect x="9.5" y="20.5" width="9" height="5.5" rx="1.5" fill="#DCFCE7" opacity="0.85"/>
      <rect x="9.5" y="29" width="9" height="4.5" rx="1.2" fill="#15803D" opacity="0.65"/>
      <!-- Rear window -->
      <rect x="7" y="39" width="14" height="2.6" rx="1.2" fill="#BAE6FD" opacity="0.85"/>
      <!-- Rear tail lights -->
      <rect x="5" y="42.2" width="3.5" height="1.4" rx="0.6" fill="#F87171"/>
      <rect x="19.5" y="42.2" width="3.5" height="1.4" rx="0.6" fill="#F87171"/>
    </svg>
  `;

  const styleSig = getBusStyleSig(bus, isSelected);

  const shellOpacity = isDimmed ? 'opacity:0.55;filter:saturate(0.45);' : '';
  const badgeBorderStyle = isDimmed ? 'border:1px dashed rgba(255,255,255,0.85);' : 'border:1px solid rgba(255,255,255,0.9);';

  const html = `
    <div class="busbro-bus-shell" data-sig="${styleSig}" style="position:relative;width:${busWidth}px;height:${busHeight}px;transform:translate(-50%,-50%);cursor:pointer;user-select:none;${shellOpacity}">
      ${haloHtml}
      ${ambientPulseHtml}
      ${telemetryPingHtml}
      <!-- Upright small route-number badge above the bus -->
      <div style="position:absolute;bottom:calc(100% + 3px);left:50%;transform:translateX(-50%);padding:1.5px 5px;border-radius:4px;background:${badgeBg};color:#FFFFFF;${badgeBorderStyle}font-family:var(--font-mono);font-size:${isSelected ? 10 : 9}px;font-weight:700;letter-spacing:-0.01em;line-height:1.15;white-space:nowrap;box-shadow:0 1px 3px rgba(15,23,42,0.3);z-index:2;">
        ${safeCode}
      </div>
      <!-- Rotated top-down bus graphic -->
      <div class="busbro-bus-rotator" style="position:relative;z-index:1;width:100%;height:100%;transform:rotate(${unwrappedHeading}deg);">
        ${busSvg}
      </div>
      ${fleetTagHtml}
    </div>
  `;

  return L.divIcon({
    html,
    className: 'busbro-leaflet-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    popupAnchor: [0, -24],
  });
}

function buildBusPopupHtml(
  bus: BusTelemetry,
  lang: AppLanguage,
  crowd?: CrowdReport | null
): string {
  const statusMeta = getBusStatusMeta(bus.status, bus.delayMinutes);
  const speedText = bus.speedKmh !== null ? `${bus.speedKmh} km/h` : 'GPS';
  const compassText = formatCompass(bus.heading);
  const etaText = formatEta(bus.etaSeconds);
  const fixAge = formatRelativeEpoch(bus.fixTimestampEpoch);
  const statusColor =
    bus.status === 'alert'
      ? '#DC2626'
      : bus.status === 'delayed'
        ? '#B45309'
        : bus.status === 'boarding'
          ? '#0F766E'
          : '#047857';
  const crowdBadge = crowd
    ? (() => {
        const cm = getCrowdLabel(crowd.level, lang);
        const bg =
          crowd.level === 'seats'
            ? '#DCFCE7'
            : crowd.level === 'standing'
              ? '#FEF3C7'
              : '#FEE2E2';
        const fg =
          crowd.level === 'seats'
            ? '#166534'
            : crowd.level === 'standing'
              ? '#92400E'
              : '#991B1B';
        return `<span style="display:inline-block;margin-top:6px;padding:2px 7px;border-radius:6px;background:${bg};color:${fg};font-size:10px;font-weight:700;">${escapeHtml(cm.label)} (${crowd.count})</span>`;
      })()
    : '';
  const nextStopLbl = lang === 'te' ? 'తదుపరి స్టాప్' : 'Next Stop';
  const speedLbl = lang === 'te' ? 'వేగం & దిశ' : 'Speed &amp; Bearing';
  const fixLbl = lang === 'te' ? 'GPS సమయం' : 'GPS Fix';

  return `
    <div style="min-width:225px;font-family:var(--font-sans);">
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;">
        <strong style="font-family:var(--font-display);font-size:14px;font-weight:700;">
          ${escapeHtml(bus.fleetNumber)} &middot; ${escapeHtml(bus.routeCode)}
        </strong>
        <span style="font-size:11px;font-weight:600;color:${statusColor};white-space:nowrap;">
          ${escapeHtml(statusMeta.label)}
        </span>
      </div>
      <div style="font-size:12px;opacity:0.78;margin-top:2px;">
        ${escapeHtml(bus.routeName)}
      </div>
      ${crowdBadge}
      <div style="margin-top:10px;padding-top:8px;border-top:1px solid rgba(148,163,184,0.3);display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;font-size:12px;">
        <div>
          <div style="font-size:10px;opacity:0.65;">${nextStopLbl}</div>
          <div style="font-weight:600;">${escapeHtml(bus.nextStopName)}</div>
        </div>
        <div>
          <div style="font-size:10px;opacity:0.65;">ETA</div>
          <div style="font-family:var(--font-mono);font-weight:600;">${escapeHtml(etaText)}</div>
        </div>
        <div>
          <div style="font-size:10px;opacity:0.65;">${speedLbl}</div>
          <div style="font-family:var(--font-mono);">${escapeHtml(speedText)} &middot; ${escapeHtml(compassText)}</div>
        </div>
        <div>
          <div style="font-size:10px;opacity:0.65;">${fixLbl}</div>
          <div style="font-family:var(--font-mono);">${escapeHtml(fixAge)}</div>
        </div>
      </div>
      <div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.3);font-family:var(--font-mono);font-size:11px;opacity:0.65;">
        ${bus.position.lat.toFixed(4)}, ${bus.position.lng.toFixed(4)}
      </div>
    </div>
  `;
}

function createStopLabelIcon(stopName: string, color: string, isWatched: boolean): L.DivIcon {
  const safeName = escapeHtml(stopName);
  const bg = isWatched ? '#DC2626' : 'rgba(255,255,255,0.96)';
  const fg = isWatched ? '#FFFFFF' : '#0F172A';
  const border = isWatched ? '#B91C1C' : '#CBD5E1';
  const dotBorder = isWatched ? '#DC2626' : color;
  const bellPrefix = isWatched ? '&#128276; ' : '';

  const html = `
    <div style="display:inline-flex;align-items:center;gap:5px;transform:translate(-5px,-50%);pointer-events:none;user-select:none;">
      <span style="width:10px;height:10px;border-radius:9999px;background:#FFFFFF;border:2.5px solid ${dotBorder};box-shadow:0 1px 2px rgba(15,23,42,0.2);flex-shrink:0;"></span>
      <span style="padding:2px 6px;border-radius:4px;background:${bg};color:${fg};border:1px solid ${border};font-family:var(--font-sans);font-size:10px;font-weight:${isWatched ? 600 : 500};line-height:1.2;white-space:nowrap;box-shadow:0 1px 3px rgba(15,23,42,0.12);">${bellPrefix}${safeName}</span>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'busbro-leaflet-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

export interface BusMapCanvasProps {
  buses: BusTelemetry[];
  allBuses?: BusTelemetry[];
  routes?: TransitRoute[];
  vizagStops: BusStop[];
  selectedBusId: string | null;
  watchedStopIds?: string[];
  feed: FeedMeta;
  simulation: SimulationState;
  streamStatus: StreamStatus;
  followSelected: boolean;
  isRefreshing: boolean;
  lang: AppLanguage;
  isDarkMode: boolean;
  focusTarget: { position: LatLng; zoom?: number; version: number } | null;
  geo: LiveGeolocationController;
  isPinningLocation?: boolean;
  crowdReportsByBusId?: Record<string, CrowdReport>;
  isCompareOpen?: boolean;
  compareRouteIds?: [string | null, string | null];
  onChangeCompareRouteIds?: (next: [string | null, string | null]) => void;
  onToggleCompareOpen?: (open: boolean) => void;
  onStartMapPin?: () => void;
  onCancelMapPin?: () => void;
  onFinishMapPin?: (coords: LatLng) => void;
  onSelectBus: (busId: string) => void;
  onSelectStop?: (stop: BusStop) => void;
  onToggleFollow: () => void;
  onToggleRunning: () => void;
  onRefreshNow: () => void;
  onNavigateTab?: (tab: DashboardTab) => void;
  onOpenAiAssistant?: () => void;
  onOpenNearMe?: () => void;
  onToggleLang?: () => void;
  onToggleDarkMode?: () => void;
}

export function BusMapCanvas({
  buses,
  allBuses,
  routes = [],
  vizagStops,
  selectedBusId,
  watchedStopIds = [],
  feed,
  simulation,
  streamStatus,
  followSelected,
  isRefreshing,
  lang,
  isDarkMode,
  focusTarget,
  geo,
  isPinningLocation = false,
  crowdReportsByBusId = {},
  isCompareOpen = false,
  compareRouteIds = [null, null],
  onChangeCompareRouteIds,
  onToggleCompareOpen,
  onStartMapPin,
  onCancelMapPin,
  onFinishMapPin,
  onSelectBus,
  onSelectStop,
  onToggleFollow,
  onToggleRunning,
  onRefreshNow,
  onNavigateTab,
  onOpenAiAssistant,
  onOpenNearMe,
  onToggleLang,
  onToggleDarkMode,
}: BusMapCanvasProps) {
  const t = getStrings(lang);
  const mapWrapperRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const busLayerRef = useRef<L.LayerGroup | null>(null);
  const busMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const busHeadingRef = useRef<Map<string, number>>(new Map());
  const busTelemetrySigRef = useRef<Map<string, string>>(new Map());
  const busPingPhaseRef = useRef<Map<string, 'a' | 'b'>>(new Map());
  const routePolylineRef = useRef<L.Polyline | null>(null);
  const compareLayerRef = useRef<L.LayerGroup | null>(null);
  const allStopsLayerRef = useRef<L.LayerGroup | null>(null);
  const highlightStopsLayerRef = useRef<L.LayerGroup | null>(null);
  const userLocationLayerRef = useRef<L.LayerGroup | null>(null);
  const prevSelectedIdRef = useRef<string | null>(null);
  const lastFocusVersionRef = useRef<number | null>(null);
  const lastFittedCompareKeyRef = useRef<string>('');
  const onSelectBusRef = useRef(onSelectBus);
  const onSelectStopRef = useRef(onSelectStop);

  const [menuOpen, setMenuOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [liveOnlyMode, setLiveOnlyMode] = useState(false);
  const [showAllStops, setShowAllStops] = useState(false);
  const [onlyMatchedRoutes, setOnlyMatchedRoutes] = useState(false);
  const [onlyComparedBuses, setOnlyComparedBuses] = useState(false);
  const [basemap, setBasemap] = useState<BasemapStyle>(isDarkMode ? 'dark' : 'voyager');
  const [mapZoom, setMapZoom] = useState<number>(12);

  const fleetForCompare = allBuses ?? buses;
  const [compareRouteAId, compareRouteBId] = compareRouteIds;

  const userLocation = geo.location;

  useEffect(() => {
    onSelectBusRef.current = onSelectBus;
  }, [onSelectBus]);

  useEffect(() => {
    onSelectStopRef.current = onSelectStop;
  }, [onSelectStop]);

  // Sync Leaflet basemap automatically when app Dark Mode toggles
  useEffect(() => {
    setBasemap((prev) => {
      if (isDarkMode) return 'dark';
      return prev === 'dark' ? 'voyager' : prev;
    });
  }, [isDarkMode]);

  // Close map menu on Escape key
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const displayedBuses = useMemo(() => {
    const useCompareFilter =
      isCompareOpen && onlyComparedBuses && (compareRouteAId || compareRouteBId);
    let list = useCompareFilter
      ? fleetForCompare.filter(
          (b) => b.routeId === compareRouteAId || b.routeId === compareRouteBId
        )
      : onlyMatchedRoutes
        ? buses.filter((b) => b.routeId !== 'unmatched-apsrtc')
        : buses;
    if (liveOnlyMode) {
      list = list.filter((b) => b.dataSource === 'live');
    }
    return list;
  }, [
    buses,
    fleetForCompare,
    isCompareOpen,
    onlyComparedBuses,
    compareRouteAId,
    compareRouteBId,
    onlyMatchedRoutes,
    liveOnlyMode,
  ]);

  const selectedBus = useMemo(
    () => displayedBuses.find((b) => b.id === selectedBusId) ?? buses.find((b) => b.id === selectedBusId) ?? null,
    [displayedBuses, buses, selectedBusId]
  );

  // Compute nearest 3 Vizag stops to current GPS / selected reference location
  const nearbyStops = useMemo(() => {
    if (!userLocation || vizagStops.length === 0) return [];
    return vizagStops
      .map((stop) => ({
        stop,
        distanceMeters: Math.round(computeDistanceMeters(userLocation.coords, stop.position)),
      }))
      .sort((a, b) => a.distanceMeters - b.distanceMeters)
      .slice(0, 3);
  }, [userLocation, vizagStops]);

  // Initialize Leaflet Map once on mount with ResizeObserver for rock-solid layout sizing
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapRef.current) return;

    const map = L.map(container, {
      center: VIZAG_CENTER,
      zoom: VIZAG_ZOOM,
      zoomControl: false,
      preferCanvas: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const cfg = BASEMAP_CONFIG[isDarkMode ? 'dark' : 'voyager'];
    const tileLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      ...(cfg.tileClassName ? { className: cfg.tileClassName } : {}),
    }).addTo(map);

    const allStopsLayer = L.layerGroup().addTo(map);
    const compareLayer = L.layerGroup().addTo(map);
    const highlightStopsLayer = L.layerGroup().addTo(map);
    const userLocationLayer = L.layerGroup().addTo(map);
    const busLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    tileLayerRef.current = tileLayer;
    allStopsLayerRef.current = allStopsLayer;
    compareLayerRef.current = compareLayer;
    highlightStopsLayerRef.current = highlightStopsLayer;
    userLocationLayerRef.current = userLocationLayer;
    busLayerRef.current = busLayer;

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(container);

    const rafId = window.requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
    });

    const onZoomEnd = () => {
      setMapZoom(map.getZoom());
    };
    map.on('zoomend', onZoomEnd);
    setMapZoom(map.getZoom());

    return () => {
      map.off('zoomend', onZoomEnd);
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      busLayerRef.current = null;
      busMarkersRef.current.clear();
      busHeadingRef.current.clear();
      busTelemetrySigRef.current.clear();
      busPingPhaseRef.current.clear();
      allStopsLayerRef.current = null;
      compareLayerRef.current = null;
      highlightStopsLayerRef.current = null;
      userLocationLayerRef.current = null;
      routePolylineRef.current = null;
    };
  }, []);

  // Switch tile basemap cleanly (Voyager, proxied OSM Street, Satellite, Night)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    const cfg = BASEMAP_CONFIG[basemap];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      ...(cfg.tileClassName ? { className: cfg.tileClassName } : {}),
    }).addTo(map);
    tileLayerRef.current.bringToBack();
  }, [basemap]);

  // Interactive tap-to-pin location mode on the map
  useEffect(() => {
    const map = mapRef.current;
    const container = mapContainerRef.current;
    if (!map || !container) return;

    if (!isPinningLocation) {
      container.style.cursor = '';
      return;
    }

    container.style.cursor = 'crosshair';
    const handleMapClick = (e: L.LeafletMouseEvent) => {
      onFinishMapPin?.({ lat: e.latlng.lat, lng: e.latlng.lng });
    };
    map.on('click', handleMapClick);
    return () => {
      container.style.cursor = '';
      map.off('click', handleMapClick);
    };
  }, [isPinningLocation, onFinishMapPin]);

  // Synchronize live APSRTC bus markers in place (with lightweight clustering when zoomed far out)
  useEffect(() => {
    const busLayer = busLayerRef.current;
    const map = mapRef.current;
    if (!busLayer || !map) return;

    const existingMarkers = busMarkersRef.current;
    const activeIds = new Set<string>();
    const shouldCluster = mapZoom <= 11 && displayedBuses.length > 18;

    const individualBuses: BusTelemetry[] = [];
    if (shouldCluster) {
      const cellSize = 0.018;
      const buckets = new Map<string, BusTelemetry[]>();
      for (const bus of displayedBuses) {
        if (bus.id === selectedBusId) {
          individualBuses.push(bus);
          continue;
        }
        const key = `${Math.round(bus.position.lat / cellSize)}:${Math.round(bus.position.lng / cellSize)}`;
        const arr = buckets.get(key);
        if (arr) {
          arr.push(bus);
        } else {
          buckets.set(key, [bus]);
        }
      }

      for (const [key, group] of buckets.entries()) {
        if (group.length === 1) {
          individualBuses.push(group[0]);
          continue;
        }
        const clusterId = `cluster:${key}`;
        activeIds.add(clusterId);
        const avgLat = group.reduce((sum, b) => sum + b.position.lat, 0) / group.length;
        const avgLng = group.reduce((sum, b) => sum + b.position.lng, 0) / group.length;
        const size = group.length >= 20 ? 44 : group.length >= 8 ? 38 : 32;
        const clusterIcon = L.divIcon({
          className: 'busbro-leaflet-marker',
          html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:#DC2626;color:#FFFFFF;border:2.5px solid #FFFFFF;box-shadow:0 4px 12px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-family:var(--font-mono);font-size:12px;font-weight:700;cursor:pointer;transform:translate(-50%,-50%);">${group.length}</div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });
        const existing = existingMarkers.get(clusterId);
        if (existing) {
          existing.setLatLng([avgLat, avgLng]);
          existing.setIcon(clusterIcon);
        } else {
          const marker = L.marker([avgLat, avgLng], {
            icon: clusterIcon,
            zIndexOffset: 500,
            title: `${group.length} live Vizag buses — tap to zoom in`,
          });
          marker.on('click', () => {
            easeMapTo(map, [avgLat, avgLng], Math.min(14, mapZoom + 2), { mode: 'zoom' });
          });
          marker.addTo(busLayer);
          existingMarkers.set(clusterId, marker);
        }
      }
    } else {
      individualBuses.push(...displayedBuses);
    }

    for (const bus of individualBuses) {
      activeIds.add(bus.id);
      const isSelected = bus.id === selectedBusId;
      const latLng: [number, number] = [bus.position.lat, bus.position.lng];
      const rawHeading = Number.isFinite(bus.heading) ? Math.round(bus.heading) : 0;
      const prevAngle = busHeadingRef.current.get(bus.id);
      const nextAngle = prevAngle === undefined ? rawHeading : unwrapHeadingAngle(prevAngle, rawHeading);
      busHeadingRef.current.set(bus.id, nextAngle);

      const telemetrySig = getBusTelemetrySig(bus);
      const prevTelemetrySig = busTelemetrySigRef.current.get(bus.id);
      const telemetryChanged = prevTelemetrySig !== undefined && prevTelemetrySig !== telemetrySig;
      busTelemetrySigRef.current.set(bus.id, telemetrySig);

      const prevPhase = busPingPhaseRef.current.get(bus.id);
      let pingPhase: 'a' | 'b' | '' = '';
      if (telemetryChanged) {
        pingPhase = prevPhase === 'a' ? 'b' : 'a';
        busPingPhaseRef.current.set(bus.id, pingPhase);
      }

      const styleSig = getBusStyleSig(bus, isSelected);
      const popupHtml = buildBusPopupHtml(bus, lang, crowdReportsByBusId[bus.id] ?? null);
      const zOffset = isSelected ? 1000 : Math.round((90 - bus.position.lat) * 10);

      const existing = existingMarkers.get(bus.id);
      if (existing) {
        existing.setLatLng(latLng);
        const el = existing.getElement();
        const shell = el?.querySelector<HTMLElement>('.busbro-bus-shell');
        const rotator = el?.querySelector<HTMLElement>('.busbro-bus-rotator');
        const pingEl = el?.querySelector<HTMLElement>('.busbro-telemetry-ping');
        if (shell && rotator && shell.dataset.sig === styleSig) {
          rotator.style.transform = `rotate(${nextAngle}deg)`;
          if (telemetryChanged && pingEl) {
            pingEl.dataset.ping = pingPhase;
          }
        } else {
          existing.setIcon(createBusMarkerIcon(bus, isSelected, nextAngle, pingPhase));
        }
        existing.setZIndexOffset(zOffset);
        existing.setPopupContent(popupHtml);
      } else {
        const marker = L.marker(latLng, {
          icon: createBusMarkerIcon(bus, isSelected, nextAngle, isSelected ? 'a' : ''),
          zIndexOffset: zOffset,
          title: `${bus.fleetNumber} · Route ${bus.routeCode} (${bus.routeName})`,
        });
        marker.bindPopup(popupHtml, { maxWidth: 280, closeButton: true });
        marker.on('click', () => {
          onSelectBusRef.current(bus.id);
        });
        marker.addTo(busLayer);
        existingMarkers.set(bus.id, marker);
      }
    }

    for (const [id, marker] of existingMarkers.entries()) {
      if (!activeIds.has(id)) {
        busLayer.removeLayer(marker);
        existingMarkers.delete(id);
        busHeadingRef.current.delete(id);
        busTelemetrySigRef.current.delete(id);
        busPingPhaseRef.current.delete(id);
      }
    }
  }, [displayedBuses, selectedBusId, mapZoom, lang, crowdReportsByBusId]);

  // Draw selected bus upcoming route corridor polyline (paused when side-by-side compare overlays both routes)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (routePolylineRef.current) {
      map.removeLayer(routePolylineRef.current);
      routePolylineRef.current = null;
    }

    if (isCompareOpen && (compareRouteAId || compareRouteBId)) return;
    if (!selectedBus) return;
    const points: [number, number][] = [[selectedBus.position.lat, selectedBus.position.lng]];
    for (const stop of selectedBus.upcomingStops) {
      if (stop.position) {
        points.push([stop.position.lat, stop.position.lng]);
      }
    }

    if (points.length >= 2) {
      const corridorColor =
        selectedBus.status === 'alert' || selectedBus.delayMinutes >= 10
          ? '#dc2626'
          : selectedBus.status === 'delayed' || selectedBus.delayMinutes >= 5
            ? '#d97706'
            : selectedBus.routeColor;
      const isDelayedCorridor =
        selectedBus.status === 'alert' ||
        selectedBus.status === 'delayed' ||
        selectedBus.delayMinutes >= 5;
      routePolylineRef.current = L.polyline(points, {
        color: corridorColor,
        weight: isDelayedCorridor ? 5 : 4,
        opacity: isDelayedCorridor ? 0.94 : 0.88,
        dashArray: isDelayedCorridor ? '6 5' : '8 6',
      }).addTo(map);
    }
  }, [selectedBus, isCompareOpen, compareRouteAId, compareRouteBId]);

  const handleFitComparedRoutes = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const pts: [number, number][] = [];
    for (const id of [compareRouteAId, compareRouteBId]) {
      if (!id) continue;
      const route = routes.find((r) => r.id === id);
      if (!route) continue;
      const rBuses = fleetForCompare.filter((b) => b.routeId === route.id);
      pts.push(...buildRoutePolylinePoints(route, rBuses));
    }
    if (pts.length >= 2) {
      map.fitBounds(L.latLngBounds(pts), {
        paddingTopLeft: [window.innerWidth >= 640 ? 390 : 24, 110],
        paddingBottomRight: [36, 60],
        maxZoom: 14,
      });
    }
  }, [compareRouteAId, compareRouteBId, routes, fleetForCompare]);

  // Draw side-by-side comparison polylines, endpoint badges & shared interchange stops
  useEffect(() => {
    const layer = compareLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;

    layer.clearLayers();
    if (!isCompareOpen) {
      lastFittedCompareKeyRef.current = '';
      return;
    }

    const routeA = compareRouteAId ? routes.find((r) => r.id === compareRouteAId) ?? null : null;
    const routeB = compareRouteBId ? routes.find((r) => r.id === compareRouteBId) ?? null : null;
    const combinedPoints: [number, number][] = [];

    const drawRoute = (
      route: TransitRoute,
      color: string,
      slotLabel: 'A' | 'B',
      dashed: boolean
    ) => {
      const rBuses = fleetForCompare.filter((b) => b.routeId === route.id);
      const pts = buildRoutePolylinePoints(route, rBuses);
      if (pts.length < 2) return;
      combinedPoints.push(...pts);

      // Soft white under-stroke keeps both lines crisp on satellite/street tiles
      L.polyline(pts, {
        color: '#FFFFFF',
        weight: 8,
        opacity: 0.72,
      }).addTo(layer);

      L.polyline(pts, {
        color,
        weight: 5,
        opacity: 0.94,
        ...(dashed ? { dashArray: '9 7' } : {}),
      })
        .bindTooltip(
          `<strong>${slotLabel}: Route ${escapeHtml(route.code)}</strong><br/>${escapeHtml(route.origin)} &rarr; ${escapeHtml(route.destination)}`,
          { sticky: true }
        )
        .addTo(layer);

      const startPt = pts[0];
      const endPt = pts[pts.length - 1];
      const endpointBadge = (tag: string) =>
        L.divIcon({
          className: 'busbro-leaflet-marker',
          html: `<div style="transform:translate(-50%,-50%);padding:2px 6px;border-radius:6px;background:${color};color:#FFFFFF;border:2px solid #FFFFFF;font-family:var(--font-mono);font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(15,23,42,0.35);">${escapeHtml(tag)}</div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });

      L.marker(startPt, {
        icon: endpointBadge(`${route.code} Start`),
        title: `${route.code} Start: ${route.origin}`,
        zIndexOffset: 620,
      }).addTo(layer);
      L.marker(endPt, {
        icon: endpointBadge(`${route.code} End`),
        title: `${route.code} End: ${route.destination}`,
        zIndexOffset: 620,
      }).addTo(layer);
    };

    if (routeA) drawRoute(routeA, ROUTE_COMPARE_COLORS.a, 'A', false);
    if (routeB) drawRoute(routeB, ROUTE_COMPARE_COLORS.b, 'B', true);

    if (routeA && routeB) {
      const shared = findSharedStopsBetweenRoutes(routeA, routeB);
      for (const stop of shared) {
        const marker = L.circleMarker([stop.position.lat, stop.position.lng], {
          radius: 7,
          color: '#B45309',
          weight: 2.5,
          fillColor: '#FEF3C7',
          fillOpacity: 1,
        });
        marker.bindTooltip(
          `<strong>${escapeHtml(stop.name)}</strong><br/><span style="font-family:var(--font-mono);font-size:10px;color:#B45309;font-weight:700;">Shared stop · ${escapeHtml(routeA.code)} &amp; ${escapeHtml(routeB.code)}</span>`,
          { direction: 'top', offset: [0, -6] }
        );
        marker.on('click', () => {
          const found: BusStop = vizagStops.find((s) => s.id === stop.id) ?? {
            id: stop.id,
            name: stop.name,
            code: stop.code,
            position: stop.position,
            pathIndex: 0,
          };
          easeMapTo(map, [stop.position.lat, stop.position.lng], Math.max(map.getZoom(), 15), {
            mode: 'jump',
          });
          onSelectStopRef.current?.(found);
        });
        marker.addTo(layer);
      }
    }

    const fitKey = `${compareRouteAId ?? ''}:${compareRouteBId ?? ''}`;
    if (combinedPoints.length >= 2 && lastFittedCompareKeyRef.current !== fitKey) {
      lastFittedCompareKeyRef.current = fitKey;
      map.fitBounds(L.latLngBounds(combinedPoints), {
        paddingTopLeft: [window.innerWidth >= 640 ? 390 : 24, 110],
        paddingBottomRight: [36, 60],
        maxZoom: 14,
      });
    }
  }, [isCompareOpen, compareRouteAId, compareRouteBId, routes, fleetForCompare, vizagStops]);

  // Render optional all-Vizag APSRTC stops layer (clickable to open Arrival Board bottom sheet)
  useEffect(() => {
    const layer = allStopsLayerRef.current;
    if (!layer) return;

    layer.clearLayers();
    if (!showAllStops) return;

    // Build quick live next-bus ETA preview per stop ID / normalized name
    const nextBusByStop = new Map<string, { routeCode: string; etaMin: number; isLive: boolean }>();
    for (const bus of displayedBuses) {
      for (const u of bus.upcomingStops.slice(0, 6)) {
        const etaMin = Math.max(0, Math.round(u.etaSeconds / 60));
        const keyId = u.stopId.toLowerCase();
        const keyName = u.stopName.trim().toLowerCase();
        const prev = nextBusByStop.get(keyId) ?? nextBusByStop.get(keyName);
        if (!prev || etaMin < prev.etaMin) {
          const entry = { routeCode: bus.routeCode, etaMin, isLive: bus.dataSource === 'live' };
          nextBusByStop.set(keyId, entry);
          nextBusByStop.set(keyName, entry);
        }
      }
    }

    for (const stop of vizagStops) {
      const preview =
        nextBusByStop.get(stop.id.toLowerCase()) ??
        nextBusByStop.get(stop.name.trim().toLowerCase());
      const circle = L.circleMarker([stop.position.lat, stop.position.lng], {
        radius: preview ? 6.5 : 5.5,
        color: preview?.isLive ? '#0F766E' : '#0D9488',
        weight: 1.8,
        fillColor: preview?.isLive ? '#5EEAD4' : '#CCFBF1',
        fillOpacity: 0.94,
      });
      const previewLine = preview
        ? `<br/><span style="font-family:var(--font-mono);font-size:10px;color:#0F766E;font-weight:700;">Next: ${escapeHtml(preview.routeCode)} in ${preview.etaMin <= 0 ? 'now' : `${preview.etaMin}m`}${preview.isLive ? ' · Live' : ''}</span>`
        : `<br/><span style="font-family:var(--font-mono);font-size:10px;">Tap for next 3 buses</span>`;
      circle.bindTooltip(`<strong>${escapeHtml(stop.name)}</strong>${previewLine}`, {
        direction: 'top',
        offset: [0, -4],
      });
      circle.on('click', () => {
        const map = mapRef.current;
        if (map) {
          easeMapTo(map, [stop.position.lat, stop.position.lng], Math.max(map.getZoom(), 15), {
            mode: 'jump',
          });
        }
        onSelectStopRef.current?.(stop);
      });
      circle.addTo(layer);
    }
  }, [showAllStops, vizagStops, displayedBuses]);

  // Render highlighted upcoming stops + armed 2-minute watched stops (clickable to open Arrival Board)
  useEffect(() => {
    const layer = highlightStopsLayerRef.current;
    if (!layer) return;

    layer.clearLayers();
    const renderedIds = new Set<string>();

    if (selectedBus) {
      for (const u of selectedBus.upcomingStops.slice(0, 12)) {
        if (!u.position) continue;
        renderedIds.add(u.stopId);
        const isWatched = watchedStopIds.includes(u.stopId);
        const stopObj: BusStop = vizagStops.find((s) => s.id === u.stopId) ?? {
          id: u.stopId,
          name: u.stopName,
          code: u.stopCode,
          position: u.position,
          pathIndex: 0,
        };
        const marker = L.marker([u.position.lat, u.position.lng], {
          icon: createStopLabelIcon(u.stopName, selectedBus.routeColor, isWatched),
          interactive: true,
          zIndexOffset: isWatched ? 650 : 400,
        });
        marker.on('click', () => {
          const map = mapRef.current;
          if (map && u.position) {
            easeMapTo(map, [u.position.lat, u.position.lng], Math.max(map.getZoom(), 15), {
              mode: 'jump',
            });
          }
          onSelectStopRef.current?.(stopObj);
        });
        marker.addTo(layer);
      }
    }

    for (const watchedId of watchedStopIds) {
      if (renderedIds.has(watchedId)) continue;
      const match = vizagStops.find((s) => s.id === watchedId);
      if (!match) continue;
      const marker = L.marker([match.position.lat, match.position.lng], {
        icon: createStopLabelIcon(match.name, '#2563EB', true),
        interactive: true,
        zIndexOffset: 650,
      });
      marker.on('click', () => {
        const map = mapRef.current;
        if (map) {
          easeMapTo(map, [match.position.lat, match.position.lng], Math.max(map.getZoom(), 15), {
            mode: 'jump',
          });
        }
        onSelectStopRef.current?.(match);
      });
      marker.addTo(layer);
    }
  }, [selectedBus, watchedStopIds, vizagStops]);

  // Render live user GPS pin + accuracy circle
  useEffect(() => {
    const layer = userLocationLayerRef.current;
    if (!layer) return;

    layer.clearLayers();
    if (!userLocation) return;

    const { coords, accuracyMeters, label, source } = userLocation;
    if (accuracyMeters && accuracyMeters > 8 && accuracyMeters < 5000) {
      L.circle([coords.lat, coords.lng], {
        radius: accuracyMeters,
        color: '#2563EB',
        weight: 1.5,
        opacity: 0.45,
        fillColor: '#3B82F6',
        fillOpacity: 0.14,
      }).addTo(layer);
    }

    if (source === 'gps') {
      L.circleMarker([coords.lat, coords.lng], {
        radius: 15,
        color: '#3B82F6',
        weight: 1,
        opacity: 0.35,
        fillColor: '#3B82F6',
        fillOpacity: 0.18,
      }).addTo(layer);
    }

    L.circleMarker([coords.lat, coords.lng], {
      radius: 8,
      color: '#FFFFFF',
      weight: 3,
      fillColor: source === 'gps' ? '#2563EB' : '#0D9488',
      fillOpacity: 1,
    })
      .bindTooltip(escapeHtml(label), { direction: 'top' })
      .addTo(layer);
  }, [userLocation]);

  // Smoothly ease camera when user switches buses or follows the selected bus
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!selectedBus) {
      prevSelectedIdRef.current = null;
      return;
    }

    const isNewSelection = prevSelectedIdRef.current !== selectedBus.id;
    prevSelectedIdRef.current = selectedBus.id;

    if (followSelected || isNewSelection) {
      const targetZoom = isNewSelection ? Math.max(map.getZoom(), 14) : map.getZoom();
      easeMapTo(map, [selectedBus.position.lat, selectedBus.position.lng], targetZoom, {
        mode: isNewSelection ? 'switch' : 'follow',
      });
    }
  }, [selectedBus, followSelected]);

  // Smoothly ease camera to explicit focusTarget (e.g., jumping to a stop or corridor hub)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    if (lastFocusVersionRef.current === focusTarget.version) return;
    lastFocusVersionRef.current = focusTarget.version;
    easeMapTo(map, [focusTarget.position.lat, focusTarget.position.lng], focusTarget.zoom ?? 15, {
      mode: 'jump',
    });
  }, [focusTarget]);

  const handleFitVizag = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    easeMapTo(map, VIZAG_CENTER, VIZAG_ZOOM, { mode: 'fit' });
  }, []);

  // Keyboard shortcut: press F on the live map to smoothly fit Visakhapatnam
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        handleFitVizag();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleFitVizag]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === mapWrapperRef.current));
      window.setTimeout(() => {
        mapRef.current?.invalidateSize({ animate: false });
      }, 120);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const wrapper = mapWrapperRef.current;
    if (!wrapper) return;
    try {
      if (document.fullscreenElement === wrapper) {
        await document.exitFullscreen();
      } else if (typeof wrapper.requestFullscreen === 'function') {
        await wrapper.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial in restricted iframe contexts
    }
  }, []);

  const handleStopLiveGps = useCallback(() => {
    geo.stopTracking();
  }, [geo]);

  const handleRequestLiveGps = useCallback(() => {
    // If we already have a live GPS lock, ease immediately while requesting a fresh accuracy update
    if (geo.location && geo.location.source === 'gps' && mapRef.current) {
      easeMapTo(mapRef.current, [geo.location.coords.lat, geo.location.coords.lng], 16, {
        mode: 'jump',
      });
    }
    geo.requestLocation({
      onLocated: (fix) => {
        if (mapRef.current) {
          easeMapTo(mapRef.current, [fix.coords.lat, fix.coords.lng], 16, { mode: 'jump' });
        }
      },
    });
  }, [geo]);

  const handleJumpToHub = useCallback(
    (hub: { name: string; position: LatLng; zoom: number }) => {
      geo.setManualLocation(hub.position, hub.name);
      if (mapRef.current) {
        easeMapTo(mapRef.current, [hub.position.lat, hub.position.lng], hub.zoom, { mode: 'jump' });
      }
      setMenuOpen(false);
    },
    [geo]
  );

  const handleFocusStop = useCallback((stop: BusStop) => {
    if (mapRef.current) {
      easeMapTo(mapRef.current, [stop.position.lat, stop.position.lng], 16, { mode: 'jump' });
    }
    setShowAllStops(true);
    setMenuOpen(false);
  }, []);

  const handleOpenCompare = useCallback(() => {
    if (!onToggleCompareOpen) return;
    const nextOpen = !isCompareOpen;
    if (nextOpen && !compareRouteAId && !compareRouteBId && routes.length >= 2 && onChangeCompareRouteIds) {
      onChangeCompareRouteIds(pickDefaultComparePair(routes, fleetForCompare));
    }
    onToggleCompareOpen(nextOpen);
    setMenuOpen(false);
  }, [
    onToggleCompareOpen,
    isCompareOpen,
    compareRouteAId,
    compareRouteBId,
    routes,
    fleetForCompare,
    onChangeCompareRouteIds,
  ]);

  const handleSelectSharedCompareStop = useCallback(
    (stop: SharedCompareStop) => {
      const map = mapRef.current;
      if (map) {
        easeMapTo(map, [stop.position.lat, stop.position.lng], Math.max(map.getZoom(), 15), {
          mode: 'jump',
        });
      }
      const found: BusStop = vizagStops.find((s) => s.id === stop.id) ?? {
        id: stop.id,
        name: stop.name,
        code: stop.code,
        position: stop.position,
        pathIndex: 0,
      };
      onSelectStopRef.current?.(found);
    },
    [vizagStops]
  );

  const isScheduledFallback =
    feed.isScheduledFallback || feed.provider.includes('Scheduled, not live') || feed.provider.includes('Schedule (IST)');
  const lastUpdatedClock = feed.lastCheckedIso
    ? new Date(feed.lastCheckedIso).toLocaleTimeString('en-IN', {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      })
    : '—';
  const feedLabel = !simulation.running
    ? 'Auto-Refresh Paused'
    : streamStatus === 'offline' || feed.isStaleFallback
      ? t.staleDataNotice
      : isScheduledFallback
        ? t.scheduledNotLive
        : feed.error
          ? t.staleDataNotice
          : streamStatus === 'throttled'
            ? lang === 'te'
              ? 'హై ట్రాఫిక్ · త్రాటిల్‌డ్'
              : 'High Traffic · Throttled'
            : feed.isFresh
              ? `${t.liveBadge} · ${formatRelativeEpoch(feed.feedTimeEpoch)}`
              : feed.feedTimeEpoch
                ? `${t.lastUpdated} ${formatRelativeEpoch(feed.feedTimeEpoch)}`
                : 'Loading...';

  return (
    <div
      ref={mapWrapperRef}
      className="relative flex-1 w-full h-[460px] min-h-[420px] lg:h-auto lg:min-h-[340px] bg-slate-100 dark:bg-[#0D1117] overflow-hidden"
    >
      {/* Live Interactive Leaflet Map Canvas */}
      <div
        ref={mapContainerRef}
        aria-label="Interactive Visakhapatnam APSRTC live bus map"
        className="absolute inset-0 z-0"
      />

      {/* Interactive Tap-to-Pin Location Banner */}
      {isPinningLocation && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-[520] flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-red-600 text-white shadow-xl border border-red-400/50">
          <Crosshair className="w-4 h-4 shrink-0 animate-pulse" />
          <span className="text-xs sm:text-sm font-semibold whitespace-nowrap">
            {lang === 'te'
              ? 'మీ లొకేషన్ సెట్ చేయడానికి మ్యాప్‌లో ఎక్కడైనా ట్యాప్ చేయండి'
              : 'Tap anywhere on the map to set your location'}
          </span>
          {onCancelMapPin && (
            <button
              type="button"
              onClick={onCancelMapPin}
              className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-xs font-bold cursor-pointer"
            >
              {lang === 'te' ? 'రద్దు' : 'Cancel'}
            </button>
          )}
        </div>
      )}

      {/* Compact Top Floating Map Bar */}
      <div className="absolute top-3 left-3 right-3 z-[500] flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        {/* Left: Live / Scheduled status, Last Updated & Refresh */}
        <div className="pointer-events-auto flex items-center gap-1.5 bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xs border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 shadow-sm">
          <span className="inline-flex items-center gap-1.5 pr-2 border-r border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${
                simulation.running && feed.isFresh && !isScheduledFallback && streamStatus === 'live'
                  ? 'bg-emerald-500'
                  : 'bg-amber-500'
              }`}
            />
            {feedLabel}
          </span>
          <span className="hidden md:inline text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 pr-1.5">
            {lastUpdatedClock}
          </span>

          <button
            type="button"
            onClick={onRefreshNow}
            disabled={isRefreshing}
            className="min-h-[34px] inline-flex items-center gap-1.5 px-2 py-1 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{t.refresh}</span>
          </button>
        </div>

        {/* Right: Compare, Stops Near Me, Location, EN/తెలుగు, Dark Mode, Menu */}
        <div className="pointer-events-auto flex items-center gap-1 bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xs border border-slate-200 dark:border-slate-700 rounded-xl p-1 shadow-sm">
          {onToggleCompareOpen && routes.length >= 2 && (
            <button
              type="button"
              onClick={handleOpenCompare}
              aria-pressed={isCompareOpen}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isCompareOpen
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <GitCompareArrows className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{lang === 'te' ? 'పోల్చండి' : 'Compare'}</span>
            </button>
          )}

          {onOpenNearMe && (
            <button
              type="button"
              onClick={onOpenNearMe}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>{t.stopsNearMe}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleRequestLiveGps}
            disabled={geo.status === 'locating'}
            title={
              geo.status === 'active'
                ? 'Re-center and refresh your live GPS location'
                : t.useMyLocation
            }
            className={`min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-65 ${
              geo.status === 'active' && geo.location?.source === 'gps'
                ? 'bg-red-600 text-white hover:bg-red-700'
                : geo.status === 'denied'
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 hover:bg-amber-100'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <LocateFixed
              className={`w-3.5 h-3.5 ${geo.status === 'locating' ? 'animate-spin' : ''}`}
            />
            <span className="hidden sm:inline">
              {geo.status === 'locating'
                ? t.locating
                : geo.status === 'active' && geo.location?.source === 'gps'
                  ? geo.location.accuracyMeters !== null
                    ? `My Location (±${geo.location.accuracyMeters}m)`
                    : 'My Location'
                  : t.useMyLocation}
            </span>
          </button>

          {onToggleLang && (
            <button
              type="button"
              onClick={onToggleLang}
              aria-label="Switch English / Telugu"
              className="min-h-[36px] px-2.5 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {lang === 'en' ? 'తెలుగు' : 'EN'}
            </button>
          )}

          {onToggleDarkMode && (
            <button
              type="button"
              onClick={onToggleDarkMode}
              aria-label={isDarkMode ? t.lightMode : t.darkMode}
              title={isDarkMode ? t.lightMode : t.darkMode}
              className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-700 dark:text-amber-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors shrink-0 cursor-pointer"
            >
              {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          )}

          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            aria-controls="busbro-map-menu"
            className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              menuOpen
                ? 'bg-slate-900 dark:bg-teal-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            {menuOpen ? <X className="w-3.5 h-3.5" /> : <Menu className="w-3.5 h-3.5" />}
            Menu
          </button>
        </div>
      </div>

      {/* One-Tap Vizag Hub Shortcuts Bar */}
      {!isPinningLocation && !menuOpen && (
        <div
          aria-label="Quick jump to Visakhapatnam transit hubs"
          className="absolute top-[60px] left-3 right-3 z-[490] flex items-center gap-1.5 overflow-x-auto no-scrollbar pointer-events-none pb-1"
        >
          {VIZAG_QUICK_HUBS.map((hub) => (
            <button
              key={hub.shortLabel}
              type="button"
              onClick={() => handleJumpToHub(hub)}
              className="pointer-events-auto min-h-[30px] px-2.5 py-1 rounded-lg bg-white/95 dark:bg-[#161B22]/95 hover:bg-red-600 hover:text-white dark:hover:bg-red-600 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold shadow-sm backdrop-blur-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              {hub.shortLabel}
            </button>
          ))}
        </div>
      )}

      {/* Side-by-Side Live Route Comparison Panel */}
      {isCompareOpen && onChangeCompareRouteIds && onToggleCompareOpen && routes.length >= 2 && (
        <RouteComparePanel
          routes={routes}
          buses={fleetForCompare}
          routeAId={compareRouteAId}
          routeBId={compareRouteBId}
          lang={lang}
          onlyComparedBuses={onlyComparedBuses}
          crowdReportsByBusId={crowdReportsByBusId}
          onChangeRoutes={onChangeCompareRouteIds}
          onToggleOnlyComparedBuses={() => setOnlyComparedBuses((prev) => !prev)}
          onFitBoth={handleFitComparedRoutes}
          onSelectSharedStop={handleSelectSharedCompareStop}
          onClose={() => {
            setOnlyComparedBuses(false);
            onToggleCompareOpen(false);
          }}
        />
      )}

      {/* Interactive Map Menu Panel (Map Styles, Layers, Location Permission, Vizag Hubs, Shortcuts) */}
      {menuOpen && (
        <aside
          id="busbro-map-menu"
          aria-label="Map features and controls menu"
          className="absolute top-16 right-3 bottom-3 z-[550] w-[300px] sm:w-[320px] max-w-[calc(100vw-24px)] bg-white/98 dark:bg-[#161B22]/98 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
        >
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/60">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-950 dark:text-white">
                Map Menu &amp; Tools
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Basemaps, overlays, live GPS &amp; Vizag hubs
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              aria-label="Close map menu"
              className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto busbro-scroll divide-y divide-slate-100 dark:divide-slate-800">
            {/* Section 1: Map Basemap Style */}
            <div className="p-4 space-y-2.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {t.mapStyle}
              </p>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'voyager', label: 'Voyager', icon: MapIcon },
                    { id: 'osm', label: 'OSM Street', icon: Compass },
                    { id: 'satellite', label: 'Satellite', icon: Satellite },
                    { id: 'dark', label: 'Night Mode', icon: Moon },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = basemap === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setBasemap(id)}
                      className={`flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer text-left ${
                        active
                          ? 'bg-red-600 text-white border-red-600'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Section 2: Map Layers & Live Controls */}
            <div className="p-4 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {t.mapLayers}
              </p>

              <button
                type="button"
                onClick={() => setShowAllStops((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <MapPin className="w-3.5 h-3.5 text-amber-500" />
                  {lang === 'te' ? `వైజాగ్ స్టాప్‌లు (${vizagStops.length})` : `Show Vizag Stops (${vizagStops.length})`}
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    showAllStops ? 'text-red-600 dark:text-red-400' : 'text-slate-400'
                  }`}
                >
                  {showAllStops ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setOnlyMatchedRoutes((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Route className="w-3.5 h-3.5 text-emerald-500" />
                  {lang === 'te' ? 'సరిపోయే రూట్లు మాత్రమే' : 'Matched Routes Only'}
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    onlyMatchedRoutes ? 'text-red-600 dark:text-red-400' : 'text-slate-400'
                  }`}
                >
                  {onlyMatchedRoutes ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                onClick={onToggleRunning}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  {simulation.running ? (
                    <Pause className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-emerald-500" />
                  )}
                  {lang === 'te' ? 'ఆటో-రిఫ్రెష్ (15s)' : 'Auto-Refresh (15s)'}
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    simulation.running ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {simulation.running ? 'LIVE' : 'PAUSED'}
                </span>
              </button>

              <button
                type="button"
                onClick={onToggleFollow}
                disabled={!selectedBusId}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed border border-slate-200/80 dark:border-slate-700 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Crosshair className="w-3.5 h-3.5 text-red-500" />
                  {t.followBus}
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    followSelected && selectedBusId ? 'text-red-600 dark:text-red-400' : 'text-slate-400'
                  }`}
                >
                  {followSelected && selectedBusId ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>

            {/* Section 3: Live Location Permission & Nearest Stops */}
            <div className="p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  {t.stopsNearMe}
                </p>
                <span
                  className={`text-[11px] font-semibold ${
                    geo.status === 'active' && geo.location?.source === 'gps'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : geo.status === 'denied'
                        ? 'text-red-500'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {geo.status === 'active' && geo.location?.source === 'gps'
                    ? geo.location.accuracyMeters !== null
                      ? `GPS (±${geo.location.accuracyMeters}m)`
                      : t.gpsActive
                    : geo.status === 'locating'
                      ? t.locating
                      : geo.status === 'denied'
                        ? 'Blocked'
                        : 'Ready'}
                </span>
              </div>

              {geo.errorMessage && (
                <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 rounded-lg px-2.5 py-1.5">
                  {geo.errorMessage}
                </p>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRequestLiveGps}
                  disabled={geo.status === 'locating'}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  {t.useMyLocation}
                </button>
                {geo.status === 'active' && (
                  <button
                    type="button"
                    onClick={handleStopLiveGps}
                    className="px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                  >
                    {t.clear}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleFitVizag}
                  className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                >
                  {t.fitCity}
                </button>
              </div>

              {onStartMapPin && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onStartMapPin();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/50 border border-teal-200 dark:border-teal-800 rounded-lg transition-colors cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  {t.pinMyLocation}
                </button>
              )}

              {nearbyStops.length > 0 && (
                <div className="pt-1 space-y-1.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {t.stopsNearMe} · {userLocation?.label}:
                  </p>
                  {nearbyStops.map(({ stop, distanceMeters }) => (
                    <button
                      key={stop.id}
                      type="button"
                      onClick={() => handleFocusStop(stop)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-slate-50 dark:bg-slate-800/70 hover:bg-red-50 dark:hover:bg-red-950/30 text-left transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                        {stop.name}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-red-600 dark:text-red-400 shrink-0">
                        {formatDistance(distanceMeters)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Section 4: Visakhapatnam Major Transit Hubs */}
            <div className="p-4 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {lang === 'te' ? 'వైజాగ్ ముఖ్య ప్రాంతాలు' : 'Jump to Vizag Transit Hubs'}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {VIZAG_HUBS.map((hub) => (
                  <button
                    key={hub.name}
                    type="button"
                    onClick={() => handleJumpToHub(hub)}
                    className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-red-600 hover:text-white rounded-md transition-colors cursor-pointer"
                  >
                    {hub.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Section 5: Quick Workspace Navigation */}
            {onNavigateTab && (
              <div className="p-4 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  {t.quickAccess}
                </p>
                <div className="grid grid-cols-1 gap-1.5">
                  {onOpenAiAssistant && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenAiAssistant();
                      }}
                      className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50/80 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-lg transition-colors cursor-pointer text-left"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                      {t.askAi}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigateTab('fleet');
                    }}
                    className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer text-left"
                  >
                    <List className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                    {t.fleetRoster} ({buses.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigateTab('routes');
                    }}
                    className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer text-left"
                  >
                    <Route className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                    {t.routesAndStops}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigateTab('alerts');
                    }}
                    className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer text-left"
                  >
                    <Bell className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                    {t.alerts}
                  </button>
                </div>
              </div>
            )}

            {/* Section 6: Compact Keyboard Shortcuts Hint */}
            <div className="px-4 py-3 bg-slate-50/70 dark:bg-slate-900/50 space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {lang === 'te' ? 'కీబోర్డ్ షార్ట్‌కట్‌లు' : 'Keyboard Shortcuts'}
              </p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-slate-600 dark:text-slate-300">
                <span className="flex items-center justify-between gap-1">
                  <span>{lang === 'te' ? 'బస్సులు మారండి' : 'Prev / Next'}</span>
                  <kbd className="px-1 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[9px]">[ ]</kbd>
                </span>
                <span className="flex items-center justify-between gap-1">
                  <span>{lang === 'te' ? 'నగరం ఫిట్' : 'Fit Vizag'}</span>
                  <kbd className="px-1 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[9px]">F</kbd>
                </span>
                <span className="flex items-center justify-between gap-1">
                  <span>{lang === 'te' ? 'ఫాలో బస్సు' : 'Lock Camera'}</span>
                  <kbd className="px-1 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[9px]">L</kbd>
                </span>
                <span className="flex items-center justify-between gap-1">
                  <span>{lang === 'te' ? 'క్విక్ జంప్' : 'Quick Jump'}</span>
                  <kbd className="px-1 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[9px]">Ctrl+K</kbd>
                </span>
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Subtle Bottom-Left Live Summary, Toggleable Marker Legend & APSRTC Attribution */}
      <div className="hidden sm:flex absolute bottom-3 left-3 z-[500] flex-col items-start gap-2">
        {legendOpen && (
          <div className="rounded-xl bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xs border border-slate-200 dark:border-slate-700 px-3 py-2.5 shadow-lg text-[11px] text-slate-700 dark:text-slate-200 space-y-1.5">
            <p className="font-bold text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {lang === 'te' ? 'మ్యాప్ సూచిక' : 'Marker Legend'}
            </p>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              <span>{lang === 'te' ? 'సమయానికి (లైవ్)' : 'On time (live GPS)'}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
              <span>{lang === 'te' ? 'ఆలస్యం' : 'Delayed (5+ min)'}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
              <span>{lang === 'te' ? 'అలర్ట్ / అంతరాయం' : 'Alert / disruption'}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-400" />
              <span>{lang === 'te' ? 'షెడ్యూల్డ్' : 'Scheduled estimate'}</span>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2.5 bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xs border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 shadow-sm text-xs text-slate-600 dark:text-slate-300">
          <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
            {displayedBuses.length} {t.vehicles} ({isScheduledFallback && !liveOnlyMode ? t.scheduledShort : t.liveBadge})
          </span>
          {(() => {
            const staleCount = displayedBuses.filter((b) => isBusStaleOrScheduled(b)).length;
            if (staleCount === 0 || liveOnlyMode) return null;
            return (
              <span
                title={
                  lang === 'te'
                    ? 'షెడ్యూల్డ్ లేదా 5 నిమిషాలకు పైగా పాత GPS బస్సులు మసకబారాయి'
                    : 'Scheduled or GPS fixes older than 5 min are dimmed'
                }
                className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500 dark:text-slate-400"
              >
                {staleCount} {lang === 'te' ? 'మసక' : 'dimmed'}
              </span>
            );
          })()}
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <button
            type="button"
            onClick={() => setLiveOnlyMode((prev) => !prev)}
            aria-pressed={liveOnlyMode}
            className={`font-semibold px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
              liveOnlyMode
                ? 'bg-emerald-600 text-white'
                : 'text-slate-700 dark:text-slate-200 hover:text-emerald-600 dark:hover:text-emerald-400'
            }`}
          >
            {lang === 'te' ? 'లైవ్ మాత్రమే' : 'Live only'}
          </button>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <button
            type="button"
            onClick={() => setLegendOpen((prev) => !prev)}
            aria-expanded={legendOpen}
            className="font-semibold text-slate-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
          >
            {lang === 'te' ? 'సూచిక' : 'Legend'}
          </button>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <button
            type="button"
            onClick={handleFitVizag}
            title={lang === 'te' ? 'వైజాగ్ సెంటర్‌కు రీసెట్' : 'Reset to Vizag center'}
            aria-label={lang === 'te' ? 'వైజాగ్ సెంటర్‌కు రీసెట్' : 'Reset to Vizag center'}
            className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{lang === 'te' ? 'రీసెట్' : 'Reset'}</span>
          </button>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            title={
              isFullscreen
                ? lang === 'te'
                  ? 'పూర్తి స్క్రీన్ నుండి నిష్క్రమించండి'
                  : 'Exit fullscreen'
                : lang === 'te'
                  ? 'పూర్తి స్క్రీన్ మ్యాప్'
                  : 'Fullscreen map'
            }
            aria-label={
              isFullscreen
                ? lang === 'te'
                  ? 'పూర్తి స్క్రీన్ నుండి నిష్క్రమించండి'
                  : 'Exit fullscreen'
                : lang === 'te'
                  ? 'పూర్తి స్క్రీన్ మ్యాప్'
                  : 'Fullscreen map'
            }
            aria-pressed={isFullscreen}
            className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <span>
            Data:{' '}
            <a
              href="https://github.com/reclaimchennai/apsrtc"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-slate-900 dark:hover:text-white"
            >
              Reclaim City APSRTC
            </a>
          </span>
        </div>
      </div>
    </div>
  );
}
