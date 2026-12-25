import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlarmClock,
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CornerUpLeft,
  CornerUpRight,
  LocateFixed,
  Moon,
  Navigation,
  Phone,
  Search,
  Share2,
  ShieldAlert,
  Sun,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { playGentleChime } from '../services/arrivalNotificationService.ts';
import { submitCrowdReport, submitRiderSignal } from '../services/busApiClient.ts';
import { computeSnappedEtaSeconds, pickSpeedKmh, snapBusToRoutePolyline } from '../shared/eta.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import {
  type DropOffLeadStops,
  computeDistanceMeters,
  computeDropOffStage,
} from '../shared/transitEngine.ts';
import type { AlertSeverity, BusTelemetry, CrowdLevel, CrowdReport, LatLng, RiderSignalReport, RiderSignalTag } from '../shared/types.ts';
import { getCrowdLabel } from '../utils/formatters.ts';
import { easeMapTo } from '../utils/mapCamera.ts';
import { shareLiveTrip } from '../utils/shareTrip.ts';
import {
  buildTeluguNavTurnText,
  formatTeluguEtaPhrase,
  speakTelugu,
  stopSpeech,
} from '../utils/teluguSpeech.ts';
import { useWakeLock } from '../utils/useWakeLock.ts';
import { CARTO_KEY, hasValidCartoKey } from './BusMapCanvas.tsx';

export interface ScheduleStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  etaMinFromStart: number;
}

export interface ScheduleRoute {
  routeId: string;
  routeNumber: string;
  name: string;
  origin: string;
  destination: string;
  serviceType: string;
  distanceKm: number;
  stops: ScheduleStop[];
}

interface ScheduleJsonPayload {
  source: string;
  generatedAt: string;
  defaultRouteId: string | null;
  defaultRouteNumber: string | null;
  totalRoutes: number;
  routes: ScheduleRoute[];
}

interface MobileNavigationViewProps {
  buses: BusTelemetry[];
  selectedBus: BusTelemetry | null;
  followedBusId?: string | null;
  initialRouteNumber?: string | null;
  lang?: AppLanguage;
  onExitNavigation: () => void;
  onReportIncident: (params: {
    routeId: string;
    severity: AlertSeverity;
    title: string;
    detail: string;
  }) => Promise<void>;
  onRecordSearch?: (query: string, category: 'route' | 'stop', summary: string) => void;
  crowdReport?: CrowdReport | null;
  onCrowdReported?: (report: CrowdReport) => void;
  onSignalReported?: (report: RiderSignalReport) => void;
}

type TurnInstruction = 'left' | 'right' | 'straight';

function computeBearingDeg(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const brng = (Math.atan2(y, x) * 180) / Math.PI;
  return Math.round((brng + 360) % 360);
}

function headingToCardinalDirection(heading: number): 'north' | 'east' | 'south' | 'west' {
  const norm = ((heading % 360) + 360) % 360;
  if (norm >= 45 && norm < 135) return 'east';
  if (norm >= 135 && norm < 225) return 'south';
  if (norm >= 225 && norm < 315) return 'west';
  return 'north';
}

function computeTurnDirection(currentHeading: number, nextHeading: number): TurnInstruction {
  let delta = ((nextHeading - currentHeading + 540) % 360) - 180;
  if (delta <= -180) delta += 360;
  if (delta <= -16) return 'left';
  if (delta >= 16) return 'right';
  return 'straight';
}

function formatDistanceCompact(meters: number): string {
  const safe = Math.max(0, Math.round(meters));
  if (safe < 1000) {
    const rounded = safe < 100 ? Math.max(10, Math.round(safe / 10) * 10) : Math.round(safe / 10) * 10;
    return `${rounded} m`;
  }
  return `${(safe / 1000).toFixed(1)} km`;
}

