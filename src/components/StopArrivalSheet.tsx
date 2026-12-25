import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bell, BellOff, BellRing, Check, Clock, Copy, Footprints, MapPin, MessageSquare, Navigation, RefreshCw, Search, Share2, Star, ThumbsDown, ThumbsUp, Volume2, VolumeX, X } from 'lucide-react';
import { fetchRiderSignals, fetchStopArrivals, submitArrivalConfirmation, submitStopNote } from '../services/busApiClient.ts';
import { playGentleChime } from '../services/arrivalNotificationService.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { predictArrivalConfidence } from '../shared/rushHourPrediction.ts';
import type { ArrivalConfirmation, BusStop, FeedMeta, StopArrivalEntry, StopNote } from '../shared/types.ts';
import { formatDistance, formatEta } from '../utils/formatters.ts';
import { shareLiveTrip } from '../utils/shareTrip.ts';
import {
  buildSingleArrivalTeluguText,
  buildStopArrivalsTeluguText,
  isSpeechSynthesisSupported,
  loadVoicePreferences,
  saveVoicePreferences,
  speakTelugu,
  stopSpeech,
} from '../utils/teluguSpeech.ts';
import { EtaCountdownRing } from './EtaCountdownRing.tsx';
import { formatFreshnessAge } from '../utils/offlineCache.ts';
import { loadCachedStopArrivalsIdb, saveStopArrivalsIdb } from '../utils/indexedDbCache.ts';

