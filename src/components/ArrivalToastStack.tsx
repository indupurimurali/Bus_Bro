import { useEffect, useRef, useState } from 'react';
import { AlarmClock, BellRing, Check, Copy, MapPin, Navigation, X } from 'lucide-react';
import type { AppLanguage } from '../shared/i18n.ts';
import type { ArrivalPushNotification } from '../shared/types.ts';
import { formatDistance, formatEta } from '../utils/formatters.ts';

const AUTO_DISMISS_MS = 12000;

interface ArrivalToastStackProps {
  notifications: ArrivalPushNotification[];
  lang?: AppLanguage;
  onDismiss: (id: string) => void;
  onSnooze?: (item: ArrivalPushNotification) => void;
  onTrackBus: (routeId: string, busId: string) => void;
  onFollowBus?: (routeCode: string, busId?: string) => void;
}

function ToastCard({
  item,
  lang,
  onDismiss,
  onSnooze,
  onTrackBus,
  onFollowBus,
}: {
  item: ArrivalPushNotification;
  lang: AppLanguage;
  onDismiss: (id: string) => void;
  onSnooze?: (item: ArrivalPushNotification) => void;
  onTrackBus: (routeId: string, busId: string) => void;
  onFollowBus?: (routeCode: string, busId?: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [entered, setEntered] = useState(false);
  const remainingMsRef = useRef(AUTO_DISMISS_MS);
  const startedAtRef = useRef<number>(Date.now());
  const [progressPct, setProgressPct] = useState(100);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    if (paused) {
      const elapsed = Date.now() - startedAtRef.current;
      remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
      setProgressPct(Math.max(0, (remainingMsRef.current / AUTO_DISMISS_MS) * 100));
      return;
    }
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(item.id), remainingMsRef.current);
    const tick = window.setInterval(() => {
      const elapsed = Date.now() - startedAtRef.current;
      const left = Math.max(0, remainingMsRef.current - elapsed);
      setProgressPct((left / AUTO_DISMISS_MS) * 100);
    }, 100);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(tick);
    };
  }, [item.id, onDismiss, paused]);

  const handleCopyAlert = async () => {
    const text =
      lang === 'te'
        ? `BUS_BRO రాక అలర్ట్: రూట్ ${item.routeCode} (${item.fleetNumber}) ${item.stopName} వద్దకు ${formatEta(item.etaSeconds)}లో వస్తోంది (${formatDistance(item.distanceMeters)} దూరంలో).`
        : `BUS_BRO Arrival Alert: Route ${item.routeCode} (${item.fleetNumber}) approaching ${item.stopName} in ${formatEta(item.etaSeconds)} (${formatDistance(item.distanceMeters)} away).`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  return (
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`pointer-events-auto relative overflow-hidden bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl p-4 text-slate-900 dark:text-slate-100 transition-all duration-200 ease-out motion-reduce:transition-none ${
        entered ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-3 scale-[0.98]'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 text-white mt-0.5"
            style={{ backgroundColor: item.routeColor }}
          >
            <BellRing className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-red-600 dark:text-red-400">
                {lang === 'te' ? 'రాక అలర్ట్' : 'Arrival Alert'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                {lang === 'te' ? 'రూట్' : 'Route'} {item.routeCode}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatEta(item.etaSeconds)}
              </span>
              {paused && (
                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-300">
                  {lang === 'te' ? 'ఆగింది' : 'Paused'}
                </span>
              )}
            </div>

            <p className="mt-1 font-display text-sm font-bold text-slate-950 dark:text-white leading-snug">
              {lang === 'te'
                ? `${item.fleetNumber} ${item.stopName} వద్దకు వస్తోంది`
                : `${item.fleetNumber} approaching ${item.stopName}`}
            </p>

            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              {lang === 'te' ? 'స్టాప్' : 'Stop'} {item.stopCode} ·{' '}
              <span className="font-mono tabular-nums">
                {formatDistance(item.distanceMeters)}
              </span>{' '}
              {lang === 'te' ? 'దూరంలో' : 'away'}
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onTrackBus(item.routeId, item.busId);
                  onDismiss(item.id);
                }}
                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5" />
                {lang === 'te' ? 'మ్యాప్‌లో చూడు' : 'Track on Map'}
              </button>
              {onFollowBus && (
                <button
                  type="button"
                  onClick={() => {
                    onFollowBus(item.routeCode, item.busId);
                    onDismiss(item.id);
                  }}
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-600 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  {lang === 'te' ? 'ఫాలో' : 'Follow'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleCopyAlert()}
                className="min-h-[34px] inline-flex items-center gap-1 px-2 text-xs font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {lang === 'te' ? 'కాపీ అయింది' : 'Copied'}
                    </span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>{lang === 'te' ? 'కాపీ' : 'Copy'}</span>
                  </>
                )}
              </button>
              {onSnooze && (
                <button
                  type="button"
                  onClick={() => onSnooze(item)}
                  className="min-h-[34px] inline-flex items-center gap-1 px-2 text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <AlarmClock className="w-3.5 h-3.5" />
                  {lang === 'te' ? '2ని స్నూజ్' : 'Snooze 2m'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onDismiss(item.id)}
                className="min-h-[34px] px-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap cursor-pointer"
              >
                {lang === 'te' ? 'మూసివేయి' : 'Dismiss'}
              </button>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          aria-label={lang === 'te' ? 'అలర్ట్ మూసివేయండి' : 'Dismiss arrival notification'}
          className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-md transition-colors shrink-0 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Smooth auto-dismiss countdown bar (freezes cleanly in place on hover) */}
      <div
        aria-hidden="true"
        style={{ width: `${progressPct}%` }}
        className={`absolute bottom-0 left-0 h-0.5 transition-[width] duration-100 ease-linear ${
          paused ? 'bg-slate-400 dark:bg-slate-500' : 'bg-red-600/80 dark:bg-red-400/80'
        }`}
      />
    </div>
  );
}

export function ArrivalToastStack({
  notifications,
  lang = 'en',
  onDismiss,
  onSnooze,
  onTrackBus,
  onFollowBus,
}: ArrivalToastStackProps) {
  useEffect(() => {
    if (notifications.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const latest = notifications[0];
        if (latest) onDismiss(latest.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [notifications, onDismiss]);

  if (notifications.length === 0) return null;

  return (
    <div
      aria-live="assertive"
      aria-label="Bus arrival alerts"
      className="fixed bottom-18 md:bottom-4 right-4 z-50 flex flex-col gap-2.5 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
    >
      {notifications.length >= 2 && (
        <div className="flex justify-end pointer-events-auto">
          <button
            type="button"
            onClick={() => notifications.forEach((item) => onDismiss(item.id))}
            className="px-3 py-1 rounded-full bg-slate-900/90 dark:bg-slate-800/95 border border-white/15 text-[11px] font-semibold text-white hover:bg-red-600 transition-colors shadow-md cursor-pointer"
          >
            {lang === 'te'
              ? `అన్నీ మూసివేయి (${notifications.length})`
              : `Dismiss all (${notifications.length})`}
          </button>
        </div>
      )}
      {notifications.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          lang={lang}
          onDismiss={onDismiss}
          onSnooze={onSnooze}
          onTrackBus={onTrackBus}
          onFollowBus={onFollowBus}
        />
      ))}
    </div>
  );
}
