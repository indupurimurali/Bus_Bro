import {
  AlertTriangle,
  Bell,
  BellRing,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Crosshair,
  ExternalLink,
  Navigation,
  Share2,
  Star,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { type SvgReferenceLine, SvgAreaTrendChart } from './SvgCharts.tsx';
import { submitCrowdReport } from '../services/busApiClient.ts';
import { computeRouteBusSpacing } from '../shared/busSpacing.ts';
import { type AppLanguage, getDirectionLabel, getStrings } from '../shared/i18n.ts';
import { predictArrivalConfidence } from '../shared/rushHourPrediction.ts';
import { computeTransitIntelligence } from '../shared/transitIntelligence.ts';
import type { BusTelemetry, CrowdLevel, CrowdReport, RiderSignalReport } from '../shared/types.ts';
import { shareLiveTrip } from '../utils/shareTrip.ts';
import {
  buildBusUpcomingTeluguText,
  isSpeechSynthesisSupported,
  speakTelugu,
  stopSpeech,
} from '../utils/teluguSpeech.ts';
import {
  formatCompass,
  formatDistance,
  formatEta,
  formatRelativeEpoch,
  getBusStatusMeta,
} from '../utils/formatters.ts';

interface BusTelemetryInspectorProps {
  bus: BusTelemetry;
  lang: AppLanguage;
  isSavedRoute: boolean;
  watchedStopIds: string[];
  isFollowing: boolean;
  onClose: () => void;
  onToggleFollow: () => void;
  onToggleSaveRoute: (routeId: string) => void;
  onToggleWatchStop: (routeId: string, stopId: string) => void;
  onFlagAdvisory: (busId: string) => void;
  onStartNavigation?: (routeCode: string, busId?: string) => void;
  onSelectStopId?: (stopId: string) => void;
  onSelectBusId?: (busId: string) => void;
  allBuses?: BusTelemetry[];
  crowdReportsByBusId?: Record<string, CrowdReport>;
  riderSignals?: RiderSignalReport[];
  crowdReport?: CrowdReport | null;
  onCrowdReported?: (report: CrowdReport) => void;
  onShareFeedback?: (msg: string) => void;
}

interface SpeedChartPoint {
  index: number;
  label: string;
  fullTime: string;
  speedKmh: number;
  deltaKmh: number | null;
}

function formatSampleClock(iso: string, includeSeconds = true): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: false,
  });
}

