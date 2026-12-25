import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  Clock,
  Compass,
  Download,
  List,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  Search,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { type AppLanguage, getDirectionLabel, getStrings } from '../shared/i18n.ts';
import type {
  BusStop,
  BusTelemetry,
  CrowdReport,
  SearchHistoryCategory,
  SearchHistoryItem,
  TransitRoute,
} from '../shared/types.ts';
import { getRouteCorridorAlias } from '../shared/routeAliases.ts';
import {
  formatEta,
  formatRelativeEpoch,
  getBusStatusMeta,
  getCrowdLabel,
} from '../utils/formatters.ts';
import { formatFreshnessAge } from '../utils/offlineCache.ts';
import {
  type VoiceSearchSession,
  isVoiceSearchSupported,
  startVoiceSearch,
} from '../utils/voiceSearch.ts';

interface FleetSidebarProps {
  buses: BusTelemetry[];
  allBuses?: BusTelemetry[];
  routes: TransitRoute[];
  stops?: BusStop[];
  selectedBusId: string | null;
  searchQuery: string;
  routeFilterId: string;
  savedRouteIds: string[];
  favouriteStopIds?: string[];
  onlySaved: boolean;
  lang: AppLanguage;
  isLoading?: boolean;
  fullPageMode?: boolean;
  searchHistory?: SearchHistoryItem[];
  crowdReportsByBusId?: Record<string, CrowdReport>;
  onSearchChange: (q: string) => void;
  onSaveSearch?: (query: string, category: SearchHistoryCategory, summary: string) => void;
  onRemoveSearchHistory?: (id: string) => void;
  onClearSearchHistory?: () => void;
  onOpenAiAssistant?: () => void;
  onOpenNearMe?: () => void;
  onSelectStop?: (stop: BusStop) => void;
  onToggleSaveRoute?: (routeId: string) => void;
  onFollowBus?: (routeCode: string, busId: string) => void;
  onRouteFilterChange: (routeId: string) => void;
  onToggleOnlySaved: () => void;
  onSelectBus: (busId: string) => void;
}

