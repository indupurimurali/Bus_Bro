import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Wifi, WifiOff, X } from 'lucide-react';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { formatFreshnessAge } from '../utils/offlineCache.ts';

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}

export function OfflineBanner({
  lang,
  cachedAtMs,
  cachedBusCount,
  cachedStopCount,
  onRetry,
}: {
  lang: AppLanguage;
  cachedAtMs?: number | null;
  cachedBusCount?: number;
  cachedStopCount?: number;
  onRetry?: () => void;
}) {
  const isOnline = useOnlineStatus();
  const prevOnlineRef = useRef(isOnline);
  const onRetryRef = useRef(onRetry);
  const [showBackOnline, setShowBackOnline] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryCountdown, setRetryCountdown] = useState(15);
  const t = getStrings(lang);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    onRetryRef.current = onRetry;
  }, [onRetry]);

  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = isOnline;
    if (!wasOnline && isOnline) {
      setShowBackOnline(true);
      setDismissed(false);
      setRetrying(false);
      setRetryCountdown(15);
      const timer = window.setTimeout(() => setShowBackOnline(false), 3500);
      return () => window.clearTimeout(timer);
    }
    if (!isOnline) {
      setShowBackOnline(false);
      setDismissed(false);
      setRetryCountdown(15);
    }
  }, [isOnline]);

  useEffect(() => {
    if (isOnline) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
      setRetryCountdown((prev) => {
        if (prev <= 1) {
          onRetryRef.current?.();
          return 15;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [isOnline]);

  const handleRetry = () => {
    if (retrying) return;
    setRetrying(true);
    setRetryCountdown(15);
    setNowMs(Date.now());
    onRetry?.();
    window.setTimeout(() => setRetrying(false), 1200);
  };

  if (isOnline && showBackOnline) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-18 md:bottom-4 left-4 right-4 md:right-auto z-50 flex items-center gap-2 rounded-xl bg-emerald-600 text-white px-3.5 py-2.5 text-xs font-semibold shadow-lg"
      >
        <Wifi className="w-4 h-4 shrink-0" />
        <span>
          {lang === 'te'
            ? 'మళ్ళీ ఆన్‌లైన్ · లైవ్ బస్సులు సింక్ అవుతున్నాయి'
            : 'Back online · syncing live buses'}
        </span>
      </div>
    );
  }

  if (isOnline || dismissed) return null;

  const ageLabel = cachedAtMs ? formatFreshnessAge(cachedAtMs, nowMs, lang).label : null;
  const countLabel =
    typeof cachedBusCount === 'number' && cachedBusCount > 0
      ? lang === 'te'
        ? `${cachedBusCount} బస్సులు`
        : `${cachedBusCount} buses`
      : null;
  const stopsLabel =
    typeof cachedStopCount === 'number' && cachedStopCount > 0
      ? lang === 'te'
        ? `${cachedStopCount} స్టాప్‌లు`
        : `${cachedStopCount} stops`
      : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-18 md:bottom-4 left-4 right-4 md:right-auto z-50 flex items-center gap-2.5 rounded-xl bg-amber-600 text-white pl-3.5 pr-2 py-2 text-xs font-semibold shadow-lg"
    >
      <WifiOff className="w-4 h-4 shrink-0" />
      <span className="flex-1 min-w-0">
        {t.offlineBanner}
        {countLabel ? ` · ${countLabel}` : ''}
        {stopsLabel ? ` · ${stopsLabel}` : ''}
        {ageLabel ? ` · ${lang === 'te' ? 'క్యాష్' : 'Cached'} ${ageLabel}` : ''}
        <span className="ml-1.5 font-mono text-[10px] opacity-85 tabular-nums">
          ({retryCountdown}s)
        </span>
      </span>
      <button
        type="button"
        onClick={handleRetry}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-white text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
      >
        <RefreshCw className={`w-3 h-3 ${retrying ? 'animate-spin' : ''}`} />
        <span>{lang === 'te' ? 'మళ్ళీ' : 'Retry'}</span>
      </button>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label={lang === 'te' ? 'సందేశాన్ని మూసివేయండి' : 'Dismiss offline banner'}
        className="p-1 rounded-lg hover:bg-white/20 text-white transition-colors cursor-pointer shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