function SpeedTelemetryChart({
  busId,
  samples,
  currentSpeedKmh,
  maxFleetSpeedKmh,
  color,
  lang,
}: {
  busId: string;
  samples: BusTelemetry['speedHistory'];
  currentSpeedKmh: number | null;
  maxFleetSpeedKmh: number | null;
  color: string;
  lang: AppLanguage;
}) {
  const recentSamples = useMemo(() => samples.slice(-15), [samples]);

  const chartData = useMemo<SpeedChartPoint[]>(
    () =>
      recentSamples.map((sample, idx) => {
        const prev = idx > 0 ? recentSamples[idx - 1].speedKmh : null;
        return {
          index: idx + 1,
          label: formatSampleClock(sample.timestamp, false),
          fullTime: formatSampleClock(sample.timestamp, true),
          speedKmh: Math.max(0, Math.round(sample.speedKmh)),
          deltaKmh: prev !== null ? Math.round(sample.speedKmh - prev) : null,
        };
      }),
    [recentSamples]
  );

  const stats = useMemo(() => {
    if (chartData.length === 0) return null;
    const speeds = chartData.map((d) => d.speedKmh);
    const sum = speeds.reduce((acc, v) => acc + v, 0);
    const avg = Math.round(sum / speeds.length);
    const peak = Math.max(...speeds);
    const min = Math.min(...speeds);
    const latest = speeds[speeds.length - 1];
    const lastDelta = chartData[chartData.length - 1]?.deltaKmh ?? null;
    return { avg, peak, min, latest, lastDelta };
  }, [chartData]);

  const strokeColor = color || '#0D9488';
  const safeGradId = `busbroSpeedGrad-${busId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ceiling = Math.max(stats?.peak ?? 0, maxFleetSpeedKmh ?? 0);
  const yMax = ceiling > 0 ? Math.max(40, Math.ceil((ceiling + 10) / 10) * 10) : 60;

  if (chartData.length < 2) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3 py-4 text-center space-y-1">
        <p className="font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
          {currentSpeedKmh !== null ? `${currentSpeedKmh} km/h` : '—'}
        </p>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {lang === 'te'
            ? `GPS వేగ శాంపిల్స్ సేకరిస్తున్నాము (${chartData.length}/15)...`
            : `Collecting GPS speed updates (${chartData.length}/15)...`}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 min-w-0">
      {stats && (
        <div className="grid grid-cols-3 gap-1.5 text-[10px]">
          <div className="rounded-lg bg-slate-50 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 px-2 py-1">
            <span className="block text-slate-500 dark:text-slate-400">
              {lang === 'te' ? 'సగటు' : 'Avg'}
            </span>
            <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
              {stats.avg} km/h
            </span>
          </div>
          <div className="rounded-lg bg-slate-50 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 px-2 py-1">
            <span className="block text-slate-500 dark:text-slate-400">
              {lang === 'te' ? 'గరిష్టం' : 'Peak'}
            </span>
            <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
              {stats.peak} km/h
            </span>
          </div>
          <div className="rounded-lg bg-slate-50 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 px-2 py-1">
            <span className="block text-slate-500 dark:text-slate-400">
              {lang === 'te' ? 'మార్పు' : 'Delta'}
            </span>
            <span
              className={`font-mono font-bold tabular-nums ${
                stats.lastDelta === null || stats.lastDelta === 0
                  ? 'text-slate-600 dark:text-slate-300'
                  : stats.lastDelta > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {stats.lastDelta === null
                ? '—'
                : stats.lastDelta > 0
                  ? `+${stats.lastDelta}`
                  : `${stats.lastDelta}`}{' '}
              km/h
            </span>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[10px] text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-3">
          {stats && stats.avg > 0 && (
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block w-3 border-t border-dashed border-slate-500"
              />
              <span>
                {lang === 'te' ? 'సగటు' : 'Avg'} ({stats.avg})
              </span>
            </span>
          )}
          {maxFleetSpeedKmh !== null && maxFleetSpeedKmh > 0 && (
            <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
              <span
                aria-hidden="true"
                className="inline-block w-3 border-t-[1.5px] border-dashed border-red-500"
              />
              <span>
                {lang === 'te' ? 'ఫ్లీట్ గరిష్టం' : 'Max fleet'} ({maxFleetSpeedKmh})
              </span>
            </span>
          )}
        </div>
      </div>

      <div className="w-full h-[126px] min-w-0 rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 pt-2 pr-2 pb-1 pl-0">
        <SvgAreaTrendChart
          data={chartData}
          getValue={(pt) => pt.speedKmh}
          getLabel={(pt) => pt.label}
          stroke={strokeColor}
          height={118}
          showGrid
          showDots
          domain={[0, yMax]}
          referenceLines={[
            ...(stats && stats.avg > 0
              ? [{ value: stats.avg, stroke: '#64748B', dash: '3 3' } as SvgReferenceLine]
              : []),
            ...(maxFleetSpeedKmh !== null && maxFleetSpeedKmh > 0
              ? [
                  {
                    value: maxFleetSpeedKmh,
                    stroke: '#EF4444',
                    dash: '4 3',
                    strokeWidth: 1.25,
                    label:
                      lang === 'te'
                        ? `ఫ్లీట్ గరిష్టం ${maxFleetSpeedKmh} km/h`
                        : `Max fleet ${maxFleetSpeedKmh} km/h`,
                  } as SvgReferenceLine,
                ]
              : []),
          ]}
          ariaLabel={
            lang === 'te'
              ? `చివరి ${chartData.length} GPS అప్‌డేట్‌లలో బస్సు వేగం గ్రాఫ్`
              : `Bus speed velocity graph over last ${chartData.length} GPS updates`
          }
          renderTooltip={(pt) => (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-[#14181F]/95 px-2.5 py-1.5 shadow-lg text-[11px] backdrop-blur-sm whitespace-nowrap">
              <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                #{pt.index} · {pt.fullTime}
              </p>
              <p className="font-mono font-bold tabular-nums text-slate-950 dark:text-white">
                {pt.speedKmh} km/h
                {pt.deltaKmh !== null && pt.deltaKmh !== 0 && (
                  <span
                    className={`ml-1.5 text-[10px] font-semibold ${
                      pt.deltaKmh > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    ({pt.deltaKmh > 0 ? `+${pt.deltaKmh}` : pt.deltaKmh})
                  </span>
                )}
              </p>
            </div>
          )}
        />
      </div>
    </div>
  );
}

export function BusTelemetryInspector({
  bus,
  lang,
  isSavedRoute,
  watchedStopIds,
  isFollowing,
  onClose,
  onToggleFollow,
  onToggleSaveRoute,
  onToggleWatchStop,
  onFlagAdvisory,
  onStartNavigation,
  onSelectStopId,
  onSelectBusId,
  allBuses = [],
  crowdReportsByBusId = {},
  riderSignals = [],
  crowdReport,
  onCrowdReported,
  onShareFeedback,
}: BusTelemetryInspectorProps) {
  const t = getStrings(lang);
  const statusMeta = getBusStatusMeta(bus.status, bus.delayMinutes);
  const isLive = bus.dataSource === 'live';
  const dirLabel = getDirectionLabel(bus.heading, bus.destination, lang);
  const [reportingCrowd, setReportingCrowd] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [copiedCoords, setCopiedCoords] = useState(false);
  const speechSupported = isSpeechSynthesisSupported();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const spacing = useMemo(
    () =>
      allBuses.length > 0
        ? computeRouteBusSpacing(bus, allBuses, crowdReportsByBusId, riderSignals)
        : null,
    [bus, allBuses, crowdReportsByBusId, riderSignals]
  );

  const corridorHealth = useMemo(() => {
    const routeBuses = allBuses.filter((b) => b.routeId === bus.routeId);
    if (routeBuses.length === 0) return null;
    const report = computeTransitIntelligence(
      [
        {
          id: bus.routeId,
          code: bus.routeCode,
          name: bus.routeName,
          origin: '',
          destination: bus.destination ?? '',
          serviceType: bus.vehicleType,
          color: bus.routeColor,
          headwayMin: 12,
          distanceKm: 16,
          activeVehicleCount: routeBuses.length,
          path: [],
          stops: [],
        },
      ],
      routeBuses
    );
    return report.corridors[0] ?? null;
  }, [bus, allBuses]);

  const busSignals = useMemo(
    () => riderSignals.filter((s) => s.busId === bus.id),
    [riderSignals, bus.id]
  );

  const maxFleetSpeedKmh = useMemo(() => {
    let maxSpeed = 0;
    for (const candidate of allBuses) {
      if (
        typeof candidate.speedKmh === 'number' &&
        Number.isFinite(candidate.speedKmh) &&
        candidate.speedKmh > maxSpeed
      ) {
        maxSpeed = candidate.speedKmh;
      }
    }
    return maxSpeed > 0 ? Math.round(maxSpeed) : null;
  }, [allBuses]);

  const progressPct = Math.max(2, Math.min(100, Math.round((bus.progressRatio || 0) * 100)));

  const { currentBusIndex, prevBus, nextBus } = useMemo(() => {
    if (!allBuses || allBuses.length < 2) {
      return { currentBusIndex: -1, prevBus: null, nextBus: null };
    }
    const idx = allBuses.findIndex((b) => b.id === bus.id);
    if (idx < 0) {
      return { currentBusIndex: -1, prevBus: null, nextBus: null };
    }
    const prevIdx = (idx - 1 + allBuses.length) % allBuses.length;
    const nextIdx = (idx + 1) % allBuses.length;
    return {
      currentBusIndex: idx,
      prevBus: allBuses[prevIdx],
      nextBus: allBuses[nextIdx],
    };
  }, [allBuses, bus.id]);

  useEffect(() => {
    if (!onSelectBusId || !prevBus || !nextBus) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        onSelectBusId(prevBus.id);
      } else if (e.key === ']') {
        e.preventDefault();
        onSelectBusId(nextBus.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSelectBusId, prevBus, nextBus]);

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, []);

  const handleToggleSpeakEtas = () => {
    if (isSpeaking) {
      stopSpeech();
      setIsSpeaking(false);
      return;
    }
    setIsSpeaking(true);
    const started = speakTelugu(buildBusUpcomingTeluguText(bus), {
      onEnd: () => setIsSpeaking(false),
      onError: () => setIsSpeaking(false),
    });
    if (!started) {
      setIsSpeaking(false);
    }
  };

  const handleCrowdTap = async (level: CrowdLevel) => {
    if (reportingCrowd) return;
    setReportingCrowd(true);
    try {
      const updated = await submitCrowdReport({
        busId: bus.id,
        routeCode: bus.routeCode,
        level,
      });
      if (updated) {
        onCrowdReported?.(updated);
        onShareFeedback?.(
          lang === 'te'
            ? `రద్దీ సమాచారం అప్‌డేట్ అయింది (${level}).`
            : `Updated rider status: ${level === 'seats' ? 'Seats available' : level === 'standing' ? 'Standing room' : 'Full'}.`
        );
      }
    } finally {
      setReportingCrowd(false);
    }
  };

  const handleShare = async () => {
    const firstStop = bus.upcomingStops[0];
    const outcome = await shareLiveTrip({
      routeCode: bus.routeCode,
      busId: bus.id,
      stopName: firstStop?.stopName ?? bus.nextStopName,
      etaText: firstStop ? formatEta(firstStop.etaSeconds) : null,
      lang,
    });
    if (outcome === 'copied') {
      onShareFeedback?.(lang === 'te' ? 'లైవ్ లింక్ కాపీ అయింది!' : 'Live bus link copied to clipboard.');
    } else if (outcome === 'shared') {
      onShareFeedback?.(lang === 'te' ? 'లైవ్ బస్సు వివరాలు షేర్ చేయబడ్డాయి.' : 'Shared live bus link.');
    }
  };

  return (
    <section
      aria-label={`Telemetry for ${bus.fleetNumber}`}
      className="bg-white dark:bg-[#14181F] border-t border-slate-200 dark:border-slate-800 px-4 lg:px-6 py-4 shrink-0 text-slate-900 dark:text-slate-100"
    >
      {/* Inspector Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <span
            aria-hidden="true"
            className="w-3 h-3 rounded-full shrink-0"
            style={{ backgroundColor: bus.routeColor }}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h3 className="font-display text-base font-bold text-slate-950 dark:text-white">
                {bus.fleetNumber} · Route {bus.routeCode}
              </h3>
              <span
                className={`text-xs font-semibold ${
                  isLive
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {isLive ? `● ${t.liveBadge}` : t.scheduledNotLive}
              </span>
              <span className={`text-xs ${statusMeta.textClass}`}>{statusMeta.label}</span>
              {corridorHealth && (
                <span
                  title={
                    corridorHealth.bunchingPairs > 0
                      ? `${corridorHealth.bunchingPairs} bunched pair${corridorHealth.bunchingPairs === 1 ? '' : 's'} detected on this route`
                      : `Live corridor reliability score: ${corridorHealth.reliabilityScore}/100`
                  }
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold font-mono tabular-nums ${
                    corridorHealth.status === 'smooth'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                      : corridorHealth.status === 'bunched'
                        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                        : corridorHealth.status === 'delayed'
                          ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
                          : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  {corridorHealth.reliabilityScore}/100
                  <span>
                    {corridorHealth.status === 'bunched'
                      ? lang === 'te'
                        ? '· గుంపు'
                        : `· Bunched (${corridorHealth.bunchingPairs})`
                      : corridorHealth.status === 'delayed'
                        ? lang === 'te'
                          ? '· ఆలస్యం'
                          : '· Delayed'
                        : corridorHealth.status === 'sparse'
                          ? lang === 'te'
                            ? '· తక్కువ'
                            : '· Sparse'
                          : lang === 'te'
                            ? '· సజావు'
                            : '· Smooth'}
                  </span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 font-medium text-teal-800 dark:text-teal-300">
                <Compass className="w-3 h-3" />
                {dirLabel}
              </span>
              <span>·</span>
              <span className="font-mono tabular-nums">
                {formatRelativeEpoch(bus.fixTimestampEpoch)}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onSelectBusId && prevBus && nextBus && allBuses && (
            <div
              role="group"
              aria-label={lang === 'te' ? 'బస్సుల మధ్య మారండి' : 'Switch between buses'}
              className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 overflow-hidden shrink-0"
            >
              <button
                type="button"
                onClick={() => onSelectBusId(prevBus.id)}
                title={`${lang === 'te' ? 'మునుపటి బస్సు' : 'Previous bus'} ([): ${prevBus.fleetNumber}`}
                aria-label={`${lang === 'te' ? 'మునుపటి బస్సు' : 'Previous bus'} ${prevBus.fleetNumber}`}
                className="min-h-[42px] px-2.5 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-2 text-[11px] font-mono font-semibold tabular-nums text-slate-600 dark:text-slate-300 border-x border-slate-200 dark:border-slate-700">
                {currentBusIndex + 1}/{allBuses.length}
              </span>
              <button
                type="button"
                onClick={() => onSelectBusId(nextBus.id)}
                title={`${lang === 'te' ? 'తదుపరి బస్సు' : 'Next bus'} (]): ${nextBus.fleetNumber}`}
                aria-label={`${lang === 'te' ? 'తదుపరి బస్సు' : 'Next bus'} ${nextBus.fleetNumber}`}
                className="min-h-[42px] px-2.5 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {onStartNavigation && (
            <button
              type="button"
              onClick={() => onStartNavigation(bus.routeCode, bus.id)}
              className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-xl border bg-[#0E6655] text-white border-[#0E6655] hover:bg-[#0B5345] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Navigation className="w-3.5 h-3.5" />
              {t.followBus}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleFollow}
            className={`min-h-[42px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isFollowing
                ? 'bg-red-600 text-white border-red-600'
                : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
            {isFollowing ? 'Camera Locked' : 'Lock Map'}
          </button>

          <button
            type="button"
            onClick={() => void handleShare()}
            className="min-h-[42px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            {lang === 'te' ? 'షేర్' : 'Share'}
          </button>

          {bus.routeId !== 'unmatched-apsrtc' && (
            <button
              type="button"
              onClick={() => onToggleSaveRoute(bus.routeId)}
              className={`min-h-[42px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isSavedRoute
                  ? 'bg-amber-500 text-white border-amber-500'
                  : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isSavedRoute ? 'fill-current' : ''}`} />
              {isSavedRoute ? t.favourites : t.addFavourite}
            </button>
          )}

          <button
            type="button"
            onClick={() => onFlagAdvisory(bus.id)}
            className="min-h-[42px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200 dark:border-amber-800 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            {t.report}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close telemetry panel"
            className="min-h-[42px] min-w-[42px] flex items-center justify-center text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Telemetry Grid + Recharts Speed Graph + Upcoming Stops */}
      <div className="mt-3.5 grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
        {/* Live GPS & Vehicle Metadata */}
        <div className="md:col-span-4 grid grid-cols-2 gap-x-4 gap-y-3">
          <div>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              GPS Coordinates {bus.snappedToRoute ? '(Snapped)' : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                const coords = `${bus.position.lat.toFixed(5)}, ${bus.position.lng.toFixed(5)}`;
                navigator.clipboard
                  ?.writeText(coords)
                  .then(() => {
                    setCopiedCoords(true);
                    onShareFeedback?.(
                      lang === 'te' ? 'GPS కోఆర్డినేట్లు కాపీ అయ్యాయి!' : `Copied ${coords}`
                    );
                    window.setTimeout(() => setCopiedCoords(false), 1800);
                  })
                  .catch(() => {});
              }}
              title={lang === 'te' ? 'GPS కోఆర్డినేట్లు కాపీ చేయండి' : 'Copy GPS coordinates'}
              className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100 hover:text-teal-700 dark:hover:text-teal-400 transition-colors cursor-pointer"
            >
              <span>
                {bus.position.lat.toFixed(5)}, {bus.position.lng.toFixed(5)}
              </span>
              {copiedCoords ? (
                <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              ) : (
                <Copy className="w-3 h-3 text-slate-400 shrink-0" />
              )}
            </button>
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                `${bus.position.lat.toFixed(6)},${bus.position.lng.toFixed(6)}`
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline"
            >
              <ExternalLink className="w-3 h-3 shrink-0" />
              {lang === 'te' ? 'Google మ్యాప్స్‌లో తెరవండి' : 'Open in Google Maps'}
            </a>
          </div>
          <div>
            <span className="block text-xs text-slate-500 dark:text-slate-400">Speed &amp; Bearing</span>
            <p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {bus.speedKmh !== null ? `${bus.speedKmh} km/h` : '—'} · {bus.heading}° (
              {formatCompass(bus.heading)})
            </p>
          </div>
          <div>
            <span className="block text-xs text-slate-500 dark:text-slate-400">GTFS Trip ID</span>
            <p className="mt-0.5 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              {bus.tripId ?? 'Not matched'}
            </p>
          </div>
          <div>
            <span className="block text-xs text-slate-500 dark:text-slate-400">Schedule Variance</span>
            <p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {bus.delayMinutes > 0 ? `+${bus.delayMinutes} min behind` : 'On schedule'}
            </p>
          </div>
          {bus.etaSeconds !== null && (() => {
            const fixAgeSec = bus.fixTimestampEpoch
              ? Math.max(0, Math.floor(Date.now() / 1000) - bus.fixTimestampEpoch)
              : null;
            const pred = predictArrivalConfidence({
              etaSeconds: bus.etaSeconds,
              isLive: bus.dataSource === 'live',
              isStale: bus.dataSource === 'live' && fixAgeSec !== null && fixAgeSec > 300,
              speedKmh: bus.speedKmh,
              delayMinutes: bus.delayMinutes,
              fixAgeSec,
            });
            const pillCls =
              pred.tier === 'high'
                ? 'text-emerald-700 dark:text-emerald-300'
                : pred.tier === 'medium'
                  ? 'text-amber-700 dark:text-amber-300'
                  : 'text-slate-600 dark:text-slate-300';
            return (
              <div className="col-span-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-500 dark:text-slate-400">
                  {lang === 'te' ? pred.summaryTe : pred.summaryEn}
                </span>
                <span className={`font-mono font-bold tabular-nums shrink-0 ${pillCls}`}>
                  ~{pred.lowMin}–{pred.highMin}m · {pred.confidencePct}%{' '}
                  {lang === 'te' ? 'నమ్మకం' : 'conf.'}
                </span>
              </div>
            );
          })()}

          {/* Route Progress & Live Bus Spacing */}
          <div className="col-span-2 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-slate-500 dark:text-slate-400">
                  {lang === 'te' ? 'రూట్ ప్రోగ్రెస్' : 'Route progress'}
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                  {progressPct}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{ width: `${progressPct}%`, backgroundColor: bus.routeColor }}
                />
              </div>
            </div>

            {spacing && spacing.peerCount > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">
                    {spacing.positionLabel}
                  </span>
                  {spacing.isBunched && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold">
                      {lang === 'te' ? 'బంచ్ అయింది' : 'Bunched'}
                    </span>
                  )}
                  {spacing.recommendedBusId === bus.id && spacing.recommendationReason && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold">
                      {lang === 'te' ? 'ఉత్తమ బస్సు' : 'Best pick'} · {spacing.recommendationReason}
                    </span>
                  )}
                </div>
                {onSelectBusId && spacing.nextBus && (
                  <button
                    type="button"
                    onClick={() => onSelectBusId(spacing.nextBus!.id)}
                    className="px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer whitespace-nowrap"
                  >
                    {lang === 'te' ? 'తదుపరి బస్సు' : 'Next bus'}: {spacing.nextBus.fleetNumber}
                  </button>
                )}
              </div>
            )}

            {busSignals.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {busSignals.slice(0, 4).map((sig) => {
                  const labelMap: Record<RiderSignalReport['tag'], { en: string; te: string; cls: string }> = {
                    ac_ok: {
                      en: 'AC OK',
                      te: 'AC పనిచేస్తోంది',
                      cls: 'bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300',
                    },
                    ac_off: {
                      en: 'AC Off',
                      te: 'AC లేదు',
                      cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300',
                    },
                    traffic: {
                      en: 'Traffic',
                      te: 'ట్రాఫిక్',
                      cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300',
                    },
                    breakdown: {
                      en: 'Breakdown',
                      te: 'ఆగిపోయింది',
                      cls: 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300',
                    },
                    missed_stop: {
                      en: 'Skipped stop',
                      te: 'స్టాప్ దాటింది',
                      cls: 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300',
                    },
                  };
                  const meta = labelMap[sig.tag];
                  return (
                    <span
                      key={`${sig.busId}-${sig.tag}`}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${meta.cls}`}
                    >
                      {lang === 'te' ? meta.te : meta.en}
                      {sig.count > 1 ? ` ×${sig.count}` : ''}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Real-Time Recharts Speed & Telemetry Graph (last 15 GPS updates) */}
        <div className="md:col-span-4 md:border-l md:border-slate-100 dark:md:border-slate-800 md:pl-5 min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {lang === 'te' ? 'వేగం & టెలిమెట్రీ' : 'Speed & Telemetry'}
              <span className="ml-1.5 font-mono text-[10px] font-normal text-slate-400">
                ({Math.min(15, bus.speedHistory.length)}/15 GPS)
              </span>
            </span>
            <span className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
              {bus.speedKmh !== null ? `${bus.speedKmh} km/h` : '—'}
            </span>
          </div>
          <div className="mt-2">
            <SpeedTelemetryChart
              busId={bus.id}
              samples={bus.speedHistory}
              currentSpeedKmh={bus.speedKmh}
              maxFleetSpeedKmh={maxFleetSpeedKmh}
              color={bus.routeColor}
              lang={lang}
            />
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <Users className="w-3 h-3" />
                {lang === 'te' ? 'రద్దీ స్థాయి' : 'Rider Crowd'}
              </span>
              {crowdReport && (
                <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                  {crowdReport.level} ({crowdReport.count})
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'seats', en: 'Seats', te: 'సీట్లు', activeCls: 'bg-emerald-600 text-white border-emerald-600' },
                  { id: 'standing', en: 'Standing', te: 'నిలబడి', activeCls: 'bg-amber-600 text-white border-amber-600' },
                  { id: 'full', en: 'Full', te: 'నిండింది', activeCls: 'bg-red-600 text-white border-red-600' },
                ] as const
              ).map((opt) => {
                const isActive = crowdReport?.level === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={reportingCrowd}
                    onClick={() => void handleCrowdTap(opt.id)}
                    className={`min-h-[30px] px-1.5 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                      isActive
                        ? opt.activeCls
                        : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {lang === 'te' ? opt.te : opt.en}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Upcoming Stops — tapping any stop opens the Arrival Board Bottom Sheet */}
        <div className="md:col-span-4 md:border-l md:border-slate-100 dark:md:border-slate-800 md:pl-5">
          <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Upcoming Stops (tap for board)
            </span>
            <div className="flex items-center gap-2">
              {speechSupported && bus.upcomingStops.length > 0 && (
                <button
                  type="button"
                  onClick={handleToggleSpeakEtas}
                  aria-pressed={isSpeaking}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                    isSpeaking
                      ? 'bg-red-600 border-red-600 text-white'
                      : 'bg-teal-50 dark:bg-teal-950/60 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/60'
                  }`}
                >
                  {isSpeaking ? (
                    <VolumeX className="w-3 h-3" />
                  ) : (
                    <Volume2 className="w-3 h-3" />
                  )}
                  {isSpeaking ? t.stopVoice : t.readEtaTelugu}
                </button>
              )}
              <span className="text-[11px] text-slate-400">Bell = ≤ 2m</span>
            </div>
          </div>
          {bus.upcomingStops.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No matched upcoming stops in the current feed.
            </p>
          ) : (
            <ol className="space-y-1.5">
              {bus.upcomingStops.slice(0, 3).map((stop, idx) => {
                const isWatched = isSavedRoute && watchedStopIds.includes(stop.stopId);
                return (
                  <li
                    key={stop.stopId}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectStopId?.(stop.stopId)}
                      className="truncate text-left hover:underline cursor-pointer text-slate-800 dark:text-slate-200"
                    >
                      <span
                        className={
                          idx === 0
                            ? 'font-semibold text-slate-950 dark:text-white'
                            : 'text-slate-700 dark:text-slate-300'
                        }
                      >
                        {stop.stopName}
                      </span>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                        {formatEta(stop.etaSeconds)}
                        {stop.distanceMeters > 0 ? ` · ${formatDistance(stop.distanceMeters)}` : ''}
                      </span>
                      {bus.routeId !== 'unmatched-apsrtc' && (
                        <button
                          type="button"
                          onClick={() => onToggleWatchStop(bus.routeId, stop.stopId)}
                          aria-label={
                            isWatched ? `Stop watching ${stop.stopName}` : `Watch ${stop.stopName}`
                          }
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                            isWatched
                              ? 'text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/60'
                              : 'text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {isWatched ? (
                            <BellRing className="w-3.5 h-3.5" />
                          ) : (
                            <Bell className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
