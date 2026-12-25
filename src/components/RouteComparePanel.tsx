import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Filter,
  GitCompareArrows,
  MapPin,
  Maximize2,
  X,
} from 'lucide-react';
import type { AppLanguage } from '../shared/i18n.ts';
import {
  type CompareWinner,
  ROUTE_COMPARE_COLORS,
  type SharedCompareStop,
  computeRouteComparison,
} from '../shared/routeCompare.ts';
import type { BusTelemetry, CrowdReport, TransitRoute } from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';

interface RouteComparePanelProps {
  routes: TransitRoute[];
  buses: BusTelemetry[];
  routeAId: string | null;
  routeBId: string | null;
  lang: AppLanguage;
  onlyComparedBuses: boolean;
  crowdReportsByBusId?: Record<string, CrowdReport>;
  onChangeRoutes: (next: [string | null, string | null]) => void;
  onToggleOnlyComparedBuses: () => void;
  onFitBoth: () => void;
  onSelectSharedStop: (stop: SharedCompareStop) => void;
  onClose: () => void;
}

function getStatusLabel(status: string, lang: AppLanguage): string {
  if (status === 'smooth') return lang === 'te' ? 'సజావు' : 'Smooth';
  if (status === 'bunched') return lang === 'te' ? 'గుంపు' : 'Bunched';
  if (status === 'delayed') return lang === 'te' ? 'ఆలస్యం' : 'Delayed';
  return lang === 'te' ? 'తక్కువ' : 'Sparse';
}

function MetricRow({
  label,
  valueA,
  valueB,
  winner,
}: {
  label: string;
  valueA: string;
  valueB: string;
  winner: CompareWinner;
}) {
  return (
    <tr className="border-t border-slate-100 dark:border-slate-800/80">
      <td className="py-1.5 pr-2 text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
        {label}
      </td>
      <td
        className={`py-1.5 px-2 text-right font-mono text-[11px] tabular-nums whitespace-nowrap ${
          winner === 'a'
            ? 'font-bold text-red-700 dark:text-red-300 bg-red-50/80 dark:bg-red-950/35 rounded-l'
            : 'font-semibold text-slate-800 dark:text-slate-200'
        }`}
      >
        {valueA}
      </td>
      <td
        className={`py-1.5 pl-2 pr-1 text-right font-mono text-[11px] tabular-nums whitespace-nowrap ${
          winner === 'b'
            ? 'font-bold text-sky-700 dark:text-sky-300 bg-sky-50/80 dark:bg-sky-950/35 rounded-r'
            : 'font-semibold text-slate-800 dark:text-slate-200'
        }`}
      >
        {valueB}
      </td>
    </tr>
  );
}