interface StopArrivalSheetProps {
  stop: BusStop | null;
  lang: AppLanguage;
  isFavourite: boolean;
  dataSaverMode?: boolean;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  walkMinutes?: number | null;
  cloudNotes?: StopNote[];
  onNotePosted?: (note: StopNote) => void;
  onClose: () => void;
  onToggleFavouriteStop: (stopId: string) => void;
  onFollowBus: (routeCode: string, busId?: string) => void;
  onCenterStop: (stop: BusStop) => void;
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function EtaFlipBadge({
  etaSeconds,
  labelOverride,
  inline = false,
}: {
  etaSeconds: number;
  labelOverride?: string;
  inline?: boolean;
}) {
  const display = labelOverride ?? formatEta(etaSeconds);
  const colorClass =
    etaSeconds <= 180
      ? 'text-emerald-700 dark:text-emerald-400'
      : etaSeconds <= 600
        ? 'text-teal-700 dark:text-teal-300'
        : 'text-amber-700 dark:text-amber-400';

  if (inline) {
    return (
      <span className="relative inline-flex items-center justify-center overflow-hidden align-baseline font-mono font-bold tabular-nums min-w-[1.6ch]">
        <span key={display} className="inline-block transition-opacity duration-200 motion-reduce:transition-none">
          {display}
        </span>
      </span>
    );
  }

  return (
    <div
      className="relative min-w-[60px] h-8 px-2 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80 shadow-xs flex items-center justify-center overflow-hidden"
      aria-live="polite"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-slate-300/45 dark:border-slate-950/55 z-10"
      />
      <span
        key={display}
        className={`inline-block font-mono text-sm font-bold tabular-nums leading-none transition-opacity duration-200 motion-reduce:transition-none ${colorClass}`}
      >
        {display}
      </span>
    </div>
  );
}

export function StopArrivalSheet({
  stop,
  lang,
  isFavourite,
  dataSaverMode = false,
  soundEnabled = true,
  onToggleSound,
  walkMinutes = null,
  cloudNotes = [],
  onNotePosted,
  onClose,
  onToggleFavouriteStop,
  onFollowBus,
  onCenterStop,
}: StopArrivalSheetProps) {
  const t = getStrings(lang);
  const [arrivals, setArrivals] = useState<StopArrivalEntry[]>([]);
  const [feedMeta, setFeedMeta] = useState<FeedMeta | null>(null);
  const [cachedBoardAtMs, setCachedBoardAtMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const [confirmations, setConfirmations] = useState<Record<string, ArrivalConfirmation>>({});
  const [stopNotes, setStopNotes] = useState<StopNote[]>([]);
  const [noteInput, setNoteInput] = useState('');
  const [postingNote, setPostingNote] = useState(false);
  const [autoSpeakOnOpen, setAutoSpeakOnOpen] = useState<boolean>(
    () => loadVoicePreferences().autoSpeakOnStopOpen
  );
  const [copiedBoard, setCopiedBoard] = useState(false);
  const [chimePinged, setChimePinged] = useState(false);
  const [liveOnly, setLiveOnly] = useState(false);
  const [routeFilter, setRouteFilter] = useState('');
  const [alertLeadMin, setAlertLeadMin] = useState<2 | 5 | 10>(() => {
    try {
      const raw = Number(window.localStorage.getItem('busbro_stop_alert_lead_v1'));
      if (raw === 2 || raw === 5 || raw === 10) return raw;
    } catch {
      // Ignore storage errors
    }
    return 5;
  });
  const [alertSetNotice, setAlertSetNotice] = useState(false);
  const autoSpokenStopIdRef = useRef<string | null>(null);
  const speechSupported = isSpeechSynthesisSupported();

  const handleSelectAlertLead = (mins: 2 | 5 | 10) => {
    setAlertLeadMin(mins);
    try {
      window.localStorage.setItem('busbro_stop_alert_lead_v1', String(mins));
    } catch {
      // Ignore storage errors
    }
    if (soundEnabled) playGentleChime();
    setAlertSetNotice(true);
    window.setTimeout(() => setAlertSetNotice(false), 1600);
  };

  const handleTestChime = () => {
    if (playGentleChime()) {
      setChimePinged(true);
      window.setTimeout(() => setChimePinged(false), 1200);
    }
  };

  const handleToggleAutoSpeak = () => {
    const nextVal = !autoSpeakOnOpen;
    setAutoSpeakOnOpen(nextVal);
    const current = loadVoicePreferences();
    saveVoicePreferences({ ...current, autoSpeakOnStopOpen: nextVal });
  };

  const handleSpeakToggle = useCallback(
    (key: string, text: string) => {
      if (speakingKey === key) {
        stopSpeech();
        setSpeakingKey(null);
        return;
      }
      setSpeakingKey(key);
      const started = speakTelugu(text, {
        onEnd: () => setSpeakingKey((cur) => (cur === key ? null : cur)),
        onError: () => setSpeakingKey((cur) => (cur === key ? null : cur)),
      });
      if (!started) {
        setSpeakingKey(null);
      }
    },
    [speakingKey]
  );

  useEffect(() => {
    setLiveOnly(false);
    setRouteFilter('');
    setCachedBoardAtMs(null);
    setArrivals([]);
    if (!stop) {
      stopSpeech();
      setSpeakingKey(null);
      autoSpokenStopIdRef.current = null;
    }
    return () => {
      stopSpeech();
    };
  }, [stop]);

  useEffect(() => {
    if (!stop || arrivals.length === 0 || !speechSupported) return;
    if (autoSpokenStopIdRef.current === stop.id) return;
    if (!autoSpeakOnOpen) return;
    autoSpokenStopIdRef.current = stop.id;
    setSpeakingKey('all');
    const started = speakTelugu(buildStopArrivalsTeluguText(stop.name, arrivals), {
      onEnd: () => setSpeakingKey((cur) => (cur === 'all' ? null : cur)),
      onError: () => setSpeakingKey((cur) => (cur === 'all' ? null : cur)),
    });
    if (!started) setSpeakingKey(null);
  }, [stop, arrivals, speechSupported, autoSpeakOnOpen]);

  const loadArrivals = useCallback(async () => {
    if (!stop) return;
    setLoading(true);
    const [data, sigData] = await Promise.all([
      fetchStopArrivals(stop.id, 12),
      fetchRiderSignals(stop.id),
    ]);
    if (data && data.arrivals.length > 0) {
      setArrivals(data.arrivals);
      setFeedMeta(data.feed);
      setCachedBoardAtMs(null);
      void saveStopArrivalsIdb(stop.id, stop.name, data.arrivals, Date.now());
    } else if (data) {
      setArrivals(data.arrivals);
      setFeedMeta(data.feed);
      setCachedBoardAtMs(null);
    } else {
      const cached = await loadCachedStopArrivalsIdb(stop.id, stop.name);
      if (cached && cached.arrivals.length > 0) {
        setArrivals(cached.arrivals);
        setCachedBoardAtMs(cached.savedAtMs);
      }
    }
    const cMap: Record<string, ArrivalConfirmation> = {};
    for (const c of sigData.confirmations) {
      cMap[c.key] = c;
    }
    setConfirmations(cMap);
    const mergedMap = new Map<string, StopNote>();
    for (const n of [...sigData.notes, ...cloudNotes.filter((cn) => cn.stopId === stop.id)]) {
      const dedupeKey = `${n.stopId}:${n.text.toLowerCase()}`;
      if (!mergedMap.has(dedupeKey)) {
        mergedMap.set(dedupeKey, n);
      }
    }
    const merged = Array.from(mergedMap.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    setStopNotes(merged);
    setLoading(false);
  }, [stop, cloudNotes]);

  useEffect(() => {
    if (!stop) return;
    void loadArrivals();
    const intervalMs = dataSaverMode ? 30_000 : 12_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadArrivals();
    }, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) void loadArrivals();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [stop, loadArrivals, dataSaverMode]);

  useEffect(() => {
    if (!stop) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stop, onClose]);

  if (!stop) return null;

  const hasOnlyScheduled = arrivals.length > 0 && arrivals.every((a) => !a.isLive);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${stop.name} arrival board`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-[#161B22] text-slate-900 dark:text-slate-100 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile Sheet Drag Handle */}
        <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
          <span className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 pt-3 pb-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
              <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white truncate">
                {stop.name}
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono">
              Stop #{stop.code} · {stop.position.lat.toFixed(4)}, {stop.position.lng.toFixed(4)}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onToggleFavouriteStop(stop.id)}
              aria-label={isFavourite ? t.removeFavourite : t.addFavourite}
              title={isFavourite ? t.removeFavourite : t.addFavourite}
              className={`min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                isFavourite
                  ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/40 text-amber-600 dark:text-amber-400'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              <Star className={`w-5 h-5 ${isFavourite ? 'fill-current' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                const lines = [
                  `BUS_BRO · ${stop.name} (Stop #${stop.code})`,
                  ...(arrivals.length > 0
                    ? arrivals
                        .slice(0, 5)
                        .map(
                          (a) =>
                            `• Route ${a.routeCode} → ${a.destination} · ${formatEta(a.etaSeconds)} (${a.isLive ? 'Live' : 'Est.'})`
                        )
                    : ['No buses currently approaching.']),
                  window.location.href,
                ];
                navigator.clipboard
                  ?.writeText(lines.join('\n'))
                  .then(() => {
                    setCopiedBoard(true);
                    window.setTimeout(() => setCopiedBoard(false), 1800);
                  })
                  .catch(() => {});
              }}
              title={lang === 'te' ? 'రాక పట్టిక కాపీ చేయండి' : 'Copy arrival board'}
              aria-label={lang === 'te' ? 'రాక పట్టిక కాపీ చేయండి' : 'Copy arrival board'}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center transition-colors cursor-pointer"
            >
              {copiedBoard ? (
                <Check className="w-4 h-4 text-emerald-500" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                const top = arrivals[0];
                void shareLiveTrip({
                  routeCode: top?.routeCode ?? 'Vizag',
                  busId: top?.busId ?? null,
                  stopName: stop.name,
                  etaText: top ? formatEta(top.etaSeconds) : null,
                  lang,
                });
              }}
              aria-label={lang === 'te' ? 'షేర్' : 'Share stop ETA'}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void loadArrivals()}
              aria-label={t.refresh}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t.close}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Subheader: Next 3 Buses + Telugu Voice Readout + Data Source Banner */}
        <div className="px-4 sm:px-5 py-2.5 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              {t.next3Buses}
            </span>
            {speechSupported && arrivals.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  handleSpeakToggle('all', buildStopArrivalsTeluguText(stop.name, arrivals))
                }
                aria-pressed={speakingKey === 'all'}
                className={`min-h-[30px] inline-flex items-center gap-1 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                  speakingKey === 'all'
                    ? 'bg-red-600 border-red-600 text-white'
                    : 'bg-teal-50 dark:bg-teal-950/60 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/60'
                }`}
              >
                {speakingKey === 'all' ? (
                  <VolumeX className="w-3.5 h-3.5" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
                {speakingKey === 'all' ? t.stopVoice : t.readEtaTelugu}
              </button>
            )}
            {speechSupported && (
              <button
                type="button"
                onClick={handleToggleAutoSpeak}
                aria-pressed={autoSpeakOnOpen}
                title={
                  lang === 'te'
                    ? 'స్టాప్ తెరిచినప్పుడు తదుపరి బస్సును ఆటోమేటిక్‌గా చదువు'
                    : 'Automatically read arrivals when opening a stop'
                }
                className={`min-h-[30px] inline-flex items-center gap-1 px-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                  autoSpeakOnOpen
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                {lang === 'te' ? 'ఆటో-రీడ్' : 'Auto-read'}: {autoSpeakOnOpen ? 'ON' : 'OFF'}
              </button>
            )}
            {onToggleSound && (
              <button
                type="button"
                onClick={() => {
                  const willEnable = !soundEnabled;
                  onToggleSound();
                  if (willEnable) handleTestChime();
                }}
                aria-pressed={soundEnabled}
                title={
                  lang === 'te'
                    ? 'ఆడియో చైమ్ అలర్ట్ ఆన్ / ఆఫ్'
                    : 'Toggle Web Audio arrival alert chime'
                }
                className={`min-h-[30px] inline-flex items-center gap-1 px-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                  soundEnabled
                    ? 'bg-slate-900 dark:bg-slate-100 border-slate-900 dark:border-slate-100 text-white dark:text-slate-950'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                {soundEnabled ? <Bell className="w-3 h-3" /> : <BellOff className="w-3 h-3" />}
                {lang === 'te' ? 'చైమ్' : 'Chime'}: {soundEnabled ? 'ON' : 'OFF'}
              </button>
            )}
            <div
              role="group"
              aria-label={lang === 'te' ? 'అలర్ట్ సమయం' : 'Alert lead time'}
              className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5 gap-0.5"
            >
              <span className="pl-1.5 pr-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                {alertSetNotice
                  ? lang === 'te'
                    ? 'సెట్!'
                    : 'Set!'
                  : lang === 'te'
                    ? 'అలర్ట్'
                    : 'Alert'}
              </span>
              {([2, 5, 10] as const).map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => handleSelectAlertLead(mins)}
                  aria-pressed={alertLeadMin === mins}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold tabular-nums transition-colors cursor-pointer ${
                    alertLeadMin === mins
                      ? 'bg-red-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {mins}m
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleTestChime}
              title={lang === 'te' ? 'ఆడియో చైమ్ టెస్ట్ చేయండి' : 'Play test arrival chime'}
              className={`min-h-[30px] inline-flex items-center gap-1 px-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                chimePinged
                  ? 'bg-amber-500 border-amber-500 text-slate-950'
                  : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60'
              }`}
            >
              <BellRing className={`w-3 h-3 ${chimePinged ? 'animate-bounce' : ''}`} />
              {chimePinged
                ? lang === 'te'
                  ? 'ప్లే అయింది'
                  : 'Played'
                : lang === 'te'
                  ? 'టెస్ట్'
                  : 'Test'}
            </button>
          </div>
          {feedMeta?.lastCheckedIso && (
            <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <Clock className="w-3 h-3" />
              {t.lastUpdated}: {formatClockTime(feedMeta.lastCheckedIso)}
            </span>
          )}
        </div>

        {cachedBoardAtMs && (
          <div className="px-4 sm:px-5 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/60 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <span className="font-medium">
              {lang === 'te'
                ? 'ఆఫ్‌లైన్ · చివరిగా సేవ్ అయిన బస్సు సమయాలు'
                : 'Offline dead zone · showing last-known arrivals'}
            </span>
            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-200/70 dark:bg-amber-900/70 font-mono text-[10px] font-bold tabular-nums">
              {formatFreshnessAge(cachedBoardAtMs, Date.now(), lang).label}
            </span>
          </div>
        )}

        {hasOnlyScheduled && !cachedBoardAtMs && (
          <div className="px-4 sm:px-5 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200">
            {t.scheduledFallbackNotice}
          </div>
        )}

        {/* Live Leave Now Timer & Missed-Bus Backup Helper */}
        {arrivals.length > 0 && (() => {
          const first = arrivals[0];
          const backup = arrivals[1] ?? null;
          const etaMin = Math.max(0, Math.round(first.etaSeconds / 60));
          const hasWalk = typeof walkMinutes === 'number' && Number.isFinite(walkMinutes) && walkMinutes >= 0;
          const effectiveWalk = hasWalk ? Math.max(1, Math.round(walkMinutes)) : null;
          const bufferMin = effectiveWalk !== null ? etaMin - effectiveWalk : null;
          const isTight = bufferMin !== null && bufferMin <= 0;
          const isNow = bufferMin !== null && bufferMin > 0 && bufferMin <= 2;

          return (
            <div
              className={`px-4 sm:px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-col gap-1 text-xs ${
                isTight
                  ? 'bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                  : isNow
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                    : 'bg-teal-50/70 dark:bg-teal-950/35 text-teal-950 dark:text-teal-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  {isTight ? (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Footprints className="w-3.5 h-3.5 shrink-0" />
                  )}
                  {effectiveWalk !== null ? (
                    isTight ? (
                      lang === 'te'
                        ? `${first.routeCode} మిస్ అయ్యే అవకాశం · ${effectiveWalk} ${t.walkMin}`
                        : `${first.routeCode} arrives in ${etaMin}m (${effectiveWalk}m walk) — ${t.walkNow}`
                    ) : isNow ? (
                      lang === 'te'
                        ? `${t.leaveNow} · ${effectiveWalk} ${t.walkMin}`
                        : `${t.leaveNow} — ${effectiveWalk}m walk for ${first.routeCode} (${etaMin}m)`
                    ) : (
                      lang === 'te'
                        ? `${t.leaveInMin} ${bufferMin} నిమి · ${effectiveWalk} ${t.walkMin}`
                        : `${t.leaveInMin} ${bufferMin} min (${effectiveWalk}m walk to catch ${first.routeCode})`
                    )
                  ) : (
                    lang === 'te'
                      ? (
                          <span className="inline-flex items-center gap-1 flex-wrap">
                            <span>{first.routeCode}</span>
                            <EtaFlipBadge etaSeconds={first.etaSeconds} labelOverride={`${etaMin}`} inline />
                            <span>నిమిషాలలో వస్తుంది</span>
                          </span>
                        )
                      : (
                          <span className="inline-flex items-center gap-1 flex-wrap">
                            <span>Next bus: Route {first.routeCode} in</span>
                            <EtaFlipBadge etaSeconds={first.etaSeconds} labelOverride={`${etaMin}`} inline />
                            <span>min</span>
                          </span>
                        )
                  )}
                </span>
                {hasWalk && (
                  <span className="font-mono text-[11px] tabular-nums opacity-80">
                    ~{effectiveWalk} {t.walkMin}
                  </span>
                )}
              </div>
              {backup && (
                <p className="text-[11px] opacity-85">
                  {t.backupBus}: <strong className="font-mono">{backup.routeCode}</strong> → {backup.destination} · {formatEta(backup.etaSeconds)} ({formatClockTime(backup.arrivalTimeIso)})
                </p>
              )}
            </div>
          );
        })()}

        {/* Live-only toggle & Route filter for busy hubs */}
        {arrivals.length > 1 && (() => {
          const liveCount = arrivals.filter((a) => a.isLive).length;
          return (
            <div className="px-4 sm:px-5 py-2 bg-white dark:bg-[#161B22] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[140px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={routeFilter}
                  onChange={(e) => setRouteFilter(e.target.value)}
                  placeholder={lang === 'te' ? 'రూట్ లేదా గమ్యం...' : 'Filter route or destination...'}
                  aria-label={lang === 'te' ? 'రూట్ ఫిల్టర్ చేయండి' : 'Filter stop arrivals by route'}
                  className="w-full h-8 pl-8 pr-7 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
                {routeFilter && (
                  <button
                    type="button"
                    onClick={() => setRouteFilter('')}
                    aria-label={lang === 'te' ? 'క్లియర్' : 'Clear route filter'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLiveOnly((v) => !v)}
                aria-pressed={liveOnly}
                className={`min-h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  liveOnly
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full ${liveOnly ? 'bg-white' : 'bg-emerald-500'}`}
                />
                {lang === 'te' ? 'లైవ్ మాత్రమే' : 'Live only'} ({liveCount})
              </button>
            </div>
          );
        })()}

        {/* Arrival Board List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {loading && arrivals.length === 0 ? (
            <div className="p-5 space-y-3">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="h-16 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse"
                />
              ))}
            </div>
          ) : arrivals.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {t.noArrivals}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t.liveDataMissing}
              </p>
            </div>
          ) : (() => {
            const rf = routeFilter.trim().toLowerCase();
            const isFiltering = liveOnly || rf.length > 0;
            const visibleArrivals = arrivals
              .filter((entry) => {
                if (liveOnly && !entry.isLive) return false;
                if (!rf) return true;
                return (
                  entry.routeCode.toLowerCase().includes(rf) ||
                  entry.destination.toLowerCase().includes(rf) ||
                  entry.routeName.toLowerCase().includes(rf)
                );
              })
              .slice(0, isFiltering ? 8 : 3);

            if (visibleArrivals.length === 0) {
              return (
                <div className="p-6 text-center space-y-2">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {lang === 'te' ? 'ఈ ఫిల్టర్‌కు బస్సులు లేవు' : 'No matching buses at this stop'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setLiveOnly(false);
                      setRouteFilter('');
                    }}
                    className="min-h-[30px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {lang === 'te' ? 'ఫిల్టర్లు క్లియర్' : 'Clear filters'}
                  </button>
                </div>
              );
            }

            return visibleArrivals.map((entry, idx) => (
              <div
                key={`${entry.routeId}-${entry.busId}-${idx}`}
                className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md bg-teal-700 text-white font-mono text-xs font-bold">
                      {entry.routeCode}
                    </span>
                    <span className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                      {t.towards} {entry.destination}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 flex-wrap text-xs">
                    <span
                      className={`font-semibold ${
                        entry.isLive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {entry.isLive ? `● ${t.liveBadge}` : t.scheduledNotLive}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="font-mono text-slate-500 dark:text-slate-400">
                      {formatClockTime(entry.arrivalTimeIso)}
                    </span>
                    <span className="text-slate-400">·</span>
                    {(() => {
                      const isStale = Boolean(
                        entry.isLive && (feedMeta?.isStaleFallback || (feedMeta && !feedMeta.isFresh))
                      );
                      const pred = predictArrivalConfidence({
                        etaSeconds: entry.etaSeconds,
                        isLive: entry.isLive,
                        isStale,
                      });
                      const badgeCls =
                        pred.tier === 'high'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70'
                          : pred.tier === 'medium'
                            ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/70'
                            : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
                      return (
                        <span
                          title={lang === 'te' ? pred.summaryTe : pred.summaryEn}
                          className="inline-flex items-center gap-1.5"
                        >
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              isStale
                                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            ~{pred.lowMin}–{pred.highMin}m
                            {pred.addedDelayMin > 0 ? ` (+${pred.addedDelayMin}m)` : ''}
                            {isStale ? (lang === 'te' ? ' (పాత డేటా)' : ' (stale)') : ''}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-bold tabular-nums ${badgeCls}`}
                          >
                            {pred.confidencePct}%
                          </span>
                        </span>
                      );
                    })()}
                    {entry.distanceMeters !== null && entry.distanceMeters > 0 && (
                      <>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          {formatDistance(entry.distanceMeters)}
                        </span>
                      </>
                    )}
                    <span className="text-slate-400">·</span>
                    {(() => {
                      const cKey = `${entry.routeId}:${stop.id}`;
                      const conf = confirmations[cKey];
                      return (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              void submitArrivalConfirmation({ routeId: entry.routeId, stopId: stop.id, vote: 'up' }).then((updated) => {
                                if (updated) setConfirmations((prev) => ({ ...prev, [updated.key]: updated }));
                              });
                            }}
                            aria-label={`Confirm Route ${entry.routeCode} arrived`}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 text-slate-600 dark:text-slate-300 hover:text-emerald-700 dark:hover:text-emerald-400 text-[10px] font-mono cursor-pointer"
                          >
                            <ThumbsUp className="w-3 h-3" />
                            {conf?.up ?? 0}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void submitArrivalConfirmation({ routeId: entry.routeId, stopId: stop.id, vote: 'down' }).then((updated) => {
                                if (updated) setConfirmations((prev) => ({ ...prev, [updated.key]: updated }));
                              });
                            }}
                            aria-label={`Report Route ${entry.routeCode} did not arrive`}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-amber-50 dark:hover:bg-amber-950/60 text-slate-600 dark:text-slate-300 hover:text-amber-700 dark:hover:text-amber-400 text-[10px] font-mono cursor-pointer"
                          >
                            <ThumbsDown className="w-3 h-3" />
                            {conf?.down ?? 0}
                          </button>
                        </span>
                      );
                    })()}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <EtaCountdownRing etaSeconds={entry.etaSeconds} size={34} lang={lang} />
                  <div className="hidden sm:block">
                    <EtaFlipBadge etaSeconds={entry.etaSeconds} />
                  </div>
                  {speechSupported && (() => {
                    const rowKey = `row-${entry.routeId}-${entry.busId ?? idx}`;
                    const isRowSpeaking = speakingKey === rowKey;
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          handleSpeakToggle(
                            rowKey,
                            buildSingleArrivalTeluguText({
                              routeCode: entry.routeCode,
                              stopName: stop.name,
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
                        className={`min-h-[40px] min-w-[40px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                          isRowSpeaking
                            ? 'bg-red-600 border-red-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/60'
                        }`}
                      >
                        {isRowSpeaking ? (
                          <VolumeX className="w-4 h-4" />
                        ) : (
                          <Volume2 className="w-4 h-4" />
                        )}
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onFollowBus(entry.routeCode, entry.busId ?? undefined);
                    }}
                    className="min-h-[44px] px-3.5 rounded-xl bg-teal-700 hover:bg-teal-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    {t.followBus}
                  </button>
                </div>
              </div>
            ));
          })()}

          {/* Photo-Free Quick Stop Notes */}
          <div className="px-4 sm:px-5 py-3.5 bg-slate-50/60 dark:bg-slate-900/40 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                {t.stopNotes}
              </p>
              <span className="font-mono text-[10px] tabular-nums text-slate-400">
                {noteInput.length}/140
              </span>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = noteInput.trim();
                if (clean.length < 3 || postingNote) return;
                setPostingNote(true);
                void submitStopNote({ stopId: stop.id, text: clean })
                  .then((created) => {
                    if (created) {
                      setStopNotes((prev) => [created, ...prev].slice(0, 10));
                      setNoteInput('');
                      onNotePosted?.(created);
                    }
                  })
                  .finally(() => setPostingNote(false));
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                maxLength={140}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={t.addNotePlaceholder}
                className="flex-1 h-9 px-3 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              <button
                type="submit"
                disabled={postingNote || noteInput.trim().length < 3}
                className="h-9 px-3 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                {t.postNote}
              </button>
            </form>
            {stopNotes.length > 0 && (
              <ul className="space-y-1.5 max-h-28 overflow-y-auto">
                {stopNotes.slice(0, 4).map((note) => (
                  <li
                    key={note.id}
                    className="text-xs text-slate-700 dark:text-slate-300 flex items-start justify-between gap-2 py-1 border-b border-slate-100 dark:border-slate-800/60 last:border-b-0"
                  >
                    <span className="break-words">{note.text}</span>
                    <span className="text-[10px] font-mono text-slate-400 shrink-0">
                      {formatClockTime(note.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Footer Quick Action */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onCenterStop(stop);
              onClose();
            }}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
          >
            {t.viewOnMap}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold hover:bg-slate-800 dark:hover:bg-slate-600 transition-colors cursor-pointer"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
}
