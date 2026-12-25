import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Bookmark,
  Download,
  Eye,
  EyeOff,
  GitCompareArrows,
  MapPin,
  Moon,
  Navigation,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Star,
  Sun,
} from 'lucide-react';
import { SvgAreaTrendChart, SvgGroupedBarChart, SvgSingleBarChart } from './SvgCharts.tsx';
import { estimateVizagBusFare } from '../shared/fareEstimator.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { computeBunchingAlerts, computeRouteInsights } from '../shared/insights.ts';
import {
  type PinnedCommuteSlots,
  type SavedCommute,
  getSuggestedCommuteSlot,
  loadPinnedCommuteSlots,
  orderCommutesForTime,
  savePinnedCommuteSlots,
} from '../shared/savedCommutes.ts';
import type {
  BusStop,
  BusTelemetry,
  CrowdReport,
  FeedMeta,
  RiderSignalReport,
  ServiceAlert,
  TransitRoute,
  WatchedStopSubscription,
} from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';
import {
  type LoggedRide,
  getMonthlyRideStats,
  loadRideLog,
  saveRideLog,
} from '../utils/rideLog.ts';
import { CommuteBriefingButton } from './CommuteBriefingButton.tsx';
import { LiveReliabilityCard } from './LiveReliabilityCard.tsx';
import type { DashboardTab } from './TopNav.tsx';

interface DashboardViewProps {
  buses: BusTelemetry[];
  routes: TransitRoute[];
  stops: BusStop[];
  alerts: ServiceAlert[];
  feed: FeedMeta;
  lang: AppLanguage;
  isLoading: boolean;
  isRefreshing: boolean;
  crowdReportsByBusId: Record<string, CrowdReport>;
  riderSignals?: RiderSignalReport[];
  savedCommutes: SavedCommute[];
  favouriteStopIds: string[];
  savedRouteIds: string[];
  watchedStops: WatchedStopSubscription[];
  onRefresh: () => void;
  onNavigateTab: (tab: DashboardTab) => void;
  onTrackRoute: (routeId: string, busId?: string) => void;
  onFollowBus: (routeCode: string, busId?: string) => void;
  onOpenStop: (stop: BusStop) => void;
  onResolveAlert: (alertId: string) => Promise<void>;
}

type CorridorFilter = 'all' | 'live' | 'delayed';
type CorridorSort = 'buses' | 'ontime' | 'speed' | 'eta';
type WidgetId = 'kpis' | 'intelligence' | 'trends' | 'bunching' | 'corridors' | 'compare' | 'speed' | 'hub' | 'advisories';

interface TrendSample {
  timeLabel: string;
  activeBuses: number;
  avgSpeed: number;
  delayed: number;
}

const LAYOUT_KEY = 'busbro_dashboard_layout_v1';
const CORRIDOR_FILTER_KEY = 'busbro_dashboard_filter_v1';
const CORRIDOR_SORT_KEY = 'busbro_dashboard_sort_v1';
const DEFAULT_WIDGETS: Array<{ id: WidgetId; visible: boolean }> = [
  { id: 'kpis', visible: true },
  { id: 'intelligence', visible: true },
  { id: 'trends', visible: true },
  { id: 'bunching', visible: true },
  { id: 'corridors', visible: true },
  { id: 'compare', visible: true },
  { id: 'speed', visible: true },
  { id: 'hub', visible: true },
  { id: 'advisories', visible: true },
];

function loadWidgetLayout(): Array<{ id: WidgetId; visible: boolean }> {
  if (typeof window === 'undefined') return DEFAULT_WIDGETS;
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (!raw) return DEFAULT_WIDGETS;
    const parsed = JSON.parse(raw) as Array<{ id: WidgetId; visible: boolean }>;
    if (!Array.isArray(parsed)) return DEFAULT_WIDGETS;
    const known = new Set(DEFAULT_WIDGETS.map((w) => w.id));
    const filtered = parsed.filter((w) => known.has(w.id));
    const missing = DEFAULT_WIDGETS.filter((dw) => !filtered.some((f) => f.id === dw.id));
    return [...filtered, ...missing];
  } catch {
    return DEFAULT_WIDGETS;
  }
}

