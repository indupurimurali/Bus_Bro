import { Activity, AlertTriangle, Clock, Gauge, Radio } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { computeTransitIntelligence } from '../shared/transitIntelligence.ts';
import {
  fetchIntelligenceHistory,
  fetchTransitIntelligence,
} from '../services/busApiClient.ts';
import type { AppLanguage } from '../shared/i18n.ts';
import type {
  BusTelemetry,
  CorridorHealthStatus,
  IntelligenceHistoryPoint,
  TransitIntelligenceReport,
  TransitRoute,
} from '../shared/types.ts';

interface LiveReliabilityCardProps {
  routes: TransitRoute[];
  buses: BusTelemetry[];
  lang: AppLanguage;
  onTrackRoute: (routeId: string, busId?: string) => void;
}

type StatusFilter = 'attention' | 'all' | CorridorHealthStatus;

const STATUS_STYLE: Record<CorridorHealthStatus, { labelEn: string; labelTe: string; cls: string; bar: string }> = {
  smooth: {
    labelEn: 'Smooth',
    labelTe: 'సజావు',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
    bar: 'bg-emerald-500',
  },
  bunched: {
    labelEn: 'Bunched',
    labelTe: 'గుంపు',
    cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
    bar: 'bg-amber-500',
  },
  delayed: {
    labelEn: 'Delayed',
    labelTe: 'ఆలస్యం',
    cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900',
    bar: 'bg-red-500',
  },
  sparse: {
    labelEn: 'Sparse',
    labelTe: 'తక్కువ బస్సులు',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    bar: 'bg-slate-500',
  },
};

