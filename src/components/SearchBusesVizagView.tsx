import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  Bookmark,
  Check,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Crosshair,
  Download,
  Footprints,
  History,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  RefreshCw,
  Repeat,
  Route,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  type LiveFeedRawPayload,
  type StaticDataPayload,
  type StaticDataRoute,
  type StaticDataStop,
  fetchLiveFeedRaw,
  fetchStaticData,
  fetchStopArrivals,
  submitCrowdReport,
} from '../services/busApiClient.ts';
import {
  calculateMonthlyPassSavings,
  estimateRideAlternatives,
  estimateRoadDistanceKm,
  estimateVizagBusFare,
  findOneTransferOptions,
} from '../shared/fareEstimator.ts';
import { findMultiLegTransfers } from '../shared/insights.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import {
  type SavedCommute,
  exportSavedCommutesJson,
  mergeSavedCommutes,
  parseImportedSavedCommutes,
} from '../shared/savedCommutes.ts';
import { getRouteCorridorAlias } from '../shared/routeAliases.ts';
import { expandStopVariantIds, stopNamesInSameHub } from '../shared/stopMatch.ts';
import { matchesStopQuery } from '../shared/stopSearch.ts';
import { computeDistanceMeters, computeLeaveNowGuidance } from '../shared/transitEngine.ts';
import type {
  BusStop,
  BusTelemetry,
  CrowdLevel,
  CrowdReport,
  FeedMeta,
  StopArrivalEntry,
  TransitRoute,
} from '../shared/types.ts';
import { formatDistance, formatEta, getCrowdLabel } from '../utils/formatters.ts';
import {
  buildSingleArrivalTeluguText,
  isSpeechSynthesisSupported,
  speakTelugu,
  stopSpeech,
} from '../utils/teluguSpeech.ts';
import {
  type VoiceSearchSession,
  isVoiceSearchSupported,
  startVoiceSearch,
} from '../utils/voiceSearch.ts';
import type { LiveGeolocationController } from '../utils/useLiveGeolocation.ts';
import { EtaCountdownRing } from './EtaCountdownRing.tsx';

export type ServiceFilterType = 'all' | 'ordinary' | 'metro_express' | 'ac';

interface RecentBusSearch {
  id: string;
  fromStopId: string;
  fromStopName: string;
  toStopId: string | null;
  toStopName: string | null;
  routeFilter: string;
  serviceFilter: ServiceFilterType;
  searchedAt: string;
}

const RECENT_SEARCHES_KEY = 'busbro_vizag_recent_bus_searches_v1';

function loadRecentBusSearches(): RecentBusSearch[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentBusSearch =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.fromStopId === 'string' &&
          typeof item.fromStopName === 'string'
      )
      .slice(0, 10);
  } catch {
    return [];
  }
}

function saveRecentBusSearches(items: RecentBusSearch[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(items.slice(0, 10)));
  } catch {
    // Ignore storage quota errors
  }
}

function classifyServiceType(
  serviceType?: string,
  routeCode?: string,
  routeName?: string
): Exclude<ServiceFilterType, 'all'> {
  const combined = `${serviceType || ''} ${routeCode || ''} ${routeName || ''}`.toLowerCase();
  if (
    /\bac\b/.test(combined) ||
    combined.includes('a/c') ||
    combined.includes('metro luxury') ||
    combined.includes('garuda') ||
    combined.includes('indra') ||
    combined.includes('vennela') ||
    combined.includes('amaravathi') ||
    combined.includes('electric')
  ) {
    return 'ac';
  }
  if (
    combined.includes('metro') ||
    combined.includes('express') ||
    combined.includes('super luxury') ||
    combined.includes('ultra deluxe') ||
    combined.includes('sapthagiri') ||
    /^(900|400|500|38|999)/.test((routeCode || '').trim())
  ) {
    return 'metro_express';
  }
  return 'ordinary';
}

function formatServiceLabel(kind: Exclude<ServiceFilterType, 'all'>, lang: AppLanguage): string {
  if (kind === 'ac') return lang === 'te' ? 'AC బస్సు' : 'AC';
  if (kind === 'metro_express') return lang === 'te' ? 'మెట్రో ఎక్స్‌ప్రెస్' : 'Metro Express';
  return lang === 'te' ? 'ఆర్డినరీ' : 'Ordinary';
}

function formatEtaMinutes(etaSeconds: number, lang: AppLanguage): string {
  if (etaSeconds <= 45) return lang === 'te' ? 'వస్తోంది' : 'Due';
  const mins = Math.max(1, Math.round(etaSeconds / 60));
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return lang === 'te' ? `${mins} నిమి` : `${mins} min`;
}

function formatRelativeAgo(isoOrEpochMs: number, nowMs: number, lang: AppLanguage): string {
  const diffSec = Math.max(0, Math.round((nowMs - isoOrEpochMs) / 1000));
  if (diffSec < 60) return lang === 'te' ? `${diffSec} సె. క్రితం` : `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return lang === 'te' ? `${diffMin} నిమి క్రితం` : `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  return lang === 'te' ? `${diffHr} గం. క్రితం` : `${diffHr}h ago`;
}

interface SearchBusesVizagViewProps {
  buses: BusTelemetry[];
  routes: TransitRoute[];
  vizagStops: BusStop[];
  feed: FeedMeta;
  lang: AppLanguage;
  geo: LiveGeolocationController;
  favouriteStopIds: string[];
  savedRouteIds: string[];
  onToggleLang: () => void;
  onToggleFavouriteStop: (stopId: string) => void;
  onBackToMap: () => void;
  onOpenNearMe: () => void;
  onOpenStopArrivalSheet: (stop: BusStop) => void;
  onFollowBus: (routeCode: string, busId?: string) => void;
  onStartMapPin: () => void;
  onRefreshLiveFeed: () => void;
  crowdReportsByBusId?: Record<string, CrowdReport>;
  onCrowdReported?: (report: CrowdReport) => void;
  savedCommutes?: SavedCommute[];
  isCommutesCloudSynced?: boolean;
  onSaveCommute?: (commute: SavedCommute) => void;
  onDeleteCommute?: (id: string) => void;
  onReplaceCommutes?: (items: SavedCommute[]) => void;
  largeText?: boolean;
  onToggleLargeText?: () => void;
}

