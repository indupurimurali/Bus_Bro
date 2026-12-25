import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  BellRing,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  GitCompareArrows,
  Link2,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  QrCode,
  Search,
  Send,
  Star,
} from 'lucide-react';
import { estimateVizagBusFare } from '../shared/fareEstimator.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { computeRouteInsights } from '../shared/insights.ts';
import { getRouteCorridorAlias } from '../shared/routeAliases.ts';
import { matchesCorridorRouteQuery } from '../shared/stopMatch.ts';
import { matchesRouteQueryWithAliases, matchesStopQuery } from '../shared/stopSearch.ts';
import { buildRouteTimetable } from '../shared/timetable.ts';
import { computeTransitIntelligence } from '../shared/transitIntelligence.ts';
import type {
  BusStop,
  BusTelemetry,
  CrowdReport,
  SearchHistoryCategory,
  TransitRoute,
  WatchedStopSubscription,
} from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';
import {
  type VoiceSearchSession,
  isVoiceSearchSupported,
  startVoiceSearch,
} from '../utils/voiceSearch.ts';
import { PinnedFavouriteStopsStrip } from './PinnedFavouriteStopsStrip.tsx';
import { RoutePathPreviewMap } from './RoutePathPreviewMap.tsx';
import { QrTimetableCard } from './QrTimetableCard.tsx';

interface RoutesAndStopsViewProps {
  routes: TransitRoute[];
  stops: BusStop[];
  buses: BusTelemetry[];
  lang: AppLanguage;
  defaultThresholdSeconds: number;
  savedRouteIds: string[];
  favouriteStopIds?: string[];
  watchedStops: WatchedStopSubscription[];
  isDarkMode?: boolean;
  crowdReportsByBusId?: Record<string, CrowdReport>;
  onTrackRoute: (routeId: string) => void;
  compareRouteIds?: [string | null, string | null];
  onCompareRoute?: (routeId: string) => void;
  onLocateStop: (stop: BusStop) => void;
  onToggleSaveRoute: (routeId: string) => void;
  onToggleFavouriteStop?: (stopId: string) => void;
  onToggleWatchStop: (routeId: string, stopId: string) => void;
  onTestPush: (routeId: string, stopId: string, thresholdSeconds?: number) => void;
  onSaveSearch?: (query: string, category: SearchHistoryCategory, summary: string) => void;
}

