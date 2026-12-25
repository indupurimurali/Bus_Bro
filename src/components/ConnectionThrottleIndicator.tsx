import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Gauge,
  Radio,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { AppLanguage } from '../shared/i18n.ts';
import {
  type ChannelResilienceState,
  type ResilienceEvent,
  type ResilienceSnapshot,
  buildResilienceDiagnostics,
  clearFirestoreQueue,
  flushFirestoreQueueNow,
  getResilienceSnapshot,
  subscribeResilienceState,
} from '../utils/backoffQueue.ts';
import { triggerSseReconnectNow } from '../services/busApiClient.ts';

interface ConnectionThrottleIndicatorProps {
  lang: AppLanguage;
  floatingOnlyWhenDegraded?: boolean;
}

function formatCountdown(nextRetryAtMs: number | null, nowMs: number): string | null {
  if (!nextRetryAtMs) return null;
  const remainingSec = Math.max(0, Math.ceil((nextRetryAtMs - nowMs) / 1000));
  return `${remainingSec}s`;
}

function formatEventTime(atMs: number): string {
  return new Date(atMs).toLocaleTimeString('en-IN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getEventDotClass(level: ResilienceEvent['level']): string {
  if (level === 'ok') return 'bg-emerald-500';
  if (level === 'warn') return 'bg-amber-500';
  if (level === 'error') return 'bg-rose-500';
  return 'bg-sky-500';
}

function getStatusMeta(
  ch: ChannelResilienceState,
  lang: AppLanguage
): {
  label: string;
  badgeClass: string;
  dotClass: string;
} {
  if (ch.status === 'offline') {
    return {
      label: lang === 'te' ? 'ఆఫ్‌లైన్' : 'Offline',
      badgeClass:
        'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800',
      dotClass: 'bg-rose-500',
    };
  }
  if (ch.channel === 'sse' && ch.transportMode === 'polling') {
    return {
      label: lang === 'te' ? 'పోలింగ్ ఫాల్‌బ్యాక్' : 'Polling fallback',
      badgeClass:
        'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-800',
      dotClass: 'bg-amber-500 animate-pulse',
    };
  }
  if (ch.status === 'throttled') {
    return {
      label: lang === 'te' ? 'త్రాటిల్‌డ్' : 'Throttled',
      badgeClass:
        'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-800',
      dotClass: 'bg-amber-500 animate-pulse',
    };
  }
  if (ch.status === 'backing_off' || ch.queueSize > 0) {
    return {
      label: lang === 'te' ? 'మళ్ళీ ప్రయత్నిస్తోంది' : 'Retrying',
      badgeClass:
        'bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800',
      dotClass: 'bg-sky-500 animate-pulse',
    };
  }
  return {
    label: lang === 'te' ? 'లైవ్' : 'Healthy',
    badgeClass:
      'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    dotClass: 'bg-emerald-500',
  };
}

export function ConnectionThrottleIndicator({
  lang,
  floatingOnlyWhenDegraded = false,
}: ConnectionThrottleIndicatorProps) {
  const [snap, setSnap] = useState<ResilienceSnapshot>(() => getResilienceSnapshot());
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [retryingSse, setRetryingSse] = useState(false);
  const [flushingFs, setFlushingFs] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return subscribeResilienceState((next) => {
      setSnap(next);
      setNowMs(Date.now());
    });
  }, []);

  const hasActiveCountdown =
    Boolean(snap.firestore.nextRetryAtMs) ||
    Boolean(snap.sse.nextRetryAtMs) ||
    snap.isAnyDegraded;

  useEffect(() => {
    if (!open && !hasActiveCountdown) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, hasActiveCountdown]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (floatingOnlyWhenDegraded && !snap.isAnyDegraded && !open) {
    return null;
  }

  const sseMeta = getStatusMeta(snap.sse, lang);
  const fsMeta = getStatusMeta(snap.firestore, lang);
  const sseCountdown = formatCountdown(snap.sse.nextRetryAtMs, nowMs);
  const fsCountdown = formatCountdown(snap.firestore.nextRetryAtMs, nowMs);

  const isPolling = snap.sse.transportMode === 'polling';
  const isThrottled =
    snap.sse.status === 'throttled' || snap.firestore.status === 'throttled' || isPolling;
  const isOffline =
    snap.sse.status === 'offline' || snap.firestore.status === 'offline';

  const triggerLabel = isOffline
    ? lang === 'te'
      ? 'కనెక్షన్ ఆఫ్‌లైన్'
      : 'Sync offline'
    : isPolling
      ? lang === 'te'
        ? 'పోలింగ్ మోడ్'
        : 'Polling'
      : isThrottled
        ? lang === 'te'
          ? 'హై ట్రాఫిక్ · త్రాటిల్'
          : 'Throttled'
        : snap.totalQueued > 0
          ? lang === 'te'
            ? `${snap.totalQueued} క్యూ`
            : `${snap.totalQueued} queued`
          : snap.isAnyDegraded
            ? lang === 'te'
              ? 'రీకనెక్ట్'
              : 'Retrying'
            : lang === 'te'
              ? 'కనెక్షన్ ఓకే'
              : 'Stream OK';

  const triggerClasses = isOffline
    ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
    : isThrottled
      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700'
      : snap.isAnyDegraded
        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 border-sky-200 dark:border-sky-800'
        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';

  const dotClasses = isOffline
    ? 'bg-rose-500'
    : isThrottled
      ? 'bg-amber-500 animate-pulse'
      : snap.isAnyDegraded
        ? 'bg-sky-500 animate-pulse'
        : 'bg-emerald-500';

  const handleReconnectSse = () => {
    setRetryingSse(true);
    triggerSseReconnectNow();
    window.setTimeout(() => setRetryingSse(false), 1000);
  };

  const handleFlushQueue = () => {
    setFlushingFs(true);
    flushFirestoreQueueNow();
    window.setTimeout(() => setFlushingFs(false), 1000);
  };

  const handleCopyDiagnostics = () => {
    const payload = buildResilienceDiagnostics();
    navigator.clipboard
      ?.writeText(payload)
      .then(() => {
        setCopiedDiag(true);
        window.setTimeout(() => setCopiedDiag(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <div
      ref={wrapperRef}
      className={
        floatingOnlyWhenDegraded ? 'fixed top-3 right-3 z-50' : 'relative inline-flex'
      }
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={
          lang === 'te'
            ? 'Firestore మరియు SSE కనెక్షన్ స్థితి'
            : 'Firestore and SSE connection throttling status'
        }
        className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shadow-xs ${triggerClasses}`}
      >
        <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${dotClasses}`} />
        {isThrottled ? (
          <Gauge className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Activity className="w-3.5 h-3.5 shrink-0" />
        )}
        <span>{triggerLabel}</span>
        {snap.totalQueued > 0 && isThrottled && (
          <span className="font-mono text-[10px] tabular-nums opacity-85">
            ({snap.totalQueued})
          </span>
        )}
        {(sseCountdown || fsCountdown) && snap.isAnyDegraded && (
          <span className="font-mono text-[10px] tabular-nums opacity-80">
            {fsCountdown ?? sseCountdown}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={lang === 'te' ? 'కనెక్షన్ & రీట్రై క్యూ' : 'Connection & Retry Queue'}
          className="absolute right-0 top-10 w-84 max-w-[calc(100vw-2rem)] rounded-2xl bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 shadow-2xl p-3.5 z-50 text-slate-900 dark:text-slate-100"
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2 min-w-0">
              <Gauge className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
              <h3 className="text-xs font-bold tracking-tight truncate">
                {lang === 'te'
                  ? 'కనెక్షన్ & ఆటో-రీట్రై క్యూ'
                  : 'Connection & Backoff Queue'}
              </h3>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleCopyDiagnostics}
                title={lang === 'te' ? 'డయాగ్నస్టిక్స్ కాపీ' : 'Copy diagnostics'}
                aria-label={lang === 'te' ? 'డయాగ్నస్టిక్స్ కాపీ' : 'Copy diagnostics'}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[10px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
              >
                {copiedDiag ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" />
                    <span>{lang === 'te' ? 'కాపీ అయింది' : 'Copied'}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{lang === 'te' ? 'కాపీ' : 'Copy'}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={lang === 'te' ? 'మూసివేయండి' : 'Close panel'}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 space-y-2.5">
            {/* APSRTC SSE Stream Row */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#11151B] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Radio className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                  <span>{lang === 'te' ? 'APSRTC లైవ్ స్ట్రీమ్' : 'APSRTC SSE Stream'}</span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${sseMeta.badgeClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${sseMeta.dotClass}`} />
                  {sseMeta.label}
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                {snap.sse.activeConnections !== null && (
                  <span className="font-mono tabular-nums">
                    {snap.sse.activeConnections} {lang === 'te' ? 'క్లయింట్లు' : 'clients'}
                  </span>
                )}
                {snap.sse.broadcastIntervalMs !== null && (
                  <span className="font-mono tabular-nums">
                    {Math.round(snap.sse.broadcastIntervalMs / 1000)}s{' '}
                    {lang === 'te' ? 'విరామం' : 'cadence'}
                  </span>
                )}
                {sseCountdown && (
                  <span className="font-mono tabular-nums text-amber-700 dark:text-amber-300 font-semibold">
                    {lang === 'te' ? `మళ్ళీ: ${sseCountdown}` : `Retry in ${sseCountdown}`}
                  </span>
                )}
              </div>

              {snap.sse.lastError && (
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2">
                  {snap.sse.lastError}
                </p>
              )}

              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[10px] text-slate-400">
                  {snap.sse.transportMode === 'polling'
                    ? lang === 'te'
                      ? 'ETag/304 15s పోలింగ్ యాక్టివ్'
                      : 'ETag/304 15s polling active'
                    : snap.sse.serverThrottled
                      ? lang === 'te'
                        ? 'హెవీ ట్రాఫిక్ మోడ్ (20s)'
                        : 'Adaptive 20s throttle active'
                      : snap.sse.attempt > 0
                        ? lang === 'te'
                          ? `ప్రయత్నం #${snap.sse.attempt}`
                          : `Backoff attempt #${snap.sse.attempt}`
                        : lang === 'te'
                          ? 'రియల్-టైమ్ సిద్ధంగా ఉంది'
                          : 'Real-time link active'}
                </span>
                <button
                  type="button"
                  onClick={handleReconnectSse}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100 text-[10px] font-semibold cursor-pointer transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${retryingSse ? 'animate-spin' : ''}`} />
                  {lang === 'te' ? 'రీకనెక్ట్' : 'Reconnect'}
                </button>
              </div>
            </div>

            {/* Firestore Cloud Sync Row */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#11151B] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  {snap.firestore.status === 'offline' ? (
                    <CloudOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />
                  )}
                  <span>{lang === 'te' ? 'Firestore క్లౌడ్ సింక్' : 'Firestore Cloud Sync'}</span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${fsMeta.badgeClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${fsMeta.dotClass}`} />
                  {fsMeta.label}
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                  {snap.firestore.queueSize}{' '}
                  {lang === 'te' ? 'క్యూలో ఉన్నాయి' : 'queued'}
                </span>
                {fsCountdown && (
                  <span className="font-mono tabular-nums text-amber-700 dark:text-amber-300 font-semibold">
                    {lang === 'te' ? `మళ్ళీ: ${fsCountdown}` : `Retry in ${fsCountdown}`}
                  </span>
                )}
              </div>

              {snap.firestore.lastError && (
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2">
                  {snap.firestore.lastError}
                </p>
              )}

              <div className="mt-2 flex items-center justify-between gap-2">
                {snap.firestore.queueSize > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleFlushQueue}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-semibold cursor-pointer transition-colors"
                    >
                      <RefreshCw className={`w-3 h-3 ${flushingFs ? 'animate-spin' : ''}`} />
                      {lang === 'te' ? 'ఇప్పుడు సింక్' : 'Flush Queue'}
                    </button>
                    <button
                      type="button"
                      onClick={() => clearFirestoreQueue()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-slate-700 dark:text-slate-200 hover:text-rose-700 dark:hover:text-rose-300 text-[10px] font-semibold cursor-pointer transition-colors"
                    >
                      <Trash2 className="w-3 h-3" />
                      {lang === 'te' ? 'క్లియర్' : 'Clear'}
                    </button>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3 h-3" />
                    {lang === 'te' ? 'పెండింగ్ రైట్‌లు లేవు' : 'No queued writes'}
                  </span>
                )}
              </div>
            </div>

            {/* Recent Events Timeline */}
            {snap.events.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-[#11151B]/80 p-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  {lang === 'te' ? 'ఇటీవలి రీట్రై ఈవెంట్‌లు' : 'Recent Retry Events'}
                </p>
                <ul className="space-y-1 max-h-28 overflow-y-auto pr-1">
                  {snap.events.slice(0, 6).map((evt) => (
                    <li
                      key={evt.id}
                      className="flex items-start gap-1.5 text-[10px] leading-snug text-slate-600 dark:text-slate-300"
                    >
                      <span
                        aria-hidden="true"
                        className={`w-1.5 h-1.5 rounded-full mt-1 shrink-0 ${getEventDotClass(evt.level)}`}
                      />
                      <span className="font-mono text-slate-400 tabular-nums shrink-0">
                        {formatEventTime(evt.atMs)}
                      </span>
                      <span className="truncate flex-1" title={evt.message}>
                        {evt.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <p className="mt-2.5 text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {lang === 'te'
              ? 'హెవీ ట్రాఫిక్‌లో డేటా నష్టాన్ని నివారించడానికి ఎక్స్‌పోనెన్షియల్ బ్యాక్‌ఆఫ్ & ఆటో-రీట్రై క్యూ ఆన్ అవుతుంది.'
              : 'Uses exponential backoff with jitter, persistent retry queue, and automatic ETag polling fallback during traffic spikes.'}
          </p>
        </div>
      )}
    </div>
  );
}