function formatRemainingDuration(totalMinutes: number): string {
  const mins = Math.max(1, Math.round(totalMinutes));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

function formatArrivalClock(remainingMinutes: number): string {
  const etaDate = new Date(Date.now() + Math.max(1, remainingMinutes) * 60_000);
  return etaDate.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createNavBusIcon(routeNumber: string, visualBearing: number): L.DivIcon {
  const safeCode = escapeHtml(routeNumber.slice(0, 6));
  const html = `
    <div class="busbro-nav-bus" style="position:relative;width:44px;height:44px;transform:translate(-50%,-50%);pointer-events:none;user-select:none;">
      <span style="position:absolute;inset:-4px;border-radius:9999px;background:rgba(66,133,244,0.22);border:1.5px solid rgba(96,165,250,0.45);"></span>
      <div style="position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);padding:1.5px 6px;border-radius:4px;background:#0D6556;color:#FFFFFF;border:1px solid rgba(255,255,255,0.85);font-family:var(--font-mono);font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.45);z-index:3;">
        ${safeCode}
      </div>
      <div class="busbro-nav-rotator" style="position:relative;z-index:2;width:100%;height:100%;display:flex;align-items:center;justify-content:center;transform:rotate(${Math.round(visualBearing)}deg);transition:transform 0.35s ease;">
        <svg width="24" height="40" viewBox="0 0 28 46" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;filter:drop-shadow(0 3px 6px rgba(0,0,0,0.55));">
          <rect x="0.5" y="9" width="3" height="4.5" rx="1" fill="#14532D"/>
          <rect x="24.5" y="9" width="3" height="4.5" rx="1" fill="#14532D"/>
          <rect x="3" y="2" width="22" height="42" rx="6" fill="#16A34A" stroke="#052E16" stroke-width="1.6"/>
          <ellipse cx="7.5" cy="3.8" rx="2.6" ry="1.5" fill="#FDE047" stroke="#CA8A04" stroke-width="0.6"/>
          <ellipse cx="20.5" cy="3.8" rx="2.6" ry="1.5" fill="#FDE047" stroke="#CA8A04" stroke-width="0.6"/>
          <path d="M5.6 7.5C5.6 6.2 6.8 5.4 8.4 5.4H19.6C21.2 5.4 22.4 6.2 22.4 7.5L21.5 13.6C21.3 14.5 20.5 15 19.5 15H8.5C7.5 15 6.7 14.5 6.5 13.6L5.6 7.5Z" fill="#7DD3FC" stroke="#0284C7" stroke-width="0.9"/>
          <path d="M8.2 7.2H15.5L13.5 13.2H7.6L8.2 7.2Z" fill="#BAE6FD" opacity="0.65"/>
          <rect x="6.5" y="17.5" width="15" height="20" rx="3" fill="#22C55E" stroke="#15803D" stroke-width="0.9"/>
          <rect x="9.5" y="20.5" width="9" height="5.5" rx="1.5" fill="#DCFCE7" opacity="0.85"/>
          <rect x="9.5" y="29" width="9" height="4.5" rx="1.2" fill="#15803D" opacity="0.65"/>
          <rect x="7" y="39" width="14" height="2.6" rx="1.2" fill="#BAE6FD" opacity="0.85"/>
          <rect x="5" y="42.2" width="3.5" height="1.4" rx="0.6" fill="#F87171"/>
          <rect x="19.5" y="42.2" width="3.5" height="1.4" rx="0.6" fill="#F87171"/>
        </svg>
      </div>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'busbro-leaflet-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createDestinationPinIcon(stopName: string): L.DivIcon {
  const safeName = escapeHtml(stopName.slice(0, 26));
  const html = `
    <div style="position:relative;transform:translate(-50%,-100%);pointer-events:none;white-space:nowrap;">
      <div style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;background:#1F242B;color:#F8FAFC;border:1px solid rgba(255,255,255,0.2);font-family:var(--font-sans);font-size:11px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.45);margin-bottom:4px;">
        <span style="width:7px;height:7px;border-radius:9999px;background:#EF4444;display:inline-block;"></span>
        ${safeName}
      </div>
      <div style="width:14px;height:14px;margin:0 auto;border-radius:9999px;background:#EF4444;border:2.5px solid #FFFFFF;box-shadow:0 2px 6px rgba(0,0,0,0.5);"></div>
    </div>
  `;
  return L.divIcon({
    html,
    className: 'busbro-leaflet-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

const REPORT_OPTIONS: Array<{
  id: string;
  label: string;
  labelTe: string;
  severity: AlertSeverity;
  detailPrefix: string;
}> = [
  {
    id: 'traffic',
    label: 'Heavy Traffic',
    labelTe: 'భారీ ట్రాఫిక్',
    severity: 'delay',
    detailPrefix: 'Commuter reported heavy congestion slowing buses along',
  },
  {
    id: 'crowded',
    label: 'Crowded Bus',
    labelTe: 'రద్దీగా ఉంది',
    severity: 'advisory',
    detailPrefix: 'Commuter reported high passenger load on',
  },
  {
    id: 'roadwork',
    label: 'Roadwork / Diversion',
    labelTe: 'రోడ్డు పనులు / మళ్లింపు',
    severity: 'disruption',
    detailPrefix: 'Commuter reported roadwork or lane diversion near',
  },
  {
    id: 'delay',
    label: 'Bus Breakdown / Delay',
    labelTe: 'బస్సు ఆలస్యం / బ్రేక్‌డౌన్',
    severity: 'disruption',
    detailPrefix: 'Commuter reported a vehicle delay on',
  },
];

export function MobileNavigationView({
  buses,
  selectedBus,
  followedBusId = null,
  initialRouteNumber,
  lang = 'en',
  onExitNavigation,
  onReportIncident,
  onRecordSearch,
  crowdReport = null,
  onCrowdReported,
  onSignalReported,
}: MobileNavigationViewProps) {
  const t = getStrings(lang);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const vehicleMarkerRef = useRef<L.Marker | null>(null);
  const lastSpokenKeyRef = useRef<string>('');
  const isProgrammaticMoveRef = useRef<boolean>(false);

  // Real APSRTC schedule.json state
  const [scheduleRoutes, setScheduleRoutes] = useState<ScheduleRoute[]>([]);
  const [activeRoute, setActiveRoute] = useState<ScheduleRoute | null>(null);
  const [isLoadingSchedule, setIsLoadingSchedule] = useState<boolean>(true);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  // Navigation vehicle progress along the active APSRTC route stops
  const [segmentIndex, setSegmentIndex] = useState<number>(0);
  const [segmentProgress, setSegmentProgress] = useState<number>(0.18);
  const [copiedCoords, setCopiedCoords] = useState<boolean>(false);
  const [liveSpeedKmh, setLiveSpeedKmh] = useState<number>(32);

  // HUD interaction controls
  const [northUp, setNorthUp] = useState<boolean>(true);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(false);
  const [isFollowing, setIsFollowing] = useState<boolean>(true);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [routeSearchInput, setRouteSearchInput] = useState<string>('');
  const [searchResults, setSearchResults] = useState<ScheduleRoute[]>([]);
  const [isSearchingRoutes, setIsSearchingRoutes] = useState<boolean>(false);
  const [reportOpen, setReportOpen] = useState<boolean>(false);
  const [reportSubmitting, setReportSubmitting] = useState<boolean>(false);
  const [stopsDrawerOpen, setStopsDrawerOpen] = useState<boolean>(false);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [dropOffStopId, setDropOffStopId] = useState<string | null>(null);
  const [dropOffTriggered, setDropOffTriggered] = useState<boolean>(false);
  const [dropOffStopName, setDropOffStopName] = useState<string | null>(null);
  const [dropOffStage, setDropOffStage] = useState<'heads_up' | 'next' | 'arriving' | 'passed' | null>(null);
  const [dropOffLeadStops, setDropOffLeadStops] = useState<DropOffLeadStops>(() => {
    try {
      const raw = window.localStorage.getItem('busbro_dropoff_lead_stops_v1');
      if (raw === '0' || raw === '1' || raw === '2') return Number(raw) as DropOffLeadStops;
    } catch {
      // Ignore storage errors
    }
    return 2;
  });
  const lastDropOffStageRef = useRef<string | null>(null);
  const sawDropOffStopRef = useRef<string | null>(null);
  const [nightDim, setNightDim] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('busbro_night_dim_v1') === '1';
    } catch {
      return false;
    }
  });
  const [reportingCrowd, setReportingCrowd] = useState<boolean>(false);
  const [reportingTag, setReportingTag] = useState<RiderSignalTag | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem('busbro_night_dim_v1', nightDim ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [nightDim]);

  useEffect(() => {
    if (!dropOffStopId) {
      setDropOffStage(null);
      setDropOffTriggered(false);
      lastDropOffStageRef.current = null;
      sawDropOffStopRef.current = null;
    }
  }, [dropOffStopId]);

  const showNotice = useCallback((msg: string) => {
    setNavNotice(msg);
  }, []);

  const wakeLock = useWakeLock({
    onStatusChange: (status) => {
      if (status === 'active') {
        showNotice(
          lang === 'te'
            ? 'ప్రయాణంలో స్క్రీన్ మేల్కొని ఉంటుంది'
            : 'Screen wake lock on — stays awake during ride'
        );
      } else if (status === 'off') {
        showNotice(
          lang === 'te' ? 'స్క్రీన్ వేక్ లాక్ ఆఫ్ చేయబడింది' : 'Screen wake lock off'
        );
      } else if (status === 'blocked') {
        showNotice(
          lang === 'te'
            ? 'స్క్రీన్ వేక్ లాక్‌కు బ్రౌజర్/బ్యాటరీ సేవర్ అనుమతి లేదు'
            : 'Wake lock blocked (check battery saver or browser settings)'
        );
      }
    },
  });

  useEffect(() => {
    if (!navNotice) return;
    const t = window.setTimeout(() => setNavNotice(null), 3200);
    return () => window.clearTimeout(t);
  }, [navNotice]);

  // Load real APSRTC Visakhapatnam stops from /schedule.json
  useEffect(() => {
    let cancelled = false;
    setIsLoadingSchedule(true);
    setScheduleError(null);

    const requested = initialRouteNumber || selectedBus?.routeCode || '';
    const url = requested
      ? `/schedule.json?route=${encodeURIComponent(requested)}`
      : '/schedule.json';

    fetch('/schedule.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Schedule HTTP ${res.status}`);
        return res.json() as Promise<ScheduleJsonPayload>;
      })
      .then(async (payload) => {
        if (cancelled) return;
        let routesList = payload.routes ?? [];

        // If user launched navigation on a specific route number not in top 120, fetch it explicitly
        let matched: ScheduleRoute | undefined;
        if (requested) {
          const norm = requested.trim().toLowerCase();
          matched =
            routesList.find((r) => r.routeNumber.toLowerCase() === norm) ||
            routesList.find((r) => r.routeId === selectedBus?.routeId);

          if (!matched) {
            try {
              const specificRes = await fetch(url);
              if (specificRes.ok) {
                const specificPayload = (await specificRes.json()) as ScheduleJsonPayload;
                if (specificPayload.routes?.length > 0) {
                  matched = specificPayload.routes[0];
                  routesList = [
                    matched,
                    ...routesList.filter((r) => r.routeId !== matched!.routeId),
                  ];
                }
              }
            } catch {
              // Fall back to default route from schedule.json
            }
          }
        }

        const chosen =
          matched ??
          routesList.find((r) => r.routeId === payload.defaultRouteId) ??
          routesList[0] ??
          null;

        setScheduleRoutes(routesList);
        setSearchResults(routesList.slice(0, 20));
        setActiveRoute(chosen);
        setSegmentIndex(0);
        setSegmentProgress(0.15);
        setIsLoadingSchedule(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setScheduleError(err instanceof Error ? err.message : 'Unable to load schedule.json');
        setIsLoadingSchedule(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialRouteNumber, selectedBus?.routeCode, selectedBus?.routeId]);

  // Match the explicitly followed bus (or any active bus on this route) for continuous live updates
  const matchedLiveBus = useMemo(() => {
    if (followedBusId) {
      const exact = buses.find((b) => b.id === followedBusId);
      if (exact) return exact;
    }
    if (!activeRoute) return selectedBus ?? null;
    if (
      selectedBus &&
      (selectedBus.routeId === activeRoute.routeId ||
        selectedBus.routeCode.toUpperCase() === activeRoute.routeNumber.toUpperCase())
    ) {
      return selectedBus;
    }
    return (
      buses.find(
        (b) =>
          b.routeId === activeRoute.routeId ||
          b.routeCode.toUpperCase() === activeRoute.routeNumber.toUpperCase()
      ) ?? null
    );
  }, [activeRoute, buses, followedBusId, selectedBus]);

  // Sync live speed & snapped segment position when matched bus updates from the 12s live feed
  useEffect(() => {
    if (!matchedLiveBus) return;
    if (typeof matchedLiveBus.speedKmh === 'number' && matchedLiveBus.speedKmh > 0) {
      setLiveSpeedKmh(matchedLiveBus.speedKmh);
    }
    if (activeRoute && activeRoute.stops.length >= 2) {
      const pts = activeRoute.stops.map((s) => ({ lat: s.lat, lng: s.lng }));
      const snapped = snapBusToRoutePolyline(
        pts,
        matchedLiveBus.position.lat,
        matchedLiveBus.position.lng,
        400
      );
      if (snapped.snapped) {
        // Locate segment index corresponding to distanceAlongRouteM
        let cum = 0;
        for (let i = 0; i < pts.length - 1; i += 1) {
          const segLen = Math.max(1, computeDistanceMeters(pts[i], pts[i + 1]));
          if (cum + segLen >= snapped.distanceAlongRouteM || i === pts.length - 2) {
            setSegmentIndex(i);
            setSegmentProgress(Math.max(0.02, Math.min(0.98, (snapped.distanceAlongRouteM - cum) / segLen)));
            break;
          }
          cum += segLen;
        }
      }
    }
  }, [matchedLiveBus?.id, matchedLiveBus?.position.lat, matchedLiveBus?.position.lng, matchedLiveBus?.speedKmh, activeRoute]);

  // Smooth 1-second real-time progression along the active APSRTC route stops
  useEffect(() => {
    if (!activeRoute || activeRoute.stops.length < 2) return;

    const timer = window.setInterval(() => {
      setSegmentProgress((prevProg) => {
        const stops = activeRoute.stops;
        const safeIdx = Math.min(segmentIndex, stops.length - 2);
        const from = stops[safeIdx];
        const to = stops[safeIdx + 1];
        const legMeters = Math.max(
          120,
          computeDistanceMeters({ lat: from.lat, lng: from.lng }, { lat: to.lat, lng: to.lng })
        );
        const speedMps = Math.max(5.5, (liveSpeedKmh || 28) / 3.6);
        const stepRatio = speedMps / legMeters;
        const nextProg = prevProg + stepRatio;

        if (nextProg >= 1) {
          setSegmentIndex((prevIdx) => (prevIdx + 1 >= stops.length - 1 ? 0 : prevIdx + 1));
          return 0.02;
        }
        return nextProg;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [activeRoute, segmentIndex, liveSpeedKmh]);

  // Derive live vehicle position, heading, next turn, "Then ↰/↱", remaining distance & ETA
  const navState = useMemo(() => {
    if (!activeRoute || activeRoute.stops.length < 2) return null;
    const stops = activeRoute.stops;
    const idx = Math.min(segmentIndex, stops.length - 2);
    const fromStop = stops[idx];
    const nextStop = stops[idx + 1];
    const afterNextStop = stops[idx + 2] ?? null;
    const finalStop = stops[stops.length - 1];

    const clampedProg = Math.max(0, Math.min(1, segmentProgress));
    const currentPos: LatLng = {
      lat: fromStop.lat + (nextStop.lat - fromStop.lat) * clampedProg,
      lng: fromStop.lng + (nextStop.lng - fromStop.lng) * clampedProg,
    };

    const heading = computeBearingDeg(
      { lat: fromStop.lat, lng: fromStop.lng },
      { lat: nextStop.lat, lng: nextStop.lng }
    );
    const cardinal = headingToCardinalDirection(heading);

    const distToNextTurnMeters = computeDistanceMeters(currentPos, {
      lat: nextStop.lat,
      lng: nextStop.lng,
    });

    let thenTurn: TurnInstruction = 'straight';
    if (afterNextStop) {
      const nextLegHeading = computeBearingDeg(
        { lat: nextStop.lat, lng: nextStop.lng },
        { lat: afterNextStop.lat, lng: afterNextStop.lng }
      );
      thenTurn = computeTurnDirection(heading, nextLegHeading);
    }

    const stopCoords: LatLng[] = stops.map((s) => ({ lat: s.lat, lng: s.lng }));
    const effectiveSpeedKmh = pickSpeedKmh(liveSpeedKmh);
    const snappedToFinal = computeSnappedEtaSeconds(
      stopCoords,
      currentPos.lat,
      currentPos.lng,
      stops.length - 1,
      effectiveSpeedKmh
    );

    let remainingMeters = snappedToFinal ? snappedToFinal.distance_m : distToNextTurnMeters;
    if (!snappedToFinal) {
      for (let i = idx + 1; i < stops.length - 1; i += 1) {
        remainingMeters += computeDistanceMeters(
          { lat: stops[i].lat, lng: stops[i].lng },
          { lat: stops[i + 1].lat, lng: stops[i + 1].lng }
        );
      }
    }

    const remainingMinutes = snappedToFinal
      ? Math.max(1, snappedToFinal.eta_s / 60)
      : Math.max(1, (remainingMeters / 1000 / effectiveSpeedKmh) * 60);

    const remainingStops = stops.slice(idx + 1).map((st, offset) => {
      const targetIdx = idx + 1 + offset;
      const snappedStop = computeSnappedEtaSeconds(
        stopCoords,
        currentPos.lat,
        currentPos.lng,
        targetIdx,
        effectiveSpeedKmh
      );
      return {
        ...st,
        etaMinFromStart: snappedStop
          ? Math.max(0, Math.round(snappedStop.eta_s / 60))
          : st.etaMinFromStart,
      };
    });

    return {
      idx,
      fromStop,
      nextStop,
      afterNextStop,
      finalStop,
      currentPos,
      heading,
      cardinal,
      distToNextTurnMeters,
      thenTurn,
      remainingMeters,
      remainingMinutes,
      remainingStops,
    };
  }, [activeRoute, segmentIndex, segmentProgress, liveSpeedKmh]);

  // Web Speech API Voice Guidance (selects te-IN voice when lang === 'te')
  const speakInstruction = useCallback(
    (text: string, forceLang?: 'en-IN' | 'te-IN') => {
      speakTelugu(text, { lang: forceLang ?? (lang === 'te' ? 'te-IN' : 'en-IN') });
    },
    [lang]
  );

  useEffect(() => {
    if (!voiceEnabled || !navState) return;
    const distBucket = navState.distToNextTurnMeters <= 200 ? 'near' : 'far';
    const speechKey = `${activeRoute?.routeId}:${navState.idx}:${distBucket}:${lang}`;
    if (lastSpokenKeyRef.current === speechKey) return;
    lastSpokenKeyRef.current = speechKey;

    if (lang === 'te') {
      speakInstruction(
        buildTeluguNavTurnText({
          nextStopName: navState.nextStop.name,
          distMeters: navState.distToNextTurnMeters,
          cardinal: navState.cardinal,
          thenTurn: navState.thenTurn,
          isNear: distBucket === 'near',
        }),
        'te-IN'
      );
      return;
    }

    const turnPhrase =
      navState.thenTurn === 'left'
        ? 'then turn left'
        : navState.thenTurn === 'right'
          ? 'then turn right'
          : 'then continue straight';
    const spokenDist = formatDistanceCompact(navState.distToNextTurnMeters);
    if (distBucket === 'near') {
      speakInstruction(`In ${spokenDist}, arriving at ${navState.nextStop.name}, ${turnPhrase}.`, 'en-IN');
    } else {
      speakInstruction(
        `Head ${navState.cardinal} for ${spokenDist} toward ${navState.nextStop.name}, ${turnPhrase}.`,
        'en-IN'
      );
    }
  }, [voiceEnabled, navState, activeRoute?.routeId, speakInstruction, lang]);

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, []);

  // Escalating drop-off destination alarm: 2 stops away -> 1 stop away -> arriving -> passed stop warning
  useEffect(() => {
    if (!dropOffStopId || !navState || !activeRoute) return;
    const stopOffset = navState.remainingStops.findIndex((s) => s.id === dropOffStopId);
    const routeStopKey = `${activeRoute.routeId}:${dropOffStopId}`;

    const playChime = (freqs: number[], durationSec = 0.15) => {
      try {
        const AudioCtx =
          window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        freqs.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now + i * 0.15);
          gain.gain.setValueAtTime(0.001, now + i * 0.15);
          gain.gain.exponentialRampToValueAtTime(0.2, now + i * 0.15 + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.15 + durationSec);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + i * 0.15);
          osc.stop(now + i * 0.15 + durationSec + 0.02);
        });
        setTimeout(() => {
          void ctx.close().catch(() => {});
        }, freqs.length * 160 + 250);
      } catch {
        // Ignore Web Audio errors
      }
    };

    const buzz = (pattern: number[]) => {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(pattern);
        }
      } catch {
        // Ignore vibration errors
      }
    };

    // Detect passed stop (stop was previously ahead, now no longer in remainingStops)
    if (stopOffset === -1) {
      if (sawDropOffStopRef.current === routeStopKey && lastDropOffStageRef.current !== `${routeStopKey}:passed`) {
        lastDropOffStageRef.current = `${routeStopKey}:passed`;
        setDropOffStage('passed');
        setDropOffTriggered(true);
        buzz([450, 120, 450]);
        playChime([520, 390], 0.22);
        speakInstruction(
          lang === 'te'
            ? `హెచ్చరిక. బస్సు మీ స్టాప్ ${dropOffStopName ?? ''} దాటి వెళ్లింది.`
            : `Warning. This bus appears to have passed your stop, ${dropOffStopName ?? ''}.`,
          lang === 'te' ? 'te-IN' : 'en-IN'
        );
      }
      return;
    }

    sawDropOffStopRef.current = routeStopKey;
    const targetStop = navState.remainingStops[stopOffset];
    setDropOffStopName(targetStop.name);

    const stage = computeDropOffStage(stopOffset, targetStop.etaMinFromStart, dropOffLeadStops);

    if (!stage) return;
    const stageKey = `${routeStopKey}:${stage}`;
    if (lastDropOffStageRef.current === stageKey) return;

    lastDropOffStageRef.current = stageKey;
    setDropOffStage(stage);
    setDropOffTriggered(true);

    if (stage === 'heads_up') {
      buzz([120, 80, 120]);
      playChime([540, 660]);
      speakInstruction(
        lang === 'te'
          ? `ఇంకా రెండు స్టాప్‌లలో ${targetStop.name} వస్తుంది.`
          : `Two stops left until ${targetStop.name}.`,
        lang === 'te' ? 'te-IN' : 'en-IN'
      );
    } else if (stage === 'next') {
      buzz([220, 100, 220, 100, 260]);
      playChime([660, 880, 990]);
      speakInstruction(
        lang === 'te'
          ? `మీ స్టాప్ ${targetStop.name} త్వరలోనే రాబోతోంది. సిద్ధంగా ఉండండి.`
          : `Heads up. Approaching your drop-off stop, ${targetStop.name}.`,
        lang === 'te' ? 'te-IN' : 'en-IN'
      );
    } else {
      buzz([350, 90, 350, 90, 350]);
      playChime([780, 990, 1170], 0.2);
      speakInstruction(
        lang === 'te'
          ? `ఇప్పుడే దిగండి! ${targetStop.name} స్టాప్ వచ్చేసింది.`
          : `Arriving now at ${targetStop.name}. Please prepare to alight.`,
        lang === 'te' ? 'te-IN' : 'en-IN'
      );
    }
  }, [dropOffStopId, dropOffLeadStops, navState, activeRoute, speakInstruction, lang, dropOffStopName]);

  const handleToggleVoice = useCallback(() => {
    setVoiceEnabled((prev) => {
      const next = !prev;
      if (next && navState) {
        lastSpokenKeyRef.current = '';
        if (lang === 'te') {
          const etaPhrase = formatTeluguEtaPhrase(Math.round(navState.remainingMinutes * 60));
          speakInstruction(
            `తెలుగు వాయిస్ గైడెన్స్ ఆన్‌లో ఉంది. ${buildTeluguNavTurnText({
              nextStopName: navState.nextStop.name,
              distMeters: navState.distToNextTurnMeters,
              cardinal: navState.cardinal,
              thenTurn: navState.thenTurn,
              isNear: navState.distToNextTurnMeters <= 200,
            })} గమ్యస్థానానికి ${etaPhrase}.`,
            'te-IN'
          );
          showNotice('తెలుగు వాయిస్ గైడెన్స్ ఆన్ అయింది');
        } else {
          const spokenDist = formatDistanceCompact(navState.distToNextTurnMeters);
          const turnPhrase =
            navState.thenTurn === 'left'
              ? 'then turn left'
              : navState.thenTurn === 'right'
                ? 'then turn right'
                : 'then continue straight';
          speakInstruction(
            `Voice guidance on. Head ${navState.cardinal} for ${spokenDist} toward ${navState.nextStop.name}, ${turnPhrase}.`,
            'en-IN'
          );
          showNotice('Voice guidance enabled');
        }
      } else {
        stopSpeech();
        showNotice(lang === 'te' ? 'వాయిస్ గైడెన్స్ మ్యూట్ అయింది' : 'Voice guidance muted');
      }
      return next;
    });
  }, [navState, speakInstruction, showNotice, lang]);

  // Initialize Leaflet Dark Mode Map
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [17.7231, 83.3012],
      zoom: 15,
      zoomControl: false,
    });

    const useCarto = hasValidCartoKey();
    L.tileLayer(
      useCarto
        ? `https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`
        : '/api/tiles/osm/{z}/{x}/{y}.png',
      {
        attribution: useCarto
          ? '&copy; OpenStreetMap contributors, &copy; CARTO'
          : '&copy; OpenStreetMap contributors',
        maxZoom: 19,
        ...(useCarto ? {} : { className: 'busbro-dark-tiles' }),
      }
    ).addTo(map);

    routeLayerRef.current = L.layerGroup().addTo(map);

    map.on('dragstart', () => {
      if (!isProgrammaticMoveRef.current) {
        setIsFollowing(false);
      }
    });

    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      routeLayerRef.current = null;
      vehicleMarkerRef.current = null;
    };
  }, []);

  // Draw active APSRTC route corridor & stops on the dark map
  useEffect(() => {
    const map = mapRef.current;
    const layer = routeLayerRef.current;
    if (!map || !layer || !activeRoute || activeRoute.stops.length < 2) return;

    layer.clearLayers();

    const allCoords: [number, number][] = activeRoute.stops.map((s) => [s.lat, s.lng]);

    // Outer Google Maps navigation route glow
    L.polyline(allCoords, {
      color: '#1E40AF',
      weight: 10,
      opacity: 0.72,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(layer);

    // Bright navigation blue corridor line
    L.polyline(allCoords, {
      color: '#4285F4',
      weight: 5.5,
      opacity: 0.98,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(layer);

    // Intermediate APSRTC stop dots
    activeRoute.stops.forEach((stop, i) => {
      if (i === activeRoute.stops.length - 1) {
        L.marker([stop.lat, stop.lng], {
          icon: createDestinationPinIcon(stop.name),
          interactive: false,
          zIndexOffset: 500,
        }).addTo(layer);
        return;
      }

      L.circleMarker([stop.lat, stop.lng], {
        radius: i === 0 ? 5.5 : 4,
        color: '#FFFFFF',
        weight: 1.5,
        fillColor: i === 0 ? '#10B981' : '#3B82F6',
        fillOpacity: 1,
      })
        .bindTooltip(escapeHtml(stop.name), { direction: 'top', offset: [0, -6] })
        .addTo(layer);
    });
  }, [activeRoute]);

  // Keep vehicle marker synced & auto-center map while following
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !navState || !activeRoute) return;

    const visualBearing = northUp ? navState.heading : 0;
    const latLng: [number, number] = [navState.currentPos.lat, navState.currentPos.lng];

    if (!vehicleMarkerRef.current) {
      vehicleMarkerRef.current = L.marker(latLng, {
        icon: createNavBusIcon(activeRoute.routeNumber, visualBearing),
        zIndexOffset: 1000,
      }).addTo(map);
    } else {
      vehicleMarkerRef.current.setLatLng(latLng);
      const el = vehicleMarkerRef.current.getElement();
      const rotator = el?.querySelector<HTMLElement>('.busbro-nav-rotator');
      if (rotator) {
        rotator.style.transform = `rotate(${Math.round(visualBearing)}deg)`;
      } else {
        vehicleMarkerRef.current.setIcon(createNavBusIcon(activeRoute.routeNumber, visualBearing));
      }
    }

    if (isFollowing) {
      isProgrammaticMoveRef.current = true;
      const durationMs = easeMapTo(map, latLng, Math.max(map.getZoom(), 15), {
        mode: 'follow',
      });
      window.setTimeout(() => {
        isProgrammaticMoveRef.current = false;
      }, Math.max(120, durationMs + 120));
    }
  }, [navState, activeRoute, northUp, isFollowing]);

  // Update vehicle marker badge when active route changes
  useEffect(() => {
    if (!vehicleMarkerRef.current || !activeRoute || !navState) return;
    const visualBearing = northUp ? navState.heading : 0;
    vehicleMarkerRef.current.setIcon(createNavBusIcon(activeRoute.routeNumber, visualBearing));
  }, [activeRoute?.routeId]);

  // Live search APSRTC routes from /schedule.json
  useEffect(() => {
    if (!searchOpen) return;
    const q = routeSearchInput.trim();
    if (!q) {
      setSearchResults(scheduleRoutes.slice(0, 25));
      return;
    }

    let cancelled = false;
    setIsSearchingRoutes(true);
    const timer = window.setTimeout(() => {
      fetch(`/schedule.json?route=${encodeURIComponent(q)}`)
        .then((res) => (res.ok ? (res.json() as Promise<ScheduleJsonPayload>) : null))
        .then((payload) => {
          if (cancelled || !payload) return;
          setSearchResults(payload.routes ?? []);
          setIsSearchingRoutes(false);
        })
        .catch(() => {
          if (cancelled) return;
          setIsSearchingRoutes(false);
        });
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [routeSearchInput, searchOpen, scheduleRoutes]);

  const handleSelectRoute = useCallback(
    (route: ScheduleRoute) => {
      setActiveRoute(route);
      setSegmentIndex(0);
      setSegmentProgress(0.08);
      setIsFollowing(true);
      setSearchOpen(false);
      setRouteSearchInput('');
      lastSpokenKeyRef.current = '';
      showNotice(`Switched to APSRTC Route ${route.routeNumber} (${route.stops.length} stops)`);
      onRecordSearch?.(
        `Route ${route.routeNumber}`,
        'route',
        `${route.name} · ${route.stops.length} stops`
      );
    },
    [onRecordSearch, showNotice]
  );

  const handleRecenter = useCallback(() => {
    setIsFollowing(true);
    if (mapRef.current && navState) {
      isProgrammaticMoveRef.current = true;
      const durationMs = easeMapTo(
        mapRef.current,
        [navState.currentPos.lat, navState.currentPos.lng],
        15,
        { mode: 'jump' }
      );
      window.setTimeout(() => {
        isProgrammaticMoveRef.current = false;
      }, Math.max(120, durationMs + 120));
    }
  }, [navState]);

  const handleToggleNorthUp = useCallback(() => {
    setNorthUp((prev) => {
      const next = !prev;
      showNotice(next ? 'Compass locked North-up' : 'Heading-up navigation view');
      return next;
    });
  }, [showNotice]);

  const handleSubmitIncident = useCallback(
    async (option: (typeof REPORT_OPTIONS)[number]) => {
      if (!activeRoute || !navState || reportSubmitting) return;
      setReportSubmitting(true);
      try {
        await onReportIncident({
          routeId: activeRoute.routeId,
          severity: option.severity,
          title: `${option.label} on Route ${activeRoute.routeNumber}`,
          detail: `${option.detailPrefix} ${navState.nextStop.name} (${activeRoute.name}).`,
        });
        setReportOpen(false);
        showNotice(
          lang === 'te' ? `నివేదించబడింది: ${option.labelTe}` : `Reported: ${option.label}`
        );
      } catch {
        showNotice(
          lang === 'te'
            ? 'ఇప్పుడు నివేదిక పంపడం సాధ్యం కాలేదు.'
            : 'Could not submit report right now.'
        );
      } finally {
        setReportSubmitting(false);
      }
    },
    [activeRoute, navState, reportSubmitting, onReportIncident, showNotice, lang]
  );

  useEffect(() => {
    if (!searchOpen && !reportOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (reportOpen) setReportOpen(false);
        else if (searchOpen) setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen, reportOpen]);

  const mapRotationDeg = !northUp && navState ? -navState.heading : 0;
  const compassNeedleDeg = northUp && navState ? navState.heading : 0;

  return (
    <div className="relative flex-1 w-full h-[calc(100vh-56px)] min-h-[540px] bg-[#121417] text-white overflow-hidden select-none">
      {/* Dark-Mode Full-Bleed Map Viewport (oversized inner wrapper supports smooth Heading-Up rotation) */}
      <div
        className="absolute inset-[-32%] z-0 transition-transform duration-500 ease-out will-change-transform"
        style={{ transform: `rotate(${mapRotationDeg}deg)` }}
      >
        <div
          ref={mapContainerRef}
          aria-label="Dark mode turn-by-turn bus navigation map"
          className="w-full h-full bg-[#121417]"
        />
      </div>

      {/* Loading / Error State Overlay */}
      {isLoadingSchedule && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#121417]/85 backdrop-blur-xs">
          <div className="text-center px-6">
            <div className="w-9 h-9 mx-auto mb-3 rounded-full border-2 border-teal-400 border-t-transparent animate-spin" />
            <p className="text-sm font-medium text-slate-200">
              Loading APSRTC route stops from schedule.json...
            </p>
          </div>
        </div>
      )}

      {scheduleError && !isLoadingSchedule && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#121417]/90 p-6">
          <div className="max-w-sm w-full bg-[#1F242B] border border-white/10 rounded-2xl p-5 text-center">
            <p className="text-sm font-semibold text-white mb-1">Unable to load route schedule</p>
            <p className="text-xs text-slate-400 mb-4">{scheduleError}</p>
            <button
              type="button"
              onClick={onExitNavigation}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-xs font-semibold text-white cursor-pointer"
            >
              Back to Live Map
            </button>
          </div>
        </div>
      )}

      {/* TOP: Google Maps Dark-Mode Teal Maneuver Banner + "Then ↰/↱" Chip */}
      {navState && activeRoute && (
        <div className="absolute top-3 left-3 right-3 sm:left-4 sm:right-auto sm:w-[420px] z-20 pointer-events-none">
          <div className="pointer-events-auto bg-[#0E6655] rounded-2xl rounded-bl-none shadow-2xl border border-teal-300/20 px-4 py-3.5">
            <div className="flex items-center gap-3.5">
              {/* Primary Directional Arrow */}
              <div className="w-11 h-11 rounded-xl bg-white/12 flex items-center justify-center shrink-0">
                <ArrowUp className="w-7 h-7 text-white stroke-[2.5]" />
              </div>

              {/* Heading + Next Turn Distance */}
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <h1 className="font-display text-lg sm:text-xl font-bold tracking-tight text-white leading-tight truncate">
                    Head {navState.cardinal}
                  </h1>
                  <span className="font-mono text-base sm:text-lg font-bold tabular-nums text-teal-100 whitespace-nowrap shrink-0">
                    {formatDistanceCompact(navState.distToNextTurnMeters)}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-teal-50/90 truncate mt-0.5">
                  toward {navState.nextStop.name} · APSRTC {activeRoute.routeNumber}
                </p>
              </div>
            </div>
            <div
              aria-hidden="true"
              className="mt-2.5 h-1 w-full rounded-full bg-black/20 overflow-hidden"
            >
              <div
                style={{ width: `${Math.max(4, Math.min(100, Math.round(segmentProgress * 100)))}%` }}
                className="h-full rounded-full bg-teal-200/90 transition-[width] duration-300 ease-linear"
              />
            </div>
          </div>

          {/* Attached Darker Teal "Then ↰ / ↱" Chip + Live/Scheduled Source + Back to Map */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="pointer-events-auto inline-flex items-center gap-1.5 bg-[#084C40] text-white border-x border-b border-teal-300/20 rounded-b-xl px-3.5 py-1.5 shadow-lg">
              <span className="text-xs font-semibold tracking-wide text-teal-100">Then</span>
              {navState.thenTurn === 'left' ? (
                <>
                  <CornerUpLeft className="w-4 h-4 text-white stroke-[2.5]" />
                  <span className="sr-only">Turn left</span>
                </>
              ) : navState.thenTurn === 'right' ? (
                <>
                  <CornerUpRight className="w-4 h-4 text-white stroke-[2.5]" />
                  <span className="sr-only">Turn right</span>
                </>
              ) : (
                <>
                  <ArrowUp className="w-4 h-4 text-white stroke-[2.5]" />
                  <span className="sr-only">Continue straight</span>
                </>
              )}
              {navState.afterNextStop && (
                <span className="text-xs text-teal-100/90 max-w-[155px] truncate">
                  {navState.afterNextStop.name}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={onExitNavigation}
              className="pointer-events-auto mt-1 min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#1F242B]/95 hover:bg-[#2A3039] border border-white/15 text-xs font-semibold text-white shadow-lg cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {t.backToMap}
            </button>

            {matchedLiveBus && (
              <span
                className={`pointer-events-auto mt-1 px-2.5 py-1 rounded-xl text-[11px] font-semibold border shadow-lg ${
                  matchedLiveBus.dataSource === 'live'
                    ? 'bg-emerald-950/90 border-emerald-400/30 text-emerald-300'
                    : 'bg-amber-950/90 border-amber-400/30 text-amber-200'
                }`}
              >
                {matchedLiveBus.fleetNumber} ·{' '}
                {matchedLiveBus.dataSource === 'live' ? t.liveBadge : t.scheduledNotLive}
              </span>
            )}

            <button
              type="button"
              onClick={() => {
                const coords = `${navState.currentPos.lat.toFixed(5)}, ${navState.currentPos.lng.toFixed(5)}`;
                navigator.clipboard
                  ?.writeText(coords)
                  .then(() => {
                    setCopiedCoords(true);
                    window.setTimeout(() => setCopiedCoords(false), 1800);
                  })
                  .catch(() => {});
              }}
              title={lang === 'te' ? 'GPS కోఆర్డినేట్లు కాపీ చేయండి' : 'Copy current GPS coordinates'}
              className="pointer-events-auto mt-1 min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#1F242B]/95 hover:bg-[#2A3039] border border-white/15 text-[11px] font-mono font-semibold text-teal-100 shadow-lg cursor-pointer"
            >
              {copiedCoords ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{lang === 'te' ? 'కాపీ అయింది' : 'Copied'}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{navState.currentPos.lat.toFixed(3)}, {navState.currentPos.lng.toFixed(3)}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Escalating Drop-Off Alarm / Passed Stop Warning Banner */}
      {dropOffTriggered && dropOffStopName && (
        <div
          role="alert"
          aria-live="assertive"
          className={`absolute top-[132px] left-3 right-3 sm:left-1/2 sm:-translate-x-1/2 sm:right-auto sm:w-full sm:max-w-md z-30 text-white rounded-2xl px-4 py-3 shadow-2xl border flex items-center justify-between gap-3 ${
            dropOffStage === 'passed'
              ? 'bg-amber-600 border-amber-200/50'
              : dropOffStage === 'arriving'
                ? 'bg-red-700 border-red-200/60'
                : dropOffStage === 'heads_up'
                  ? 'bg-teal-700 border-teal-200/40'
                  : 'bg-red-600 border-red-300/40'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {dropOffStage === 'passed' ? (
              <AlertTriangle className="w-5 h-5 shrink-0" />
            ) : (
              <AlarmClock className="w-5 h-5 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold leading-tight">
                {dropOffStage === 'passed'
                  ? lang === 'te'
                    ? 'మీ స్టాప్ దాటి వెళ్లినట్లు ఉంది!'
                    : 'Stop passed — check your location!'
                  : dropOffStage === 'arriving'
                    ? lang === 'te'
                      ? 'ఇప్పుడే దిగండి!'
                      : 'Arriving now — get ready to exit!'
                    : dropOffStage === 'heads_up'
                      ? lang === 'te'
                        ? 'ఇంకా 2 స్టాప్‌లు మిగిలాయి'
                        : '2 stops away — get ready'
                      : lang === 'te'
                        ? 'మీ స్టాప్ వస్తోంది!'
                        : 'Drop-off stop approaching!'}
              </p>
              <p className="text-sm font-semibold truncate">{dropOffStopName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setDropOffTriggered(false);
              setDropOffStopId(null);
            }}
            className="min-h-[34px] px-3 rounded-lg bg-white/20 hover:bg-white/30 text-xs font-bold cursor-pointer shrink-0"
          >
            {lang === 'te' ? 'సరే' : 'Got it'}
          </button>
        </div>
      )}

      {/* Subtle Transient Feedback Notice */}
      {navNotice && !dropOffTriggered && (
        <div
          role="status"
          aria-live="polite"
          className="absolute top-[132px] left-1/2 -translate-x-1/2 z-20 bg-[#1F242B]/95 border border-white/15 text-slate-100 text-xs font-medium px-3.5 py-1.5 rounded-lg shadow-xl whitespace-nowrap"
        >
          {navNotice}
        </div>
      )}

      {/* RIGHT SIDE RAIL: Compass (North-Up Toggle), Search, Voice Sound Toggle, Speed */}
      <div className="absolute right-3 sm:right-4 top-32 sm:top-4 z-20 flex flex-col items-center gap-2.5">
        {/* 1. Compass (North-Up / Heading-Up Toggle) */}
        <button
          type="button"
          onClick={handleToggleNorthUp}
          title={northUp ? 'North-Up active (tap for Heading-Up)' : 'Heading-Up active (tap for North-Up)'}
          aria-label={northUp ? 'Compass locked north-up. Switch to heading-up' : 'Heading-up view. Switch to north-up'}
          className={`w-12 h-12 rounded-full flex flex-col items-center justify-center shadow-xl border transition-all active:scale-95 cursor-pointer ${
            northUp
              ? 'bg-[#20242A]/95 border-white/15 text-white'
              : 'bg-red-600/95 border-red-300/40 text-white'
          }`}
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            className="transition-transform duration-300"
            style={{ transform: `rotate(${compassNeedleDeg}deg)` }}
            aria-hidden="true"
          >
            <polygon points="12,2.5 15.2,12 12,10.5 8.8,12" fill="#EF4444" />
            <polygon points="12,21.5 15.2,12 12,13.5 8.8,12" fill="#E2E8F0" />
            <circle cx="12" cy="12" r="1.4" fill="#0F172A" />
          </svg>
          <span className="text-[9px] font-bold leading-none tracking-tight text-slate-300 -mt-0.5">
            {northUp ? 'N' : 'HDG'}
          </span>
        </button>

        {/* 2. Search APSRTC Route from schedule.json */}
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          title="Search APSRTC route number"
          aria-label="Search APSRTC route number"
          className="w-12 h-12 rounded-full bg-[#20242A]/95 hover:bg-[#2B313A] border border-white/15 text-white flex items-center justify-center shadow-xl transition-all active:scale-95 cursor-pointer"
        >
          <Search className="w-5 h-5" />
        </button>

        {/* 3. Sound Toggle with Web Speech Voice Guidance */}
        <button
          type="button"
          onClick={handleToggleVoice}
          title={voiceEnabled ? 'Voice guidance on (tap to mute)' : 'Voice guidance muted (tap to enable)'}
          aria-label={voiceEnabled ? 'Mute voice guidance' : 'Enable voice guidance'}
          className={`w-12 h-12 rounded-full flex items-center justify-center shadow-xl border transition-all active:scale-95 cursor-pointer ${
            voiceEnabled
              ? 'bg-[#0E6655] border-teal-300/40 text-white'
              : 'bg-[#20242A]/95 hover:bg-[#2B313A] border-white/15 text-slate-300'
          }`}
        >
          {voiceEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
        </button>

        {/* 4. Share Live Trip Link */}
        <button
          type="button"
          onClick={() => {
            if (!activeRoute) return;
            void shareLiveTrip({
              routeCode: activeRoute.routeNumber,
              busId: matchedLiveBus?.id ?? null,
              stopName: navState?.nextStop.name ?? null,
              etaText: navState ? formatRemainingDuration(navState.remainingMinutes) : null,
              lang,
            }).then((outcome) => {
              if (outcome === 'copied') {
                showNotice(lang === 'te' ? 'లింక్ కాపీ అయింది!' : 'Live trip link copied');
              } else if (outcome === 'shared') {
                showNotice(lang === 'te' ? 'షేర్ చేయబడింది' : 'Live trip shared');
              }
            });
          }}
          title={lang === 'te' ? 'లైవ్ ETA షేర్ చేయి' : 'Share live trip ETA'}
          aria-label={lang === 'te' ? 'లైవ్ ETA షేర్ చేయి' : 'Share live trip ETA'}
          className="w-12 h-12 rounded-full bg-[#20242A]/95 hover:bg-[#2B313A] border border-white/15 text-white flex items-center justify-center shadow-xl transition-all active:scale-95 cursor-pointer"
        >
          <Share2 className="w-5 h-5" />
        </button>

        {/* 5. One-Tap Safety Share Card */}
        <button
          type="button"
          onClick={() => {
            if (!activeRoute || !navState) return;
            const url = new URL(window.location.href);
            url.searchParams.set('route', activeRoute.routeNumber);
            if (matchedLiveBus?.id) url.searchParams.set('bus', matchedLiveBus.id);
            const safetyMsg =
              lang === 'te'
                ? `నేను వైజాగ్ APSRTC బస్సు ${activeRoute.routeNumber} (${matchedLiveBus?.fleetNumber ?? 'Live'}) లో ప్రయాణిస్తున్నాను. తదుపరి స్టాప్: ${navState.nextStop.name} · ETA ${formatRemainingDuration(navState.remainingMinutes)}. GPS: ${navState.currentPos.lat.toFixed(4)},${navState.currentPos.lng.toFixed(4)}\n${url.toString()}`
                : `Safety Check-In: I am riding Vizag APSRTC Route ${activeRoute.routeNumber} (${matchedLiveBus?.fleetNumber ?? 'Live'}). Next stop: ${navState.nextStop.name} · ETA ${formatRemainingDuration(navState.remainingMinutes)}. GPS: ${navState.currentPos.lat.toFixed(4)},${navState.currentPos.lng.toFixed(4)}\n${url.toString()}`;
            if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
              void navigator
                .share({ title: `Safety Share · Route ${activeRoute.routeNumber}`, text: safetyMsg })
                .then(() => showNotice(lang === 'te' ? 'భద్రత వివరాలు షేర్ అయ్యాయి' : 'Safety check-in shared'))
                .catch(() => {
                  void navigator.clipboard?.writeText(safetyMsg).then(() =>
                    showNotice(lang === 'te' ? 'భద్రత లింక్ కాపీ అయింది!' : 'Safety message copied!')
                  );
                });
            } else {
              void navigator.clipboard?.writeText(safetyMsg).then(() =>
                showNotice(lang === 'te' ? 'భద్రత లింక్ కాపీ అయింది!' : 'Safety message copied!')
              );
            }
          }}
          title={t.safetyShare}
          aria-label={t.safetyShare}
          className="w-12 h-12 rounded-full bg-red-600/95 hover:bg-red-500 border border-red-300/40 text-white flex items-center justify-center shadow-xl transition-all active:scale-95 cursor-pointer"
        >
          <ShieldAlert className="w-5 h-5" />
        </button>

        {/* 6. Screen Wake Lock Toggle (persisted + auto re-acquires when returning to tab) */}
        {wakeLock.supported && (
          <button
            type="button"
            onClick={() => void wakeLock.toggle()}
            title={
              wakeLock.active
                ? `${t.wakeLockOn} (auto-resumes)`
                : wakeLock.status === 'blocked'
                  ? 'Wake lock blocked by device or browser'
                  : t.wakeLockOff
            }
            aria-label={wakeLock.active ? t.wakeLockOn : t.wakeLockOff}
            aria-pressed={wakeLock.active}
            className={`w-12 h-12 rounded-full flex flex-col items-center justify-center shadow-xl border transition-all active:scale-95 cursor-pointer ${
              wakeLock.active
                ? 'bg-amber-500 border-amber-200 text-slate-950 ring-2 ring-amber-400/50'
                : wakeLock.status === 'blocked'
                  ? 'bg-red-950/90 border-red-400/40 text-red-200'
                  : 'bg-[#20242A]/95 hover:bg-[#2B313A] border-white/15 text-slate-300'
            }`}
          >
            <Sun className={`w-4 h-4 ${wakeLock.status === 'pending' ? 'animate-pulse' : ''}`} />
            <span className="text-[8px] font-bold leading-none mt-0.5 uppercase">
              {wakeLock.active ? 'ON' : wakeLock.status === 'blocked' ? 'ERR' : 'AWAKE'}
            </span>
          </button>
        )}

        {/* 6b. Night OLED Dim Toggle (reduces glare & battery drain during night rides) */}
        <button
          type="button"
          onClick={() => {
            setNightDim((prev) => {
              const next = !prev;
              showNotice(
                next
                  ? lang === 'te'
                    ? 'నైట్ రైడ్ డిమ్ ఆన్ చేయబడింది'
                    : 'Night OLED dim on — softer glare'
                  : lang === 'te'
                    ? 'నైట్ రైడ్ డిమ్ ఆఫ్ చేయబడింది'
                    : 'Night OLED dim off'
              );
              return next;
            });
          }}
          title={nightDim ? 'Disable night dim' : 'Night ride dim mode'}
          aria-label={nightDim ? 'Disable night dim' : 'Enable night dim'}
          aria-pressed={nightDim}
          className={`w-12 h-12 rounded-full flex flex-col items-center justify-center shadow-xl border transition-all active:scale-95 cursor-pointer ${
            nightDim
              ? 'bg-indigo-600 border-indigo-300 text-white ring-2 ring-indigo-400/50'
              : 'bg-[#20242A]/95 hover:bg-[#2B313A] border-white/15 text-slate-300'
          }`}
        >
          <Moon className="w-4 h-4" />
          <span className="text-[8px] font-bold leading-none mt-0.5 uppercase">
            {nightDim ? 'DIM' : 'NIGHT'}
          </span>
        </button>

        {/* 7. Live Speedometer */}
        <div
          aria-label={`Current speed ${liveSpeedKmh} kilometers per hour`}
          className="w-12 h-12 rounded-full bg-[#20242A]/95 border border-white/15 shadow-xl flex flex-col items-center justify-center"
        >
          <span className="font-mono text-base font-bold tabular-nums leading-none text-white">
            {liveSpeedKmh}
          </span>
          <span className="text-[9px] font-medium text-slate-400 leading-none mt-0.5">km/h</span>
        </div>
      </div>

      {/* Non-blocking Night OLED Dim Scrim */}
      {nightDim && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-10 bg-black/45 pointer-events-none transition-opacity"
        />
      )}

      {/* BOTTOM-LEFT: Re-center Button — SHOWN ONLY AFTER DRAGGING THE MAP */}
      {!isFollowing && (
        <button
          type="button"
          onClick={handleRecenter}
          className="absolute left-3 sm:left-4 bottom-[102px] z-20 min-h-[44px] px-4 rounded-full bg-[#20242A]/95 hover:bg-[#2B313A] border border-white/15 text-[#60A5FA] text-sm font-semibold shadow-2xl inline-flex items-center gap-2 transition-all active:scale-95 cursor-pointer"
        >
          <LocateFixed className="w-4 h-4" />
          {t.recenter}
        </button>
      )}

      {/* BOTTOM-RIGHT: Report Incident Button */}
      <button
        type="button"
        onClick={() => setReportOpen(true)}
        aria-label={t.reportIncident}
        className="absolute right-3 sm:right-4 bottom-[102px] z-20 min-h-[44px] px-4 rounded-full bg-[#20242A]/95 hover:bg-[#2B313A] border border-white/15 text-amber-400 text-sm font-semibold shadow-2xl inline-flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
      >
        <AlertTriangle className="w-4 h-4" />
        {t.report}
      </button>

      {/* BOTTOM BAR: Remaining Time (Green), Distance • Arrival Time, ✕ to End */}
      {navState && activeRoute && (
        <div className="absolute inset-x-0 bottom-0 z-20 bg-[#1B1F24] border-t border-white/10 rounded-t-2xl shadow-[0_-8px_30px_rgba(0,0,0,0.55)]">
          {/* Expandable Upcoming Stops Sheet */}
          {stopsDrawerOpen && (
            <div className="max-h-56 overflow-y-auto border-b border-white/10 px-4 py-3 bg-[#171A1F]">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-300">
                  APSRTC Route {activeRoute.routeNumber} · {activeRoute.name}
                </span>
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className="text-xs font-semibold text-teal-400 hover:text-teal-300 cursor-pointer"
                >
                  {t.changeRoute}
                </button>
              </div>
              {matchedLiveBus && (
                <div className="mb-2.5 pb-2.5 border-b border-white/10 flex items-center justify-between gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <Users className="w-3.5 h-3.5 text-slate-400" />
                    {crowdReport
                      ? `${getCrowdLabel(crowdReport.level, lang).label} (${crowdReport.count})`
                      : lang === 'te'
                        ? 'రద్దీ రిపోర్ట్ చేయి'
                        : 'Report crowd'}
                  </span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'seats', label: t.crowdSeats, active: 'bg-emerald-600 text-white border-emerald-500' },
                        { id: 'standing', label: t.crowdStanding, active: 'bg-amber-600 text-white border-amber-500' },
                        { id: 'full', label: t.crowdFull, active: 'bg-red-600 text-white border-red-500' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={reportingCrowd}
                        onClick={() => {
                          if (!matchedLiveBus || reportingCrowd) return;
                          setReportingCrowd(true);
                          void submitCrowdReport({
                            busId: matchedLiveBus.id,
                            routeCode: activeRoute.routeNumber,
                            level: opt.id as CrowdLevel,
                          })
                            .then((res) => {
                              if (res) {
                                onCrowdReported?.(res);
                                showNotice(`${opt.label}`);
                              }
                            })
                            .finally(() => setReportingCrowd(false));
                        }}
                        className={`min-h-[28px] px-2 rounded-md border text-[10px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                          crowdReport?.level === opt.id
                            ? opt.active
                            : 'bg-white/10 border-white/15 text-slate-200 hover:bg-white/20'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {matchedLiveBus && (
                <div className="mb-2.5 pb-2.5 border-b border-white/10 flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'traffic', label: t.tagTraffic },
                      { id: 'ac_ok', label: t.tagAcOk },
                      { id: 'ac_off', label: t.tagAcOff },
                      { id: 'breakdown', label: t.tagBreakdown },
                      { id: 'missed_stop', label: t.tagMissedStop },
                    ] as const
                  ).map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      disabled={reportingTag === tag.id}
                      onClick={() => {
                        setReportingTag(tag.id);
                        void submitRiderSignal({
                          busId: matchedLiveBus.id,
                          routeCode: activeRoute.routeNumber,
                          tag: tag.id,
                        })
                          .then((res) => {
                            if (res) {
                              onSignalReported?.(res);
                              showNotice(`${tag.label} (${res.count})`);
                            }
                          })
                          .finally(() => setReportingTag(null));
                      }}
                      className="min-h-[28px] px-2 rounded-md border border-white/15 bg-white/10 hover:bg-white/20 text-[10px] font-semibold text-slate-200 cursor-pointer disabled:opacity-50"
                    >
                      {tag.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="mb-2.5 pb-2 border-b border-white/10 flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1 flex-wrap">
                  <span className="text-[10px] font-semibold text-slate-400 mr-0.5 inline-flex items-center gap-1">
                    <AlarmClock className="w-3 h-3 text-red-400" />
                    {lang === 'te' ? 'అలారం:' : 'Alert:'}
                  </span>
                  {([
                    { value: 2 as DropOffLeadStops, label: lang === 'te' ? '2 స్టాప్' : '2 stops' },
                    { value: 1 as DropOffLeadStops, label: lang === 'te' ? '1 స్టాప్' : '1 stop' },
                    { value: 0 as DropOffLeadStops, label: lang === 'te' ? 'స్టాప్ వద్ద' : 'At stop' },
                  ]).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setDropOffLeadStops(opt.value);
                        lastDropOffStageRef.current = null;
                        try {
                          window.localStorage.setItem('busbro_dropoff_lead_stops_v1', String(opt.value));
                        } catch {
                          // Ignore storage errors
                        }
                      }}
                      className={`min-h-[26px] px-2 rounded-md border text-[10px] font-semibold cursor-pointer transition-colors ${
                        dropOffLeadStops === opt.value
                          ? 'bg-red-600 border-red-500 text-white'
                          : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/15'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    playGentleChime();
                    try {
                      navigator.vibrate?.([140, 80, 140]);
                    } catch {
                      // Ignore vibration errors
                    }
                    showNotice(lang === 'te' ? 'అలారం శబ్దం టెస్ట్' : 'Alarm chime tested');
                  }}
                  className="min-h-[26px] px-2 rounded-md border border-white/15 bg-white/10 hover:bg-white/20 text-[10px] font-semibold text-slate-200 cursor-pointer"
                >
                  {lang === 'te' ? 'టెస్ట్' : 'Test chime'}
                </button>
              </div>
              <ol className="space-y-1.5">
                {navState.remainingStops.map((stop, i) => {
                  const isAlarmSet = dropOffStopId === stop.id;
                  return (
                    <li
                      key={`${stop.id}-${i}`}
                      className="flex items-center justify-between gap-2 py-1 text-xs border-b border-white/5 last:border-b-0"
                    >
                      <span className="truncate text-slate-200 flex-1">
                        {i === 0 ? `Next: ${stop.name}` : stop.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-400 shrink-0">
                        {stop.etaMinFromStart}m
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (isAlarmSet) {
                            setDropOffStopId(null);
                            setDropOffTriggered(false);
                            setDropOffStage(null);
                            lastDropOffStageRef.current = null;
                            sawDropOffStopRef.current = null;
                            showNotice(lang === 'te' ? 'అలారం ఆఫ్ చేయబడింది' : 'Drop-off alarm cleared');
                          } else {
                            setDropOffStopId(stop.id);
                            setDropOffTriggered(false);
                            setDropOffStage(null);
                            lastDropOffStageRef.current = null;
                            sawDropOffStopRef.current = null;
                            playGentleChime();
                            showNotice(
                              lang === 'te'
                                ? `${stop.name} అలారం ఆన్ చేయబడింది`
                                : `Drop-off alarm set for ${stop.name}`
                            );
                          }
                        }}
                        aria-label={`Set drop-off alarm for ${stop.name}`}
                        className={`min-h-[30px] px-2 rounded-lg text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors ${
                          isAlarmSet
                            ? 'bg-red-600 text-white'
                            : 'bg-white/10 text-slate-300 hover:bg-white/20'
                        }`}
                      >
                        <AlarmClock className="w-3 h-3" />
                        {isAlarmSet ? (lang === 'te' ? 'ఆన్' : 'Set') : (lang === 'te' ? 'అలారం' : 'Alarm')}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {/* Primary Bottom Metrics + End Button */}
          <div className="px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => setStopsDrawerOpen((prev) => !prev)}
              className="min-w-0 flex-1 text-left cursor-pointer group"
            >
              <div className="flex items-center gap-2">
                <span className="font-display text-2xl sm:text-[28px] font-bold tabular-nums text-[#34D399] leading-none">
                  {formatRemainingDuration(navState.remainingMinutes)}
                </span>
                {stopsDrawerOpen ? (
                  <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-white" />
                ) : (
                  <ChevronUp className="w-4 h-4 text-slate-400 group-hover:text-white" />
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-300 tabular-nums">
                <span>{formatDistanceCompact(navState.remainingMeters)}</span>
                <span aria-hidden="true">•</span>
                <span className="text-xs text-slate-400">
                  Route {activeRoute.routeNumber}
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[11px] font-semibold text-emerald-300 font-mono tabular-nums">
                  {navState.remainingStops.length}{' '}
                  {lang === 'te'
                    ? 'స్టాప్‌లు మిగిలి'
                    : navState.remainingStops.length === 1
                      ? 'stop left'
                      : 'stops left'}
                  <span aria-hidden="true" className="text-emerald-400/60">·</span>
                  {lang === 'te' ? 'గమ్యం' : 'ETA'} {formatArrivalClock(navState.remainingMinutes)}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={onExitNavigation}
              aria-label="End navigation"
              title="End navigation"
              className="w-12 h-12 rounded-full bg-white/10 hover:bg-red-500/25 border border-white/15 text-white flex items-center justify-center shrink-0 transition-all active:scale-95 cursor-pointer"
            >
              <X className="w-6 h-6" />
            </button>
          </div>

          {/* Compact Commuter Safety & Helpline Quick-Dial Strip */}
          <div className="px-4 sm:px-6 pb-2.5 pt-1 border-t border-white/5 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 text-slate-400 font-medium">
              <Phone className="w-3 h-3" />
              {lang === 'te' ? 'సహాయం:' : 'Helpline:'}
            </span>
            <a
              href="tel:112"
              className="px-2 py-1 rounded-md bg-red-600/20 hover:bg-red-600/35 border border-red-500/30 text-red-200 font-semibold transition-colors"
            >
              112 {lang === 'te' ? 'అత్యవసర' : 'Emergency'}
            </a>
            <a
              href="tel:181"
              className="px-2 py-1 rounded-md bg-white/5 hover:bg-white/15 border border-white/10 text-slate-200 font-semibold transition-colors"
            >
              181 {lang === 'te' ? 'మహిళా హెల్ప్‌లైన్' : 'Women'}
            </a>
            <a
              href="tel:18004253939"
              className="px-2 py-1 rounded-md bg-white/5 hover:bg-white/15 border border-white/10 text-slate-200 font-semibold transition-colors"
            >
              APSRTC 1800-425-3939
            </a>
          </div>
        </div>
      )}

      {/* SEARCH MODAL: Switch Active APSRTC Route from schedule.json */}
      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            lang === 'te'
              ? 'APSRTC రూట్ ఎంచుకోండి'
              : 'Choose APSRTC route from schedule.json'
          }
          onClick={(e) => {
            if (e.target === e.currentTarget) setSearchOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-md max-h-[82vh] bg-[#1B1F24] border border-white/10 rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="p-4 border-b border-white/10 flex items-center gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={routeSearchInput}
                  onChange={(e) => setRouteSearchInput(e.target.value)}
                  placeholder={
                    lang === 'te'
                      ? 'రూట్ నంబర్ నమోదు చేయండి (ఉదా. 9092, 9047)...'
                      : 'Enter APSRTC route number (e.g. 9092, 9047, 9001)...'
                  }
                  className="w-full pl-9 pr-3 py-2.5 bg-[#121417] border border-white/15 rounded-xl text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-teal-400"
                />
              </div>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label={lang === 'te' ? 'రూట్ సెర్చ్ మూసివేయి' : 'Close route search'}
                className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/15 text-slate-200 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-4 py-2 border-b border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>
                {lang === 'te'
                  ? 'APSRTC విశాఖపట్నం రూట్లు (schedule.json)'
                  : 'APSRTC Visakhapatnam Routes (schedule.json)'}
              </span>
              <span className="font-mono tabular-nums">
                {isSearchingRoutes
                  ? lang === 'te'
                    ? 'వెతుకుతోంది...'
                    : 'Searching...'
                  : `${searchResults.length} ${lang === 'te' ? 'రూట్లు' : 'routes'}`}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-white/5">
              {searchResults.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  {lang === 'te'
                    ? `“${routeSearchInput}” కు సరిపోయే రూట్లు లేవు.`
                    : `No APSRTC routes matched “${routeSearchInput}”.`}
                </div>
              ) : (
                searchResults.map((route) => {
                  const isCurrent = activeRoute?.routeId === route.routeId;
                  return (
                    <button
                      key={route.routeId}
                      type="button"
                      onClick={() => handleSelectRoute(route)}
                      className={`w-full px-4 py-3.5 text-left flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer ${
                        isCurrent ? 'bg-teal-950/50' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-bold text-teal-400">
                            {route.routeNumber}
                          </span>
                          <span className="text-sm font-medium text-white truncate">
                            {route.name}
                          </span>
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                          {route.stops.length} {lang === 'te' ? 'స్టాప్‌లు' : 'stops'} ·{' '}
                          {route.distanceKm} km · {route.serviceType}
                        </div>
                      </div>
                      <Navigation
                        className={`w-4 h-4 shrink-0 ${
                          isCurrent ? 'text-teal-400' : 'text-slate-500'
                        }`}
                      />
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* REPORT INCIDENT BOTTOM SHEET */}
      {reportOpen && activeRoute && navState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            lang === 'te'
              ? 'రోడ్డు లేదా బస్సు సమస్యను నివేదించండి'
              : 'Report road or transit incident'
          }
          onClick={(e) => {
            if (e.target === e.currentTarget) setReportOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-sm bg-[#1B1F24] border border-white/10 rounded-t-3xl sm:rounded-2xl shadow-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="font-display text-base font-bold text-white">{t.reportIncident}</h2>
                <p className="text-xs text-slate-400">
                  APSRTC {activeRoute.routeNumber}{' '}
                  {lang === 'te' ? 'సమీపంలో' : 'near'} {navState.nextStop.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                aria-label={lang === 'te' ? 'రిపోర్ట్ మెనూ మూసివేయి' : 'Close report menu'}
                className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/15 text-slate-200 flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {REPORT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={reportSubmitting}
                  onClick={() => void handleSubmitIncident(opt)}
                  className="min-h-[60px] p-3 rounded-xl bg-[#252A32] hover:bg-[#2E3540] border border-white/10 text-left flex flex-col justify-between transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-400 mb-1.5" />
                  <span className="text-xs font-semibold text-white leading-tight">
                    {lang === 'te' ? opt.labelTe : opt.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