export function SearchBusesVizagView({
  buses,
  routes,
  vizagStops,
  feed,
  lang,
  geo,
  favouriteStopIds,
  savedRouteIds,
  onToggleLang,
  onToggleFavouriteStop,
  onBackToMap,
  onOpenNearMe,
  onOpenStopArrivalSheet,
  onFollowBus,
  onStartMapPin,
  onRefreshLiveFeed,
  crowdReportsByBusId = {},
  onCrowdReported,
  savedCommutes = [],
  isCommutesCloudSynced = false,
  onSaveCommute,
  onDeleteCommute,
  onReplaceCommutes,
  largeText = false,
  onToggleLargeText,
}: SearchBusesVizagViewProps) {
  const t = getStrings(lang);

  // Real backend payloads from /api/static-data, /api/live, and /api/stops/:stopId/arrivals
  const [staticData, setStaticData] = useState<StaticDataPayload | null>(null);
  const [rawLive, setRawLive] = useState<LiveFeedRawPayload | null>(null);
  const [arrivals, setArrivals] = useState<StopArrivalEntry[]>([]);
  const [arrivalsLoading, setArrivalsLoading] = useState<boolean>(false);
  const [arrivalsFeedMeta, setArrivalsFeedMeta] = useState<FeedMeta | null>(null);
  const [localCrowdByBusId, setLocalCrowdByBusId] = useState<Record<string, CrowdReport>>({});
  const [submittingCrowdBusId, setSubmittingCrowdBusId] = useState<string | null>(null);

  // Search form state
  const [fromStopId, setFromStopId] = useState<string>('');
  const [toStopId, setToStopId] = useState<string>('');
  const [fromQuery, setFromQuery] = useState<string>('');
  const [toQuery, setToQuery] = useState<string>('');
  const [activePicker, setActivePicker] = useState<'from' | 'to' | null>(null);
  const [hasManualFromSelection, setHasManualFromSelection] = useState<boolean>(false);

  // Filters & panels
  const [serviceFilter, setServiceFilter] = useState<ServiceFilterType>('all');
  const [routeNumberFilter, setRouteNumberFilter] = useState<string>('');
  const [showRouteFilterInput, setShowRouteFilterInput] = useState<boolean>(false);
  const [showFavoritesPanel, setShowFavoritesPanel] = useState<boolean>(false);
  const [searchSubmittedAt, setSearchSubmittedAt] = useState<number | null>(null);

  // Recent searches (localStorage, newest first)
  const [recentSearches, setRecentSearches] = useState<RecentBusSearch[]>(loadRecentBusSearches);

  // Saved daily commutes saver UI (persisted & cloud-synced via App)
  const [commuteLabelInput, setCommuteLabelInput] = useState<string>('');
  const [showCommuteSaver, setShowCommuteSaver] = useState<boolean>(false);
  const [commuteNotice, setCommuteNotice] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Bottom swipe-up sheet ("Swipe up for nearby stops & maps")
  const [bottomSheetOpen, setBottomSheetOpen] = useState<boolean>(false);
  const touchStartYRef = useRef<number | null>(null);
  const resultsCardRef = useRef<HTMLDivElement | null>(null);
  const [speakingBusKey, setSpeakingBusKey] = useState<string | null>(null);
  const [copiedBusKey, setCopiedBusKey] = useState<string | null>(null);
  const speechSupported = isSpeechSynthesisSupported();
  const [showPassCalculator, setShowPassCalculator] = useState<boolean>(false);
  const [tripsPerDay, setTripsPerDay] = useState<number>(2);
  const [isListeningRouteMic, setIsListeningRouteMic] = useState<boolean>(false);
  const routeMicRef = useRef<VoiceSearchSession | null>(null);
  const micSupported = isVoiceSearchSupported();

  const handleToggleRouteMic = useCallback(() => {
    if (isListeningRouteMic) {
      routeMicRef.current?.stop();
      setIsListeningRouteMic(false);
      return;
    }
    setIsListeningRouteMic(true);
    const session = startVoiceSearch({
      lang,
      onResult: (transcript) => {
        setRouteNumberFilter(transcript);
        setShowRouteFilterInput(true);
      },
      onError: () => setIsListeningRouteMic(false),
      onEnd: () => setIsListeningRouteMic(false),
    });
    if (!session) setIsListeningRouteMic(false);
    else routeMicRef.current = session;
  }, [isListeningRouteMic, lang]);

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, []);

  const handleToggleSpeakBusEta = useCallback(
    (key: string, text: string) => {
      if (speakingBusKey === key) {
        stopSpeech();
        setSpeakingBusKey(null);
        return;
      }
      setSpeakingBusKey(key);
      const started = speakTelugu(text, {
        onEnd: () => setSpeakingBusKey((cur) => (cur === key ? null : cur)),
        onError: () => setSpeakingBusKey((cur) => (cur === key ? null : cur)),
      });
      if (!started) {
        setSpeakingBusKey(null);
      }
    },
    [speakingBusKey]
  );

  // Live ticking clock for "Last updated: Xs ago"
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Load real /api/static-data once on mount
  useEffect(() => {
    let active = true;
    fetchStaticData().then((data) => {
      if (active && data) setStaticData(data);
    });
    return () => {
      active = false;
    };
  }, []);

  // Poll real /api/live every 12 seconds (matching server cache TTL)
  const loadLiveRaw = useCallback(async () => {
    const data = await fetchLiveFeedRaw();
    if (data) setRawLive(data);
  }, []);

  useEffect(() => {
    void loadLiveRaw();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadLiveRaw();
    }, 12_000);
    const onVisibility = () => {
      if (!document.hidden) void loadLiveRaw();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadLiveRaw]);

  // Unified list of real Vizag stops from /api/static-data (falling back to vizagStops prop)
  const allStops: StaticDataStop[] = useMemo(() => {
    if (staticData && staticData.stops.length > 0) {
      return staticData.stops;
    }
    return vizagStops.map((s) => ({
      id: s.id,
      name: s.name,
      lat: s.position.lat,
      lon: s.position.lng,
    }));
  }, [staticData, vizagStops]);

  const stopById = useMemo(() => {
    const map = new Map<string, StaticDataStop>();
    for (const s of allStops) map.set(s.id, s);
    return map;
  }, [allStops]);

  const allStaticRoutes: StaticDataRoute[] = useMemo(() => {
    if (staticData && staticData.routes.length > 0) {
      return staticData.routes;
    }
    return routes.map((r) => ({
      id: r.id,
      short_name: r.code,
      name: r.name,
      agency_id: '',
      service_type: r.serviceType,
      stops: r.stops.map((s) => s.id),
    }));
  }, [staticData, routes]);

  const routeMetaById = useMemo(() => {
    const map = new Map<string, StaticDataRoute>();
    for (const r of allStaticRoutes) map.set(r.id, r);
    return map;
  }, [allStaticRoutes]);

  // Compute nearest stop to user's live GPS (or Dwaraka RTC Complex default until GPS is granted)
  const nearestGpsStop = useMemo(() => {
    if (allStops.length === 0) return null;
    const anchor = geo.location?.coords ?? { lat: 17.7252, lng: 83.3065 };
    let bestStop = allStops[0];
    let bestDist = Infinity;
    for (const s of allStops) {
      const d = computeDistanceMeters(anchor, { lat: s.lat, lng: s.lon });
      if (d < bestDist) {
        bestDist = d;
        bestStop = s;
      }
    }
    return { stop: bestStop, distanceMeters: Math.round(bestDist) };
  }, [allStops, geo.location]);

  // Default "From" to user's nearest GPS stop automatically until user manually chooses another stop
  useEffect(() => {
    if (hasManualFromSelection) return;
    if (nearestGpsStop) {
      setFromStopId(nearestGpsStop.stop.id);
    }
  }, [nearestGpsStop, hasManualFromSelection]);

  const selectedFromStop = useMemo(
    () => (fromStopId ? stopById.get(fromStopId) ?? null : nearestGpsStop?.stop ?? null),
    [fromStopId, stopById, nearestGpsStop]
  );

  const selectedToStop = useMemo(
    () => (toStopId ? stopById.get(toStopId) ?? null : null),
    [toStopId, stopById]
  );

  // Fetch real arrivals from /api/stops/:stopId/arrivals whenever From stop changes or feed refreshes
  const loadArrivalsForStop = useCallback(async (stopId: string) => {
    if (!stopId) return;
    setArrivalsLoading(true);
    const res = await fetchStopArrivals(stopId, 10);
    if (res) {
      setArrivals(res.arrivals);
      setArrivalsFeedMeta(res.feed);
    }
    setArrivalsLoading(false);
  }, []);

  useEffect(() => {
    const activeStopId = selectedFromStop?.id;
    if (!activeStopId) return;
    void loadArrivalsForStop(activeStopId);
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadArrivalsForStop(activeStopId);
    }, 12_000);
    const onVisibility = () => {
      if (!document.hidden) void loadArrivalsForStop(activeStopId);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [selectedFromStop?.id, loadArrivalsForStop]);

  // Stop variant expansion (e.g. Simhachalam + Simhachalam Hill/Depot, Old Gajuwaka + Gajuwaka)
  const fromVariantInfo = useMemo(
    () => (selectedFromStop ? expandStopVariantIds(selectedFromStop, allStops) : null),
    [selectedFromStop, allStops]
  );
  const toVariantInfo = useMemo(
    () => (selectedToStop ? expandStopVariantIds(selectedToStop, allStops) : null),
    [selectedToStop, allStops]
  );

  // Active live route IDs from /api/live + fleet stream
  const liveRouteIds = useMemo(() => {
    const set = new Set<string>();
    if (rawLive?.vehicles) {
      for (const v of rawLive.vehicles) {
        if (v.route_id) set.add(v.route_id);
      }
    }
    for (const b of buses) {
      if (b.dataSource === 'live' && b.routeId) set.add(b.routeId);
    }
    return set;
  }, [rawLive, buses]);

  // Routes connecting From -> To (or serving From stop) from real /api/static-data
  const directRouteEntries = useMemo(() => {
    const routeQ = routeNumberFilter.trim().toLowerCase();
    const entries: Array<{
      route: StaticDataRoute;
      isExact: boolean;
      matchedFromName: string | null;
      matchedToName: string | null;
      isLive: boolean;
      liveBusId: string | undefined;
    }> = [];

    for (const r of allStaticRoutes) {
      if (routeQ) {
        const matchesCode =
          r.short_name.toLowerCase().includes(routeQ) || r.name.toLowerCase().includes(routeQ);
        if (!matchesCode) continue;
      }
      if (serviceFilter !== 'all') {
        const kind = classifyServiceType(r.service_type, r.short_name, r.name);
        if (kind !== serviceFilter) continue;
      }

      let fromMatchId: string | null = null;
      let toMatchId: string | null = null;
      if (fromVariantInfo) {
        if (r.stops.includes(fromVariantInfo.exactId)) {
          fromMatchId = fromVariantInfo.exactId;
        } else {
          fromMatchId = r.stops.find((sid) => fromVariantInfo.variantIds.has(sid)) ?? null;
        }
        if (!fromMatchId) continue;
      }
      if (toVariantInfo) {
        if (r.stops.includes(toVariantInfo.exactId)) {
          toMatchId = toVariantInfo.exactId;
        } else {
          toMatchId = r.stops.find((sid) => toVariantInfo.variantIds.has(sid)) ?? null;
        }
        if (!toMatchId) continue;
      }

      const isExact =
        (!fromVariantInfo || fromMatchId === fromVariantInfo.exactId) &&
        (!toVariantInfo || toMatchId === toVariantInfo.exactId);
      const isLive = liveRouteIds.has(r.id);
      const liveBus = buses.find((b) => b.routeId === r.id);

      entries.push({
        route: r,
        isExact,
        matchedFromName:
          fromMatchId && fromVariantInfo ? (fromVariantInfo.variantNameById.get(fromMatchId) ?? null) : null,
        matchedToName:
          toMatchId && toVariantInfo ? (toVariantInfo.variantNameById.get(toMatchId) ?? null) : null,
        isLive,
        liveBusId: liveBus?.id,
      });
    }

    entries.sort((a, b) => {
      if (a.isExact !== b.isExact) return a.isExact ? -1 : 1;
      if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
      return b.route.stops.length - a.route.stops.length || a.route.short_name.localeCompare(b.route.short_name);
    });

    return entries;
  }, [allStaticRoutes, fromVariantInfo, toVariantInfo, routeNumberFilter, serviceFilter, liveRouteIds, buses]);

  const matchingRoutes = useMemo(
    () => directRouteEntries.map((e) => e.route),
    [directRouteEntries]
  );

  const matchingRouteIds = useMemo(
    () => new Set(matchingRoutes.map((r) => r.id)),
    [matchingRoutes]
  );

  // Next 3 buses for the selected stop (real arrivals filtered by service, route number, and destination preference)
  const displayedNextBuses = useMemo(() => {
    const routeQ = routeNumberFilter.trim().toLowerCase();

    const enriched = arrivals.map((entry) => {
      const staticR = routeMetaById.get(entry.routeId);
      const serviceKind = classifyServiceType(
        staticR?.service_type,
        entry.routeCode,
        entry.routeName
      );
      const servesDestination =
        selectedToStop !== null &&
        toVariantInfo !== null &&
        (Boolean(staticR?.stops.some((sid) => toVariantInfo.variantIds.has(sid))) ||
          stopNamesInSameHub(entry.destination, selectedToStop.name) ||
          entry.destination.toLowerCase().includes(selectedToStop.name.toLowerCase()) ||
          entry.routeName.toLowerCase().includes(selectedToStop.name.toLowerCase()));
      return { entry, serviceKind, servesDestination };
    });

    const filtered = enriched.filter(({ entry, serviceKind }) => {
      if (serviceFilter !== 'all' && serviceKind !== serviceFilter) return false;
      if (routeQ) {
        const hit =
          entry.routeCode.toLowerCase().includes(routeQ) ||
          entry.routeName.toLowerCase().includes(routeQ) ||
          entry.destination.toLowerCase().includes(routeQ);
        if (!hit) return false;
      }
      return true;
    });

    // Prioritize buses serving the chosen "To" stop when one is selected, then earliest ETA
    filtered.sort((a, b) => {
      if (selectedToStop && a.servesDestination !== b.servesDestination) {
        return a.servesDestination ? -1 : 1;
      }
      return a.entry.etaSeconds - b.entry.etaSeconds;
    });

    return filtered.slice(0, 3);
  }, [arrivals, routeMetaById, serviceFilter, routeNumberFilter, selectedToStop, toVariantInfo]);

  const leaveNowGuidance = useMemo(() => {
    if (!geo.location?.coords || !selectedFromStop || displayedNextBuses.length === 0) {
      return null;
    }
    const walkMeters = computeDistanceMeters(geo.location.coords, {
      lat: selectedFromStop.lat,
      lng: selectedFromStop.lon,
    });
    const soonestEtaSec = displayedNextBuses[0]?.entry.etaSeconds;
    return computeLeaveNowGuidance(walkMeters, soonestEtaSec);
  }, [geo.location, selectedFromStop, displayedNextBuses]);

  // Live bus matches for the explicit "Search Buses" result summary when user searches From -> To
  const searchedLiveBuses = useMemo(() => {
    if (!searchSubmittedAt) return [];
    const routeQ = routeNumberFilter.trim().toLowerCase();
    return buses
      .filter((bus) => {
        if (serviceFilter !== 'all') {
          const staticR = routeMetaById.get(bus.routeId);
          const kind = classifyServiceType(staticR?.service_type, bus.routeCode, bus.routeName);
          if (kind !== serviceFilter) return false;
        }
        if (routeQ) {
          const hit =
            bus.routeCode.toLowerCase().includes(routeQ) ||
            bus.routeName.toLowerCase().includes(routeQ);
          if (!hit) return false;
        }
        if (matchingRouteIds.size > 0 && (selectedToStop || routeQ)) {
          return matchingRouteIds.has(bus.routeId);
        }
        if (selectedFromStop) {
          return (
            bus.upcomingStops.some((u) => u.stopId === selectedFromStop.id) ||
            matchingRouteIds.has(bus.routeId)
          );
        }
        return true;
      })
      .slice(0, 6);
  }, [
    searchSubmittedAt,
    buses,
    serviceFilter,
    routeNumberFilter,
    matchingRouteIds,
    selectedFromStop,
    selectedToStop,
  ]);

  // Direction hint shown under "Route & Service Filters"
  const directionSummary = useMemo(() => {
    const dests: string[] = [];
    if (selectedToStop) dests.push(selectedToStop.name);
    for (const item of displayedNextBuses) {
      const clean = item.entry.destination?.trim();
      if (clean && !dests.includes(clean)) dests.push(clean);
      if (dests.length >= 2) break;
    }
    if (dests.length === 0) {
      for (const r of matchingRoutes.slice(0, 2)) {
        const parts = r.name.split(/\s*[–—-]\s*/);
        const end = parts[parts.length - 1]?.trim();
        if (end && !dests.includes(end)) dests.push(end);
      }
    }
    if (dests.length === 0) {
      return lang === 'te' ? 'వైజాగ్ APSRTC రూట్లు' : 'All Visakhapatnam APSRTC directions';
    }
    return lang === 'te'
      ? `${dests.slice(0, 2).join(' / ')} వైపు`
      : `Towards ${dests.slice(0, 2).join(' / ')}`;
  }, [selectedToStop, displayedNextBuses, matchingRoutes, lang]);

  // Estimated APSRTC city fare bands when both From & To stops are selected
  const estimatedTripFare = useMemo(() => {
    if (!selectedFromStop || !selectedToStop || selectedFromStop.id === selectedToStop.id) {
      return null;
    }
    const km = estimateRoadDistanceKm(
      { lat: selectedFromStop.lat, lng: selectedFromStop.lon },
      { lat: selectedToStop.lat, lng: selectedToStop.lon }
    );
    return estimateVizagBusFare(km);
  }, [selectedFromStop, selectedToStop]);

  // 1-transfer trip suggestions when no direct route connects From -> To
  const transferSuggestions = useMemo(() => {
    if (!selectedFromStop || !selectedToStop || selectedFromStop.id === selectedToStop.id) {
      return [];
    }
    if (matchingRoutes.length > 0) return [];

    const nameMap = new Map<string, string>();
    const coordMap = new Map<string, { lat: number; lng: number }>();
    for (const s of allStops) {
      nameMap.set(s.id, s.name);
      coordMap.set(s.id, { lat: s.lat, lng: s.lon });
    }
    const routeLites = allStaticRoutes.map((r) => {
      const parts = r.name.split(/\s*[–—-]\s*/);
      return {
        id: r.id,
        code: r.short_name,
        name: r.name,
        destination: parts[parts.length - 1]?.trim() || r.name,
        stopIds: r.stops,
      };
    });
    return findOneTransferOptions(
      selectedFromStop.id,
      selectedToStop.id,
      routeLites,
      nameMap,
      coordMap,
      3
    );
  }, [selectedFromStop, selectedToStop, matchingRoutes.length, allStops, allStaticRoutes]);

  const multiLegSuggestions = useMemo(() => {
    if (!selectedFromStop || !selectedToStop || matchingRoutes.length > 0 || transferSuggestions.length > 0) {
      return [];
    }
    return findMultiLegTransfers(selectedFromStop.name, selectedToStop.name, routes, buses);
  }, [selectedFromStop, selectedToStop, matchingRoutes.length, transferSuggestions.length, routes, buses]);

  // Searchable stop suggestions for From / To pickers
  const filteredPickerStops = useMemo(() => {
    const q = (activePicker === 'from' ? fromQuery : toQuery).trim();
    const anchor = geo.location?.coords ?? { lat: 17.7252, lng: 83.3065 };
    const base = q
      ? allStops.filter((s) => matchesStopQuery({ id: s.id, name: s.name, code: s.id }, q))
      : allStops;
    return base
      .map((stop) => ({
        stop,
        distM: Math.round(computeDistanceMeters(anchor, { lat: stop.lat, lng: stop.lon })),
      }))
      .sort((a, b) => (q ? a.stop.name.length - b.stop.name.length : a.distM - b.distM))
      .slice(0, 12);
  }, [activePicker, fromQuery, toQuery, allStops, geo.location]);

  // Nearby stops list for the swipe-up bottom sheet
  const nearbyStopsForSheet = useMemo(() => {
    if (allStops.length === 0) return [];
    const anchor =
      geo.location?.coords ??
      (selectedFromStop
        ? { lat: selectedFromStop.lat, lng: selectedFromStop.lon }
        : { lat: 17.7252, lng: 83.3065 });
    return allStops
      .map((stop) => {
        const distM = Math.round(computeDistanceMeters(anchor, { lat: stop.lat, lng: stop.lon }));
        const walkMin = Math.max(1, Math.round(distM / 80));
        return { stop, distM, walkMin };
      })
      .sort((a, b) => a.distM - b.distM)
      .slice(0, 6);
  }, [allStops, geo.location, selectedFromStop]);

  // Starred favourite stops resolved to Stop objects
  const favouriteStopItems = useMemo(
    () =>
      favouriteStopIds
        .map((id) => stopById.get(id))
        .filter((s): s is StaticDataStop => Boolean(s)),
    [favouriteStopIds, stopById]
  );

  // Swap From and To stops
  const handleSwapStops = () => {
    if (!selectedFromStop && !selectedToStop) return;
    const prevFrom = selectedFromStop?.id ?? '';
    const prevTo = selectedToStop?.id ?? '';
    setHasManualFromSelection(true);
    setFromStopId(prevTo);
    setToStopId(prevFrom);
    setFromQuery('');
    setToQuery('');
    setActivePicker(null);
  };

  // Run Search Buses + save to browser localStorage (newest first)
  const handleSearchBuses = () => {
    setActivePicker(null);
    const fromStop = selectedFromStop;
    const toStop = selectedToStop;
    setSearchSubmittedAt(Date.now());

    if (fromStop) {
      void loadArrivalsForStop(fromStop.id);
      const entry: RecentBusSearch = {
        id: `rs-${Date.now()}`,
        fromStopId: fromStop.id,
        fromStopName: fromStop.name,
        toStopId: toStop?.id ?? null,
        toStopName: toStop?.name ?? null,
        routeFilter: routeNumberFilter.trim(),
        serviceFilter,
        searchedAt: new Date().toISOString(),
      };
      setRecentSearches((prev) => {
        const deduped = prev.filter(
          (item) =>
            !(
              item.fromStopId === entry.fromStopId &&
              item.toStopId === entry.toStopId &&
              item.routeFilter.toLowerCase() === entry.routeFilter.toLowerCase()
            )
        );
        const next = [entry, ...deduped].slice(0, 10);
        saveRecentBusSearches(next);
        return next;
      });
    }

    window.setTimeout(() => {
      resultsCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  };

  const handleApplyRecentSearch = (item: RecentBusSearch) => {
    setHasManualFromSelection(true);
    setFromStopId(item.fromStopId);
    setToStopId(item.toStopId ?? '');
    setRouteNumberFilter(item.routeFilter);
    setServiceFilter(item.serviceFilter);
    if (item.routeFilter) setShowRouteFilterInput(true);
    setSearchSubmittedAt(Date.now());
    void loadArrivalsForStop(item.fromStopId);
  };

  const handleReverseRecentSearch = (item: RecentBusSearch) => {
    if (!item.toStopId) return;
    setHasManualFromSelection(true);
    setFromStopId(item.toStopId);
    setToStopId(item.fromStopId);
    setFromQuery('');
    setToQuery('');
    setRouteNumberFilter(item.routeFilter);
    setServiceFilter(item.serviceFilter);
    if (item.routeFilter) setShowRouteFilterInput(true);
    setSearchSubmittedAt(Date.now());
    void loadArrivalsForStop(item.toStopId);
  };

  const handleCopyBusSummary = (rowKey: string, entry: StopArrivalEntry) => {
    const stopLabel = selectedFromStop?.name ?? '';
    const destLabel = entry.destination || entry.routeName || '';
    const etaLabel = formatEta(entry.etaSeconds);
    const statusLabel = entry.isLive ? 'LIVE' : 'Scheduled';
    const parts = [
      `Route ${entry.routeCode}${destLabel ? ` → ${destLabel}` : ''}`,
      stopLabel ? `from ${stopLabel}` : null,
      `${etaLabel} (${statusLabel})`,
      entry.distanceMeters !== null && entry.distanceMeters > 0
        ? formatDistance(entry.distanceMeters)
        : null,
    ].filter(Boolean);
    const text = `BUS_BRO Vizag: ${parts.join(' · ')}`;
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedBusKey(rowKey);
        window.setTimeout(() => setCopiedBusKey((prev) => (prev === rowKey ? null : prev)), 1800);
      })
      .catch(() => {});
  };

  const handleRemoveRecentSearch = (id: string) => {
    setRecentSearches((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveRecentBusSearches(next);
      return next;
    });
  };

  // Check if a recent search currently has any real live bus operating
  const hasLiveBusForRecentSearch = useCallback(
    (item: RecentBusSearch): boolean => {
      if (liveRouteIds.size === 0) return false;
      const routeQ = item.routeFilter.trim().toLowerCase();
      for (const r of allStaticRoutes) {
        if (!liveRouteIds.has(r.id)) continue;
        if (routeQ && !r.short_name.toLowerCase().includes(routeQ)) continue;
        const hitsFrom = r.stops.includes(item.fromStopId);
        const hitsTo = item.toStopId ? r.stops.includes(item.toStopId) : true;
        if (hitsFrom && hitsTo) return true;
      }
      // Also check live fleet vehicles directly approaching the from/to stop
      return buses.some(
        (b) =>
          b.dataSource === 'live' &&
          b.upcomingStops.some(
            (u) => u.stopId === item.fromStopId || (item.toStopId && u.stopId === item.toStopId)
          )
      );
    },
    [allStaticRoutes, liveRouteIds, buses]
  );

  // Real "Last updated: Xs ago" timestamp from /api/live or feed meta
  const lastUpdatedMs = useMemo(() => {
    if (rawLive?.fetched_at) return rawLive.fetched_at * 1000;
    const iso = arrivalsFeedMeta?.lastCheckedIso || feed.lastCheckedIso;
    if (iso) {
      const parsed = Date.parse(iso);
      if (Number.isFinite(parsed)) return parsed;
    }
    return nowMs;
  }, [rawLive, arrivalsFeedMeta, feed.lastCheckedIso, nowMs]);

  const secondsSinceUpdate = Math.max(0, Math.floor((nowMs - lastUpdatedMs) / 1000));
  const snappedBusCount = useMemo(
    () => buses.filter((b) => b.snappedToRoute).length,
    [buses]
  );
  const isFeedScheduledOnly =
    Boolean(arrivalsFeedMeta?.isScheduledFallback) || Boolean(feed.isScheduledFallback);

  const toBusStopObj = (s: StaticDataStop): BusStop => ({
    id: s.id,
    name: s.name,
    code: s.id.slice(-4),
    position: { lat: s.lat, lng: s.lon },
    pathIndex: 0,
  });

  // Swipe-up gesture handlers for the bottom sheet handle
  const handleSheetTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };
  const handleSheetTouchEnd = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const endY = e.changedTouches[0]?.clientY ?? touchStartYRef.current;
    const deltaY = touchStartYRef.current - endY;
    touchStartYRef.current = null;
    if (deltaY >= 24) {
      setBottomSheetOpen(true);
    } else if (deltaY <= -30) {
      setBottomSheetOpen(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0E14] text-slate-100 selection:bg-red-600/30">
      {/* 1. Red Mobile-First Header */}
      <header className="sticky top-0 z-30 bg-[#C81E2B] text-white shadow-md shadow-black/30">
        <div className="max-w-5xl mx-auto h-14 px-3 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onBackToMap}
              aria-label={lang === 'te' ? 'లైవ్ మ్యాప్‌కు వెళ్ళు' : 'Back to Live Map'}
              className="min-h-[44px] min-w-[44px] -ml-1.5 rounded-xl hover:bg-white/15 active:bg-white/25 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="font-display text-base sm:text-lg font-bold tracking-tight truncate">
              {lang === 'te' ? 'బస్సులు వెతకండి • వైజాగ్' : 'Search Buses • Vizag'}
            </h1>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onToggleLargeText && (
              <button
                type="button"
                onClick={onToggleLargeText}
                aria-pressed={largeText}
                title={largeText ? t.standardText : t.largeText}
                aria-label={largeText ? t.standardText : t.largeText}
                className={`min-h-[40px] px-2.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                  largeText
                    ? 'bg-white text-[#B91C2A] border-white'
                    : 'bg-black/25 hover:bg-black/35 text-white border-white/20'
                }`}
              >
                {largeText ? 'A' : 'A+'}
              </button>
            )}
            {/* EN | తెలుగు segmented language toggle */}
            <button
              type="button"
              onClick={onToggleLang}
              aria-label="Switch language between English and Telugu"
              className="min-h-[40px] px-1.5 rounded-xl bg-black/25 border border-white/20 inline-flex items-center text-xs font-bold cursor-pointer"
            >
              <span
                className={`px-2 py-1 rounded-lg transition-colors ${
                  lang === 'en' ? 'bg-white text-[#B91C2A]' : 'text-white/85'
                }`}
              >
                EN
              </span>
              <span
                className={`px-2 py-1 rounded-lg transition-colors ${
                  lang === 'te' ? 'bg-white text-[#B91C2A]' : 'text-white/85'
                }`}
              >
                తెలుగు
              </span>
            </button>

            {/* ⭐ Favorites button */}
            <button
              type="button"
              onClick={() => setShowFavoritesPanel((prev) => !prev)}
              aria-pressed={showFavoritesPanel}
              className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                showFavoritesPanel
                  ? 'bg-amber-400 text-slate-950 border-amber-300'
                  : 'bg-black/25 hover:bg-black/35 text-white border-white/20'
              }`}
            >
              <Star className={`w-4 h-4 ${showFavoritesPanel || favouriteStopIds.length > 0 ? 'fill-current text-amber-300' : ''} ${showFavoritesPanel ? '!text-slate-950' : ''}`} />
              <span className="hidden xs:inline sm:inline">
                {lang === 'te' ? 'ఇష్టమైనవి' : 'Favorites'}
              </span>
              {favouriteStopIds.length + savedRouteIds.length > 0 && (
                <span className="font-mono text-[11px] tabular-nums opacity-90">
                  ({favouriteStopIds.length + savedRouteIds.length})
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Responsive Content Body */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 pt-4 pb-36 md:pb-24">
        {/* Optional Expandable Favorites Quick Panel */}
        {showFavoritesPanel && (
          <section
            aria-label={t.favourites}
            className="mb-4 p-4 rounded-2xl bg-[#14181F] border border-amber-500/30 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-amber-300 flex items-center gap-1.5">
                <Star className="w-4 h-4 fill-current" />
                {lang === 'te' ? 'మీ ఇష్టమైన స్టాప్లు & రూట్లు' : 'Your Favorite Stops & Routes'}
              </h2>
              <button
                type="button"
                onClick={() => setShowFavoritesPanel(false)}
                aria-label={t.close}
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-white/10 flex items-center justify-center text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {favouriteStopItems.length === 0 && savedRouteIds.length === 0 ? (
              <p className="text-xs text-slate-400">
                {lang === 'te'
                  ? 'ఇంకా ఇష్టమైన స్టాప్లు లేవు. ఏదైనా స్టాప్ పక్కన స్టార్ నొక్కండి.'
                  : 'No favorites saved yet. Tap the star beside any stop below to pin it here.'}
              </p>
            ) : (
              <div className="space-y-2.5">
                {favouriteStopItems.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {favouriteStopItems.map((stop) => (
                      <button
                        key={stop.id}
                        type="button"
                        onClick={() => {
                          setHasManualFromSelection(true);
                          setFromStopId(stop.id);
                          setShowFavoritesPanel(false);
                          void loadArrivalsForStop(stop.id);
                        }}
                        className="min-h-[42px] px-3 rounded-xl bg-[#1D232E] hover:bg-[#262E3D] border border-white/10 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5 text-amber-400" />
                        {stop.name}
                      </button>
                    ))}
                  </div>
                )}
                {savedRouteIds.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {savedRouteIds.map((rid) => {
                      const r = routeMetaById.get(rid);
                      const code = r?.short_name || rid.split('-')[0].toUpperCase();
                      return (
                        <button
                          key={rid}
                          type="button"
                          onClick={() => {
                            setRouteNumberFilter(code);
                            setShowRouteFilterInput(true);
                            setShowFavoritesPanel(false);
                          }}
                          className="min-h-[40px] px-3 rounded-xl bg-red-950/50 hover:bg-red-900/50 border border-red-500/30 text-xs font-mono font-bold text-red-200 cursor-pointer"
                        >
                          Route {code}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT COLUMN (Mobile top half): From/To Card, Search CTA, Route & Service Filters */}
          <div className="lg:col-span-6 space-y-4">
            {/* 2. From & To Card */}
            <section className="rounded-2xl bg-[#14181F] border border-white/10 p-4 space-y-3 shadow-lg shadow-black/25">
              <div className="relative space-y-2.5">
                {/* FROM FIELD */}
                <div className="rounded-xl bg-[#1C222D] border border-white/10 px-3.5 py-2.5 focus-within:border-red-500/70 transition-colors">
                  <div className="flex items-center justify-between gap-2 mb-0.5">
                    <span className="text-[11px] font-semibold text-slate-400">
                      {lang === 'te' ? 'నుండి (From)' : 'From'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setHasManualFromSelection(false);
                        geo.requestLocation();
                      }}
                      className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <LocateFixed
                        className={`w-3.5 h-3.5 ${geo.status === 'locating' ? 'animate-spin' : ''}`}
                      />
                      {geo.location?.source === 'gps' && geo.location.accuracyMeters !== null
                        ? `${geo.location.accuracyMeters}m accuracy`
                        : geo.status === 'locating'
                          ? t.locating
                          : lang === 'te'
                            ? 'GPS వాడు'
                            : 'Use GPS'}
                    </button>
                  </div>

                  <div className="flex items-center gap-2 pr-10">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0"
                    />
                    <input
                      type="text"
                      value={
                        activePicker === 'from'
                          ? fromQuery
                          : selectedFromStop
                            ? !hasManualFromSelection && geo.location?.source === 'gps'
                              ? `${selectedFromStop.name} (${lang === 'te' ? 'దగ్గరలోని స్టాప్' : 'Nearest stop'})`
                              : selectedFromStop.name
                            : ''
                      }
                      onFocus={() => {
                        setActivePicker('from');
                        setFromQuery('');
                      }}
                      onChange={(e) => {
                        setActivePicker('from');
                        setFromQuery(e.target.value);
                      }}
                      placeholder={
                        lang === 'te'
                          ? 'ప్రస్తుత లొకేషన్ లేదా స్టాప్ ఎంచుకోండి...'
                          : 'Current location / nearest Vizag stop...'
                      }
                      className="w-full min-h-[36px] bg-transparent text-sm font-semibold text-white placeholder:text-slate-500 focus:outline-none truncate"
                    />
                  </div>

                  {selectedFromStop && !hasManualFromSelection && (
                    <p className="mt-1 pl-4.5 text-[11px] text-slate-400 tabular-nums">
                      {geo.location?.source === 'gps'
                        ? `${lang === 'te' ? 'మీ ప్రస్తుత లొకేషన్' : 'Current Location'} · ${
                            nearestGpsStop ? formatDistance(nearestGpsStop.distanceMeters) : ''
                          }${
                            geo.location.accuracyMeters !== null
                              ? ` · ${geo.location.accuracyMeters}m accuracy`
                              : ''
                          }`
                        : lang === 'te'
                          ? 'దగ్గరలోని వైజాగ్ స్టాప్ · లైవ్ GPS కోసం GPS నొక్కండి'
                          : 'Nearest Vizag stop · Tap Use GPS for live accuracy'}
                    </p>
                  )}
                </div>

                {/* SWAP BUTTON (↑↓) */}
                <button
                  type="button"
                  onClick={handleSwapStops}
                  aria-label={lang === 'te' ? 'నుండి మరియు వరకు మార్చు' : 'Swap From and To stops'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 z-10 min-h-[44px] min-w-[44px] rounded-full bg-[#252D3B] hover:bg-[#313B4D] active:scale-95 border border-white/15 text-white flex items-center justify-center shadow-md transition-all cursor-pointer"
                >
                  <ArrowUpDown className="w-4 h-4" />
                </button>

                {/* TO FIELD */}
                <div className="rounded-xl bg-[#1C222D] border border-white/10 px-3.5 py-2.5 focus-within:border-red-500/70 transition-colors">
                  <div className="flex items-center justify-between gap-2 mb-0.5">
                    <span className="text-[11px] font-semibold text-slate-400">
                      {lang === 'te' ? 'వరకు (To)' : 'To'}
                    </span>
                    {selectedToStop && (
                      <button
                        type="button"
                        onClick={() => {
                          setToStopId('');
                          setToQuery('');
                        }}
                        className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                      >
                        {lang === 'te' ? 'క్లియర్' : 'Clear'}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 pr-10">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-full bg-[#E11D48] shrink-0"
                    />
                    <input
                      type="text"
                      value={activePicker === 'to' ? toQuery : selectedToStop?.name ?? ''}
                      onFocus={() => {
                        setActivePicker('to');
                        setToQuery('');
                      }}
                      onChange={(e) => {
                        setActivePicker('to');
                        setToQuery(e.target.value);
                      }}
                      placeholder={
                        lang === 'te'
                          ? 'గమ్యస్థానం స్టాప్ వెతకండి (గాజువాక, RTC కాంప్లెక్స్)...'
                          : 'Search destination stop (Gajuwaka, RTC Complex...)'
                      }
                      className="w-full min-h-[36px] bg-transparent text-sm font-semibold text-white placeholder:text-slate-500 focus:outline-none truncate"
                    />
                  </div>
                </div>
              </div>

              {/* Searchable Stop Picker Dropdown */}
              {activePicker && (
                <div className="rounded-xl bg-[#10141B] border border-white/15 overflow-hidden">
                  <div className="px-3.5 py-2 border-b border-white/10 flex items-center justify-between text-xs text-slate-400">
                    <span>
                      {activePicker === 'from'
                        ? lang === 'te'
                          ? 'ప్రారంభ స్టాప్ ఎంచుకోండి'
                          : 'Choose starting stop'
                        : lang === 'te'
                          ? 'గమ్యస్థానం స్టాప్ ఎంచుకోండి'
                          : 'Choose destination stop'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActivePicker(null)}
                      className="min-h-[32px] px-2 text-slate-300 hover:text-white cursor-pointer"
                    >
                      {t.close}
                    </button>
                  </div>

                  {activePicker === 'from' && (
                    <button
                      type="button"
                      onClick={() => {
                        setHasManualFromSelection(false);
                        setActivePicker(null);
                        geo.requestLocation();
                      }}
                      className="w-full min-h-[48px] px-3.5 py-2.5 flex items-center gap-2.5 text-left text-xs font-semibold text-emerald-400 hover:bg-white/5 border-b border-white/10 cursor-pointer"
                    >
                      <LocateFixed className="w-4 h-4 shrink-0" />
                      <span>
                        {lang === 'te'
                          ? 'నా ప్రస్తుత GPS లొకేషన్ ఉపయోగించు'
                          : 'Use my current GPS location (nearest stop)'}
                      </span>
                    </button>
                  )}

                  <div className="max-h-56 overflow-y-auto divide-y divide-white/5">
                    {filteredPickerStops.length === 0 ? (
                      <p className="px-3.5 py-4 text-xs text-slate-400 text-center">
                        {lang === 'te' ? 'సరిపోయే వైజాగ్ స్టాప్లు లేవు.' : 'No matching Vizag stops found.'}
                      </p>
                    ) : (
                      filteredPickerStops.map(({ stop, distM }) => (
                        <button
                          key={stop.id}
                          type="button"
                          onClick={() => {
                            if (activePicker === 'from') {
                              setHasManualFromSelection(true);
                              setFromStopId(stop.id);
                              setFromQuery('');
                            } else {
                              setToStopId(stop.id);
                              setToQuery('');
                            }
                            setActivePicker(null);
                          }}
                          className="w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-white/5 transition-colors cursor-pointer"
                        >
                          <span className="text-sm font-medium text-slate-100 truncate">
                            {stop.name}
                          </span>
                          <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
                            {formatDistance(distM)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Three Quick Chips Under From/To: Stops Near Me, Favorite Stops, Filter Route No. */}
              <div className="grid grid-cols-3 gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onOpenNearMe}
                  className="min-h-[44px] px-2.5 py-2 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">{t.stopsNearMe}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowFavoritesPanel((prev) => !prev)}
                  className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    showFavoritesPanel
                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                      : 'bg-[#1C222D] hover:bg-[#252D3B] border-white/10 text-slate-200'
                  }`}
                >
                  <Star className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">
                    {lang === 'te' ? 'ఇష్ట స్టాప్లు' : 'Favorite Stops'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowRouteFilterInput((prev) => !prev)}
                  className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    showRouteFilterInput || routeNumberFilter
                      ? 'bg-red-500/20 border-red-400/50 text-red-200'
                      : 'bg-[#1C222D] hover:bg-[#252D3B] border-white/10 text-slate-200'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span className="truncate">
                    {lang === 'te' ? 'రూట్ నం.' : 'Filter Route No.'}
                  </span>
                </button>
              </div>

              {/* Optional Inline Route Number Filter Input */}
              {showRouteFilterInput && (
                <div className="flex items-center gap-2 pt-1">
                  <div className="relative flex-1">
                    <Route className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={routeNumberFilter}
                      onChange={(e) => setRouteNumberFilter(e.target.value)}
                      placeholder={
                        lang === 'te'
                          ? 'రూట్ నంబర్ టైప్ చేయండి (ఉదా: 900K, 28A, 9092)...'
                          : 'Enter route no. (e.g. 900K, 28A, 400N, 9092)...'
                      }
                      className="w-full min-h-[44px] pl-9 pr-16 rounded-xl bg-[#10141B] border border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-red-500"
                    />
                    {micSupported && (
                      <button
                        type="button"
                        onClick={handleToggleRouteMic}
                        aria-label={t.voiceSearch}
                        title={t.voiceSearch}
                        className={`absolute right-8 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                          isListeningRouteMic
                            ? 'bg-red-600 text-white animate-pulse'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {isListeningRouteMic ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    {routeNumberFilter && (
                      <button
                        type="button"
                        onClick={() => setRouteNumberFilter('')}
                        aria-label="Clear route filter"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* 3. Large Red "Search Buses" CTA Button */}
            <button
              type="button"
              onClick={handleSearchBuses}
              className="w-full min-h-[54px] px-5 rounded-2xl bg-[#D92332] hover:bg-[#BE1D2B] active:scale-[0.99] text-white font-display text-base font-bold tracking-wide shadow-lg shadow-red-950/50 flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <Search className="w-5 h-5" />
              {lang === 'te' ? 'బస్సులు వెతకండి' : 'Search Buses'}
            </button>

            {/* 4. Route & Service Filters Chips + Direction Line */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-200">
                  {lang === 'te' ? 'రూట్ & సర్వీస్ ఫిల్టర్లు' : 'Route & Service Filters'}
                </h2>
                {serviceFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setServiceFilter('all')}
                    className="text-xs font-semibold text-red-400 hover:text-red-300 cursor-pointer"
                  >
                    {lang === 'te' ? 'అన్నీ చూపు' : 'Show All'}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'ordinary', label: lang === 'te' ? 'ఆర్డినరీ' : 'Ordinary' },
                    { id: 'metro_express', label: lang === 'te' ? 'మెట్రో ఎక్స్‌ప్రెస్' : 'Metro Express' },
                    { id: 'ac', label: lang === 'te' ? 'AC' : 'AC' },
                  ] as const
                ).map((chip) => {
                  const active = serviceFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setServiceFilter((prev) => (prev === chip.id ? 'all' : chip.id))
                      }
                      className={`min-h-[44px] px-3 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap truncate ${
                        active
                          ? 'bg-[#D92332] border-red-400 text-white shadow-sm'
                          : 'bg-[#14181F] hover:bg-[#1C222D] border-white/10 text-slate-200'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>

              <p className="text-xs text-slate-400 flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="truncate">{directionSummary}</span>
              </p>
            </section>

            {/* Saved Daily Commutes (Smart Morning/Return + Cloud Sync + Export/Import) */}
            <section className="rounded-2xl bg-[#14181F] border border-white/10 p-4 shadow-lg shadow-black/25 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Bookmark className="w-4 h-4 text-red-400 shrink-0" />
                  <h2 className="text-sm font-bold text-white truncate">
                    {lang === 'te' ? 'సేవ్ చేసిన రోజువారీ ప్రయాణాలు' : 'Saved Daily Commutes'}
                  </h2>
                  {isCommutesCloudSynced && (
                    <span className="text-[10px] font-semibold text-emerald-400 shrink-0">
                      ● {t.syncedToCloud}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {savedCommutes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (exportSavedCommutesJson(savedCommutes)) {
                          setCommuteNotice(lang === 'te' ? 'ఎగుమతి పూర్తయింది' : 'Exported JSON');
                          window.setTimeout(() => setCommuteNotice(null), 2400);
                        }
                      }}
                      title={t.exportCommutes}
                      className="min-h-[32px] px-2 rounded-lg bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-slate-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span className="hidden sm:inline">{t.exportCommutes}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    title={t.importCommutes}
                    className="min-h-[32px] px-2 rounded-lg bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-slate-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span className="hidden sm:inline">{t.importCommutes}</span>
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void file.text().then((txt) => {
                        const imported = parseImportedSavedCommutes(txt);
                        if (imported.length > 0 && onReplaceCommutes) {
                          onReplaceCommutes(mergeSavedCommutes(savedCommutes, imported));
                          setCommuteNotice(
                            lang === 'te'
                              ? `${imported.length} ప్రయాణాలు దిగుమతి అయ్యాయి`
                              : `Imported ${imported.length} commute(s)`
                          );
                        } else {
                          setCommuteNotice(
                            lang === 'te' ? 'సరైన JSON ఫైల్ కాదు' : 'No valid commutes found'
                          );
                        }
                        window.setTimeout(() => setCommuteNotice(null), 2600);
                      });
                      e.target.value = '';
                    }}
                  />
                  {selectedFromStop && selectedToStop && selectedFromStop.id !== selectedToStop.id && (
                    <button
                      type="button"
                      onClick={() => setShowCommuteSaver((prev) => !prev)}
                      className="min-h-[32px] px-2.5 rounded-lg bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-200 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {lang === 'te' ? '+ సేవ్ చేయి' : '+ Save Trip'}
                    </button>
                  )}
                </div>
              </div>

              {commuteNotice && (
                <p className="text-[11px] text-emerald-300 font-medium">{commuteNotice}</p>
              )}

              {/* Smart Time-of-Day Morning Outbound / Evening Return Suggestion */}
              {savedCommutes.length > 0 && (() => {
                const isEvening = new Date().getHours() >= 14;
                const primary = savedCommutes[0];
                const smartFrom = isEvening ? primary.toStopId : primary.fromStopId;
                const smartTo = isEvening ? primary.fromStopId : primary.toStopId;
                const smartLabel = isEvening
                  ? `${t.eveningReturn}: ${primary.toStopName} → ${primary.fromStopName}`
                  : `${t.morningCommute}: ${primary.fromStopName} → ${primary.toStopName}`;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setHasManualFromSelection(true);
                      setFromStopId(smartFrom);
                      setToStopId(smartTo);
                      setFromQuery('');
                      setToQuery('');
                      setSearchSubmittedAt(Date.now());
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-red-950/35 hover:bg-red-950/55 border border-red-500/30 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <span className="text-xs font-semibold text-red-200 truncate">{smartLabel}</span>
                    <ChevronRight className="w-4 h-4 text-red-300 shrink-0" />
                  </button>
                );
              })()}

              {showCommuteSaver && selectedFromStop && selectedToStop && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cleanLabel =
                      commuteLabelInput.trim() ||
                      `${selectedFromStop.name.split(' ')[0]} → ${selectedToStop.name.split(' ')[0]}`;
                    const entry: SavedCommute = {
                      id: `cm-${Date.now()}`,
                      label: cleanLabel.slice(0, 60),
                      fromStopId: selectedFromStop.id,
                      fromStopName: selectedFromStop.name,
                      toStopId: selectedToStop.id,
                      toStopName: selectedToStop.name,
                      createdAt: new Date().toISOString(),
                    };
                    onSaveCommute?.(entry);
                    setCommuteLabelInput('');
                    setShowCommuteSaver(false);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={commuteLabelInput}
                    onChange={(e) => setCommuteLabelInput(e.target.value)}
                    placeholder={
                      lang === 'te'
                        ? 'పేరు (ఉదా: హోమ్ → ఆఫీస్)'
                        : 'Label (e.g. Home → Work)'
                    }
                    maxLength={60}
                    className="flex-1 h-10 px-3 rounded-xl bg-[#10141B] border border-white/15 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                  <button
                    type="submit"
                    className="h-10 px-3.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer shrink-0"
                  >
                    {lang === 'te' ? 'సేవ్' : 'Save'}
                  </button>
                </form>
              )}

              {savedCommutes.length === 0 ? (
                <p className="text-xs text-slate-400">
                  {lang === 'te'
                    ? 'త్వరగా వెళ్ళడానికి From మరియు To ఎంచుకుని "+ సేవ్ చేయి" నొక్కండి.'
                    : 'Pick a From and To stop, then tap "+ Save Trip" for 1-tap morning & return commutes.'}
                </p>
              ) : (
                <div className="divide-y divide-white/10">
                  {savedCommutes.map((c) => {
                    const liveMatchCount = routes
                      .filter(
                        (r) =>
                          r.stops.some((s) => s.id === c.fromStopId) &&
                          r.stops.some((s) => s.id === c.toStopId)
                      )
                      .reduce((sum, r) => sum + (r.activeVehicleCount || 0), 0);
                    return (
                    <div
                      key={c.id}
                      className="py-2.5 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setHasManualFromSelection(true);
                          setFromStopId(c.fromStopId);
                          setToStopId(c.toStopId);
                          setFromQuery('');
                          setToQuery('');
                          setSearchSubmittedAt(Date.now());
                        }}
                        className="min-w-0 flex-1 text-left cursor-pointer group"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="text-xs font-bold text-white group-hover:text-red-300 truncate">
                            {c.label}
                          </p>
                          {liveMatchCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/30 text-[10px] font-mono font-bold text-emerald-300 shrink-0 tabular-nums">
                              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                              {liveMatchCount} {lang === 'te' ? 'లైవ్' : 'live'}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 truncate mt-0.5">
                          {c.fromStopName} → {c.toStopName}
                        </p>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setHasManualFromSelection(true);
                            setFromStopId(c.toStopId);
                            setToStopId(c.fromStopId);
                            setFromQuery('');
                            setToQuery('');
                            setSearchSubmittedAt(Date.now());
                          }}
                          title={lang === 'te' ? 'తిరుగు ప్రయాణం' : 'Return trip'}
                          className="min-h-[36px] px-2.5 rounded-lg bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Repeat className="w-3 h-3 text-teal-400" />
                          {lang === 'te' ? 'రిటర్న్' : 'Return'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteCommute?.(c.id)}
                          aria-label={`Remove ${c.label}`}
                          className="min-h-[36px] min-w-[36px] rounded-lg bg-[#1C222D] hover:bg-red-950/60 border border-white/10 text-slate-400 hover:text-red-300 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* RIGHT COLUMN (Mobile bottom half): Next Buses Card, Status Chips, Top Recent Searches */}
          <div className="lg:col-span-6 space-y-4" ref={resultsCardRef}>
            {/* Pinned Favourite Stops Quick-Board */}
            {favouriteStopIds.length > 0 && (() => {
              const pinned = favouriteStopIds
                .map((id) => vizagStops.find((s) => s.id === id))
                .filter((s): s is BusStop => Boolean(s))
                .slice(0, 6);
              if (pinned.length === 0) return null;
              return (
                <section className="rounded-2xl bg-[#14181F] border border-white/10 px-4 py-3 shadow-lg shadow-black/25 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                    <Star className="w-3.5 h-3.5 fill-current" />
                    <span>{t.pinnedStops}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {pinned.map((stop) => (
                      <button
                        key={stop.id}
                        type="button"
                        onClick={() => onOpenStopArrivalSheet(stop)}
                        className="min-h-[34px] px-2.5 py-1 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <MapPin className="w-3 h-3 text-teal-400 shrink-0" />
                        <span className="truncate max-w-[150px]">{stop.name}</span>
                      </button>
                    ))}
                  </div>
                </section>
              );
            })()}

            {/* 5. "Next Buses (Stop: <stop name>)" Card (3 Real Buses) */}
            <section className="rounded-2xl bg-[#14181F] border border-white/10 overflow-hidden shadow-lg shadow-black/25">
              <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-bold text-white truncate">
                    {lang === 'te'
                      ? `తదుపరి బస్సులు (స్టాప్: ${selectedFromStop?.name ?? '...'})`
                      : `Next Buses (Stop: ${selectedFromStop?.name ?? 'Loading...'})`}
                  </h2>
                  {selectedToStop && (
                    <p className="text-xs text-slate-400 truncate mt-0.5">
                      {lang === 'te'
                        ? `${selectedToStop.name} వైపు మార్గాలకు ప్రాధాన్యత`
                        : `Prioritizing routes towards ${selectedToStop.name}`}
                    </p>
                  )}
                  {leaveNowGuidance && (
                    <div
                      className={`mt-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold tabular-nums ${
                        leaveNowGuidance.status === 'wait'
                          ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-300'
                          : leaveNowGuidance.status === 'leave_now'
                            ? 'bg-amber-500/15 border-amber-400/35 text-amber-300'
                            : 'bg-red-500/15 border-red-400/35 text-red-300'
                      }`}
                    >
                      <Footprints className="w-3 h-3 shrink-0" />
                      {leaveNowGuidance.status === 'wait'
                        ? lang === 'te'
                          ? `${leaveNowGuidance.walkMinutes} నిమి నడక · ${leaveNowGuidance.bufferMinutes} నిమిషాల్లో బయలుదేరండి`
                          : `${leaveNowGuidance.walkMinutes}m walk · Leave in ${leaveNowGuidance.bufferMinutes}m`
                        : leaveNowGuidance.status === 'leave_now'
                          ? lang === 'te'
                            ? `${leaveNowGuidance.walkMinutes} నిమి నడక · ఇప్పుడే బయలుదేరండి!`
                            : `${leaveNowGuidance.walkMinutes}m walk · Leave now!`
                          : lang === 'te'
                            ? `${leaveNowGuidance.walkMinutes} నిమి నడక · తదుపరి బస్సు చూడండి`
                            : `${leaveNowGuidance.walkMinutes}m walk · Tight — try next bus`}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selectedFromStop && (
                    <button
                      type="button"
                      onClick={() => onToggleFavouriteStop(selectedFromStop.id)}
                      aria-label={
                        favouriteStopIds.includes(selectedFromStop.id)
                          ? t.removeFavourite
                          : t.addFavourite
                      }
                      className={`min-h-[40px] min-w-[40px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                        favouriteStopIds.includes(selectedFromStop.id)
                          ? 'bg-amber-500/20 border-amber-400/50 text-amber-300'
                          : 'bg-[#1C222D] border-white/10 text-slate-400 hover:text-white'
                      }`}
                    >
                      <Star
                        className={`w-4 h-4 ${
                          favouriteStopIds.includes(selectedFromStop.id) ? 'fill-current' : ''
                        }`}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onRefreshLiveFeed();
                      void loadLiveRaw();
                      if (selectedFromStop) void loadArrivalsForStop(selectedFromStop.id);
                    }}
                    aria-label={t.refresh}
                    className="min-h-[40px] min-w-[40px] rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-slate-300 flex items-center justify-center cursor-pointer"
                  >
                    <RefreshCw className={`w-4 h-4 ${arrivalsLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Estimated APSRTC city fare + Auto/Cab comparison + Monthly Pass Savings */}
              {estimatedTripFare && (() => {
                const alt = estimateRideAlternatives(estimatedTripFare.distanceKm);
                const savings = calculateMonthlyPassSavings(
                  estimatedTripFare.ordinary,
                  tripsPerDay,
                  'ordinary'
                );
                return (
                  <div className="px-4 py-2.5 bg-[#191F29] border-b border-white/10 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-300 font-medium">
                        {t.estimatedFare}{' '}
                        <span className="font-mono text-slate-400 tabular-nums">
                          (~{estimatedTripFare.distanceKm} km)
                        </span>
                      </span>
                      <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                        <span className="text-slate-200">
                          Ord <strong className="text-white">₹{estimatedTripFare.ordinary}</strong>
                        </span>
                        <span className="text-slate-300">
                          Metro <strong className="text-white">₹{estimatedTripFare.metroExpress}</strong>
                        </span>
                        <span className="text-teal-300">
                          AC <strong className="text-teal-200">₹{estimatedTripFare.ac}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span>
                        {lang === 'te' ? 'రాయితీ అంచనా (ఆర్డినరీ):' : 'Concession est. (Ord):'}
                      </span>
                      <div className="flex items-center gap-3 font-mono tabular-nums">
                        <span>
                          {lang === 'te' ? 'విద్యార్థి' : 'Student'}{' '}
                          <strong className="text-emerald-300">~₹{estimatedTripFare.studentOrdinary}</strong>
                        </span>
                        <span>
                          {lang === 'te' ? 'సీనియర్' : 'Senior'}{' '}
                          <strong className="text-sky-300">~₹{estimatedTripFare.seniorOrdinary}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-400 font-mono tabular-nums">
                        <span>
                          {t.compareTripCosts}:{' '}
                          <strong className="text-emerald-300">Bus ₹{estimatedTripFare.ordinary}</strong>
                        </span>
                        <span>
                          Auto <strong className="text-amber-300">₹{alt.autoMin}–{alt.autoMax}</strong>
                        </span>
                        <span>
                          Cab <strong className="text-slate-200">₹{alt.cabMin}–{alt.cabMax}</strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowPassCalculator((prev) => !prev)}
                        className="text-teal-300 hover:text-teal-200 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        {t.passSavings} {showPassCalculator ? '▲' : '▼'}
                      </button>
                    </div>

                    {showPassCalculator && (
                      <div className="rounded-xl bg-[#10141B] border border-white/10 p-3 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-300 font-medium">
                            {lang === 'te' ? 'రోజుకు ట్రిప్పులు:' : 'Trips per day (26 days/mo):'}
                          </span>
                          <div className="inline-flex items-center gap-1">
                            {[1, 2, 3, 4].map((n) => (
                              <button
                                key={n}
                                type="button"
                                onClick={() => setTripsPerDay(n)}
                                className={`min-w-[28px] h-7 rounded-lg font-mono font-bold cursor-pointer border ${
                                  tripsPerDay === n
                                    ? 'bg-red-600 border-red-500 text-white'
                                    : 'bg-[#1C222D] border-white/10 text-slate-300'
                                }`}
                              >
                                {n}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-2 font-mono tabular-nums pt-1">
                          <div className="p-2 rounded-lg bg-[#181E27]">
                            <p className="text-[10px] text-slate-400">Daily tickets</p>
                            <p className="text-xs font-bold text-white">₹{savings.monthlyPayPerRide}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-[#181E27]">
                            <p className="text-[10px] text-teal-300">{t.monthlyPass}</p>
                            <p className="text-xs font-bold text-white">₹{savings.generalPassPrice}</p>
                            {savings.generalSavings > 0 && (
                              <p className="text-[10px] text-emerald-400">Save ₹{savings.generalSavings}</p>
                            )}
                          </div>
                          <div className="p-2 rounded-lg bg-[#181E27]">
                            <p className="text-[10px] text-amber-300">{t.studentPass}</p>
                            <p className="text-xs font-bold text-white">₹{savings.studentPassPrice}</p>
                            {savings.studentSavings > 0 && (
                              <p className="text-[10px] text-emerald-400">Save ₹{savings.studentSavings}</p>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 1-Transfer Trip Suggestion when no direct bus connects From -> To */}
              {(transferSuggestions.length > 0 || multiLegSuggestions.length > 0) && (
                <div className="px-4 py-3 bg-amber-950/25 border-b border-amber-500/20 space-y-2">
                  <p className="text-xs font-semibold text-amber-300">
                    {t.noDirectRoute} · {t.transferOption}
                  </p>
                  <div className="space-y-1.5">
                    {transferSuggestions.map((opt) => {
                      const leg1Live = buses.filter(
                        (b) => b.dataSource === 'live' && b.routeCode === opt.firstLeg.routeCode
                      ).length;
                      const leg2Live = buses.filter(
                        (b) => b.dataSource === 'live' && b.routeCode === opt.secondLeg.routeCode
                      ).length;
                      return (
                      <div
                        key={`${opt.firstLeg.routeCode}-${opt.transferStopId}-${opt.secondLeg.routeCode}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200 py-2 border-t border-white/5 first:border-t-0"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="font-mono font-bold text-white">
                              {opt.firstLeg.routeCode}
                            </span>
                            <span className="text-slate-400">→ {t.changeAt}</span>
                            <span className="font-semibold text-amber-200">
                              {opt.transferStopName}
                              {opt.isMajorHub ? (lang === 'te' ? ' (హబ్)' : ' (Hub)') : ''}
                            </span>
                            <span className="text-slate-300">{t.thenTake}</span>
                            <span className="font-mono font-bold text-white">
                              {opt.secondLeg.routeCode}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-300 flex-wrap">
                            <span>~{opt.stopsCount} {t.stopsApprox} · {opt.totalDistanceKm} km</span>
                            {opt.transferBufferMin && (
                              <span>· ~{opt.transferBufferMin}m {lang === 'te' ? 'మారే సమయం' : 'wait'}</span>
                            )}
                            {opt.combinedFareMinRs && (
                              <span className="text-emerald-300 font-semibold">· ~₹{opt.combinedFareMinRs}+</span>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto pt-1 sm:pt-0">
                          <button
                            type="button"
                            onClick={() => onFollowBus(opt.firstLeg.routeCode)}
                            className="flex-1 sm:flex-none min-h-[40px] px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <span>{lang === 'te' ? 'మొదటిది' : 'Leg 1'} {opt.firstLeg.routeCode}</span>
                            {leg1Live > 0 && <span className="font-mono text-emerald-300">({leg1Live})</span>}
                          </button>
                          <button
                            type="button"
                            onClick={() => onFollowBus(opt.secondLeg.routeCode)}
                            className="flex-1 sm:flex-none min-h-[40px] px-3 rounded-lg bg-teal-700/85 hover:bg-teal-600 text-xs font-semibold text-white cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <span>{lang === 'te' ? 'రెండవది' : 'Leg 2'} {opt.secondLeg.routeCode}</span>
                            {leg2Live > 0 && <span className="font-mono text-emerald-200">({leg2Live})</span>}
                          </button>
                        </div>
                      </div>
                      );
                    })}
                    {multiLegSuggestions.map((opt) => (
                      <div
                        key={opt.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200 py-1.5 border-t border-white/5 first:border-t-0"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-white">
                            {opt.firstRoute.code}
                          </span>{' '}
                          <span className="text-slate-400">→ {t.changeAt}</span>{' '}
                          <span className="font-semibold text-amber-200">
                            {opt.alightStopName}
                            {opt.walkTransferMeters > 0
                              ? ` (${opt.walkTransferMeters}m walk → ${opt.boardStopName})`
                              : ''}
                          </span>{' '}
                          <span className="text-slate-400">{t.thenTake}</span>{' '}
                          <span className="font-mono font-bold text-white">
                            {opt.secondRoute.code}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] tabular-nums text-emerald-300 shrink-0">
                          ~{opt.estTotalMin} min · ₹{opt.estFareInr}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {arrivalsLoading && displayedNextBuses.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-400">
                  {lang === 'te'
                    ? 'లైవ్ APSRTC బస్సు సమయాలు లోడ్ అవుతున్నాయి...'
                    : 'Loading real-time APSRTC arrivals...'}
                </div>
              ) : displayedNextBuses.length === 0 ? (
                <div className="px-4 py-6 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-300">
                    {lang === 'te'
                      ? 'ఈ ఫిల్టర్‌కు తదుపరి బస్సులు లేవు.'
                      : 'No upcoming buses match the current stop or filter.'}
                  </p>
                  {(serviceFilter !== 'all' || routeNumberFilter) && (
                    <button
                      type="button"
                      onClick={() => {
                        setServiceFilter('all');
                        setRouteNumberFilter('');
                      }}
                      className="min-h-[40px] px-4 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] text-xs font-semibold text-white cursor-pointer"
                    >
                      {t.resetFilters}
                    </button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-white/10">
                  {(() => {
                    const fastestEta =
                      displayedNextBuses.length >= 2
                        ? Math.min(...displayedNextBuses.map((x) => x.entry.etaSeconds))
                        : null;
                    const hasCheapestChoice =
                      displayedNextBuses.length >= 2 &&
                      displayedNextBuses.some((x) => x.serviceKind === 'ordinary') &&
                      displayedNextBuses.some((x) => x.serviceKind !== 'ordinary');
                    return displayedNextBuses.map(({ entry, serviceKind }) => {
                    const rowKey = `${entry.routeId}-${entry.busId || entry.arrivalTimeIso}`;
                    const isRowSpeaking = speakingBusKey === rowKey;
                    const isFastest = fastestEta !== null && entry.etaSeconds === fastestEta;
                    const isCheapest = hasCheapestChoice && serviceKind === 'ordinary';
                    const activeCrowd = entry.busId
                      ? localCrowdByBusId[entry.busId] ?? crowdReportsByBusId[entry.busId] ?? null
                      : null;
                    return (
                      <div
                        key={rowKey}
                        className="w-full px-4 py-3 hover:bg-white/[0.04] transition-colors space-y-2"
                      >
                        <div className="min-h-[48px] flex items-center justify-between gap-2.5">
                        <button
                          type="button"
                          onClick={() => onFollowBus(entry.routeCode, entry.busId ?? undefined)}
                          className="flex-1 min-w-0 flex items-center justify-between gap-3 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="min-w-[58px] px-2.5 py-2 rounded-xl bg-[#212836] border border-white/10 text-center font-mono text-sm font-bold text-white tabular-nums shrink-0">
                              {entry.routeCode}
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-white truncate">
                                {entry.destination || entry.routeName}
                              </p>
                              <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                <span className="text-xs text-slate-400 truncate">
                                  {formatServiceLabel(serviceKind, lang)}
                                  {entry.fleetNumber ? ` · ${entry.fleetNumber}` : ''}
                                </span>
                                {isFastest && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-semibold">
                                    {t.fastest}
                                  </span>
                                )}
                                {isCheapest && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-300 text-[10px] font-semibold">
                                    {t.cheapest}
                                  </span>
                                )}
                                {activeCrowd && (() => {
                                  const cm = getCrowdLabel(activeCrowd.level, lang);
                                  return (
                                    <span
                                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${cm.badgeClass}`}
                                    >
                                      <Users className="w-2.5 h-2.5" />
                                      {cm.label}
                                      {activeCrowd.count > 1 ? ` (${activeCrowd.count})` : ''}
                                    </span>
                                  );
                                })()}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <EtaCountdownRing etaSeconds={entry.etaSeconds} size={32} lang={lang} />
                            <div className="text-right hidden sm:block">
                              <p className="font-mono text-sm font-bold text-white tabular-nums">
                                {formatEtaMinutes(entry.etaSeconds, lang)}
                              </p>
                              <p
                                className={`text-[11px] font-semibold mt-0.5 ${
                                  entry.isLive ? 'text-emerald-400' : 'text-slate-400'
                                }`}
                              >
                                {entry.isLive ? t.liveBadge : t.scheduledNotLive}
                              </p>
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyBusSummary(rowKey, entry)}
                            title={
                              lang === 'te'
                                ? 'బస్సు వివరాలు కాపీ చేయండి'
                                : 'Copy bus summary'
                            }
                            aria-label={`${lang === 'te' ? 'కాపీ చేయండి' : 'Copy summary'}: Route ${entry.routeCode}`}
                            className="min-h-[40px] min-w-[40px] rounded-xl border border-white/10 bg-[#1C222D] hover:bg-[#252D3B] text-slate-300 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                          >
                            {copiedBusKey === rowKey ? (
                              <Check className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {speechSupported && (
                            <button
                              type="button"
                              onClick={() =>
                                handleToggleSpeakBusEta(
                                  rowKey,
                                  buildSingleArrivalTeluguText({
                                    routeCode: entry.routeCode,
                                    stopName: selectedFromStop?.name ?? null,
                                    destination: entry.destination || entry.routeName,
                                    etaSeconds: entry.etaSeconds,
                                    isLive: entry.isLive,
                                    distanceMeters: entry.distanceMeters,
                                  })
                                )
                              }
                              title={isRowSpeaking ? t.stopVoice : t.readEtaTelugu}
                              aria-label={`${isRowSpeaking ? t.stopVoice : t.readEtaTelugu}: Route ${entry.routeCode}`}
                              aria-pressed={isRowSpeaking}
                              className={`min-h-[40px] min-w-[40px] rounded-xl border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                isRowSpeaking
                                  ? 'bg-red-600 border-red-500 text-white'
                                  : 'bg-[#1C222D] hover:bg-[#252D3B] border-white/10 text-teal-300'
                              }`}
                            >
                              {isRowSpeaking ? (
                                <VolumeX className="w-4 h-4" />
                              ) : (
                                <Volume2 className="w-4 h-4" />
                              )}
                            </button>
                          )}
                        </div>
                        </div>

                        {entry.isLive && entry.busId && (
                          <div className="flex items-center gap-1.5 flex-wrap pl-[70px]">
                            <span className="text-[10px] font-semibold text-slate-500">
                              {lang === 'te' ? 'రద్దీ రిపోర్ట్:' : 'Crowd:'}
                            </span>
                            {([
                              { id: 'seats' as CrowdLevel, label: lang === 'te' ? 'సీట్లు' : 'Seats', active: 'bg-emerald-600/30 border-emerald-400/60 text-emerald-200' },
                              { id: 'standing' as CrowdLevel, label: lang === 'te' ? 'నిలబడి' : 'Standing', active: 'bg-amber-600/30 border-amber-400/60 text-amber-200' },
                              { id: 'full' as CrowdLevel, label: lang === 'te' ? 'నిండింది' : 'Full', active: 'bg-red-600/30 border-red-400/60 text-red-200' },
                            ]).map((opt) => {
                              const isSelected = activeCrowd?.level === opt.id;
                              const isBusy = submittingCrowdBusId === entry.busId;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    const busId = entry.busId;
                                    if (!busId) return;
                                    setSubmittingCrowdBusId(busId);
                                    void submitCrowdReport({
                                      busId,
                                      routeCode: entry.routeCode,
                                      level: opt.id,
                                    })
                                      .then((updated) => {
                                        if (updated) {
                                          setLocalCrowdByBusId((prev) => ({
                                            ...prev,
                                            [busId]: updated,
                                          }));
                                          onCrowdReported?.(updated);
                                        }
                                      })
                                      .catch(() => {
                                        // Ignore transient check-in errors
                                      })
                                      .finally(() => {
                                        setSubmittingCrowdBusId((prev) => (prev === busId ? null : prev));
                                      });
                                  }}
                                  className={`min-h-[26px] px-2 rounded-md border text-[10px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                                    isSelected
                                      ? opt.active
                                      : 'bg-white/[0.04] border-white/10 text-slate-400 hover:bg-white/10 hover:text-slate-200'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  });
                  })()}
                </div>
              )}

              {/* Matched Buses Summary After Explicit Search */}
              {searchSubmittedAt !== null && searchedLiveBuses.length > 0 && (
                <div className="px-4 py-3 bg-[#10141B] border-t border-white/10 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-300">
                      {lang === 'te'
                        ? `సరిపోయే బస్సులు (${searchedLiveBuses.length})`
                        : `Matching Active Buses (${searchedLiveBuses.length})`}
                    </span>
                    <button
                      type="button"
                      onClick={onBackToMap}
                      className="text-red-400 hover:text-red-300 font-semibold cursor-pointer"
                    >
                      {t.viewOnMap}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {searchedLiveBuses.map((bus) => (
                      <button
                        key={bus.id}
                        type="button"
                        onClick={() => onFollowBus(bus.routeCode, bus.id)}
                        className="min-h-[38px] px-3 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <span className="font-mono font-bold text-red-300">{bus.routeCode}</span>
                        <span className="text-slate-300 truncate max-w-[130px]">
                          {bus.destination || bus.nextStopName}
                        </span>
                        <span
                          className={`text-[10px] font-bold ${
                            bus.dataSource === 'live' ? 'text-emerald-400' : 'text-slate-400'
                          }`}
                        >
                          {bus.dataSource === 'live' ? t.liveBadge : t.scheduledShort}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selectedFromStop && (
                <div className="px-4 py-2.5 bg-[#10141B] border-t border-white/10 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenStopArrivalSheet(toBusStopObj(selectedFromStop))}
                    className="text-xs font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    {lang === 'te' ? 'పూర్తి రాక బోర్డు చూడు' : 'Open full arrival board'}
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  {isFeedScheduledOnly && (
                    <span className="text-[11px] font-medium text-amber-300">
                      {t.scheduledNotLive}
                    </span>
                  )}
                </div>
              )}
            </section>

            {/* All Direct APSRTC Routes Serving From -> To (includes both live & scheduled corridors) */}
            {selectedFromStop && selectedToStop && directRouteEntries.length > 0 && (
              <section className="rounded-2xl bg-[#14181F] border border-white/10 overflow-hidden shadow-lg shadow-black/25">
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-white truncate">
                      {lang === 'te'
                        ? `అన్ని నేరుగా వెళ్ళే రూట్లు (${directRouteEntries.length})`
                        : `All Direct Routes (${directRouteEntries.length})`}
                    </h3>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">
                      {selectedFromStop.name} → {selectedToStop.name}
                    </p>
                  </div>
                  <Route className="w-4 h-4 text-teal-400 shrink-0" />
                </div>
                <div className="divide-y divide-white/10 max-h-[340px] overflow-y-auto busbro-scroll">
                  {directRouteEntries.map(({ route, isExact, matchedFromName, matchedToName, isLive, liveBusId }) => {
                    const serviceKind = classifyServiceType(route.service_type, route.short_name, route.name);
                    const variantNote = !isExact
                      ? [
                          matchedFromName && matchedFromName !== selectedFromStop.name ? matchedFromName : null,
                          matchedToName && matchedToName !== selectedToStop.name ? matchedToName : null,
                        ]
                          .filter(Boolean)
                          .join(' / ')
                      : '';
                    return (
                      <button
                        key={route.id}
                        type="button"
                        onClick={() => onFollowBus(route.short_name, liveBusId)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.04] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="min-w-[56px] px-2 py-1.5 rounded-lg bg-[#212836] border border-white/10 text-center font-mono text-xs font-bold text-white shrink-0">
                            {route.short_name}
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-semibold text-white truncate">
                              {route.name}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                              <span>{formatServiceLabel(serviceKind, lang)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{route.stops.length} stops</span>
                              {(() => {
                                const alias = getRouteCorridorAlias({
                                  name: route.name,
                                  stops: [
                                    { name: selectedFromStop.name },
                                    { name: selectedToStop.name },
                                  ],
                                });
                                if (!alias) return null;
                                return (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-teal-300 font-medium">
                                      {alias.popularNumbers.slice(0, 3).join('/')}
                                    </span>
                                  </>
                                );
                              })()}
                              {variantNote && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-amber-300">via {variantNote}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                              isLive
                                ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                                : 'bg-white/5 border-white/10 text-slate-400'
                            }`}
                          >
                            {isLive ? t.liveBadge : t.scheduledShort}
                          </span>
                          <ChevronRight className="w-4 h-4 text-slate-500" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 6. Small Status Line / Chips: "Last updated: Xs ago" and "Route snapped to road" */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                {lang === 'te'
                  ? `చివరిగా అప్‌డేట్: ${secondsSinceUpdate} సె. క్రితం`
                  : `Last updated: ${secondsSinceUpdate}s ago`}
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                <Route className="w-3.5 h-3.5" />
                {lang === 'te'
                  ? 'రూట్ రోడ్డుకు స్నాప్ అయింది'
                  : snappedBusCount > 0
                    ? `Route snapped to road (${snappedBusCount})`
                    : 'Route snapped to road'}
              </span>
            </div>

            {/* 7. "Top Recent Searches" List (saved in browser localStorage, newest first, Live indicator) */}
            <section className="rounded-2xl bg-[#14181F] border border-white/10 overflow-hidden">
              <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-400" />
                  {lang === 'te' ? 'ఇటీవలి ప్రధాన శోధనలు' : 'Top Recent Searches'}
                </h2>
                {recentSearches.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setRecentSearches([]);
                      saveRecentBusSearches([]);
                    }}
                    className="text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    {lang === 'te' ? 'అన్నీ తొలగించు' : 'Clear'}
                  </button>
                )}
              </div>

              {recentSearches.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-400">
                  {lang === 'te'
                    ? 'మీరు వెతికిన రూట్లు మరియు స్టాప్లు ఇక్కడ సేవ్ అవుతాయి.'
                    : 'Your recent Visakhapatnam bus searches will appear here.'}
                </div>
              ) : (
                <div className="divide-y divide-white/10">
                  {recentSearches.map((item) => {
                    const isLiveAvailable = hasLiveBusForRecentSearch(item);
                    const searchedMs = Date.parse(item.searchedAt);
                    return (
                      <div
                        key={item.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-white/[0.04] transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => handleApplyRecentSearch(item)}
                          className="flex-1 min-w-0 min-h-[44px] text-left flex flex-col justify-center cursor-pointer"
                        >
                          <p className="text-sm font-semibold text-slate-100 truncate">
                            {item.fromStopName}
                            {item.toStopName ? ` → ${item.toStopName}` : ''}
                          </p>
                          <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400">
                            {item.routeFilter && (
                              <span className="font-mono text-slate-300">
                                #{item.routeFilter}
                              </span>
                            )}
                            {Number.isFinite(searchedMs) && (
                              <span className="tabular-nums">
                                {formatRelativeAgo(searchedMs, nowMs, lang)}
                              </span>
                            )}
                            {isLiveAvailable ? (
                              <span className="font-semibold text-emerald-400">
                                {t.liveBadge}
                              </span>
                            ) : (
                              <span className="text-slate-500">{t.scheduledShort}</span>
                            )}
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {item.toStopId && (
                            <button
                              type="button"
                              onClick={() => handleReverseRecentSearch(item)}
                              title={
                                lang === 'te'
                                  ? 'తిరుగు ప్రయాణం వెతకండి'
                                  : 'Reverse trip (return journey)'
                              }
                              aria-label={
                                lang === 'te'
                                  ? `తిరుగు ప్రయాణం: ${item.toStopName} నుండి ${item.fromStopName}`
                                  : `Reverse trip: ${item.toStopName} to ${item.fromStopName}`
                              }
                              className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-white/10 text-teal-400 hover:text-teal-300 flex items-center justify-center shrink-0 cursor-pointer"
                            >
                              <Repeat className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveRecentSearch(item.id)}
                            aria-label="Remove recent search"
                            className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-white/10 text-slate-500 hover:text-slate-200 flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </main>

      {/* 8. Bottom Sheet Handle: "Swipe up for nearby stops & maps" */}
      <div
        onTouchStart={handleSheetTouchStart}
        onTouchEnd={handleSheetTouchEnd}
        className="fixed bottom-[60px] md:bottom-0 inset-x-0 z-30 bg-[#14181F]/95 backdrop-blur-md border-t border-white/15 rounded-t-2xl shadow-2xl shadow-black/60"
      >
        <button
          type="button"
          onClick={() => setBottomSheetOpen(true)}
          className="w-full max-w-5xl mx-auto px-4 pt-2 pb-2.5 flex flex-col items-center justify-center gap-1 cursor-pointer focus-visible:outline-none"
        >
          <span aria-hidden="true" className="w-10 h-1 rounded-full bg-slate-500" />
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <ChevronUp className="w-4 h-4 text-red-400" />
            {lang === 'te'
              ? 'దగ్గరలోని స్టాప్లు & మ్యాప్ కోసం పైకి స్వైప్ చేయండి'
              : 'Swipe up for nearby stops & maps'}
          </span>
        </button>
      </div>

      {/* Expanded Nearby Stops & Maps Bottom Sheet */}
      {bottomSheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Nearby stops and live map"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 backdrop-blur-[2px]"
          onClick={() => setBottomSheetOpen(false)}
        >
          <div
            onTouchStart={handleSheetTouchStart}
            onTouchEnd={handleSheetTouchEnd}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-[#14181F] text-slate-100 border-t sm:border border-white/15 rounded-t-3xl shadow-2xl max-h-[82vh] flex flex-col overflow-hidden"
          >
            <div className="pt-2.5 pb-1 flex justify-center">
              <span className="w-12 h-1.5 rounded-full bg-slate-600" />
            </div>

            <div className="px-5 py-3 border-b border-white/10 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  {lang === 'te' ? 'దగ్గరలోని స్టాప్లు & లైవ్ మ్యాప్' : 'Nearby Stops & Live Map'}
                </h2>
                <p className="text-xs text-slate-400">
                  {geo.location?.label ||
                    (selectedFromStop
                      ? `${lang === 'te' ? 'సమీపంలో' : 'Near'} ${selectedFromStop.name}`
                      : 'Visakhapatnam')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBottomSheetOpen(false)}
                aria-label={t.close}
                className="min-h-[44px] min-w-[44px] rounded-xl bg-white/10 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Quick Map & GPS Actions */}
            <div className="p-4 grid grid-cols-2 sm:grid-cols-3 gap-2 border-b border-white/10">
              <button
                type="button"
                onClick={() => {
                  setBottomSheetOpen(false);
                  onBackToMap();
                }}
                className="min-h-[46px] px-3 rounded-xl bg-[#D92332] hover:bg-[#BE1D2B] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <MapIcon className="w-4 h-4" />
                {lang === 'te' ? 'లైవ్ మ్యాప్ తెరువు' : 'Open Live Map'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBottomSheetOpen(false);
                  onOpenNearMe();
                }}
                className="min-h-[46px] px-3 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LocateFixed className="w-4 h-4 text-emerald-400" />
                {t.stopsNearMe}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBottomSheetOpen(false);
                  onStartMapPin();
                }}
                className="col-span-2 sm:col-span-1 min-h-[46px] px-3 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Crosshair className="w-4 h-4 text-teal-400" />
                {lang === 'te' ? 'మ్యాప్‌లో పిన్ చేయండి' : 'Pin on Map'}
              </button>
            </div>

            {/* Closest Stops List */}
            <div className="flex-1 overflow-y-auto divide-y divide-white/10">
              {nearbyStopsForSheet.map(({ stop, distM, walkMin }) => (
                <div
                  key={stop.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.04]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setHasManualFromSelection(true);
                      setFromStopId(stop.id);
                      setBottomSheetOpen(false);
                      onOpenStopArrivalSheet(toBusStopObj(stop));
                    }}
                    className="flex-1 min-w-0 min-h-[44px] text-left flex flex-col justify-center cursor-pointer"
                  >
                    <p className="text-sm font-semibold text-white truncate">{stop.name}</p>
                    <p className="text-xs text-slate-400 flex items-center gap-2 mt-0.5 tabular-nums">
                      <span className="font-mono text-emerald-400 font-semibold">
                        {formatDistance(distM)}
                      </span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <Footprints className="w-3.5 h-3.5" />
                        {walkMin} {t.walkMin}
                      </span>
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHasManualFromSelection(true);
                      setFromStopId(stop.id);
                      setBottomSheetOpen(false);
                    }}
                    className="min-h-[40px] px-3 rounded-xl bg-[#1C222D] hover:bg-[#252D3B] border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer shrink-0"
                  >
                    {lang === 'te' ? 'From గా సెట్' : 'Set From'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