export function FleetSidebar({
  buses,
  allBuses,
  routes,
  stops = [],
  selectedBusId,
  searchQuery,
  routeFilterId,
  savedRouteIds,
  favouriteStopIds = [],
  onlySaved,
  lang,
  isLoading = false,
  fullPageMode = false,
  searchHistory = [],
  crowdReportsByBusId = {},
  onSearchChange,
  onSaveSearch,
  onRemoveSearchHistory,
  onClearSearchHistory,
  onOpenAiAssistant,
  onOpenNearMe,
  onSelectStop,
  onToggleSaveRoute,
  onFollowBus,
  onRouteFilterChange,
  onToggleOnlySaved,
  onSelectBus,
}: FleetSidebarProps) {
  const t = getStrings(lang);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const voiceSessionRef = useRef<VoiceSearchSession | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [liveOnly, setLiveOnly] = useState(false);
  const [delayedOnly, setDelayedOnly] = useState(false);
  const [seatsOnly, setSeatsOnly] = useState(false);
  const [compactMode, setCompactMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('busbro_fleet_compact_v1') === '1';
    } catch {
      return false;
    }
  });
  const [sortBy, setSortBy] = useState<'default' | 'eta' | 'speed' | 'delay'>('default');

  useEffect(() => {
    try {
      window.localStorage.setItem('busbro_fleet_compact_v1', compactMode ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [compactMode]);
  const micSupported = isVoiceSearchSupported();
  const poolBuses = allBuses ?? buses;
  const quickRoutes = routes.filter((r) => r.activeVehicleCount > 0).slice(0, 8);

  useEffect(() => {
    return () => {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
    };
  }, []);

  const handleToggleMic = () => {
    if (isListening) {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      setIsListening(false);
      return;
    }
    setIsListening(true);
    const session = startVoiceSearch({
      lang,
      onResult: (transcript) => {
        onSearchChange(transcript);
        if (onSaveSearch && transcript.trim().length >= 2) {
          onSaveSearch(transcript.trim(), 'bus', 'Voice search');
        }
      },
      onError: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
      },
      onEnd: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
      },
    });
    if (!session) setIsListening(false);
    else voiceSessionRef.current = session;
  };

  const displayedBuses = useMemo(() => {
    let filtered = buses;
    if (liveOnly) filtered = filtered.filter((b) => b.dataSource === 'live');
    if (delayedOnly) filtered = filtered.filter((b) => b.delayMinutes > 0 || b.status === 'delayed');
    if (seatsOnly) filtered = filtered.filter((b) => crowdReportsByBusId[b.id]?.level === 'seats');
    if (sortBy === 'default') return filtered;
    const copy = [...filtered];
    copy.sort((a, b) => {
      if (sortBy === 'eta') {
        const ae = a.etaSeconds ?? Number.POSITIVE_INFINITY;
        const be = b.etaSeconds ?? Number.POSITIVE_INFINITY;
        return ae - be;
      }
      if (sortBy === 'speed') {
        return (b.speedKmh ?? -1) - (a.speedKmh ?? -1);
      }
      return (b.delayMinutes ?? 0) - (a.delayMinutes ?? 0);
    });
    return copy;
  }, [buses, liveOnly, delayedOnly, seatsOnly, crowdReportsByBusId, sortBy]);

  const liveCountInCurrent = useMemo(
    () => buses.filter((b) => b.dataSource === 'live').length,
    [buses]
  );
  const delayedCountInCurrent = useMemo(
    () => buses.filter((b) => b.delayMinutes > 0 || b.status === 'delayed').length,
    [buses]
  );
  const seatsCountInCurrent = useMemo(
    () => buses.filter((b) => crowdReportsByBusId[b.id]?.level === 'seats').length,
    [buses, crowdReportsByBusId]
  );

  const visibleRows = fullPageMode ? displayedBuses.slice(0, 120) : displayedBuses.slice(0, 80);
  const recentBusSearches = searchHistory.filter((h) => h.category !== 'ai').slice(0, 6);

  const handleExportCsv = () => {
    if (displayedBuses.length === 0) return;
    const esc = (val: string | number | null | undefined) => {
      const s = val === null || val === undefined ? '' : String(val);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = [
      'Fleet Number',
      'Route',
      'Destination',
      'Source',
      'Next Stop',
      'ETA (s)',
      'Speed (km/h)',
      'Delay (min)',
      'Lat',
      'Lng',
    ].join(',');
    const rows = displayedBuses.map((b) =>
      [
        esc(b.fleetNumber),
        esc(b.routeCode),
        esc(b.destination),
        esc(b.dataSource),
        esc(b.nextStopName),
        esc(b.etaSeconds),
        esc(b.speedKmh),
        esc(b.delayMinutes),
        esc(b.position.lat.toFixed(5)),
        esc(b.position.lng.toFixed(5)),
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `busbro-vizag-fleet-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const favouriteRoutes = routes.filter((r) => savedRouteIds.includes(r.id));
  const favouriteStops = stops.filter((s) => favouriteStopIds.includes(s.id));
  const hasFavourites = favouriteRoutes.length > 0 || favouriteStops.length > 0;

  const commitCurrentSearch = () => {
    const clean = searchQuery.trim();
    if (clean.length >= 2 && onSaveSearch) {
      onSaveSearch(clean, 'bus', `${buses.length} buses matched`);
    }
  };

  return (
    <aside
      aria-label="Live APSRTC Visakhapatnam bus fleet"
      className={
        fullPageMode
          ? 'w-full max-w-6xl mx-auto px-4 lg:px-6 py-6'
          : 'w-full lg:w-[390px] xl:w-[415px] shrink-0 bg-white dark:bg-[#14181F] border-r border-slate-200 dark:border-slate-800 flex flex-col min-h-0'
      }
    >
      <div
        className={
          fullPageMode
            ? 'bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden'
            : 'flex flex-col flex-1 min-h-0'
        }
      >
        {/* Pinned Favourites Status Strip right at the top */}
        {hasFavourites && (
          <div className="px-4 py-3 bg-amber-50/75 dark:bg-amber-950/25 border-b border-amber-200/80 dark:border-amber-900/50 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900 dark:text-amber-300">
                <Star className="w-3.5 h-3.5 fill-current" />
                {t.favourites} ({favouriteRoutes.length + favouriteStops.length})
              </span>
              {favouriteRoutes.length > 0 && (
                <button
                  type="button"
                  onClick={onToggleOnlySaved}
                  className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:underline cursor-pointer"
                >
                  {onlySaved ? t.allVizag : t.savedOnly}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 busbro-scroll">
              {favouriteRoutes.map((route) => {
                const routeBuses = poolBuses.filter((b) => b.routeId === route.id);
                const liveCount = routeBuses.filter((b) => b.dataSource === 'live').length;
                const active = routeFilterId === route.id && !onlySaved;
                return (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => onRouteFilterChange(route.id)}
                    className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-semibold border whitespace-nowrap shrink-0 cursor-pointer transition-colors flex items-center gap-1.5 ${
                      active
                        ? 'bg-slate-900 dark:bg-teal-600 text-white border-slate-900 dark:border-teal-500'
                        : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border-amber-200 dark:border-slate-700 hover:bg-amber-100/70 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="font-mono font-bold text-teal-700 dark:text-teal-400">
                      {route.code}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {routeBuses.length > 0
                        ? `${routeBuses.length} ${liveCount > 0 ? t.liveBadge : t.scheduledShort}`
                        : '0'}
                    </span>
                  </button>
                );
              })}

              {favouriteStops.map((stop) => (
                <button
                  key={stop.id}
                  type="button"
                  onClick={() => onSelectStop?.(stop)}
                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-amber-200 dark:border-slate-700 hover:bg-amber-100/70 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5"
                >
                  <MapPin className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                  <span className="max-w-[130px] truncate">{stop.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Filter & Search Controls */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3 bg-white dark:bg-[#14181F]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              {t.vizagLiveBuses}
            </h2>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {displayedBuses.length} {t.vehicles}
              </span>
              {onOpenNearMe && (
                <button
                  type="button"
                  onClick={onOpenNearMe}
                  className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <MapPin className="w-3 h-3" />
                  {t.stopsNearMe}
                </button>
              )}
              {onOpenAiAssistant && (
                <button
                  type="button"
                  onClick={onOpenAiAssistant}
                  className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3 h-3" />
                  {t.askAi}
                </button>
              )}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              commitCurrentSearch();
            }}
            className="relative"
          >
            <Search
              aria-hidden="true"
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onBlur={commitCurrentSearch}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchPlaceholder}
              className={`w-full h-11 pl-9 text-sm text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-red-500 focus:border-red-500 ${
                micSupported ? 'pr-16' : 'pr-9'
              }`}
            />
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {!searchQuery && (
                <kbd
                  aria-hidden="true"
                  className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-400 dark:text-slate-500 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded pointer-events-none"
                >
                  /
                </kbd>
              )}
              {micSupported && (
                <button
                  type="button"
                  onClick={handleToggleMic}
                  aria-label={
                    isListening
                      ? lang === 'te'
                        ? 'వాయిస్ సెర్చ్ ఆపండి'
                        : 'Stop voice search'
                      : lang === 'te'
                        ? 'వాయిస్ ద్వారా వెతకండి'
                        : 'Voice search'
                  }
                  title={
                    isListening
                      ? lang === 'te'
                        ? 'వాయిస్ ఆపండి'
                        : 'Stop listening'
                      : lang === 'te'
                        ? 'వాయిస్ సెర్చ్'
                        : 'Voice search'
                  }
                  className={`w-7 h-7 inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                    isListening
                      ? 'bg-red-600 text-white animate-pulse'
                      : 'text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/80 dark:hover:bg-slate-800'
                  }`}
                >
                  {isListening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
          </form>

          {/* Route Filter Dropdown + Quick Route Buttons */}
          <div className="flex items-center gap-2">
            <select
              aria-label={t.routeFilter}
              value={onlySaved ? 'all' : routeFilterId}
              onChange={(e) => onRouteFilterChange(e.target.value)}
              className="flex-1 min-h-[42px] px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
            >
              <option value="all">
                {t.allVizag} ({routes.length} {t.vizagRoutes})
              </option>
              {routes.slice(0, 120).map((route) => (
                <option key={route.id} value={route.id}>
                  {route.code} · {route.name}
                  {route.activeVehicleCount > 0 ? ` (${route.activeVehicleCount})` : ''}
                </option>
              ))}
            </select>

            {savedRouteIds.length > 0 && (
              <button
                type="button"
                onClick={onToggleOnlySaved}
                className={`min-h-[42px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  onlySaved
                    ? 'bg-amber-500 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Star className={`w-3.5 h-3.5 ${onlySaved ? 'fill-current' : ''}`} />
                {t.savedOnly}
              </button>
            )}
          </div>

          {/* Live Only Toggle, Sort Selector & CSV Export */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLiveOnly((prev) => !prev)}
              aria-pressed={liveOnly}
              className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                liveOnly
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full ${liveOnly ? 'bg-white' : 'bg-emerald-500'}`}
              />
              {lang === 'te' ? 'లైవ్ మాత్రమే' : 'Live only'} ({liveCountInCurrent})
            </button>

            <button
              type="button"
              onClick={() => setDelayedOnly((prev) => !prev)}
              aria-pressed={delayedOnly}
              className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                delayedOnly
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full ${delayedOnly ? 'bg-white' : 'bg-amber-500'}`}
              />
              {lang === 'te' ? 'ఆలస్యం' : 'Delayed'} ({delayedCountInCurrent})
            </button>

            {seatsCountInCurrent > 0 && (
              <button
                type="button"
                onClick={() => setSeatsOnly((prev) => !prev)}
                aria-pressed={seatsOnly}
                className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  seatsOnly
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full ${seatsOnly ? 'bg-white' : 'bg-teal-500'}`}
                />
                {lang === 'te' ? 'సీట్లు ఖాళీ' : 'Seats'} ({seatsCountInCurrent})
              </button>
            )}

            <select
              aria-label={lang === 'te' ? 'బస్సులను క్రమబద్ధీకరించండి' : 'Sort fleet buses'}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'default' | 'eta' | 'speed' | 'delay')}
              className="min-h-[34px] px-2 text-[11px] font-semibold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500"
            >
              <option value="default">{lang === 'te' ? 'డిఫాల్ట్' : 'Sort: Default'}</option>
              <option value="eta">{lang === 'te' ? 'త్వరగా చేరేవి' : 'Soonest ETA'}</option>
              <option value="speed">{lang === 'te' ? 'వేగవంతమైనవి' : 'Fastest'}</option>
              <option value="delay">{lang === 'te' ? 'ఆలస్యమైనవి' : 'Delayed first'}</option>
            </select>

            <button
              type="button"
              onClick={() => setCompactMode((prev) => !prev)}
              aria-pressed={compactMode}
              title={compactMode ? (lang === 'te' ? 'సాధారణ వీక్షణ' : 'Comfort view') : (lang === 'te' ? 'కాంపాక్ట్ వీక్షణ' : 'Compact view')}
              aria-label={compactMode ? (lang === 'te' ? 'సాధారణ వీక్షణ' : 'Switch to comfort view') : (lang === 'te' ? 'కాంపాక్ట్ వీక్షణ' : 'Switch to compact view')}
              className={`min-h-[34px] inline-flex items-center gap-1 px-2 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                compactMode
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                  : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {compactMode ? <AlignJustify className="w-3 h-3" /> : <List className="w-3 h-3" />}
              {lang === 'te' ? 'కాంపాక్ట్' : 'Compact'}
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={displayedBuses.length === 0}
              title={lang === 'te' ? 'CSV డౌన్‌లోడ్ చేయండి' : 'Export current fleet view as CSV'}
              className="min-h-[34px] ml-auto inline-flex items-center gap-1 px-2.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
            >
              <Download className="w-3 h-3" />
              CSV
            </button>
          </div>

          {(searchQuery.trim().length > 0 ||
            routeFilterId !== 'all' ||
            onlySaved ||
            liveOnly ||
            delayedOnly ||
            seatsOnly ||
            sortBy !== 'default') && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  onRouteFilterChange('all');
                  setLiveOnly(false);
                  setDelayedOnly(false);
                  setSeatsOnly(false);
                  setSortBy('default');
                  if (onlySaved) onToggleOnlySaved();
                }}
                className="text-[11px] font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
              >
                {t.resetFilters}
              </button>
            </div>
          )}

          {/* Saved Search History Strip */}
          {recentBusSearches.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Clock className="w-3 h-3" />
                  {t.recentSearches}
                </span>
                {onClearSearchHistory && (
                  <button
                    type="button"
                    onClick={onClearSearchHistory}
                    className="text-[11px] font-medium text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {t.clear}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 busbro-scroll">
                {recentBusSearches.map((item) => (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1 pl-2 pr-1 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 rounded-md shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => onSearchChange(item.query)}
                      className="hover:text-red-600 dark:hover:text-red-400 cursor-pointer max-w-[130px] truncate"
                      title={item.resultSummary || item.query}
                    >
                      {item.query}
                    </button>
                    {onRemoveSearchHistory && (
                      <button
                        type="button"
                        onClick={() => onRemoveSearchHistory(item.id)}
                        aria-label={`Remove ${item.query}`}
                        className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Quick Route Number Buttons */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 busbro-scroll">
            <button
              type="button"
              onClick={() => onRouteFilterChange('all')}
              className={`min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                routeFilterId === 'all' && !onlySaved
                  ? 'bg-slate-900 dark:bg-teal-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {t.allVizag}
            </button>
            {quickRoutes.map((route) => {
              const active = routeFilterId === route.id && !onlySaved;
              return (
                <button
                  key={route.id}
                  type="button"
                  onClick={() => onRouteFilterChange(route.id)}
                  title={route.name}
                  className={`min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-slate-900 dark:bg-teal-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: route.color }}
                  />
                  {route.code}
                </button>
              );
            })}
          </div>
        </div>

        {/* Loading / Empty / Populated States */}
        {isLoading && buses.length === 0 ? (
          <div className="p-5 space-y-3">
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="h-16 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse"
              />
            ))}
          </div>
        ) : displayedBuses.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              {t.noBusesMatch}
            </p>
            <button
              type="button"
              onClick={() => {
                onSearchChange('');
                onRouteFilterChange('all');
                setLiveOnly(false);
                setSortBy('default');
              }}
              className="mt-3 min-h-[44px] px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-xl transition-colors cursor-pointer"
            >
              {t.resetFilters}
            </button>
          </div>
        ) : fullPageMode ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-4">Vehicle &amp; Route</th>
                  <th className="py-3 px-4">Direction</th>
                  <th className="py-3 px-4">Source</th>
                  <th className="py-3 px-4">{t.nextStop}</th>
                  <th className="py-3 px-4 text-right">ETA</th>
                  <th className="py-3 px-4 text-right">Speed</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {visibleRows.map((bus) => {
                  const isSelected = bus.id === selectedBusId;
                  const dirLabel = getDirectionLabel(bus.heading, bus.destination, lang);
                  const isLive = bus.dataSource === 'live';
                  const matchedRoute = routes.find((r) => r.id === bus.routeId);
                  const alias = matchedRoute ? getRouteCorridorAlias(matchedRoute) : null;
                  const fixMs = bus.fixTimestampEpoch ? bus.fixTimestampEpoch * 1000 : bus.lastUpdated;
                  const freshness = formatFreshnessAge(fixMs, Date.now(), lang);
                  const freshnessToneClass =
                    freshness.tone === 'fresh'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : freshness.tone === 'aging'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-500 dark:text-slate-400';
                  return (
                    <tr
                      key={bus.id}
                      onClick={() => onSelectBus(bus.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-red-50/70 dark:bg-red-950/25'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: bus.routeColor }}
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white font-mono text-xs flex items-center gap-1.5">
                              <span>{bus.fleetNumber} · {bus.routeCode}</span>
                              {alias && (
                                <span className="text-[10px] font-normal text-teal-700 dark:text-teal-400">
                                  ({alias.popularNumbers.slice(0, 2).join('/')})
                                </span>
                              )}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                              {bus.routeName}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300 max-w-[180px] truncate">
                        {dirLabel}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className={`font-semibold ${
                              isLive
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {isLive ? `● ${t.liveBadge}` : t.scheduledNotLive}
                          </span>
                          <span className={`font-mono text-[10px] tabular-nums ${freshnessToneClass}`}>
                            {freshness.label || formatRelativeEpoch(bus.fixTimestampEpoch)}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-800 dark:text-slate-200 max-w-[160px] truncate">
                        {bus.nextStopName}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {formatEta(bus.etaSeconds)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {bus.speedKmh !== null ? `${bus.speedKmh} km/h` : '—'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectBus(bus.id);
                            }}
                            className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            {t.mapTab}
                          </button>
                          {onFollowBus && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onFollowBus(bus.routeCode, bus.id);
                              }}
                              className="px-2.5 py-1 rounded-md bg-teal-700 text-white text-xs font-semibold hover:bg-teal-600 cursor-pointer whitespace-nowrap"
                            >
                              {t.followBus}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 busbro-scroll">
            {visibleRows.map((bus) => {
              const isSelected = bus.id === selectedBusId;
              const statusMeta = getBusStatusMeta(bus.status, bus.delayMinutes);
              const isSaved = savedRouteIds.includes(bus.routeId);
              const isLive = bus.dataSource === 'live';
              const dirLabel = getDirectionLabel(bus.heading, bus.destination, lang);

              return (
                <div
                  key={bus.id}
                  onClick={() => onSelectBus(bus.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectBus(bus.id);
                    }
                  }}
                  className={`w-full text-left ${compactMode ? 'px-3.5 py-2' : 'px-4 py-3.5'} transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 ${
                    isSelected
                      ? 'bg-red-50/75 dark:bg-red-950/25'
                      : 'bg-white dark:bg-[#14181F] hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: bus.routeColor }}
                        />
                        <span className="font-display text-sm font-bold text-slate-950 dark:text-white truncate">
                          {bus.routeCode} · {bus.fleetNumber}
                        </span>
                        <span
                          className={`text-[10px] font-semibold ${
                            isLive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {isLive ? `● ${t.liveBadge}` : t.scheduledShort}
                        </span>
                        {crowdReportsByBusId[bus.id] && (() => {
                          const cm = getCrowdLabel(crowdReportsByBusId[bus.id].level, lang);
                          return (
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${cm.badgeClass}`}
                            >
                              {cm.label}
                            </span>
                          );
                        })()}
                      </div>

                      {/* Clear Direction Label + Popular Vizag Corridor Hint */}
                      {!compactMode && (
                        <p className="mt-0.5 text-xs font-medium text-teal-800 dark:text-teal-300 flex items-center gap-1 truncate">
                          <Compass className="w-3 h-3 shrink-0" />
                          <span className="truncate">{dirLabel}</span>
                          {(() => {
                            const matchedRoute = routes.find((r) => r.id === bus.routeId);
                            const alias = matchedRoute ? getRouteCorridorAlias(matchedRoute) : null;
                            if (!alias) return null;
                            return (
                              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                                · {alias.popularNumbers.slice(0, 2).join('/')}
                              </span>
                            );
                          })()}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right">
                        <p className="font-mono text-sm font-semibold tabular-nums text-slate-950 dark:text-white">
                          {formatEta(bus.etaSeconds)}
                        </p>
                        {!compactMode && (
                          <p className={`text-[11px] whitespace-nowrap ${statusMeta.textClass}`}>
                            {statusMeta.label}
                          </p>
                        )}
                      </div>
                      {onToggleSaveRoute && bus.routeId !== 'unmatched-apsrtc' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleSaveRoute(bus.routeId);
                          }}
                          aria-label={isSaved ? t.removeFavourite : t.addFavourite}
                          className={`${compactMode ? 'min-h-[30px] min-w-[30px]' : 'min-h-[38px] min-w-[38px]'} rounded-lg flex items-center justify-center cursor-pointer transition-colors ${
                            isSaved
                              ? 'text-amber-500 bg-amber-50 dark:bg-amber-500/15'
                              : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <Star className={`${compactMode ? 'w-3.5 h-3.5' : 'w-4 h-4'} ${isSaved ? 'fill-current' : ''}`} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className={`${compactMode ? 'mt-1 text-[11px]' : 'mt-2 text-xs'} flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400`}>
                    <span className="truncate">
                      {t.nextStop}:{' '}
                      <strong className="font-medium text-slate-800 dark:text-slate-200">
                        {bus.nextStopName}
                      </strong>
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {(() => {
                        const fixMs = bus.fixTimestampEpoch ? bus.fixTimestampEpoch * 1000 : bus.lastUpdated;
                        const freshness = formatFreshnessAge(fixMs, Date.now(), lang);
                        const toneClass =
                          freshness.tone === 'fresh'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : freshness.tone === 'aging'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400';
                        return (
                          <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                            {bus.speedKmh !== null ? `${bus.speedKmh} km/h` : 'GPS'} ·{' '}
                            <span className={toneClass}>
                              {freshness.label || formatRelativeEpoch(bus.fixTimestampEpoch)}
                            </span>
                          </span>
                        );
                      })()}
                      {onFollowBus && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onFollowBus(bus.routeCode, bus.id);
                          }}
                          className="min-h-[32px] px-2.5 rounded-lg bg-teal-700 hover:bg-teal-600 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Navigation className="w-3 h-3" />
                          {t.followBus}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {displayedBuses.length > visibleRows.length && (
              <p className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 text-center bg-slate-50 dark:bg-slate-900/50">
                Showing {visibleRows.length} of {displayedBuses.length} buses
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