export function LiveReliabilityCard({
  routes,
  buses,
  lang,
  onTrackRoute,
}: LiveReliabilityCardProps) {
  const [serverReport, setServerReport] = useState<TransitIntelligenceReport | null>(null);
  const [historyPoints, setHistoryPoints] = useState<IntelligenceHistoryPoint[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('attention');

  useEffect(() => {
    let active = true;
    const load = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchTransitIntelligence()
        .then((res) => {
          if (active && res && res.totalActiveRoutes > 0) setServerReport(res);
        })
        .catch(() => {
          // Graceful local fallback below
        });
      fetchIntelligenceHistory()
        .then((pts) => {
          if (active && pts.length > 0) setHistoryPoints(pts);
        })
        .catch(() => {
          // Ignore optional history error
        });
    };
    const onVisibility = () => {
      if (!document.hidden) load();
    };
    load();
    const timer = window.setInterval(load, 25_000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const localFallback = useMemo(
    () => computeTransitIntelligence(routes, buses),
    [routes, buses]
  );

  const report = serverReport ?? localFallback;

  const visibleCorridors = useMemo(() => {
    let list = report.corridors;
    if (filter === 'attention') {
      const flagged = list.filter((c) => c.status !== 'smooth');
      list = flagged.length > 0 ? flagged : list;
    } else if (filter !== 'all') {
      list = list.filter((c) => c.status === filter);
    }
    return list.slice(0, 8);
  }, [report.corridors, filter]);

  if (report.totalActiveRoutes === 0) return null;

  const scoreTone =
    report.avgReliabilityScore >= 82
      ? 'text-emerald-600 dark:text-emerald-400'
      : report.avgReliabilityScore >= 65
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-red-600 dark:text-red-400';

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#14181F] overflow-hidden">
      <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-slate-950 dark:bg-slate-800 text-white flex items-center justify-center shrink-0">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white flex flex-wrap items-center gap-2">
              {lang === 'te' ? 'లైవ్ కారిడార్ విశ్వసనీయత' : 'Live Corridor Reliability'}
              <span className={`font-mono text-sm font-extrabold ${scoreTone}`}>
                {report.avgReliabilityScore}/100
              </span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
              <span className="inline-flex items-center gap-1">
                <Radio className="w-3 h-3 text-emerald-500" />
                {report.smoothCorridors} {lang === 'te' ? 'సజావు' : 'smooth'}
              </span>
              <span className="inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3 text-amber-500" />
                {report.bunchedCorridors} {lang === 'te' ? 'గుంపు' : 'bunched'} ({report.totalBunchingPairs})
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-red-500" />
                {report.delayedCorridors} {lang === 'te' ? 'ఆలస్యం' : 'delayed'}
              </span>
              <span>
                · {report.sparseCorridors} {lang === 'te' ? 'తక్కువ' : 'sparse'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg self-start lg:self-auto">
          {(
            [
              { id: 'attention', label: lang === 'te' ? 'దృష్టి' : 'Attention' },
              { id: 'bunched', label: lang === 'te' ? 'గుంపు' : 'Bunched' },
              { id: 'delayed', label: lang === 'te' ? 'ఆలస్యం' : 'Delayed' },
              { id: 'smooth', label: lang === 'te' ? 'సజావు' : 'Smooth' },
              { id: 'all', label: lang === 'te' ? 'అన్నీ' : 'All' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`min-h-[28px] px-2.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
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

      {historyPoints.length > 0 && (() => {
        const recent = historyPoints.slice(-48); // up to ~4h at 5m resolution (compact sparkline)
        const scores = recent.map((p) => p.avgReliabilityScore);
        const minScore = Math.max(0, Math.min(...scores) - 4);
        const maxScore = Math.min(100, Math.max(...scores) + 4);
        const span = Math.max(8, maxScore - minScore);
        const peakDelayed = Math.max(...recent.map((p) => p.delayedBuses));
        const W = 180;
        const H = 28;
        const pts =
          recent.length >= 2
            ? recent
                .map((p, idx) => {
                  const x = (idx / (recent.length - 1)) * W;
                  const y = H - ((p.avgReliabilityScore - minScore) / span) * (H - 4) - 2;
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(' ')
            : '';
        return (
          <div className="px-4 sm:px-5 py-2.5 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/40 flex flex-wrap items-center justify-between gap-3 text-[11px]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                {lang === 'te' ? '24గం ట్రెండ్' : '24h Trend'}
              </span>
              <span className="font-mono tabular-nums">
                {recent.length} {lang === 'te' ? 'నమూనాలు' : 'samples'}
              </span>
              <span className="font-mono tabular-nums">
                {lang === 'te' ? 'రేంజ్' : 'Range'}: {Math.min(...scores)}–{Math.max(...scores)}
              </span>
              <span className="font-mono tabular-nums text-amber-700 dark:text-amber-400">
                {lang === 'te' ? 'గరిష్ట ఆలస్యం' : 'Peak delayed'}: {peakDelayed}
              </span>
            </div>
            {pts ? (
              <svg
                width={W}
                height={H}
                viewBox={`0 0 ${W} ${H}`}
                aria-label={lang === 'te' ? '24 గంటల విశ్వసనీయత గ్రాఫ్' : '24 hour reliability trend'}
                className="overflow-visible shrink-0"
              >
                <polyline
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={pts}
                />
              </svg>
            ) : (
              <span className="text-slate-400 dark:text-slate-500">
                {lang === 'te' ? 'డేటా సేకరణ జరుగుతోంది…' : 'Collecting baseline…'}
              </span>
            )}
          </div>
        );
      })()}

      {visibleCorridors.length === 0 ? (
        <div className="px-5 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          {lang === 'te' ? 'ఈ ఫిల్టర్‌కు రూట్లు లేవు.' : 'No corridors match this filter right now.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-slate-100 dark:bg-slate-800">
          {visibleCorridors.map((c) => {
            const meta = STATUS_STYLE[c.status];
            return (
              <div
                key={c.routeId}
                className="bg-white dark:bg-[#14181F] px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="font-mono text-xs font-bold px-1.5 py-0.5 rounded text-white shrink-0"
                      style={{ backgroundColor: c.color || '#b91c1c' }}
                    >
                      {c.routeCode}
                    </span>
                    <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {c.routeName}
                    </span>
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${meta.cls}`}
                    >
                      {lang === 'te' ? meta.labelTe : meta.labelEn}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="w-20 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0">
                      <div
                        className={`h-full rounded-full ${meta.bar}`}
                        style={{ width: `${c.reliabilityScore}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200 shrink-0">
                      {c.reliabilityScore}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate flex items-center gap-2">
                      <span>
                        {c.observedHeadwayMin !== null
                          ? `${c.observedHeadwayMin}m vs ${c.scheduledHeadwayMin}m`
                          : `~${c.scheduledHeadwayMin}m sched`}
                      </span>
                      {c.avgSpeedKmh !== null && (
                        <span className="inline-flex items-center gap-0.5">
                          <Gauge className="w-3 h-3" />
                          {c.avgSpeedKmh}
                        </span>
                      )}
                      {c.bunchingPairs > 0 && (
                        <span className="text-amber-700 dark:text-amber-400 font-semibold">
                          {c.bunchingPairs} pair{c.bunchingPairs === 1 ? '' : 's'}
                        </span>
                      )}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onTrackRoute(c.routeId, c.sampleBusId ?? undefined)}
                  className="min-h-[30px] px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-[11px] font-semibold shrink-0 cursor-pointer transition-colors"
                >
                  {lang === 'te' ? 'ట్రాక్' : 'Track'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
