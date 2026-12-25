import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Database, Download, RefreshCw, Trash2 } from 'lucide-react';
import { fetchStops } from '../services/busApiClient.ts';
import type { AppLanguage } from '../shared/i18n.ts';
import type { BusStop, BusTelemetry, TransitRoute } from '../shared/types.ts';
import {
  type OfflineIdbMeta,
  clearOfflineCacheIdb,
  loadOfflineSnapshotIdb,
  saveOfflineSnapshotIdb,
} from '../utils/indexedDbCache.ts';
import {
  formatFreshnessAge,
  saveOfflineBusesCache,
  saveOfflineRoutesCache,
  saveOfflineStopsCache,
} from '../utils/offlineCache.ts';

interface OfflinePackPanelProps {
  lang: AppLanguage;
  stops?: BusStop[];
  routes: TransitRoute[];
  buses: BusTelemetry[];
}

export function OfflinePackPanel({ lang, stops = [], routes, buses }: OfflinePackPanelProps) {
  const [meta, setMeta] = useState<OfflineIdbMeta | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  const loadMeta = useCallback(async () => {
    setLoadingMeta(true);
    try {
      const snap = await loadOfflineSnapshotIdb();
      setMeta(snap?.meta ?? null);
    } finally {
      setLoadingMeta(false);
    }
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const handleSavePack = async () => {
    if (saving) return;
    setSaving(true);
    setConfirmClear(false);
    setStatusNote(null);
    try {
      let stopsToSave = stops;
      if (stopsToSave.length === 0) {
        const fetched = await fetchStops();
        if (fetched.length > 0) stopsToSave = fetched;
      }
      const now = Date.now();
      if (stopsToSave.length > 0) saveOfflineStopsCache(stopsToSave);
      if (routes.length > 0) saveOfflineRoutesCache(routes);
      if (buses.length > 0) saveOfflineBusesCache(buses);

      const nextMeta = await saveOfflineSnapshotIdb({
        stops: stopsToSave.length > 0 ? stopsToSave : undefined,
        routes: routes.length > 0 ? routes : undefined,
        buses: buses.length > 0 ? buses : undefined,
        savedAtMs: now,
      });
      if (nextMeta) {
        setMeta(nextMeta);
        setStatusNote(
          lang === 'te'
            ? `${nextMeta.stopsCount} స్టాప్‌లు · ${nextMeta.routesCount} రూట్లు సేవ్ అయ్యాయి`
            : `Saved ${nextMeta.stopsCount} stops · ${nextMeta.routesCount} routes`
        );
      } else {
        setStatusNote(
          lang === 'te'
            ? 'ఈ బ్రౌజర్‌లో IndexedDB అందుబాటులో లేదు.'
            : 'Offline database unavailable in this browser.'
        );
      }
    } catch {
      setStatusNote(
        lang === 'te'
          ? 'ఆఫ్‌లైన్ ప్యాక్ సేవ్ చేయడంలో లోపం జరిగింది. మళ్ళీ ప్రయత్నించండి.'
          : 'Could not save offline pack right now. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleClearPack = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmClear(false);
      }, 4000);
      return;
    }
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    if (clearing) return;
    setClearing(true);
    setConfirmClear(false);
    try {
      await clearOfflineCacheIdb();
      try {
        window.localStorage.removeItem('busbro_vizag_offline_stops_v1');
        window.localStorage.removeItem('busbro_vizag_offline_routes_v1');
        window.localStorage.removeItem('busbro_vizag_offline_buses_v1');
        window.localStorage.removeItem('busbro_vizag_offline_meta_v1');
      } catch {
        // Ignore storage restrictions
      }
      setMeta(null);
      setStatusNote(lang === 'te' ? 'ఆఫ్‌లైన్ క్యాష్ క్లియర్ అయింది.' : 'Offline cache cleared.');
    } finally {
      setClearing(false);
    }
  };

  const lastSavedAtMs =
    meta?.busesSavedAtMs ?? meta?.routesSavedAtMs ?? meta?.stopsSavedAtMs ?? null;
  const ageText = lastSavedAtMs
    ? formatFreshnessAge(lastSavedAtMs, Date.now(), lang).label
    : lang === 'te'
      ? 'ఇంకా సేవ్ కాలేదు'
      : 'Not saved yet';

  const hasSavedData = Boolean(
    meta && (meta.stopsCount > 0 || meta.routesCount > 0 || meta.busesCount > 0)
  );

  return (
    <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <div>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              {lang === 'te' ? 'ఆఫ్‌లైన్ వైజాగ్ డేటా ప్యాక్' : 'Offline Vizag Pack'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {lang === 'te'
                ? 'సిగ్నల్ లేని ప్రాంతాలలో స్టాప్‌లు, రూట్లు మరియు చివరి బస్సు సమయాలు చూడండి.'
                : 'Keep full Vizag stops, route lines, and last-known arrivals ready for dead zones.'}
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono font-bold tabular-nums border ${
            hasSavedData
              ? 'border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300'
              : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
          }`}
        >
          {loadingMeta ? '…' : ageText}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {lang === 'te' ? 'స్టాప్‌లు' : 'Stops'}
          </div>
          <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-950 dark:text-white">
            {loadingMeta ? '—' : (meta?.stopsCount ?? 0)}
          </div>
        </div>
        <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {lang === 'te' ? 'రూట్లు' : 'Routes'}
          </div>
          <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-950 dark:text-white">
            {loadingMeta ? '—' : (meta?.routesCount ?? 0)}
          </div>
        </div>
        <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {lang === 'te' ? 'బస్సులు' : 'Buses'}
          </div>
          <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-950 dark:text-white">
            {loadingMeta ? '—' : (meta?.busesCount ?? 0)}
          </div>
        </div>
        <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {lang === 'te' ? 'సమయ బోర్డులు' : 'Arrival boards'}
          </div>
          <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-950 dark:text-white">
            {loadingMeta ? '—' : (meta?.cachedStopsWithArrivals ?? 0)}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleSavePack()}
          disabled={saving}
          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-semibold rounded-lg border border-teal-600 bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white transition-colors cursor-pointer"
        >
          {saving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          {saving
            ? lang === 'te'
              ? 'సేవ్ అవుతోంది...'
              : 'Saving pack…'
            : hasSavedData
              ? lang === 'te'
                ? 'ఆఫ్‌లైన్ ప్యాక్ రిఫ్రెష్'
                : 'Refresh offline pack'
              : lang === 'te'
                ? 'ఆఫ్‌లైన్ ప్యాక్ సేవ్'
                : 'Save offline pack'}
        </button>

        <button
          type="button"
          onClick={() => void handleClearPack()}
          disabled={clearing || (!hasSavedData && !confirmClear)}
          className={`min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
            confirmClear
              ? 'border-red-600 bg-red-600 text-white hover:bg-red-700'
              : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 hover:border-red-200 dark:hover:border-red-800 text-slate-700 dark:text-slate-200 hover:text-red-700 dark:hover:text-red-300'
          }`}
        >
          <Trash2 className="w-3.5 h-3.5" />
          {confirmClear
            ? lang === 'te'
              ? 'ఖచ్చితంగా క్లియర్ చేయాలా?'
              : 'Tap again to clear'
            : lang === 'te'
              ? 'క్యాష్ క్లియర్'
              : 'Clear cache'}
        </button>

        {statusNote && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 dark:text-teal-300">
            <Check className="w-3.5 h-3.5" />
            {statusNote}
          </span>
        )}
      </div>
    </div>
  );
}