function RechartsTrendArea({
  data,
  dataKey,
  stroke,
  unit,
  gradId,
}: {
  data: TrendSample[];
  dataKey: 'avgSpeed' | 'activeBuses' | 'delayed';
  stroke: string;
  unit: string;
  gradId: string;
}) {
  if (data.length === 0) return null;
  const chartRows =
    data.length === 1
      ? [
          { ...data[0], timeLabel: 'Start' },
          data[0],
        ]
      : data;

  return (
    <div className="w-full h-[78px] min-w-0">
      <SvgAreaTrendChart
        data={chartRows}
        getValue={(row) => row[dataKey]}
        getLabel={(row) => row.timeLabel}
        stroke={stroke}
        height={78}
        domain={['auto', 'auto']}
        ariaLabel={`${gradId} trend chart`}
        renderTooltip={(row) => (
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-[#14181F]/95 px-2 py-1 shadow-md text-[10px] whitespace-nowrap">
            <p className="font-mono text-slate-500 dark:text-slate-400">{row.timeLabel}</p>
            <p className="font-mono font-bold tabular-nums text-slate-950 dark:text-white">
              {row[dataKey]}
              {unit}
            </p>
          </div>
        )}
      />
    </div>
  );
}

export function DashboardView({
  buses,
  routes,
  stops,
  alerts,
  feed,
  lang,
  isLoading,
  isRefreshing,
  crowdReportsByBusId,
  riderSignals = [],
  savedCommutes,
  favouriteStopIds,
  savedRouteIds,
  watchedStops,
  onRefresh,
  onNavigateTab,
  onTrackRoute,
  onFollowBus,
  onOpenStop,
  onResolveAlert,
}: DashboardViewProps) {
  const t = getStrings(lang);
  const [filter, setFilter] = useState<CorridorFilter>(() => {
    if (typeof window === 'undefined') return 'all';
    const raw = window.localStorage.getItem(CORRIDOR_FILTER_KEY);
    return raw === 'live' || raw === 'delayed' ? raw : 'all';
  });
  const [sortBy, setSortBy] = useState<CorridorSort>(() => {
    if (typeof window === 'undefined') return 'buses';
    const raw = window.localStorage.getItem(CORRIDOR_SORT_KEY);
    return raw === 'ontime' || raw === 'speed' || raw === 'eta' ? raw : 'buses';
  });
  const [corridorSearch, setCorridorSearch] = useState('');

  useEffect(() => {
    try {
      window.localStorage.setItem(CORRIDOR_FILTER_KEY, filter);
    } catch {
      // Ignore storage errors
    }
  }, [filter]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CORRIDOR_SORT_KEY, sortBy);
    } catch {
      // Ignore storage errors
    }
  }, [sortBy]);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [widgetLayout, setWidgetLayout] = useState(loadWidgetLayout);
  const [trendHistory, setTrendHistory] = useState<TrendSample[]>([]);
  const [compareA, setCompareA] = useState<string>('');
  const [compareB, setCompareB] = useState<string>('');
  const [pinnedSlots, setPinnedSlots] = useState<PinnedCommuteSlots>(loadPinnedCommuteSlots);
  const [rideLog, setRideLog] = useState<LoggedRide[]>(loadRideLog);
  const [logRouteInput, setLogRouteInput] = useState('');
  const [logFareRs, setLogFareRs] = useState(20);
  const [selectedPassType, setSelectedPassType] = useState<'ordinary' | 'metro' | 'student'>('ordinary');
  const [confirmClearRides, setConfirmClearRides] = useState(false);
  const [logReversedIds, setLogReversedIds] = useState<Record<string, boolean>>({});
  const suggestedSlot = getSuggestedCommuteSlot();

  const rideStats = useMemo(() => getMonthlyRideStats(rideLog), [rideLog]);

  const handleClearAllRides = () => {
    setRideLog([]);
    saveRideLog([]);
    setConfirmClearRides(false);
    setLastDeletedRide(null);
  };

  const handleExportTrendsJson = () => {
    if (trendHistory.length === 0) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      feedLastCheckedIso: feed.lastCheckedIso,
      sampleCount: trendHistory.length,
      currentKpis: {
        totalBuses: kpis.totalBuses,
        liveCount: kpis.liveCount,
        avgSpeedKmh: kpis.avgSpeed,
        delayedCount: kpis.delayedCount,
        activeRouteCount: kpis.activeRouteCount,
      },
      samples: trendHistory,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `busbro-trends-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleResetTrends = () => {
    const nowLabel = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    setTrendHistory(
      buses.length > 0
        ? [
            {
              timeLabel: nowLabel,
              activeBuses: kpis.totalBuses,
              avgSpeed: kpis.avgSpeed,
              delayed: kpis.delayedCount,
            },
          ]
        : []
    );
  };

  const handleAddRide = () => {
    const cleanRoute = logRouteInput.trim().toUpperCase() || 'APSRTC';
    const next: LoggedRide[] = [
      {
        id: `ride-${Date.now()}`,
        routeCode: cleanRoute.slice(0, 12),
        fareRs: Math.max(5, logFareRs),
        createdAt: new Date().toISOString(),
      },
      ...rideLog,
    ].slice(0, 200);
    setRideLog(next);
    saveRideLog(next);
    setLogRouteInput('');
  };

  const [lastDeletedRide, setLastDeletedRide] = useState<{ ride: LoggedRide; index: number } | null>(null);

  useEffect(() => {
    if (!lastDeletedRide) return;
    const timer = window.setTimeout(() => setLastDeletedRide(null), 5000);
    return () => window.clearTimeout(timer);
  }, [lastDeletedRide]);

  const handleRemoveRide = (id: string) => {
    const idx = rideLog.findIndex((r) => r.id === id);
    if (idx === -1) return;
    const removed = rideLog[idx];
    const next = rideLog.filter((r) => r.id !== id);
    setRideLog(next);
    saveRideLog(next);
    setLastDeletedRide({ ride: removed, index: idx });
  };

  const handleUndoRemoveRide = () => {
    if (!lastDeletedRide) return;
    const next = [...rideLog];
    const insertAt = Math.min(lastDeletedRide.index, next.length);
    next.splice(insertAt, 0, lastDeletedRide.ride);
    setRideLog(next);
    saveRideLog(next);
    setLastDeletedRide(null);
  };

  const handleExportRideLogCsv = () => {
    if (rideLog.length === 0) return;
    const rows = [
      'Date,Route,Fare (INR)',
      ...rideLog.map((r) => `${r.createdAt.slice(0, 10)},"${r.routeCode.replace(/"/g, '""')}",${r.fareRs}`),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `busbro-rides-${new Date().toISOString().slice(0, 7)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleTogglePinSlot = (commuteId: string, slot: 'morning' | 'evening') => {
    setPinnedSlots((prev) => {
      const key = slot === 'morning' ? 'morningId' : 'eveningId';
      const next: PinnedCommuteSlots = {
        ...prev,
        [key]: prev[key] === commuteId ? null : commuteId,
      };
      savePinnedCommuteSlots(next);
      return next;
    });
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(widgetLayout));
    } catch {
      // Ignore storage errors
    }
  }, [widgetLayout]);

  const isVisible = (id: WidgetId) => widgetLayout.find((w) => w.id === id)?.visible ?? true;
  const widgetOrder = (id: WidgetId) => {
    const idx = widgetLayout.findIndex((w) => w.id === id);
    return idx >= 0 ? idx : 99;
  };

  const toggleWidget = (id: WidgetId) => {
    setWidgetLayout((prev) =>
      prev.map((w) => (w.id === id ? { ...w, visible: !w.visible } : w))
    );
  };

  const moveWidget = (id: WidgetId, dir: -1 | 1) => {
    setWidgetLayout((prev) => {
      const idx = prev.findIndex((w) => w.id === id);
      if (idx < 0) return prev;
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  // Seed comparison defaults once routes load
  useEffect(() => {
    if (routes.length >= 2 && (!compareA || !compareB)) {
      const sorted = [...routes].sort((a, b) => b.activeVehicleCount - a.activeVehicleCount);
      if (!compareA && sorted[0]) setCompareA(sorted[0].id);
      if (!compareB && sorted[1]) setCompareB(sorted[1].id);
    }
  }, [routes, compareA, compareB]);

  // Core live KPIs computed strictly from active telemetry
  const kpis = useMemo(() => {
    const liveBuses = buses.filter((b) => b.dataSource === 'live');
    const movingBuses = buses.filter((b) => b.speedKmh !== null && b.speedKmh >= 3);
    const avgSpeed =
      movingBuses.length > 0
        ? Math.round(
            movingBuses.reduce((sum, b) => sum + (b.speedKmh ?? 0), 0) / movingBuses.length
          )
        : 0;
    const delayedBuses = buses.filter((b) => b.delayMinutes >= 5 || b.status === 'delayed');
    const activeRouteCount = routes.filter((r) => r.activeVehicleCount > 0).length;
    const crowdCount = Object.keys(crowdReportsByBusId).length;
    return {
      totalBuses: buses.length,
      liveCount: liveBuses.length,
      scheduledCount: buses.length - liveBuses.length,
      movingCount: movingBuses.length,
      stoppedCount: Math.max(0, buses.length - movingBuses.length),
      avgSpeed,
      delayedCount: delayedBuses.length,
      activeRouteCount,
      totalRoutes: routes.length,
      totalStops: stops.length,
      crowdCount,
      signalCount: riderSignals.length,
    };
  }, [buses, routes, stops.length, crowdReportsByBusId, riderSignals.length]);

  // Append rolling trend sample whenever feed refreshes or bus count changes
  useEffect(() => {
    if (buses.length === 0) return;
    const label = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    setTrendHistory((prev) => {
      const last = prev[prev.length - 1];
      if (
        last &&
        last.activeBuses === kpis.totalBuses &&
        last.avgSpeed === kpis.avgSpeed &&
        last.delayed === kpis.delayedCount &&
        prev.length > 0
      ) {
        return prev;
      }
      return [
        ...prev,
        {
          timeLabel: label,
          activeBuses: kpis.totalBuses,
          avgSpeed: kpis.avgSpeed,
          delayed: kpis.delayedCount,
        },
      ].slice(-24);
    });
  }, [feed.lastCheckedIso, buses.length, kpis.totalBuses, kpis.avgSpeed, kpis.delayedCount]);

  // Live bus-bunching detection
  const bunchingAlerts = useMemo(() => computeBunchingAlerts(routes, buses), [routes, buses]);

  // Speed distribution buckets across live fleet
  const speedBuckets = useMemo(() => {
    let stopped = 0;
    let slow = 0;
    let moderate = 0;
    let fast = 0;
    for (const b of buses) {
      const spd = b.speedKmh ?? 0;
      if (spd < 3) stopped += 1;
      else if (spd <= 20) slow += 1;
      else if (spd <= 40) moderate += 1;
      else fast += 1;
    }
    const max = Math.max(1, stopped, slow, moderate, fast);
    return [
      {
        id: 'stopped',
        label: lang === 'te' ? 'ఆగి ఉన్నాయి (0–2 km/h)' : 'Stopped (0–2 km/h)',
        count: stopped,
        pct: Math.round((stopped / max) * 100),
        barClass: 'bg-slate-400 dark:bg-slate-500',
      },
      {
        id: 'slow',
        label: lang === 'te' ? 'నెమ్మదిగా (3–20 km/h)' : 'Slow traffic (3–20 km/h)',
        count: slow,
        pct: Math.round((slow / max) * 100),
        barClass: 'bg-amber-500',
      },
      {
        id: 'moderate',
        label: lang === 'te' ? 'సాధారణ వేగం (21–40 km/h)' : 'Normal flow (21–40 km/h)',
        count: moderate,
        pct: Math.round((moderate / max) * 100),
        barClass: 'bg-emerald-500',
      },
      {
        id: 'fast',
        label: lang === 'te' ? 'వేగంగా (40+ km/h)' : 'Express pace (40+ km/h)',
        count: fast,
        pct: Math.round((fast / max) * 100),
        barClass: 'bg-teal-500',
      },
    ];
  }, [buses, lang]);

  // Crowd breakdown across latest rider reports
  const crowdSummary = useMemo(() => {
    const reports = Object.values(crowdReportsByBusId);
    let seats = 0;
    let standing = 0;
    let full = 0;
    for (const r of reports) {
      if (r.level === 'seats') seats += 1;
      else if (r.level === 'standing') standing += 1;
      else if (r.level === 'full') full += 1;
    }
    return { total: reports.length, seats, standing, full };
  }, [crowdReportsByBusId]);

  const busesByRoute = useMemo(() => {
    const map = new Map<string, BusTelemetry[]>();
    for (const b of buses) {
      const list = map.get(b.routeId);
      if (list) list.push(b);
      else map.set(b.routeId, [b]);
    }
    return map;
  }, [buses]);

  // Corridor performance rows
  const allCorridorRows = useMemo(() => {
    return routes.map((route) => {
      const routeBuses = busesByRoute.get(route.id) ?? [];
      const insights = computeRouteInsights(route, routeBuses, crowdReportsByBusId);
      const etas = routeBuses
        .flatMap((b) => b.upcomingStops.map((s) => s.etaSeconds))
        .filter((sec) => sec > 0);
      const nextEta = etas.length > 0 ? Math.min(...etas) : null;
      const crowdLevels = routeBuses
        .map((b) => crowdReportsByBusId[b.id]?.level)
        .filter((l): l is 'seats' | 'standing' | 'full' => Boolean(l));
      const crowdText = crowdLevels.includes('full')
        ? t.crowdFull
        : crowdLevels.includes('standing')
          ? t.crowdStanding
          : crowdLevels.includes('seats')
            ? t.crowdSeats
            : '—';
      const firstBus = routeBuses[0] ?? null;

      return {
        route,
        busCount: routeBuses.length,
        liveCount: insights.liveCount,
        delayedCount: insights.delayedCount,
        avgSpeed: insights.avgSpeedKmh,
        onTimePct: insights.onTimePct,
        nextEta,
        crowdText,
        firstBus,
      };
    });
  }, [routes, busesByRoute, crowdReportsByBusId, t]);

  const corridorRows = useMemo(() => {
    const q = corridorSearch.trim().toLowerCase();
    const filtered = allCorridorRows.filter((row) => {
      if (filter === 'live' && row.liveCount === 0) return false;
      if (filter === 'delayed' && row.delayedCount === 0) return false;
      if (q) {
        return (
          row.route.code.toLowerCase().includes(q) ||
          row.route.name.toLowerCase().includes(q) ||
          row.route.origin.toLowerCase().includes(q) ||
          row.route.destination.toLowerCase().includes(q)
        );
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (sortBy === 'ontime') return b.onTimePct - a.onTimePct || b.busCount - a.busCount;
      if (sortBy === 'speed') return (b.avgSpeed ?? -1) - (a.avgSpeed ?? -1);
      if (sortBy === 'eta') return (a.nextEta ?? 999999) - (b.nextEta ?? 999999);
      return b.busCount - a.busCount || b.onTimePct - a.onTimePct;
    });

    return filtered.slice(0, 14);
  }, [allCorridorRows, corridorSearch, filter, sortBy]);

  const comparisonData = useMemo(() => {
    const rowA = allCorridorRows.find((r) => r.route.id === compareA) ?? null;
    const rowB = allCorridorRows.find((r) => r.route.id === compareB) ?? null;
    return { rowA, rowB };
  }, [allCorridorRows, compareA, compareB]);

  const handleExportCsv = () => {
    const header = [
      'Route Code',
      'Route Name',
      'Service Type',
      'Distance (km)',
      'Active Buses',
      'Live GPS',
      'Delayed',
      'Avg Speed (km/h)',
      'On-Time %',
      'Next ETA (sec)',
      'Crowd',
    ];
    const lines = [
      header.join(','),
      ...corridorRows.map((row) =>
        [
          row.route.code,
          `"${(row.route.name || '').replace(/"/g, '""')}"`,
          `"${row.route.serviceType}"`,
          row.route.distanceKm.toFixed(1),
          row.busCount,
          row.liveCount,
          row.delayedCount,
          row.avgSpeed ?? '',
          row.onTimePct,
          row.nextEta ?? '',
          `"${row.crowdText}"`,
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `vizag-corridors-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const favouriteStops = useMemo(
    () =>
      favouriteStopIds
        .map((id) => stops.find((s) => s.id === id))
        .filter((s): s is BusStop => Boolean(s))
        .slice(0, 5),
    [favouriteStopIds, stops]
  );

  const armedAlertCount = useMemo(
    () => watchedStops.filter((w) => w.enabled && savedRouteIds.includes(w.routeId)).length,
    [watchedStops, savedRouteIds]
  );

  // Detect live delays or advisories affecting pinned Morning/Evening commutes
  const commuteDelayAlert = useMemo(() => {
    const activePinnedId =
      suggestedSlot === 'morning'
        ? pinnedSlots.morningId ?? pinnedSlots.eveningId
        : pinnedSlots.eveningId ?? pinnedSlots.morningId;
    const targetCommute =
      (activePinnedId ? savedCommutes.find((c) => c.id === activePinnedId) : null) ??
      savedCommutes[0] ??
      null;
    if (!targetCommute) return null;

    const fromLow = targetCommute.fromStopName.toLowerCase();
    const toLow = targetCommute.toStopName.toLowerCase();
    const matchingRoutes = routes.filter((r) => {
      const stopNames = r.stops.map((s) => s.name.toLowerCase());
      const hasFrom = stopNames.some((n) => n.includes(fromLow) || fromLow.includes(n));
      const hasTo = stopNames.some((n) => n.includes(toLow) || toLow.includes(n));
      return hasFrom && hasTo;
    });
    if (matchingRoutes.length === 0) return null;

    const routeIdSet = new Set(matchingRoutes.map((r) => r.id));
    const delayedBus = buses
      .filter((b) => routeIdSet.has(b.routeId) && (b.delayMinutes >= 5 || b.status === 'delayed'))
      .sort((a, b) => b.delayMinutes - a.delayMinutes)[0];
    const routeAlert = alerts.find((a) => routeIdSet.has(a.routeId));

    if (!delayedBus && !routeAlert) return null;
    return {
      commute: targetCommute,
      delayedBus: delayedBus ?? null,
      routeAlert: routeAlert ?? null,
    };
  }, [buses, alerts, routes, savedCommutes, pinnedSlots, suggestedSlot]);

  const lastCheckedText = feed.lastCheckedIso
    ? new Date(feed.lastCheckedIso).toLocaleTimeString('en-IN', {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      })
    : '—';

  const widgetLabels: Record<WidgetId, string> = {
    kpis: lang === 'te' ? 'KPI గణాంకాలు' : 'Fleet KPIs',
    intelligence: lang === 'te' ? 'లైవ్ కారిడార్ విశ్వసనీయత' : 'Live Reliability',
    trends: t.liveTrends,
    bunching: t.bunchingDetected,
    corridors: t.corridorPerformance,
    compare: t.compareCorridors,
    speed: t.fleetSpeedDistribution,
    hub: t.yourCommuteHub,
    advisories: t.activeAdvisories,
  };

  const renderWidget = (id: WidgetId) => {
    if (!isVisible(id)) return null;

    if (id === 'intelligence') {
      return (
        <LiveReliabilityCard
          key="intelligence"
          routes={routes}
          buses={buses}
          lang={lang}
          onTrackRoute={onTrackRoute}
        />
      );
    }

    if (id === 'kpis') {
      return (
        <div
          key="kpis"
          className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 overflow-hidden"
        >
          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t.kpiActiveBuses}
            </p>
            <p className="mt-1.5 font-mono text-2xl sm:text-3xl font-bold tabular-nums text-slate-950 dark:text-white">
              {isLoading && buses.length === 0 ? '—' : kpis.totalBuses}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {kpis.liveCount} {t.liveBadge.toLowerCase()} · {kpis.scheduledCount}{' '}
              {t.scheduledShort.toLowerCase()}
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t.kpiAvgSpeed}
            </p>
            <p className="mt-1.5 font-mono text-2xl sm:text-3xl font-bold tabular-nums text-slate-950 dark:text-white">
              {isLoading && buses.length === 0 ? '—' : `${kpis.avgSpeed}`}
              <span className="ml-1 text-sm font-normal text-slate-500 dark:text-slate-400">
                km/h
              </span>
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {kpis.movingCount} {lang === 'te' ? 'నడుస్తున్నవి' : 'moving'} · {kpis.stoppedCount}{' '}
              {lang === 'te' ? 'ఆగినవి' : 'halted'}
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t.kpiRoutesActive}
            </p>
            <p className="mt-1.5 font-mono text-2xl sm:text-3xl font-bold tabular-nums text-slate-950 dark:text-white">
              {isLoading && routes.length === 0 ? '—' : kpis.activeRouteCount}
              <span className="ml-1 text-sm font-normal text-slate-500 dark:text-slate-400">
                / {kpis.totalRoutes}
              </span>
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {kpis.totalStops} {t.stopsSegment.toLowerCase()}
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t.kpiAdvisories}
            </p>
            <p
              className={`mt-1.5 font-mono text-2xl sm:text-3xl font-bold tabular-nums ${
                alerts.length > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {alerts.length}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {kpis.delayedCount} {lang === 'te' ? 'ఆలస్యం' : 'delayed'} · {kpis.crowdCount + kpis.signalCount}{' '}
              {lang === 'te' ? 'రిపోర్ట్లు' : 'reports'}
            </p>
          </div>
        </div>
      );
    }

    if (id === 'trends') {
      return (
        <div
          key="trends"
          className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              {t.liveTrends}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {trendHistory.length} {lang === 'te' ? 'లైవ్ శాంపిల్స్' : 'in-session samples'}
              </span>
              <button
                type="button"
                onClick={handleExportTrendsJson}
                disabled={trendHistory.length === 0}
                className="min-h-[28px] inline-flex items-center gap-1 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer transition-colors"
              >
                <Download className="w-3 h-3" />
                {lang === 'te' ? 'JSON' : 'Export JSON'}
              </button>
              <button
                type="button"
                onClick={handleResetTrends}
                disabled={trendHistory.length <= 1}
                className="min-h-[28px] inline-flex items-center gap-1 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-red-50 dark:hover:bg-red-950/50 hover:border-red-200 dark:hover:border-red-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-red-700 dark:hover:text-red-300 disabled:opacity-40 cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                {lang === 'te' ? 'రీసెట్' : 'Reset'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 divide-y md:divide-y-0 md:divide-x divide-slate-100 dark:divide-slate-800">
            <div className="pt-2 md:pt-0">
              <div className="flex items-baseline justify-between mb-1.5">
                <span className="text-xs text-slate-500 dark:text-slate-400">{t.kpiAvgSpeed}</span>
                <span className="font-mono text-sm font-bold text-teal-600 dark:text-teal-400 tabular-nums">
                  {kpis.avgSpeed} km/h
                </span>
              </div>
              <RechartsTrendArea
                data={trendHistory}
                dataKey="avgSpeed"
                stroke="#0d9488"
                unit=" km/h"
                gradId="dashTrendSpeed"
              />
            </div>

            <div className="pt-3 md:pt-0 md:pl-5">
              <div className="flex items-baseline justify-between mb-1.5">
                <span className="text-xs text-slate-500 dark:text-slate-400">{t.kpiActiveBuses}</span>
                <span className="font-mono text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {kpis.totalBuses}
                </span>
              </div>
              <RechartsTrendArea
                data={trendHistory}
                dataKey="activeBuses"
                stroke="#10b981"
                unit=" buses"
                gradId="dashTrendBuses"
              />
            </div>

            <div className="pt-3 md:pt-0 md:pl-5">
              <div className="flex items-baseline justify-between mb-1.5">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {lang === 'te' ? 'ఆలస్య బస్సులు' : 'Delayed buses'}
                </span>
                <span className="font-mono text-sm font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                  {kpis.delayedCount}
                </span>
              </div>
              <RechartsTrendArea
                data={trendHistory}
                dataKey="delayed"
                stroke="#d97706"
                unit=" delayed"
                gradId="dashTrendDelayed"
              />
            </div>
          </div>
        </div>
      );
    }

    if (id === 'bunching' && bunchingAlerts.length > 0) {
      return (
        <div
          key="bunching"
          className="border border-amber-200 dark:border-amber-900/60 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="font-display text-sm font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {t.bunchingDetected} ({bunchingAlerts.length})
            </h2>
            <span className="text-[11px] text-amber-800/80 dark:text-amber-400/80">
              {lang === 'te' ? 'ఒకే దిశలో 550m లోపు ఉన్న బస్సులు' : 'Same-direction buses within 550m'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {bunchingAlerts.map((b) => (
              <div
                key={b.routeId}
                className="flex items-center justify-between gap-2 py-2 px-3 rounded-lg bg-white dark:bg-[#14181F] border border-amber-200/70 dark:border-amber-900/40 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 dark:text-white truncate">
                    <span className="font-mono text-red-600 dark:text-red-400 mr-1.5">{b.routeCode}</span>
                    {b.nearStopName}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                    {b.fleetNumbers.join(' & ')} · {b.distanceMeters}m
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onTrackRoute(b.routeId, b.busIds[0])}
                  className="min-h-[30px] px-2.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-[11px] font-semibold shrink-0 cursor-pointer"
                >
                  {lang === 'te' ? 'ట్రాక్' : 'Track'}
                </button>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (id === 'corridors') {
      return (
        <div
          key="corridors"
          className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] overflow-hidden"
        >
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                {t.corridorPerformance}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {corridorRows.length}{' '}
                {lang === 'te' ? 'రూట్లు చూపిస్తున్నాము' : 'corridors shown'} ·{' '}
                {lang === 'te' ? 'లైవ్ మ్యాప్‌కు ట్రాక్ నొక్కండి' : 'Select Track to inspect on map'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={corridorSearch}
                  onChange={(e) => setCorridorSearch(e.target.value)}
                  placeholder={lang === 'te' ? 'రూట్ వెతకండి...' : 'Filter routes...'}
                  aria-label="Filter dashboard corridors"
                  className="h-9 w-40 pl-8 pr-2.5 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg">
                {(
                  [
                    { id: 'all', label: lang === 'te' ? 'అన్ని' : 'All' },
                    { id: 'live', label: t.liveBadge },
                    { id: 'delayed', label: lang === 'te' ? 'ఆలస్యం' : 'Delayed' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={`min-h-[30px] px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === item.id
                        ? 'bg-white dark:bg-red-600 text-slate-950 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50">
                  <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">
                    {lang === 'te' ? 'రూట్' : 'Corridor'}
                  </th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setSortBy('buses')}
                      className={`cursor-pointer hover:text-slate-900 dark:hover:text-white ${
                        sortBy === 'buses' ? 'text-red-600 dark:text-red-400' : ''
                      }`}
                    >
                      {lang === 'te' ? 'బస్సులు' : 'Buses'}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setSortBy('speed')}
                      className={`cursor-pointer hover:text-slate-900 dark:hover:text-white ${
                        sortBy === 'speed' ? 'text-red-600 dark:text-red-400' : ''
                      }`}
                    >
                      {lang === 'te' ? 'వేగం' : 'Speed'}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setSortBy('ontime')}
                      className={`cursor-pointer hover:text-slate-900 dark:hover:text-white ${
                        sortBy === 'ontime' ? 'text-red-600 dark:text-red-400' : ''
                      }`}
                    >
                      {t.onTime}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setSortBy('eta')}
                      className={`cursor-pointer hover:text-slate-900 dark:hover:text-white ${
                        sortBy === 'eta' ? 'text-red-600 dark:text-red-400' : ''
                      }`}
                    >
                      {lang === 'te' ? 'తదుపరి ETA' : 'Next ETA'}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap hidden sm:table-cell">
                    {lang === 'te' ? 'రద్దీ' : 'Crowd'}
                  </th>
                  <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">
                    {lang === 'te' ? 'చర్య' : 'Action'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {isLoading && routes.length === 0 ? (
                  [1, 2, 3, 4, 5, 6].map((idx) => (
                    <tr key={idx}>
                      <td colSpan={7} className="px-4 sm:px-5 py-3">
                        <div className="h-5 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                      </td>
                    </tr>
                  ))
                ) : corridorRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 sm:px-5 py-10 text-center">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                        {t.noBusesMatch}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setFilter('all');
                          setCorridorSearch('');
                        }}
                        className="mt-2.5 min-h-[36px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {t.resetFilters}
                      </button>
                    </td>
                  </tr>
                ) : (
                  corridorRows.map((row) => (
                    <tr
                      key={row.route.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-2.5 px-4 sm:px-5 max-w-[240px]">
                        <div className="font-semibold text-slate-950 dark:text-white truncate">
                          <span className="font-mono mr-2 text-red-600 dark:text-red-400">
                            {row.route.code}
                          </span>
                          {row.route.destination || row.route.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {row.route.serviceType} · {row.route.distanceKm.toFixed(1)} km
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.busCount}
                        {row.delayedCount > 0 && (
                          <span className="ml-1 text-[11px] text-amber-600 dark:text-amber-400">
                            ({row.delayedCount}!)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.avgSpeed !== null ? `${row.avgSpeed} km/h` : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                          row.onTimePct >= 85
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : row.onTimePct >= 72
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {row.onTimePct}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.nextEta !== null ? formatEta(row.nextEta) : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap hidden sm:table-cell">
                        {row.crowdText}
                      </td>
                      <td className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {row.firstBus && (
                            <button
                              type="button"
                              onClick={() => onFollowBus(row.route.code, row.firstBus?.id)}
                              title={t.followBus}
                              aria-label={`${t.followBus}: ${row.route.code}`}
                              className="min-h-[32px] px-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Navigation className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onTrackRoute(row.route.id, row.firstBus?.id)}
                            className="min-h-[32px] px-2.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-[11px] font-semibold hover:bg-slate-800 dark:hover:bg-white transition-colors cursor-pointer"
                          >
                            {lang === 'te' ? 'ట్రాక్' : 'Track'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (id === 'compare') {
      const { rowA, rowB } = comparisonData;
      const fareA = rowA ? estimateVizagBusFare(rowA.route.distanceKm) : null;
      const fareB = rowB ? estimateVizagBusFare(rowB.route.distanceKm) : null;
      return (
        <div
          key="compare"
          className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white flex items-center gap-2">
              <GitCompareArrows className="w-4 h-4 text-red-600 dark:text-red-400" />
              {t.compareCorridors}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Compare first corridor"
                value={compareA}
                onChange={(e) => setCompareA(e.target.value)}
                className="h-9 max-w-[180px] px-2.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {r.destination || r.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  const prevA = compareA;
                  setCompareA(compareB);
                  setCompareB(prevA);
                }}
                title={lang === 'te' ? 'రూట్లను మార్చండి' : 'Swap corridors'}
                aria-label={lang === 'te' ? 'రూట్లను మార్చండి' : 'Swap compared corridors'}
                className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
              </button>
              <select
                aria-label="Compare second corridor"
                value={compareB}
                onChange={(e) => setCompareB(e.target.value)}
                className="h-9 max-w-[180px] px-2.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {r.destination || r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {rowA && rowB ? (
            <div className="space-y-4">
              <div className="w-full h-[145px] min-w-0 rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 pt-2 pb-1">
                <SvgGroupedBarChart
                  data={[
                    {
                      metric: lang === 'te' ? 'సగటు వేగం' : 'Avg km/h',
                      routeA: rowA.avgSpeed ?? 0,
                      routeB: rowB.avgSpeed ?? 0,
                    },
                    {
                      metric: t.onTime,
                      routeA: rowA.onTimePct,
                      routeB: rowB.onTimePct,
                    },
                    {
                      metric: lang === 'te' ? 'బస్సులు' : 'Active',
                      routeA: rowA.busCount,
                      routeB: rowB.busCount,
                    },
                  ]}
                  nameA={`Route ${rowA.route.code}`}
                  nameB={`Route ${rowB.route.code}`}
                />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">{lang === 'te' ? 'మెట్రిక్' : 'Metric'}</th>
                      <th className="py-2 px-3 font-mono font-bold text-slate-900 dark:text-white">
                        {rowA.route.code}
                      </th>
                      <th className="py-2 pl-3 font-mono font-bold text-slate-900 dark:text-white">
                        {rowB.route.code}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    <tr>
                      <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">
                        {lang === 'te' ? 'యాక్టివ్ బస్సులు' : 'Active buses'}
                      </td>
                      <td className={`py-2 px-3 ${rowA.busCount > rowB.busCount ? 'text-emerald-700 dark:text-emerald-400 font-bold' : 'text-slate-900 dark:text-white'}`}>
                        {rowA.busCount}
                        {rowA.busCount > rowB.busCount ? ' ★' : ''}
                      </td>
                      <td className={`py-2 pl-3 ${rowB.busCount > rowA.busCount ? 'text-emerald-700 dark:text-emerald-400 font-bold' : 'text-slate-900 dark:text-white'}`}>
                        {rowB.busCount}
                        {rowB.busCount > rowA.busCount ? ' ★' : ''}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">
                        {lang === 'te' ? 'సగటు వేగం' : 'Avg speed'}
                      </td>
                      <td className={`py-2 px-3 ${(rowA.avgSpeed ?? -1) > (rowB.avgSpeed ?? -1) && rowA.avgSpeed !== null ? 'text-emerald-700 dark:text-emerald-400 font-bold' : ''}`}>
                        {rowA.avgSpeed !== null ? `${rowA.avgSpeed} km/h` : '—'}
                        {(rowA.avgSpeed ?? -1) > (rowB.avgSpeed ?? -1) && rowA.avgSpeed !== null ? ' ★' : ''}
                      </td>
                      <td className={`py-2 pl-3 ${(rowB.avgSpeed ?? -1) > (rowA.avgSpeed ?? -1) && rowB.avgSpeed !== null ? 'text-emerald-700 dark:text-emerald-400 font-bold' : ''}`}>
                        {rowB.avgSpeed !== null ? `${rowB.avgSpeed} km/h` : '—'}
                        {(rowB.avgSpeed ?? -1) > (rowA.avgSpeed ?? -1) && rowB.avgSpeed !== null ? ' ★' : ''}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">{t.onTime}</td>
                      <td className={`py-2 px-3 font-semibold ${rowA.onTimePct >= rowB.onTimePct ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-300'}`}>
                        {rowA.onTimePct}%
                        {rowA.onTimePct > rowB.onTimePct ? ' ★' : ''}
                      </td>
                      <td className={`py-2 pl-3 font-semibold ${rowB.onTimePct >= rowA.onTimePct ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-300'}`}>
                        {rowB.onTimePct}%
                        {rowB.onTimePct > rowA.onTimePct ? ' ★' : ''}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">
                        {lang === 'te' ? 'తదుపరి ETA' : 'Next ETA'}
                      </td>
                      <td className={`py-2 px-3 ${rowA.nextEta !== null && (rowB.nextEta === null || rowA.nextEta < rowB.nextEta) ? 'text-emerald-700 dark:text-emerald-400 font-bold' : ''}`}>
                        {rowA.nextEta !== null ? formatEta(rowA.nextEta) : '—'}
                        {rowA.nextEta !== null && (rowB.nextEta === null || rowA.nextEta < rowB.nextEta) ? ' ★' : ''}
                      </td>
                      <td className={`py-2 pl-3 ${rowB.nextEta !== null && (rowA.nextEta === null || rowB.nextEta < rowA.nextEta) ? 'text-emerald-700 dark:text-emerald-400 font-bold' : ''}`}>
                        {rowB.nextEta !== null ? formatEta(rowB.nextEta) : '—'}
                        {rowB.nextEta !== null && (rowA.nextEta === null || rowB.nextEta < rowA.nextEta) ? ' ★' : ''}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">{t.estimatedFare}</td>
                      <td className={`py-2 px-3 ${fareA && fareB && fareA.ordinary < fareB.ordinary ? 'text-emerald-700 dark:text-emerald-400 font-bold' : ''}`}>
                        ₹{fareA?.ordinary} / ₹{fareA?.metroExpress} / ₹{fareA?.ac}
                        {fareA && fareB && fareA.ordinary < fareB.ordinary ? ' ★' : ''}
                      </td>
                      <td className={`py-2 pl-3 ${fareA && fareB && fareB.ordinary < fareA.ordinary ? 'text-emerald-700 dark:text-emerald-400 font-bold' : ''}`}>
                        ₹{fareB?.ordinary} / ₹{fareB?.metroExpress} / ₹{fareB?.ac}
                        {fareA && fareB && fareB.ordinary < fareA.ordinary ? ' ★' : ''}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">
                        {lang === 'te' ? 'దూరం / రద్దీ' : 'Distance / Crowd'}
                      </td>
                      <td className="py-2 px-3 font-sans">{rowA.route.distanceKm.toFixed(1)} km · {rowA.crowdText}</td>
                      <td className="py-2 pl-3 font-sans">{rowB.route.distanceKm.toFixed(1)} km · {rowB.crowdText}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onTrackRoute(rowA.route.id, rowA.firstBus?.id)}
                  className="min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  {lang === 'te' ? `${rowA.route.code} ట్రాక్` : `Track ${rowA.route.code}`}
                </button>
                <button
                  type="button"
                  onClick={() => onTrackRoute(rowB.route.id, rowB.firstBus?.id)}
                  className="min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-lg bg-teal-700 hover:bg-teal-600 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  {lang === 'te' ? `${rowB.route.code} ట్రాక్` : `Track ${rowB.route.code}`}
                </button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {lang === 'te' ? 'పోల్చడానికి రెండు రూట్లను ఎంచుకోండి.' : 'Select two corridors to compare side by side.'}
            </p>
          )}
        </div>
      );
    }

    if (id === 'speed') {
      return (
        <div
          key="speed"
          className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] p-5 space-y-4"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              {t.fleetSpeedDistribution}
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {kpis.totalBuses} {t.vehicles}
            </span>
          </div>

          <div className="w-full h-[168px] min-w-0">
            <SvgSingleBarChart
              unitLabel={t.vehicles}
              data={speedBuckets.map((bucket) => ({
                id: bucket.id,
                label: bucket.label,
                count: bucket.count,
                pct: bucket.pct,
                color: bucket.barClass.includes('emerald')
                  ? '#10B981'
                  : bucket.barClass.includes('teal')
                    ? '#0D9488'
                    : bucket.barClass.includes('amber')
                      ? '#F59E0B'
                      : '#64748B',
              }))}
            />
          </div>

          {crowdSummary.total > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span>{lang === 'te' ? 'రద్దీ రిపోర్ట్లు:' : 'Crowd reports:'}</span>
              <span className="font-mono tabular-nums text-slate-900 dark:text-slate-200">
                {crowdSummary.seats} {t.crowdSeats} · {crowdSummary.standing} {t.crowdStanding} ·{' '}
                {crowdSummary.full} {t.crowdFull}
              </span>
            </div>
          )}
        </div>
      );
    }

    if (id === 'hub') {
      return (
        <div
          key="hub"
          className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] p-5 space-y-4"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              {t.yourCommuteHub}
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {savedRouteIds.length} {t.routesSegment.toLowerCase()} · {armedAlertCount}{' '}
              {lang === 'te' ? 'అలర్ట్లు' : 'alerts'}
            </span>
          </div>

          {savedCommutes.length === 0 && favouriteStops.length === 0 ? (
            <div className="py-3 text-xs text-slate-500 dark:text-slate-400 space-y-3">
              <p>
                {lang === 'te'
                  ? 'మీ రోజువారీ ప్రయాణాలు లేదా ఇష్టమైన స్టాప్‌లను పిన్ చేయడానికి సెర్చ్ తెరవండి.'
                  : 'Save daily commutes or star favourite stops to see one-tap departures here.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('search')}
                className="min-h-[38px] px-3.5 inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
              >
                {lang === 'te' ? 'ప్రయాణం వెతకండి' : 'Plan a commute'}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Time-of-day Morning / Evening pinned commute cards (active slot first) */}
              {(pinnedSlots.morningId || pinnedSlots.eveningId) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                  {orderCommutesForTime(savedCommutes, pinnedSlots).orderedSlots.map((slot) => {
                    const pinnedId = slot === 'morning' ? pinnedSlots.morningId : pinnedSlots.eveningId;
                    const commute = pinnedId ? savedCommutes.find((c) => c.id === pinnedId) : null;
                    if (!commute) return null;
                    const isActiveNow = suggestedSlot === slot;
                    const isReversed = Boolean(logReversedIds[commute.id]);
                    const fromName = isReversed ? commute.toStopName : commute.fromStopName;
                    const toName = isReversed ? commute.fromStopName : commute.toStopName;
                    const fromLow = fromName.toLowerCase();
                    const toLow = toName.toLowerCase();
                    const matchRoute = routes.find((r) => {
                      const names = r.stops.map((s) => s.name.toLowerCase());
                      return (
                        names.some((n) => n.includes(fromLow) || fromLow.includes(n)) &&
                        names.some((n) => n.includes(toLow) || toLow.includes(n))
                      );
                    });
                    const matchBus = matchRoute
                      ? buses
                          .filter((b) => b.routeId === matchRoute.id && b.etaSeconds !== null)
                          .sort((a, b) => (a.etaSeconds ?? 999999) - (b.etaSeconds ?? 999999))[0]
                      : null;

                    return (
                      <div
                        key={slot}
                        className={`p-2.5 rounded-lg border text-left transition-colors ${
                          isActiveNow
                            ? 'bg-red-50/80 dark:bg-red-950/30 border-red-200 dark:border-red-900/60'
                            : 'bg-slate-50/70 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <p className="text-[10px] font-bold uppercase tracking-wide flex items-center gap-1 text-slate-600 dark:text-slate-300">
                          {slot === 'morning' ? (
                            <Sun className="w-3 h-3 text-amber-500" />
                          ) : (
                            <Moon className="w-3 h-3 text-indigo-400" />
                          )}
                          <span>
                            {slot === 'morning'
                              ? lang === 'te' ? 'ఉదయం' : 'Morning'
                              : lang === 'te' ? 'సాయంత్రం' : 'Evening'}
                          </span>
                          {isActiveNow && (
                            <span className="ml-auto text-red-600 dark:text-red-400">
                              {lang === 'te' ? 'ఇప్పుడు' : 'Now'}
                            </span>
                          )}
                        </p>
                        <p className="text-xs font-semibold text-slate-950 dark:text-white truncate mt-1">
                          {commute.label}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {fromName} → {toName}
                        </p>
                        {matchBus && (
                          <p className="mt-1 text-[10px] font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                            {matchBus.routeCode} · {formatEta(matchBus.etaSeconds)}
                          </p>
                        )}
                        <div className="mt-2 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setLogReversedIds((prev) => ({
                                ...prev,
                                [commute.id]: !prev[commute.id],
                              }))
                            }
                            className="px-2 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            ⇄ {lang === 'te' ? 'తిరుగు' : 'Reverse'}
                          </button>
                          {matchRoute ? (
                            <button
                              type="button"
                              onClick={() => onTrackRoute(matchRoute.id, matchBus?.id)}
                              className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-700 text-[10px] font-semibold text-white cursor-pointer"
                            >
                              {t.viewOnMap}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onNavigateTab('search')}
                              className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-700 text-[10px] font-semibold text-white cursor-pointer"
                            >
                              {t.searchTab}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {orderCommutesForTime(savedCommutes, pinnedSlots).items.slice(0, 4).map((commute) => {
                const isMorning = pinnedSlots.morningId === commute.id;
                const isEvening = pinnedSlots.eveningId === commute.id;
                const isActiveSlot =
                  (suggestedSlot === 'morning' && isMorning) ||
                  (suggestedSlot === 'evening' && isEvening);
                return (
                  <div
                    key={commute.id}
                    className="py-2 border-b border-slate-100 dark:border-slate-800 last:border-b-0 flex items-center justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => onNavigateTab('search')}
                      className="min-w-0 flex-1 text-left hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                    >
                      <p className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5 truncate">
                        <Bookmark className="w-3 h-3 text-red-500 shrink-0" />
                        <span className="truncate">{commute.label}</span>
                        {isActiveSlot && (
                          <span className="px-1.5 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-400 text-[9px] font-bold uppercase shrink-0">
                            {lang === 'te' ? 'ఇప్పుడు' : 'Now'}
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {commute.fromStopName} → {commute.toStopName}
                      </p>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleTogglePinSlot(commute.id, 'morning')}
                        title={lang === 'te' ? 'ఉదయం ప్రయాణంగా పిన్ చేయండి' : 'Pin as morning commute'}
                        aria-label="Pin as morning commute"
                        className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                          isMorning
                            ? 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
                            : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Sun className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTogglePinSlot(commute.id, 'evening')}
                        title={lang === 'te' ? 'సాయంత్రం ప్రయాణంగా పిన్ చేయండి' : 'Pin as evening commute'}
                        aria-label="Pin as evening commute"
                        className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                          isEvening
                            ? 'bg-indigo-500/20 text-indigo-600 dark:text-indigo-400'
                            : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Moon className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {favouriteStops.length > 0 && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {t.favouriteStops}
                  </p>
                  {favouriteStops.map((stop) => (
                    <button
                      key={stop.id}
                      type="button"
                      onClick={() => onOpenStop(stop)}
                      className="w-full py-1.5 flex items-center justify-between gap-2 text-xs text-slate-800 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Star className="w-3 h-3 text-amber-500 fill-current shrink-0" />
                        <span className="truncate">{stop.name}</span>
                      </span>
                      <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}

              {/* Compact Monthly Ride Log & Pass Break-Even Tracker */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                {(() => {
                  const targetPassRs =
                    selectedPassType === 'student'
                      ? rideStats.studentPassRs
                      : selectedPassType === 'metro'
                        ? rideStats.metroPassRs
                        : rideStats.ordinaryPassRs;
                  const targetPct =
                    selectedPassType === 'student'
                      ? rideStats.studentPct
                      : selectedPassType === 'metro'
                        ? rideStats.metroPct
                        : rideStats.ordinaryPct;
                  const targetSavingsRs =
                    selectedPassType === 'student'
                      ? rideStats.studentSavingsRs
                      : selectedPassType === 'metro'
                        ? rideStats.metroSavingsRs
                        : rideStats.ordinarySavingsRs;
                  const targetNameEn =
                    selectedPassType === 'student'
                      ? 'Student'
                      : selectedPassType === 'metro'
                        ? 'Metro'
                        : 'Ordinary';
                  const targetNameTe =
                    selectedPassType === 'student'
                      ? 'స్టూడెంట్'
                      : selectedPassType === 'metro'
                        ? 'మెట్రో'
                        : 'ఆర్డినరీ';
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                          {lang === 'te' ? 'నెలవారీ పాస్ ట్రాకర్' : 'Monthly Pass Tracker'}
                        </p>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-bold tabular-nums text-slate-900 dark:text-white">
                            ₹{rideStats.totalSpentRs} / ₹{targetPassRs}
                          </span>
                          {rideLog.length > 0 && !confirmClearRides && (
                            <>
                              <button
                                type="button"
                                onClick={handleExportRideLogCsv}
                                className="text-[10px] font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                CSV
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmClearRides(true)}
                                className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:underline cursor-pointer"
                              >
                                {lang === 'te' ? 'క్లియర్' : 'Clear'}
                              </button>
                            </>
                          )}
                          {confirmClearRides && (
                            <span className="inline-flex items-center gap-1.5 text-[10px]">
                              <button
                                type="button"
                                onClick={handleClearAllRides}
                                className="font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                {lang === 'te' ? 'అవును' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmClearRides(false)}
                                className="font-medium text-slate-500 dark:text-slate-400 hover:underline cursor-pointer"
                              >
                                {lang === 'te' ? 'వద్దు' : 'Cancel'}
                              </button>
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/80">
                        {(
                          [
                            { id: 'student', en: `Student ₹${rideStats.studentPassRs}`, te: `స్టూడెంట్ ₹${rideStats.studentPassRs}` },
                            { id: 'ordinary', en: `Ordinary ₹${rideStats.ordinaryPassRs}`, te: `ఆర్డినరీ ₹${rideStats.ordinaryPassRs}` },
                            { id: 'metro', en: `Metro ₹${rideStats.metroPassRs}`, te: `మెట్రో ₹${rideStats.metroPassRs}` },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSelectedPassType(opt.id)}
                            aria-pressed={selectedPassType === opt.id}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                              selectedPassType === opt.id
                                ? 'bg-white dark:bg-teal-600 text-slate-950 dark:text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            {lang === 'te' ? opt.te : opt.en}
                          </button>
                        ))}
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            targetPct >= 100 ? 'bg-emerald-500' : 'bg-teal-600'
                          }`}
                          style={{ width: `${targetPct}%` }}
                        />
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400">
                        {targetSavingsRs >= 0
                          ? lang === 'te'
                            ? `${rideStats.rideCount} ప్రయాణాలు · ${targetNameTe} పాస్‌తో ₹${targetSavingsRs} ఆదా!`
                            : `${rideStats.rideCount} rides · ${targetNameEn} pass saves ₹${targetSavingsRs} (${targetPct}%)`
                          : lang === 'te'
                            ? `${rideStats.rideCount} ప్రయాణాలు · ${targetNameTe} పాస్‌కు ఇంకా ₹${Math.abs(targetSavingsRs)} (${targetPct}%)`
                            : `${rideStats.rideCount} rides · ₹${Math.abs(targetSavingsRs)} more to break even on ${targetNameEn} pass (${targetPct}%)`}
                      </p>
                    </>
                  );
                })()}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={logRouteInput}
                    onChange={(e) => setLogRouteInput(e.target.value)}
                    placeholder={lang === 'te' ? 'రూట్ (ఉదా. 38)' : 'Route (e.g. 38)'}
                    aria-label="Route code to log"
                    className="w-24 min-h-[30px] px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-[11px] text-slate-900 dark:text-slate-100"
                  />
                  <select
                    value={logFareRs}
                    onChange={(e) => setLogFareRs(Number(e.target.value))}
                    aria-label="Fare amount"
                    className="min-h-[30px] px-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-[11px] font-mono text-slate-900 dark:text-slate-100"
                  >
                    {[10, 15, 20, 25, 30, 35, 45, 60].map((amt) => (
                      <option key={amt} value={amt}>
                        ₹{amt}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleAddRide}
                    className="min-h-[30px] px-2.5 rounded-md bg-teal-700 hover:bg-teal-600 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    + {lang === 'te' ? 'నమోదు' : 'Log'}
                  </button>
                </div>
                {rideStats.recentRides.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {rideStats.recentRides.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => handleRemoveRide(r.id)}
                        title={lang === 'te' ? 'తొలగించడానికి నొక్కండి' : 'Tap to remove logged ride'}
                        className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-red-100 dark:hover:bg-red-950/60 hover:text-red-700 dark:hover:text-red-300 text-[10px] font-mono text-slate-700 dark:text-slate-300 cursor-pointer transition-colors"
                      >
                        {r.routeCode} ₹{r.fareRs} ×
                      </button>
                    ))}
                  </div>
                )}
                {lastDeletedRide && (
                  <div
                    role="status"
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-[11px]"
                  >
                    <span className="truncate">
                      {lang === 'te'
                        ? `${lastDeletedRide.ride.routeCode} ₹${lastDeletedRide.ride.fareRs} తొలగించబడింది`
                        : `Removed ${lastDeletedRide.ride.routeCode} ₹${lastDeletedRide.ride.fareRs}`}
                    </span>
                    <button
                      type="button"
                      onClick={handleUndoRemoveRide}
                      className="inline-flex items-center gap-1 font-semibold text-teal-300 hover:text-teal-200 cursor-pointer shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {lang === 'te' ? 'అన్‌డు' : 'Undo'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      );
    }

    if (id === 'advisories') {
      return (
        <div
          key="advisories"
          className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] overflow-hidden"
        >
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              {t.activeAdvisories}
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('alerts')}
              className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              {lang === 'te' ? 'అన్ని అలర్ట్లు చూడండి' : 'Manage alerts'}
            </button>
          </div>

          {alerts.length === 0 ? (
            <div className="px-4 sm:px-5 py-6 text-xs text-slate-500 dark:text-slate-400">
              {t.noActiveAdvisories}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {alerts.slice(0, 5).map((alert) => (
                <div
                  key={alert.id}
                  className="px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-950 dark:text-white">
                        Route {alert.routeCode} · {alert.title}
                      </p>
                      <p className="text-slate-600 dark:text-slate-400 mt-0.5">{alert.detail}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onTrackRoute(alert.routeId)}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {t.viewOnMap}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onResolveAlert(alert.id)}
                      className="min-h-[34px] px-3 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white font-medium cursor-pointer"
                    >
                      {t.dismissAlert}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    return null;
  };

  return (
    <section
      aria-label={t.dashboardTitle}
      className="w-full max-w-7xl mx-auto px-4 lg:px-6 py-6 pb-24 md:pb-10 space-y-6"
    >
      {/* Header & Workspace Toolbar */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white text-balance">
            {t.dashboardTitle}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>{feed.isFresh ? t.liveGps : t.scheduledShort}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {kpis.totalBuses} {t.vehicles}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {kpis.totalRoutes} {t.routesSegment.toLowerCase()}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {t.lastUpdated}: {lastCheckedText}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigateTab('search')}
            className="min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            {t.searchTab}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="min-h-[40px] px-3 py-2 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t.exportCsv}</span>
          </button>
          <CommuteBriefingButton
            lang={lang}
            buses={buses}
            stops={stops}
            favouriteStopIds={favouriteStopIds}
            alerts={alerts}
            feed={feed}
          />
          <button
            type="button"
            onClick={() => setCustomizeOpen((prev) => !prev)}
            aria-expanded={customizeOpen}
            className={`min-h-[40px] px-3 py-2 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
              customizeOpen
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t.customizeDashboard}</span>
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="min-h-[40px] px-4 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            {t.refresh}
          </button>
        </div>
      </div>

      {/* Live Delay Banner for Pinned / Saved Commute */}
      {commuteDelayAlert && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold text-amber-950 dark:text-amber-200">
                {lang === 'te' ? 'మీ ప్రయాణంలో ఆలస్యం' : 'Delay on your commute'}: {commuteDelayAlert.commute.label}
              </p>
              <p className="text-amber-800 dark:text-amber-300/90 mt-0.5 truncate">
                {commuteDelayAlert.delayedBus
                  ? `Route ${commuteDelayAlert.delayedBus.routeCode} (${commuteDelayAlert.delayedBus.fleetNumber}) is running +${commuteDelayAlert.delayedBus.delayMinutes} min behind.`
                  : commuteDelayAlert.routeAlert?.title}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {commuteDelayAlert.delayedBus && (
              <button
                type="button"
                onClick={() =>
                  onTrackRoute(
                    commuteDelayAlert.delayedBus!.routeId,
                    commuteDelayAlert.delayedBus!.id
                  )
                }
                className="min-h-[34px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
              >
                {t.viewOnMap}
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigateTab('alerts')}
              className="min-h-[34px] px-3 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
            >
              {t.alerts}
            </button>
          </div>
        </div>
      )}

      {/* Inline Widget Customization Bar */}
      {customizeOpen && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-xs font-bold text-slate-900 dark:text-white">
                {t.customizeDashboard}
              </p>
              <span className="font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400">
                ({widgetLayout.filter((w) => w.visible).length}/{widgetLayout.length}{' '}
                {lang === 'te' ? 'కనిపిస్తున్నవి' : 'visible'})
              </span>
            </div>
            <div className="flex items-center gap-3">
              {widgetLayout.some((w) => !w.visible) && (
                <button
                  type="button"
                  onClick={() =>
                    setWidgetLayout((prev) => prev.map((w) => ({ ...w, visible: true })))
                  }
                  className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                >
                  {lang === 'te' ? 'అన్నీ చూపించు' : 'Show all'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setWidgetLayout(DEFAULT_WIDGETS)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                {lang === 'te' ? 'డిఫాల్ట్ లేఅవుట్' : 'Reset layout'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {widgetLayout.map((item, idx) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs"
              >
                <button
                  type="button"
                  onClick={() => toggleWidget(item.id)}
                  className={`inline-flex items-center gap-1.5 font-medium truncate cursor-pointer ${
                    item.visible ? 'text-slate-900 dark:text-white' : 'text-slate-400 line-through'
                  }`}
                >
                  {item.visible ? <Eye className="w-3.5 h-3.5 text-teal-600" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span className="truncate">{widgetLabels[item.id]}</span>
                </button>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveWidget(item.id, -1)}
                    aria-label={`Move ${widgetLabels[item.id]} up`}
                    className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === widgetLayout.length - 1}
                    onClick={() => moveWidget(item.id, 1)}
                    aria-label={`Move ${widgetLabels[item.id]} down`}
                    className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Ordered Dashboard Widgets */}
      <div className="flex flex-col gap-6">
        {widgetLayout
          .slice()
          .sort((a, b) => widgetOrder(a.id) - widgetOrder(b.id))
          .map((item) => renderWidget(item.id))}
      </div>
    </section>
  );
}