export function RouteComparePanel({
  routes,
  buses,
  routeAId,
  routeBId,
  lang,
  onlyComparedBuses,
  crowdReportsByBusId = {},
  onChangeRoutes,
  onToggleOnlyComparedBuses,
  onFitBoth,
  onSelectSharedStop,
  onClose,
}: RouteComparePanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  const sortedRoutes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const bus of buses) {
      counts.set(bus.routeId, (counts.get(bus.routeId) ?? 0) + 1);
    }
    return [...routes].sort((a, b) => {
      const ca = counts.get(a.id) ?? a.activeVehicleCount;
      const cb = counts.get(b.id) ?? b.activeVehicleCount;
      if (cb !== ca) return cb - ca;
      return a.code.localeCompare(b.code, undefined, { numeric: true });
    });
  }, [routes, buses]);

  const routeA = useMemo(
    () => routes.find((r) => r.id === routeAId) ?? null,
    [routes, routeAId]
  );
  const routeB = useMemo(
    () => routes.find((r) => r.id === routeBId) ?? null,
    [routes, routeBId]
  );

  const comparison = useMemo(() => {
    if (!routeA || !routeB) return null;
    return computeRouteComparison(routeA, routeB, buses, crowdReportsByBusId);
  }, [routeA, routeB, buses, crowdReportsByBusId]);

  const countsByRouteId = useMemo(() => {
    const map = new Map<string, { total: number; live: number }>();
    for (const bus of buses) {
      const prev = map.get(bus.routeId) ?? { total: 0, live: 0 };
      prev.total += 1;
      if (bus.dataSource === 'live') prev.live += 1;
      map.set(bus.routeId, prev);
    }
    return map;
  }, [buses]);

  const formatRouteOptionCount = (routeId: string, fallback: number): string => {
    const stats = countsByRouteId.get(routeId);
    if (!stats) {
      return fallback > 0 ? `${fallback} ${lang === 'te' ? 'బస్సులు' : 'active'}` : `0`;
    }
    if (stats.live > 0) {
      return `${stats.live} ${lang === 'te' ? 'లైవ్' : 'live'}`;
    }
    return `${stats.total} ${lang === 'te' ? 'షెడ్యూల్' : 'sched'}`;
  };

  return (
    <aside
      aria-label={
        lang === 'te' ? 'రెండు రూట్ల పోలిక' : 'Side-by-side route comparison'
      }
      className="absolute top-[102px] sm:top-[104px] left-3 z-[520] w-[calc(100vw-24px)] sm:w-[368px] max-h-[calc(100%-156px)] bg-white/98 dark:bg-[#14181F]/98 backdrop-blur-sm border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <GitCompareArrows className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
          <h2 className="font-display text-xs sm:text-sm font-bold text-slate-950 dark:text-white truncate">
            {lang === 'te' ? 'రూట్ల పోలిక (లైవ్ మ్యాప్)' : 'Compare Routes Live'}
          </h2>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapsed ? 'Expand comparison' : 'Collapse comparison'}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {collapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'te' ? 'పోలిక మూసివేయండి' : 'Close route comparison'}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="flex-1 overflow-y-auto busbro-scroll p-3.5 space-y-3">
          {/* Route A & B Pickers */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-1.5">
            <label className="min-w-0 space-y-1">
              <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: ROUTE_COMPARE_COLORS.a }}
                />
                {lang === 'te' ? 'రూట్ A' : 'Route A'}
              </span>
              <select
                value={routeAId ?? ''}
                onChange={(e) => onChangeRoutes([e.target.value || null, routeBId])}
                className="w-full h-9 px-2 text-xs font-semibold rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-red-500 truncate"
              >
                <option value="">{lang === 'te' ? 'ఎంచుకోండి' : 'Select route'}</option>
                {sortedRoutes.map((r) => (
                    <option key={r.id} value={r.id} disabled={r.id === routeBId}>
                      {r.code} ({formatRouteOptionCount(r.id, r.activeVehicleCount)}) · {r.origin} → {r.destination}
                    </option>
                  ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => onChangeRoutes([routeBId, routeAId])}
              title={lang === 'te' ? 'మార్చండి' : 'Swap Route A and B'}
              aria-label={lang === 'te' ? 'రూట్ A మరియు B మార్చండి' : 'Swap Route A and B'}
              className="h-9 w-8 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
            </button>

            <label className="min-w-0 space-y-1">
              <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: ROUTE_COMPARE_COLORS.b }}
                />
                {lang === 'te' ? 'రూట్ B' : 'Route B'}
              </span>
              <select
                value={routeBId ?? ''}
                onChange={(e) => onChangeRoutes([routeAId, e.target.value || null])}
                className="w-full h-9 px-2 text-xs font-semibold rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 truncate"
              >
                <option value="">{lang === 'te' ? 'ఎంచుకోండి' : 'Select route'}</option>
                {sortedRoutes.map((r) => (
                    <option key={r.id} value={r.id} disabled={r.id === routeAId}>
                      {r.code} ({formatRouteOptionCount(r.id, r.activeVehicleCount)}) · {r.origin} → {r.destination}
                    </option>
                  ))}
              </select>
            </label>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onFitBoth}
              disabled={!routeA && !routeB}
              className="flex-1 min-h-[32px] inline-flex items-center justify-center gap-1.5 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Maximize2 className="w-3 h-3" />
              {lang === 'te' ? 'రెండూ మ్యాప్‌లో ఫిట్' : 'Fit both'}
            </button>
            <button
              type="button"
              onClick={onToggleOnlyComparedBuses}
              aria-pressed={onlyComparedBuses}
              className={`flex-1 min-h-[32px] inline-flex items-center justify-center gap-1.5 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                onlyComparedBuses
                  ? 'bg-slate-900 dark:bg-red-600 text-white border-slate-900 dark:border-red-600'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Filter className="w-3 h-3" />
              {lang === 'te' ? 'ఈ బస్సులు మాత్రమే' : 'Only A & B buses'}
            </button>
          </div>

          {/* Side-by-side Metrics Table */}
          {comparison ? (
            <>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/60 px-2.5 py-2">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className="pb-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        {lang === 'te' ? 'వివరం' : 'Metric'}
                      </th>
                      <th className="pb-1.5 px-2 text-right text-[11px] font-mono font-bold text-red-600 dark:text-red-400">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-0.5 bg-red-600 inline-block" />
                          {comparison.a.route.code}
                        </span>
                      </th>
                      <th className="pb-1.5 pl-2 pr-1 text-right text-[11px] font-mono font-bold text-sky-600 dark:text-sky-400">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 border-t-2 border-dashed border-sky-600 inline-block" />
                          {comparison.b.route.code}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <MetricRow
                      label={
                        comparison.a.liveBuses > 0 || comparison.b.liveBuses > 0
                          ? lang === 'te'
                            ? 'లైవ్ బస్సులు'
                            : 'Live buses'
                          : lang === 'te'
                            ? 'షెడ్యూల్డ్ బస్సులు'
                            : 'Sched. buses'
                      }
                      valueA={
                        comparison.a.liveBuses > 0
                          ? `${comparison.a.liveBuses}/${comparison.a.activeBuses}`
                          : String(comparison.a.activeBuses)
                      }
                      valueB={
                        comparison.b.liveBuses > 0
                          ? `${comparison.b.liveBuses}/${comparison.b.activeBuses}`
                          : String(comparison.b.activeBuses)
                      }
                      winner={comparison.winner.moreLiveBuses}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'దగ్గరి ETA' : 'Next ETA'}
                      valueA={comparison.a.nextEtaSec !== null ? formatEta(comparison.a.nextEtaSec) : '—'}
                      valueB={comparison.b.nextEtaSec !== null ? formatEta(comparison.b.nextEtaSec) : '—'}
                      winner={comparison.winner.fasterEta}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'నమ్మకం' : 'Reliability'}
                      valueA={`${comparison.a.reliabilityScore}/100`}
                      valueB={`${comparison.b.reliabilityScore}/100`}
                      winner={comparison.winner.moreReliable}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'స్థితి' : 'Corridor'}
                      valueA={getStatusLabel(comparison.a.status, lang)}
                      valueB={getStatusLabel(comparison.b.status, lang)}
                      winner={comparison.winner.moreReliable}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'సగటు వేగం' : 'Avg speed'}
                      valueA={comparison.a.avgSpeedKmh !== null ? `${comparison.a.avgSpeedKmh} km/h` : '—'}
                      valueB={comparison.b.avgSpeedKmh !== null ? `${comparison.b.avgSpeedKmh} km/h` : '—'}
                      winner={comparison.winner.higherSpeed}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'సగటు ఆలస్యం' : 'Avg delay'}
                      valueA={comparison.a.activeBuses > 0 ? `${comparison.a.avgDelayMin}m` : '—'}
                      valueB={comparison.b.activeBuses > 0 ? `${comparison.b.avgDelayMin}m` : '—'}
                      winner={comparison.winner.lowerDelay}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'దూరం / స్టాప్‌లు' : 'Distance'}
                      valueA={`${comparison.a.distanceKm.toFixed(1)} km · ${comparison.a.stopCount}`}
                      valueB={`${comparison.b.distanceKm.toFixed(1)} km · ${comparison.b.stopCount}`}
                      winner={comparison.winner.shorterDistance}
                    />
                    <MetricRow
                      label={lang === 'te' ? 'ఫ్రీక్వెన్సీ' : 'Headway'}
                      valueA={`~${comparison.a.headwayMin}m`}
                      valueB={`~${comparison.b.headwayMin}m`}
                      winner="tie"
                    />
                    <MetricRow
                      label={lang === 'te' ? 'ఛార్జీ (Ord/Met)' : 'Fare (Ord/Met)'}
                      valueA={`₹${comparison.a.fareOrdinary}/₹${comparison.a.fareMetroExpress}`}
                      valueB={`₹${comparison.b.fareOrdinary}/₹${comparison.b.fareMetroExpress}`}
                      winner="tie"
                    />
                  </tbody>
                </table>
              </div>

              {/* Shared Interchange Stops */}
              <div className="space-y-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  {lang === 'te'
                    ? `ఉమ్మడి స్టాప్‌లు (${comparison.sharedStops.length})`
                    : `Shared stops (${comparison.sharedStops.length})`}
                </p>
                {comparison.sharedStops.length === 0 ? (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'te'
                      ? 'ఈ రెండు రూట్లకు ఉమ్మడి స్టాప్‌లు లేవు.'
                      : 'These two routes do not share overlapping stops.'}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {comparison.sharedStops.slice(0, 10).map((stop) => (
                      <button
                        key={stop.id}
                        type="button"
                        onClick={() => onSelectSharedStop(stop)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 border border-amber-200 dark:border-amber-800/70 text-[11px] font-medium text-amber-900 dark:text-amber-200 transition-colors cursor-pointer"
                      >
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[140px]">{stop.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
              {lang === 'te'
                ? 'మ్యాప్‌లో పక్కపక్కనే పోల్చడానికి రెండు APSRTC రూట్లను ఎంచుకోండి.'
                : 'Pick two APSRTC routes to overlay both corridors and compare live ETAs, speed, and shared stops.'}
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