export function RoutesAndStopsView({
  routes,
  stops,
  buses,
  lang,
  defaultThresholdSeconds,
  savedRouteIds,
  favouriteStopIds = [],
  watchedStops,
  isDarkMode = true,
  crowdReportsByBusId = {},
  onTrackRoute,
  compareRouteIds = [null, null],
  onCompareRoute,
  onLocateStop,
  onToggleSaveRoute,
  onToggleFavouriteStop,
  onToggleWatchStop,
  onTestPush,
  onSaveSearch,
}: RoutesAndStopsViewProps) {
  const t = getStrings(lang);
  const [viewMode, setViewMode] = useState<'routes' | 'stops'>('routes');
  const [routeFilterMode, setRouteFilterMode] = useState<'all' | 'active' | 'saved'>(() => {
    try {
      const saved = window.localStorage.getItem('busbro_routes_filter_v1');
      if (saved === 'all' || saved === 'active' || saved === 'saved') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'all';
  });
  const [stopFilterMode, setStopFilterMode] = useState<'all' | 'live' | 'hubs'>('all');
  const [serviceTypeFilter, setServiceTypeFilter] = useState<'all' | 'metro' | 'express' | 'ordinary'>('all');
  const [healthFilter, setHealthFilter] = useState<'all' | 'smooth' | 'bunched' | 'delayed'>('all');
  const [query, setQuery] = useState('');
  const [expandedTimetableId, setExpandedTimetableId] = useState<string | null>(null);
  const [previewRouteId, setPreviewRouteId] = useState<string | null>(null);
  const [qrRoute, setQrRoute] = useState<TransitRoute | null>(null);
  const [expandedStopsRouteIds, setExpandedStopsRouteIds] = useState<Set<string>>(() => new Set());
  const [copiedRouteId, setCopiedRouteId] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);

  const handleToggleExpandStops = (routeId: string) => {
    setExpandedStopsRouteIds((prev) => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });
  };

  const handleCopyRouteLink = async (route: TransitRoute) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('route', route.code);
      url.searchParams.delete('bus');
      await navigator.clipboard.writeText(url.toString());
      setCopiedRouteId(route.id);
      window.setTimeout(() => setCopiedRouteId((prev) => (prev === route.id ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const selectRouteFilter = (mode: 'all' | 'active' | 'saved') => {
    setRouteFilterMode(mode);
    try {
      window.localStorage.setItem('busbro_routes_filter_v1', mode);
    } catch {
      // Ignore storage errors
    }
  };
  const voiceSessionRef = useState<{ current: VoiceSearchSession | null }>({ current: null })[0];
  const micSupported = isVoiceSearchSupported();
  const leadMin = Math.max(1, Math.round(defaultThresholdSeconds / 60));

  const handleToggleMic = () => {
    if (isListening) {
      voiceSessionRef.current?.stop();
      setIsListening(false);
      return;
    }
    setIsListening(true);
    const session = startVoiceSearch({
      lang,
      onResult: (transcript) => {
        setQuery(transcript);
        if (onSaveSearch && transcript.length >= 2) {
          onSaveSearch(transcript, viewMode === 'stops' ? 'stop' : 'route', 'Voice search');
        }
      },
      onError: () => setIsListening(false),
      onEnd: () => setIsListening(false),
    });
    if (!session) setIsListening(false);
    else voiceSessionRef.current = session;
  };

  const activeWatches = useMemo(() => {
    return watchedStops
      .filter((w) => w.enabled && savedRouteIds.includes(w.routeId))
      .map((w) => {
        const route = routes.find((r) => r.id === w.routeId);
        const stop =
          route?.stops.find((s) => s.id === w.stopId) ?? stops.find((s) => s.id === w.stopId);
        const routeBuses = buses.filter((b) => b.routeId === w.routeId);
        let nearestEta: number | null = null;
        for (const bus of routeBuses) {
          const match = bus.upcomingStops.find((u) => u.stopId === w.stopId);
          if (match && (nearestEta === null || match.etaSeconds < nearestEta)) {
            nearestEta = match.etaSeconds;
          }
        }
        return { sub: w, route, stop, nearestEta };
      })
      .filter((entry) => entry.route && entry.stop);
  }, [watchedStops, savedRouteIds, routes, stops, buses]);

  const activeRoutesCount = useMemo(
    () => routes.filter((r) => r.activeVehicleCount > 0).length,
    [routes]
  );
  const savedRoutesCount = useMemo(
    () => routes.filter((r) => savedRouteIds.includes(r.id)).length,
    [routes, savedRouteIds]
  );

  const serviceTypeCounts = useMemo(() => {
    let metro = 0;
    let express = 0;
    let ordinary = 0;
    for (const r of routes) {
      const label = `${r.serviceType} ${r.name} ${r.code}`.toLowerCase();
      if (label.includes('metro')) metro += 1;
      else if (label.includes('express') || label.includes('exp') || label.includes('palle')) express += 1;
      else ordinary += 1;
    }
    return { metro, express, ordinary };
  }, [routes]);

  const intelligenceReport = useMemo(
    () => computeTransitIntelligence(routes, buses),
    [routes, buses]
  );

  const intelligenceByRouteId = useMemo(
    () => new Map(intelligenceReport.corridors.map((c) => [c.routeId, c])),
    [intelligenceReport]
  );

  const filteredRoutes = useMemo(() => {
    let base =
      routeFilterMode === 'active'
        ? routes.filter((r) => r.activeVehicleCount > 0)
        : routeFilterMode === 'saved'
          ? routes.filter((r) => savedRouteIds.includes(r.id))
          : routes;
    if (serviceTypeFilter !== 'all') {
      base = base.filter((r) => {
        const label = `${r.serviceType} ${r.name} ${r.code}`.toLowerCase();
        if (serviceTypeFilter === 'metro') return label.includes('metro');
        if (serviceTypeFilter === 'express') {
          return label.includes('express') || label.includes('exp') || label.includes('palle');
        }
        return !label.includes('metro') && !label.includes('express') && !label.includes('exp') && !label.includes('palle');
      });
    }
    if (healthFilter !== 'all') {
      base = base.filter((r) => intelligenceByRouteId.get(r.id)?.status === healthFilter);
    }
    const q = query.trim();
    if (!q) return base.slice(0, 60);
    return base
      .filter((r) => matchesCorridorRouteQuery(r, q) || matchesRouteQueryWithAliases(r, q))
      .slice(0, 100);
  }, [routes, query, routeFilterMode, serviceTypeFilter, healthFilter, intelligenceByRouteId, savedRouteIds]);

  const stopMeta = useMemo(() => {
    const routeCountMap = new Map<string, number>();
    const liveStopIds = new Set<string>();
    const liveRouteIdSet = new Set(
      buses.filter((b) => b.dataSource === 'live').map((b) => b.routeId)
    );
    for (const r of routes) {
      const routeIsLive = liveRouteIdSet.has(r.id);
      for (const s of r.stops) {
        routeCountMap.set(s.id, (routeCountMap.get(s.id) ?? 0) + 1);
        if (routeIsLive) liveStopIds.add(s.id);
      }
    }
    for (const b of buses) {
      if (b.dataSource === 'live') {
        for (const u of b.upcomingStops) {
          liveStopIds.add(u.stopId);
        }
      }
    }
    let liveCount = 0;
    let hubCount = 0;
    for (const s of stops) {
      if (liveStopIds.has(s.id)) liveCount += 1;
      if ((routeCountMap.get(s.id) ?? 0) >= 3) hubCount += 1;
    }
    return { routeCountMap, liveStopIds, liveCount, hubCount };
  }, [routes, stops, buses]);

  const filteredStops = useMemo(() => {
    const base =
      stopFilterMode === 'live'
        ? stops.filter((s) => stopMeta.liveStopIds.has(s.id))
        : stopFilterMode === 'hubs'
          ? stops.filter((s) => (stopMeta.routeCountMap.get(s.id) ?? 0) >= 3)
          : stops;
    const q = query.trim();
    if (!q) return base.slice(0, 60);
    return base
      .filter((s) => matchesStopQuery(s, q))
      .slice(0, 80);
  }, [stops, query, stopFilterMode, stopMeta]);

  return (
    <section className="w-full max-w-6xl mx-auto px-4 lg:px-6 py-6 pb-24 md:pb-8 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
            {t.routesAndStopsTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.routesAndStopsSubtitle}
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {routes.filter((r) => r.activeVehicleCount > 0).length} active / {routes.length}{' '}
          {t.routesSegment.toLowerCase()} · {stops.length} {t.stopsSegment.toLowerCase()} ·{' '}
          {activeWatches.length} {lang === 'te' ? 'అలర్ట్లు' : 'armed'}
        </span>
      </div>

      {/* Active Arrival Watches Summary */}
      {activeWatches.length > 0 && (
        <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 lg:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              <h2 className="font-display text-sm font-bold text-slate-950 dark:text-white">
                {t.savedRouteWatches}
              </h2>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {activeWatches.length} {lang === 'te' ? 'స్టాప్‌లు గమనిస్తున్నాము' : 'stops watched'}
            </span>
          </div>

          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {activeWatches.map(({ sub, route, stop, nearestEta }) => {
              if (!route || !stop) return null;
              const isWithinWindow = nearestEta !== null && nearestEta <= sub.thresholdSeconds;
              return (
                <div
                  key={`${sub.routeId}:${sub.stopId}`}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: route.color }}
                    />
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">
                      {route.code}
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {stop.name}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        isWithinWindow
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {nearestEta !== null
                        ? formatEta(nearestEta)
                        : lang === 'te'
                          ? 'లైవ్ వేచి ఉన్నాము'
                          : 'Awaiting live trip'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onTestPush(route.id, stop.id, sub.thresholdSeconds)}
                      className="inline-flex items-center gap-1 min-h-[34px] px-2.5 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      {t.testAlert}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleWatchStop(route.id, stop.id)}
                      className="min-h-[34px] px-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      {lang === 'te' ? 'తొలగించు' : 'Remove'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Pinned Favourite Stops Live Arrival Strip */}
      <PinnedFavouriteStopsStrip
        stops={stops}
        favouriteStopIds={favouriteStopIds}
        buses={buses}
        lang={lang}
        showEmptyHint={viewMode === 'stops'}
        onLocateStop={onLocateStop}
        onToggleFavouriteStop={onToggleFavouriteStop}
      />

      {/* Search + Segmented Routes / Stops Switcher */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const clean = query.trim();
            if (clean.length >= 2 && onSaveSearch) {
              onSaveSearch(
                clean,
                viewMode === 'stops' ? 'stop' : 'route',
                viewMode === 'stops'
                  ? `${filteredStops.length} Vizag stops matched`
                  : `${filteredRoutes.length} Vizag routes matched`
              );
            }
          }}
          className="relative flex-1 max-w-md"
        >
          <Search
            aria-hidden="true"
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isListening ? t.listening : t.searchRoutesOrStops}
            aria-label={t.searchRoutesOrStops}
            className="w-full h-11 pl-9 pr-11 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
          />
          {micSupported && (
            <button
              type="button"
              onClick={handleToggleMic}
              aria-label={t.voiceSearch}
              title={t.voiceSearch}
              className={`absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                isListening
                  ? 'bg-red-600 text-white animate-pulse'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          )}
        </form>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-xl self-start">
          <button
            type="button"
            onClick={() => setViewMode('routes')}
            className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              viewMode === 'routes'
                ? 'bg-white dark:bg-red-600 text-slate-950 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t.routesSegment} ({routes.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('stops')}
            className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              viewMode === 'stops'
                ? 'bg-white dark:bg-red-600 text-slate-950 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t.stopsSegment} ({stops.length})
          </button>
        </div>
      </div>

      {viewMode === 'routes' ? (
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: lang === 'te' ? 'అన్నీ' : 'All routes', count: routes.length },
              { id: 'active', label: lang === 'te' ? 'ఇప్పుడు నడుస్తున్నవి' : 'Active now', count: activeRoutesCount },
              { id: 'saved', label: lang === 'te' ? 'సేవ్ చేసినవి' : 'Saved', count: savedRoutesCount },
            ] as const
          ).map((chip) => {
            const active = routeFilterMode === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => selectRouteFilter(chip.id)}
                className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 dark:bg-red-600 text-white border-slate-900 dark:border-red-600'
                    : 'bg-white dark:bg-[#14181F] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {chip.label} ({chip.count})
              </button>
            );
          })}
          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700 mx-0.5">|</span>
          {(
            [
              { id: 'all', label: lang === 'te' ? 'అన్ని రకాలు' : 'All types' },
              { id: 'metro', label: lang === 'te' ? `మెట్రో (${serviceTypeCounts.metro})` : `Metro (${serviceTypeCounts.metro})` },
              { id: 'express', label: lang === 'te' ? `ఎక్స్‌ప్రెస్ (${serviceTypeCounts.express})` : `Express (${serviceTypeCounts.express})` },
              { id: 'ordinary', label: lang === 'te' ? `ఆర్డినరీ (${serviceTypeCounts.ordinary})` : `Ordinary (${serviceTypeCounts.ordinary})` },
            ] as const
          ).map((chip) => {
            const active = serviceTypeFilter === chip.id;
            return (
              <button
                key={`svc-${chip.id}`}
                type="button"
                onClick={() => setServiceTypeFilter(chip.id)}
                aria-pressed={active}
                className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-white dark:bg-[#14181F] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700 mx-0.5">|</span>
          {(
            [
              { id: 'all', label: lang === 'te' ? 'అన్ని స్థితి' : 'All health', activeCls: 'bg-slate-800 text-white border-slate-800 dark:bg-slate-200 dark:text-slate-950 dark:border-slate-200' },
              { id: 'smooth', label: lang === 'te' ? `సజావు (${intelligenceReport.smoothCorridors})` : `Smooth (${intelligenceReport.smoothCorridors})`, activeCls: 'bg-emerald-600 text-white border-emerald-600' },
              { id: 'bunched', label: lang === 'te' ? `గుంపు (${intelligenceReport.bunchedCorridors})` : `Bunched (${intelligenceReport.bunchedCorridors})`, activeCls: 'bg-amber-500 text-white border-amber-500' },
              { id: 'delayed', label: lang === 'te' ? `ఆలస్యం (${intelligenceReport.delayedCorridors})` : `Delayed (${intelligenceReport.delayedCorridors})`, activeCls: 'bg-red-600 text-white border-red-600' },
            ] as const
          ).map((chip) => {
            const active = healthFilter === chip.id;
            return (
              <button
                key={`hlth-${chip.id}`}
                type="button"
                onClick={() => setHealthFilter(chip.id)}
                aria-pressed={active}
                className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? chip.activeCls
                    : 'bg-white dark:bg-[#14181F] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: lang === 'te' ? 'అన్ని స్టాప్‌లు' : 'All stops', count: stops.length },
              { id: 'live', label: lang === 'te' ? 'ఇప్పుడు లైవ్' : 'Live now', count: stopMeta.liveCount },
              { id: 'hubs', label: lang === 'te' ? 'ప్రధాన హబ్‌లు (3+)' : 'Major hubs (3+)', count: stopMeta.hubCount },
            ] as const
          ).map((chip) => {
            const active = stopFilterMode === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setStopFilterMode(chip.id)}
                className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 dark:bg-teal-600 text-white border-slate-900 dark:border-teal-600'
                    : 'bg-white dark:bg-[#14181F] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {chip.label} ({chip.count})
              </button>
            );
          })}
        </div>
      )}

      {viewMode === 'routes' ? (
        filteredRoutes.length === 0 ? (
          <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              {lang === 'te' ? 'సరిపోయే రూట్లు లేవు' : 'No matching APSRTC routes'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {lang === 'te'
                ? 'సెర్చ్ క్లియర్ చేసి మళ్ళీ ప్రయత్నించండి.'
                : 'Try clearing your search or switching back to All routes.'}
            </p>
            {(query.trim() || routeFilterMode !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  selectRouteFilter('all');
                }}
                className="min-h-[36px] px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
              >
                {lang === 'te' ? 'అన్ని రూట్లు చూపించు' : 'Show all routes'}
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            {filteredRoutes.map((route) => {
              const routeBuses = buses.filter((b) => b.routeId === route.id);
              const speeds = routeBuses
                .map((b) => b.speedKmh)
                .filter((s): s is number => s !== null);
              const avgSpeed =
                speeds.length > 0
                  ? Math.round(speeds.reduce((acc, s) => acc + s, 0) / speeds.length)
                  : null;
              const etas = routeBuses
                .map((b) => b.etaSeconds)
                .filter((e): e is number => e !== null);
              const nextArrival = etas.length > 0 ? Math.min(...etas) : null;
              const isSaved = savedRouteIds.includes(route.id);
              const fare = estimateVizagBusFare(route.distanceKm);
              const insights = computeRouteInsights(route, routeBuses, crowdReportsByBusId);
              const intel = intelligenceByRouteId.get(route.id) ?? null;

              return (
                <article key={route.id} className="p-5 lg:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: route.color }}
                        />
                        <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                          {route.code} · {route.name}
                        </h2>
                        {intel && (
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold font-mono tabular-nums ${
                              intel.status === 'smooth'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                                : intel.status === 'bunched'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                                  : intel.status === 'delayed'
                                    ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
                                    : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {intel.reliabilityScore}/100
                            <span>
                              · {intel.status === 'bunched' ? (lang === 'te' ? 'గుంపు' : 'Bunched') : intel.status === 'delayed' ? (lang === 'te' ? 'ఆలస్యం' : 'Delayed') : intel.status === 'sparse' ? (lang === 'te' ? 'తక్కువ' : 'Sparse') : (lang === 'te' ? 'సజావు' : 'Smooth')}
                            </span>
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                        <span>{route.origin}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                        <span>{route.destination}</span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {route.serviceType}
                        </span>
                        {(() => {
                          const alias = getRouteCorridorAlias(route);
                          if (!alias) return null;
                          return (
                            <>
                              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                              <span className="text-[11px] font-medium text-teal-700 dark:text-teal-400">
                                {lang === 'te' ? 'ప్రసిద్ధ నంబర్లు' : 'Also known as'}: {alias.popularNumbers.slice(0, 3).join(', ')}
                              </span>
                            </>
                          );
                        })()}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewRouteId((prev) => (prev === route.id ? null : route.id))
                        }
                        aria-expanded={previewRouteId === route.id}
                        className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          previewRouteId === route.id
                            ? 'bg-red-600 text-white border-red-600'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <MapIcon className="w-3.5 h-3.5" />
                        {previewRouteId === route.id ? t.hidePath : t.previewPath}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTimetableId((prev) => (prev === route.id ? null : route.id))
                        }
                        aria-expanded={expandedTimetableId === route.id}
                        className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          expandedTimetableId === route.id
                            ? 'bg-teal-600 text-white border-teal-600'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5" />
                        {t.timetable}
                        {expandedTimetableId === route.id ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleSaveRoute(route.id)}
                        className={`min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          isSaved
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Bookmark className={`w-3.5 h-3.5 ${isSaved ? 'fill-current' : ''}`} />
                        {isSaved
                          ? lang === 'te'
                            ? 'సేవ్ అయింది'
                            : 'Saved'
                          : lang === 'te'
                            ? 'సేవ్ చేయి'
                            : 'Save Route'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrRoute(route)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        {t.qrCard}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyRouteLink(route)}
                        aria-label={
                          lang === 'te'
                            ? `రూట్ ${route.code} లింక్ కాపీ చేయండి`
                            : `Copy link for route ${route.code}`
                        }
                        className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          copiedRouteId === route.id
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {copiedRouteId === route.id ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            {lang === 'te' ? 'కాపీ అయింది' : 'Copied'}
                          </>
                        ) : (
                          <>
                            <Link2 className="w-3.5 h-3.5" />
                            {lang === 'te' ? 'లింక్' : 'Copy link'}
                          </>
                        )}
                      </button>
                      {onCompareRoute && (() => {
                        const slot =
                          compareRouteIds[0] === route.id
                            ? 'A'
                            : compareRouteIds[1] === route.id
                              ? 'B'
                              : null;
                        return (
                          <button
                            type="button"
                            onClick={() => onCompareRoute(route.id)}
                            className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              slot === 'A'
                                ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-300 dark:border-red-800'
                                : slot === 'B'
                                  ? 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-800'
                                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            <GitCompareArrows className="w-3.5 h-3.5" />
                            {slot
                              ? lang === 'te'
                                ? `పోలిక (${slot})`
                                : `Compare (${slot})`
                              : lang === 'te'
                                ? 'పోల్చండి'
                                : 'Compare'}
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => onTrackRoute(route.id)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        {t.viewOnMap}
                      </button>
                    </div>
                  </div>

                  {/* Corridor Live Metrics + Estimated APSRTC Fare */}
                  <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-slate-400">
                    <span>
                      {lang === 'te' ? 'లైవ్ బస్సులు:' : 'Live:'}{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        {routeBuses.length}
                      </strong>
                    </span>
                    {avgSpeed !== null && (
                      <span>
                        {lang === 'te' ? 'సగటు వేగం:' : 'Avg:'}{' '}
                        <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                          {avgSpeed} km/h
                        </strong>
                      </span>
                    )}
                    {nextArrival !== null && (
                      <span>
                        {lang === 'te' ? 'దగ్గరి ETA:' : 'Next ETA:'}{' '}
                        <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                          {formatEta(nextArrival)}
                        </strong>
                      </span>
                    )}
                    <span>
                      {t.estimatedFare}:{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        ₹{fare.ordinary} / ₹{fare.metroExpress} / ₹{fare.ac}
                      </strong>
                      <span className="ml-1 text-[11px] text-slate-500 dark:text-slate-500">
                        ({lang === 'te' ? 'ఆర్డినరీ/మెట్రో/AC' : 'Ord/Met/AC'})
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                      <span className="font-mono font-bold tabular-nums">{insights.onTimePct}%</span>{' '}
                      {t.onTime}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {lang === 'te' ? insights.peakCrowdLabelTe : insights.peakCrowdLabelEn}
                    </span>
                  </div>

                  {/* Lazy Mini-Map Corridor Path Preview */}
                  {previewRouteId === route.id && (
                    <div className="mt-3.5">
                      <RoutePathPreviewMap route={route} buses={routeBuses} isDarkMode={isDarkMode} lang={lang} />
                    </div>
                  )}

                  {/* Expandable Full-Day Route Timetable */}
                  {expandedTimetableId === route.id && (() => {
                    const tt = buildRouteTimetable({
                      serviceType: route.serviceType,
                      distanceKm: route.distanceKm,
                      activeVehicleCount: routeBuses.length,
                    });
                    return (
                      <div className="mt-4 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
                            <span>
                              {t.firstBus}: <strong className="font-mono text-slate-950 dark:text-white">{tt.firstBus}</strong>
                            </span>
                            <span>
                              {t.lastBus}: <strong className="font-mono text-slate-950 dark:text-white">{tt.lastBus}</strong>
                            </span>
                            <span>
                              {t.frequency}:{' '}
                              <strong className="font-mono text-teal-700 dark:text-teal-400">
                                {tt.isPeakNow ? `${tt.peakFreqMin}m` : `${tt.offPeakFreqMin}m`}
                              </strong>{' '}
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                ({tt.peakFreqMin}m peak / {tt.offPeakFreqMin}m off-peak)
                              </span>
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                            {tt.allSlotsCount} {lang === 'te' ? 'ట్రిప్పులు/రోజు' : 'trips/day'}
                          </span>
                        </div>

                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                            {t.upcomingDepartures} ({t.scheduledShort})
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {tt.upcomingDepartures.map((slot, i) => (
                              <span
                                key={`${slot}-${i}`}
                                className={`px-2.5 py-1 rounded-lg font-mono text-xs font-semibold tabular-nums border ${
                                  i === 0
                                    ? 'bg-red-600 text-white border-red-600'
                                    : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                }`}
                              >
                                {slot}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Stops on corridor */}
                  {route.stops.length > 0 && (() => {
                    const isStopsExpanded = expandedStopsRouteIds.has(route.id);
                    const visibleStops = isStopsExpanded ? route.stops : route.stops.slice(0, 9);
                    return (
                    <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                      <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2">
                        {visibleStops.map((stop, idx) => {
                          const watch = watchedStops.find(
                            (w) => w.routeId === route.id && w.stopId === stop.id && w.enabled
                          );
                          const isWatched = isSaved && Boolean(watch);
                          const stopLeadMin = watch
                            ? Math.max(1, Math.round(watch.thresholdSeconds / 60))
                            : leadMin;
                          return (
                            <li
                              key={stop.id}
                              className="flex items-center justify-between gap-2 text-xs py-1"
                            >
                              <div className="flex items-baseline gap-2 min-w-0">
                                <span className="font-mono text-[11px] font-semibold text-slate-400 dark:text-slate-500 tabular-nums w-6 shrink-0">
                                  {String(idx + 1).padStart(2, '0')}.
                                </span>
                                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                                  {stop.name}
                                </span>
                              </div>

                              <button
                                type="button"
                                onClick={() => onToggleWatchStop(route.id, stop.id)}
                                className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 text-[11px] font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                                  isWatched
                                    ? 'bg-red-600 text-white hover:bg-red-700'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                                }`}
                              >
                                {isWatched ? (
                                  <>
                                    <BellRing className="w-3 h-3" />
                                    ≤ {stopLeadMin}m
                                  </>
                                ) : (
                                  <>
                                    <Bell className="w-3 h-3" />
                                    {lang === 'te' ? `≤ ${stopLeadMin}ని` : `Notify ≤ ${stopLeadMin}m`}
                                  </>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                      {route.stops.length > 9 && (
                        <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {lang === 'te'
                              ? `${visibleStops.length}/${route.stops.length} స్టాప్‌లు చూపబడుతున్నాయి`
                              : `Showing ${visibleStops.length} of ${route.stops.length} stops`}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleToggleExpandStops(route.id)}
                            aria-expanded={isStopsExpanded}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                          >
                            {isStopsExpanded ? (
                              <>
                                <ChevronUp className="w-3.5 h-3.5" />
                                {lang === 'te' ? 'తక్కువ చూపు' : 'Show fewer'}
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3.5 h-3.5" />
                                {lang === 'te'
                                  ? `మొత్తం ${route.stops.length} స్టాప్‌లు చూపు`
                                  : `Expand all ${route.stops.length} stops`}
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                    );
                  })()}
                </article>
              );
            })}
          </div>
        )
      ) : (
        /* Visakhapatnam APSRTC Stops Directory */
        <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          {filteredStops.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {lang === 'te' ? 'సరిపోయే స్టాప్‌లు లేవు' : 'No matching APSRTC stops'}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {lang === 'te'
                  ? 'మద్దిలపాలెం, ద్వారక, గాజువాక, NAD లేదా సింహాచలం వెతకండి.'
                  : 'Try searching for Maddilapalem, Dwaraka, Gajuwaka, NAD, or Simhachalam.'}
              </p>
              {(query.trim() || stopFilterMode !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setStopFilterMode('all');
                  }}
                  className="mt-3 min-h-[36px] px-3.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold cursor-pointer"
                >
                  {lang === 'te' ? 'అన్ని స్టాప్‌లు చూపించు' : 'Show all stops'}
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredStops.map((stop) => {
                const isFav = favouriteStopIds.includes(stop.id);
                const routesAtStop = stopMeta.routeCountMap.get(stop.id) ?? 0;
                const isLiveStop = stopMeta.liveStopIds.has(stop.id);
                return (
                  <div
                    key={stop.id}
                    className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {stop.name}
                        </p>
                        {isLiveStop && (
                          <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                            ● {t.liveBadge}
                          </span>
                        )}
                        {routesAtStop >= 3 && (
                          <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {routesAtStop} {lang === 'te' ? 'రూట్లు' : 'routes'}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {stop.id} · {stop.position.lat.toFixed(4)}, {stop.position.lng.toFixed(4)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {onToggleFavouriteStop && (
                        <button
                          type="button"
                          onClick={() => onToggleFavouriteStop(stop.id)}
                          aria-label={isFav ? t.removeFavourite : t.addFavourite}
                          className={`min-h-[42px] min-w-[42px] rounded-xl border flex items-center justify-center cursor-pointer transition-colors ${
                            isFav
                              ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/40 text-amber-500'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                          }`}
                        >
                          <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onLocateStop(stop)}
                        className="min-h-[42px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        {lang === 'te' ? 'సమయాలు & మ్యాప్' : 'Arrivals & Map'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <QrTimetableCard
        route={qrRoute}
        lang={lang}
        onClose={() => setQrRoute(null)}
      />
    </section>
  );
}

