import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  MapPin,
  Moon,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { findAlternativeRoutes } from '../shared/stopSearch.ts';
import { OfflinePackPanel } from './OfflinePackPanel.tsx';
import {
  type AlertPreferences,
  DEFAULT_ALERT_PREFS,
  LEAD_TIME_OPTIONS,
  getBrowserNotificationPermission,
  playGentleChime,
  requestBrowserNotificationPermission,
} from '../services/arrivalNotificationService.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import type {
  AlertSeverity,
  ArrivalPushNotification,
  BusTelemetry,
  FeedMeta,
  RefreshIntervalSec,
  ServiceAlert,
  StartTabPreference,
  TransitRoute,
  WatchedStopSubscription,
} from '../shared/types.ts';
import {
  formatDistance,
  formatEpochIst,
  formatEta,
  formatRelativeEpoch,
  formatTimeShort,
  getAlertSeverityMeta,
} from '../utils/formatters.ts';
import {
  type VoicePreferences,
  buildSingleArrivalTeluguText,
  getAvailableVoices,
  getTeluguVoiceStatus,
  loadVoicePreferences,
  saveVoicePreferences,
  speakTelugu,
} from '../utils/teluguSpeech.ts';

interface AlertsViewProps {
  stops?: import('../shared/types.ts').BusStop[];
  routes: TransitRoute[];
  alerts: ServiceAlert[];
  buses: BusTelemetry[];
  feed: FeedMeta;
  lang: AppLanguage;
  savedRouteIds: string[];
  watchedStops: WatchedStopSubscription[];
  pushHistory: ArrivalPushNotification[];
  alertPrefs: AlertPreferences;
  startTabPref?: StartTabPreference;
  refreshIntervalSec?: RefreshIntervalSec;
  onUpdateStartTabPref?: (next: StartTabPreference) => void;
  onUpdateRefreshInterval?: (next: RefreshIntervalSec) => void;
  onUpdateAlertPrefs: (next: AlertPreferences) => void;
  onTriggerIncident: (busId: string, delayMinutes: number, reason: string) => Promise<void>;
  onResolveAlert: (alertId: string) => Promise<void>;
  onTrackRoute: (routeId: string, busId?: string) => void;
  onSelectStopForRoute: (routeId: string, stopId: string, thresholdSeconds?: number) => void;
  onToggleWatchStop: (routeId: string, stopId: string) => void;
  onTestPush: (routeId: string, stopId: string, thresholdSeconds?: number) => void;
  onClearPushHistory?: () => void;
}

export function AlertsView({
  stops = [],
  routes,
  alerts,
  buses,
  feed,
  lang,
  savedRouteIds,
  watchedStops,
  pushHistory,
  alertPrefs,
  startTabPref = 'auto',
  refreshIntervalSec = 12,
  onUpdateStartTabPref,
  onUpdateRefreshInterval,
  onUpdateAlertPrefs,
  onTriggerIncident,
  onResolveAlert,
  onTrackRoute,
  onSelectStopForRoute,
  onToggleWatchStop,
  onTestPush,
  onClearPushHistory,
}: AlertsViewProps) {
  const t = getStrings(lang);
  const [targetBusId, setTargetBusId] = useState(buses[0]?.id ?? '');
  const [delayMinutes, setDelayMinutes] = useState(10);
  const [reason, setReason] = useState('Heavy junction traffic on NH16 corridor');
  const [submitting, setSubmitting] = useState(false);
  const [showAdvisoryForm, setShowAdvisoryForm] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<'all' | AlertSeverity>('all');
  const [advisoryQuery, setAdvisoryQuery] = useState('');
  const [copiedAlertId, setCopiedAlertId] = useState<string | null>(null);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission | 'unsupported'>(
    getBrowserNotificationPermission
  );
  const voiceStatus = getTeluguVoiceStatus();
  const [voicePrefs, setVoicePrefs] = useState<VoicePreferences>(loadVoicePreferences);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>(getAvailableVoices);
  const [importNotice, setImportNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const syncVoices = () => setAvailableVoices(getAvailableVoices());
    syncVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', syncVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', syncVoices);
    };
  }, []);

  const updateVoicePrefs = (next: VoicePreferences) => {
    setVoicePrefs(next);
    saveVoicePreferences(next);
  };

  useEffect(() => {
    if ((!targetBusId || !buses.some((b) => b.id === targetBusId)) && buses.length > 0) {
      setTargetBusId(buses[0].id);
    }
  }, [buses, targetBusId]);

  const savedRoutes = routes.filter((r) => savedRouteIds.includes(r.id));

  const handleEnableBrowserAlerts = async () => {
    const result = await requestBrowserNotificationPermission();
    setBrowserPerm(result);
    if (result === 'granted') {
      onUpdateAlertPrefs({ ...alertPrefs, browserNotificationsEnabled: true });
    } else {
      onUpdateAlertPrefs({ ...alertPrefs, browserNotificationsEnabled: false });
    }
  };

  const handleToggleBrowserAlerts = async () => {
    if (alertPrefs.browserNotificationsEnabled) {
      onUpdateAlertPrefs({ ...alertPrefs, browserNotificationsEnabled: false });
      return;
    }
    await handleEnableBrowserAlerts();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBusId) return;
    setSubmitting(true);
    try {
      await onTriggerIncident(targetBusId, delayMinutes, reason);
      setShowAdvisoryForm(false);
    } finally {
      setSubmitting(false);
    }
  };

  const getNearestEtaForStop = (routeId: string, stopId: string): number | null => {
    const routeBuses = buses.filter((b) => b.routeId === routeId);
    let best: number | null = null;
    for (const bus of routeBuses) {
      const match = bus.upcomingStops.find((u) => u.stopId === stopId);
      if (match && (best === null || match.etaSeconds < best)) {
        best = match.etaSeconds;
      }
    }
    return best;
  };

  const browserStatusText =
    browserPerm === 'unsupported'
      ? t.alertsUnsupported
      : browserPerm === 'denied'
        ? t.alertsBlocked
        : alertPrefs.browserNotificationsEnabled && browserPerm === 'granted'
          ? t.alertsEnabled
          : t.enableAlerts;

  return (
    <section className="w-full max-w-6xl mx-auto px-4 lg:px-6 py-6 pb-24 md:pb-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Preferences + Saved Stop Alerts + Live Advisories */}
      <div className="lg:col-span-8 space-y-6">
        {/* Alert Preferences Bar */}
        <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <BellRing className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
              <div>
                <h1 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                  {t.savedRouteWatches}
                </h1>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  {t.savedRouteWatchesDesc}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleToggleBrowserAlerts()}
              disabled={browserPerm === 'unsupported' || browserPerm === 'denied'}
              className={`min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                alertPrefs.browserNotificationsEnabled && browserPerm === 'granted'
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-red-600 hover:bg-red-700 text-white'
              }`}
            >
              {alertPrefs.browserNotificationsEnabled && browserPerm === 'granted' ? (
                <Bell className="w-3.5 h-3.5" />
              ) : (
                <BellOff className="w-3.5 h-3.5" />
              )}
              {browserStatusText}
            </button>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
            {/* Lead time selector */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                {t.defaultLeadTime}
              </span>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl">
                {LEAD_TIME_OPTIONS.map((opt) => {
                  const active = alertPrefs.defaultThresholdSeconds === opt.seconds;
                  return (
                    <button
                      key={opt.seconds}
                      type="button"
                      onClick={() =>
                        onUpdateAlertPrefs({ ...alertPrefs, defaultThresholdSeconds: opt.seconds })
                      }
                      className={`min-h-[34px] px-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                        active
                          ? 'bg-white dark:bg-red-600 text-slate-950 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {lang === 'te' ? opt.labelTe : opt.labelEn}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sound, Vibration & Telugu Voice ETA toggles */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !alertPrefs.soundEnabled;
                  onUpdateAlertPrefs({ ...alertPrefs, soundEnabled: next });
                  if (next) playGentleChime();
                }}
                aria-pressed={alertPrefs.soundEnabled}
                className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap ${
                  alertPrefs.soundEnabled
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {alertPrefs.soundEnabled ? (
                  <Volume2 className="w-3.5 h-3.5" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5" />
                )}
                {t.soundChime}
              </button>

              <button
                type="button"
                onClick={() => {
                  playGentleChime();
                }}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition-colors cursor-pointer whitespace-nowrap"
              >
                <BellRing className="w-3.5 h-3.5" />
                {lang === 'te' ? 'చైమ్ టెస్ట్' : 'Test chime'}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateAlertPrefs({
                    ...alertPrefs,
                    vibrationEnabled: !alertPrefs.vibrationEnabled,
                  })
                }
                className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap ${
                  alertPrefs.vibrationEnabled
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                {t.vibrationAlert}
              </button>

              {voiceStatus.supported && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !alertPrefs.voiceTeluguEnabled;
                      onUpdateAlertPrefs({ ...alertPrefs, voiceTeluguEnabled: next });
                      if (next) {
                        speakTelugu('తెలుగు బస్సు రాక వాయిస్ అలర్ట్లు ఆన్ అయ్యాయి.');
                      }
                    }}
                    aria-pressed={alertPrefs.voiceTeluguEnabled}
                    className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap ${
                      alertPrefs.voiceTeluguEnabled
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {alertPrefs.voiceTeluguEnabled ? (
                      <Volume2 className="w-3.5 h-3.5" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5" />
                    )}
                    {t.voiceAlertsTelugu}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      speakTelugu(
                        buildSingleArrivalTeluguText({
                          routeCode: buses[0]?.routeCode ?? '400',
                          stopName: buses[0]?.nextStopName ?? 'RTC Complex',
                          destination: buses[0]?.destination ?? 'RK Beach',
                          etaSeconds: 180,
                          isLive: true,
                        })
                      )
                    }
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/60 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    {t.testVoiceTelugu}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Schedule Windows: Quiet Hours, Weekdays Only & Battery / Data Saver */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onUpdateAlertPrefs({ ...alertPrefs, weekdaysOnly: !alertPrefs.weekdaysOnly })
              }
              aria-pressed={alertPrefs.weekdaysOnly}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap ${
                alertPrefs.weekdaysOnly
                  ? 'bg-red-600 text-white border-red-600'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {t.weekdaysOnly}
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateAlertPrefs({
                  ...alertPrefs,
                  quietHoursEnabled: !alertPrefs.quietHoursEnabled,
                })
              }
              aria-pressed={alertPrefs.quietHoursEnabled}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap ${
                alertPrefs.quietHoursEnabled
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              {t.quietHours}
            </button>

            {alertPrefs.quietHoursEnabled && (
              <div className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <select
                  aria-label="Quiet hours start"
                  value={alertPrefs.quietStartHour}
                  onChange={(e) =>
                    onUpdateAlertPrefs({ ...alertPrefs, quietStartHour: Number(e.target.value) })
                  }
                  className="h-9 px-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"
                >
                  {[20, 21, 22, 23, 0].map((hr) => (
                    <option key={hr} value={hr}>
                      {hr === 0 ? '12 AM' : hr > 12 ? `${hr - 12} PM` : `${hr} AM`}
                    </option>
                  ))}
                </select>
                <span>–</span>
                <select
                  aria-label="Quiet hours end"
                  value={alertPrefs.quietEndHour}
                  onChange={(e) =>
                    onUpdateAlertPrefs({ ...alertPrefs, quietEndHour: Number(e.target.value) })
                  }
                  className="h-9 px-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"
                >
                  {[5, 6, 7, 8, 9].map((hr) => (
                    <option key={hr} value={hr}>
                      {hr} AM
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                onUpdateAlertPrefs({ ...alertPrefs, dataSaverMode: !alertPrefs.dataSaverMode })
              }
              aria-pressed={alertPrefs.dataSaverMode}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap ml-auto ${
                alertPrefs.dataSaverMode
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              <Zap className="w-3.5 h-3.5" />
              {t.dataSaver}
            </button>
          </div>

          {/* Startup Screen & Refresh Interval Controls */}
          {(onUpdateStartTabPref || onUpdateRefreshInterval) && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-4 text-xs">
              {onUpdateStartTabPref && (
                <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400">
                  <span className="font-medium">{t.startupTab}</span>
                  <select
                    aria-label={t.startupTab}
                    value={startTabPref}
                    onChange={(e) => onUpdateStartTabPref(e.target.value as StartTabPreference)}
                    className="h-9 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="auto">{lang === 'te' ? 'ఆటో (డెస్క్‌టాప్: డ్యాష్, ఫోన్: సెర్చ్)' : 'Auto (Desktop: Dash, Mobile: Search)'}</option>
                    <option value="dashboard">{t.dashboard}</option>
                    <option value="search">{t.searchTab}</option>
                    <option value="map">{t.liveMap}</option>
                    <option value="routes">{t.routesAndStops}</option>
                  </select>
                </label>
              )}
              {onUpdateRefreshInterval && (
                <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400">
                  <span className="font-medium">{t.refreshInterval}</span>
                  <select
                    aria-label={t.refreshInterval}
                    value={refreshIntervalSec}
                    onChange={(e) => onUpdateRefreshInterval(Number(e.target.value) as RefreshIntervalSec)}
                    className="h-9 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100"
                  >
                    <option value={12}>12s</option>
                    <option value={30}>30s</option>
                    <option value={60}>60s</option>
                    <option value={0}>{lang === 'te' ? 'మాన్యువల్' : 'Manual'}</option>
                  </select>
                </label>
              )}
            </div>
          )}

          {/* Telugu Voice Customization (Speed, Voice Picker, Auto-Read Stop Board) */}
          {voiceStatus.supported && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-5 gap-y-2.5 text-xs">
              <div className="flex items-center gap-2">
                <label htmlFor="voice-speed-slider" className="font-medium text-slate-600 dark:text-slate-400">
                  {t.voiceSpeed}
                </label>
                <input
                  id="voice-speed-slider"
                  type="range"
                  min={0.7}
                  max={1.25}
                  step={0.05}
                  value={voicePrefs.rate}
                  onChange={(e) => updateVoicePrefs({ ...voicePrefs, rate: Number(e.target.value) })}
                  className="w-24 accent-teal-600 cursor-pointer"
                />
                <span className="font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-200 w-9">
                  {voicePrefs.rate.toFixed(2)}×
                </span>
              </div>

              {availableVoices.length > 0 && (
                <select
                  aria-label="Preferred Telugu or Indian voice"
                  value={voicePrefs.preferredVoiceURI ?? ''}
                  onChange={(e) =>
                    updateVoicePrefs({
                      ...voicePrefs,
                      preferredVoiceURI: e.target.value || null,
                    })
                  }
                  className="h-9 max-w-[200px] px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200"
                >
                  <option value="">
                    {lang === 'te' ? 'ఆటో తెలుగు వాయిస్' : 'Auto Telugu voice'}
                  </option>
                  {availableVoices.map((v, idx) => (
                    <option key={`${v.voiceURI}-${v.lang}-${idx}`} value={v.voiceURI}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() =>
                  updateVoicePrefs({
                    ...voicePrefs,
                    autoSpeakOnStopOpen: !voicePrefs.autoSpeakOnStopOpen,
                  })
                }
                aria-pressed={voicePrefs.autoSpeakOnStopOpen}
                className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer ${
                  voicePrefs.autoSpeakOnStopOpen
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Volume2 className="w-3 h-3" />
                {t.autoReadStop}
              </button>
            </div>
          )}

          {/* Reset & Backup Preferences Row */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
            {importNotice && (
              <span
                role="status"
                className={`mr-auto text-[11px] font-semibold ${
                  importNotice.ok
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {importNotice.text}
              </span>
            )}
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > 128_000) {
                  setImportNotice({
                    ok: false,
                    text: lang === 'te' ? 'ఫైల్ చాలా పెద్దది.' : 'Backup file is too large.',
                  });
                  return;
                }
                file
                  .text()
                  .then((text) => {
                    const parsed = JSON.parse(text) as {
                      alertPrefs?: Partial<AlertPreferences>;
                      startTabPref?: string;
                      refreshIntervalSec?: number;
                      voicePrefs?: Partial<VoicePreferences>;
                    };
                    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid');
                    if (parsed.alertPrefs && typeof parsed.alertPrefs === 'object') {
                      const ap = parsed.alertPrefs;
                      onUpdateAlertPrefs({
                        ...DEFAULT_ALERT_PREFS,
                        ...alertPrefs,
                        ...(typeof ap.browserNotificationsEnabled === 'boolean'
                          ? { browserNotificationsEnabled: ap.browserNotificationsEnabled }
                          : {}),
                        ...(typeof ap.soundEnabled === 'boolean' ? { soundEnabled: ap.soundEnabled } : {}),
                        ...(typeof ap.vibrationEnabled === 'boolean' ? { vibrationEnabled: ap.vibrationEnabled } : {}),
                        ...(typeof ap.voiceTeluguEnabled === 'boolean'
                          ? { voiceTeluguEnabled: ap.voiceTeluguEnabled }
                          : {}),
                        ...(typeof ap.weekdaysOnly === 'boolean' ? { weekdaysOnly: ap.weekdaysOnly } : {}),
                        ...(typeof ap.dataSaverMode === 'boolean' ? { dataSaverMode: ap.dataSaverMode } : {}),
                        ...(typeof ap.quietHoursEnabled === 'boolean'
                          ? { quietHoursEnabled: ap.quietHoursEnabled }
                          : {}),
                        ...(typeof ap.quietStartHour === 'number' && Number.isFinite(ap.quietStartHour)
                          ? { quietStartHour: Math.max(0, Math.min(23, Math.floor(ap.quietStartHour))) }
                          : {}),
                        ...(typeof ap.quietEndHour === 'number' && Number.isFinite(ap.quietEndHour)
                          ? { quietEndHour: Math.max(0, Math.min(23, Math.floor(ap.quietEndHour))) }
                          : {}),
                        ...(typeof ap.defaultThresholdSeconds === 'number' && Number.isFinite(ap.defaultThresholdSeconds)
                          ? { defaultThresholdSeconds: Math.max(30, Math.min(900, Math.round(ap.defaultThresholdSeconds))) }
                          : {}),
                      });
                    }
                    if (
                      parsed.startTabPref &&
                      ['auto', 'search', 'dashboard', 'map', 'routes'].includes(parsed.startTabPref)
                    ) {
                      onUpdateStartTabPref?.(parsed.startTabPref as StartTabPreference);
                    }
                    if (
                      parsed.refreshIntervalSec === 0 ||
                      parsed.refreshIntervalSec === 12 ||
                      parsed.refreshIntervalSec === 30 ||
                      parsed.refreshIntervalSec === 60
                    ) {
                      onUpdateRefreshInterval?.(parsed.refreshIntervalSec);
                    }
                    if (parsed.voicePrefs && typeof parsed.voicePrefs === 'object') {
                      const vp = parsed.voicePrefs;
                      updateVoicePrefs({
                        rate:
                          typeof vp.rate === 'number' && Number.isFinite(vp.rate)
                            ? Math.max(0.7, Math.min(1.25, vp.rate))
                            : voicePrefs.rate,
                        preferredVoiceURI:
                          typeof vp.preferredVoiceURI === 'string' ? vp.preferredVoiceURI : null,
                        autoSpeakOnStopOpen:
                          typeof vp.autoSpeakOnStopOpen === 'boolean'
                            ? vp.autoSpeakOnStopOpen
                            : voicePrefs.autoSpeakOnStopOpen,
                      });
                    }
                    setImportNotice({
                      ok: true,
                      text: lang === 'te' ? 'బ్యాకప్ రీస్టోర్ అయింది!' : 'Preferences restored from backup.',
                    });
                    window.setTimeout(() => setImportNotice(null), 3500);
                  })
                  .catch(() => {
                    setImportNotice({
                      ok: false,
                      text: lang === 'te' ? 'చెల్లని JSON ఫైల్.' : 'Invalid backup JSON file.',
                    });
                  });
              }}
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              {lang === 'te' ? 'బ్యాకప్ ఇంపోర్ట్' : 'Import JSON'}
            </button>
            <button
              type="button"
              onClick={() => {
                const payload = {
                  exportedAt: new Date().toISOString(),
                  alertPrefs,
                  startTabPref,
                  refreshIntervalSec,
                  voicePrefs,
                };
                const blob = new Blob([JSON.stringify(payload, null, 2)], {
                  type: 'application/json',
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `busbro-preferences-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {lang === 'te' ? 'సెట్టింగ్స్ బ్యాకప్ (JSON)' : 'Export backup JSON'}
            </button>
            <button
              type="button"
              onClick={() => {
                onUpdateAlertPrefs({ ...DEFAULT_ALERT_PREFS });
                onUpdateStartTabPref?.('auto');
                onUpdateRefreshInterval?.(12);
                updateVoicePrefs({
                  rate: 0.95,
                  preferredVoiceURI: null,
                  autoSpeakOnStopOpen: false,
                });
              }}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 hover:border-red-200 dark:hover:border-red-800 text-slate-700 dark:text-slate-200 hover:text-red-700 dark:hover:text-red-300 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {lang === 'te' ? 'డిఫాల్ట్‌కు రీసెట్' : 'Reset to defaults'}
            </button>
            <span
              className={`min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-semibold rounded-lg border ml-auto ${
                feed.isFresh
                  ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  feed.isFresh ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                }`}
              />
              {feed.isFresh
                ? lang === 'te'
                  ? `లైవ్ GPS · ${feed.vizagVehicleCount} బస్సులు`
                  : `Live GPS · ${feed.vizagVehicleCount} buses`
                : lang === 'te'
                  ? 'షెడ్యూల్డ్ ఫాల్‌బ్యాక్'
                  : 'Schedule fallback'}
            </span>
          </div>

          <OfflinePackPanel lang={lang} stops={stops} routes={routes} buses={buses} />

          {/* Saved routes list */}
          {savedRoutes.length === 0 ? (
            <div className="py-6 text-center border-t border-slate-100 dark:border-slate-800">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.noSavedRoutesYet}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t.noSavedRoutesDesc}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
              {savedRoutes.map((route) => {
                const sub = watchedStops.find((w) => w.routeId === route.id && w.enabled);
                const selectedStopId = sub?.stopId ?? '';
                const thresholdSec = sub?.thresholdSeconds ?? alertPrefs.defaultThresholdSeconds;
                const nearestEta = selectedStopId
                  ? getNearestEtaForStop(route.id, selectedStopId)
                  : null;
                const isWithinWindow = nearestEta !== null && nearestEta <= thresholdSec;

                return (
                  <div
                    key={route.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: route.color }}
                        />
                        <p className="font-display text-sm font-bold text-slate-950 dark:text-white truncate">
                          {route.code} · {route.name}
                        </p>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {selectedStopId ? (
                          <>
                            {lang === 'te' ? 'లైవ్ రాక సమయం:' : 'Live ETA:'}{' '}
                            <span
                              className={`font-mono font-semibold tabular-nums ${
                                isWithinWindow
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              {nearestEta !== null
                                ? formatEta(nearestEta)
                                : lang === 'te'
                                  ? 'ట్రాకింగ్...'
                                  : 'Tracking...'}
                            </span>
                            <span aria-hidden="true" className="mx-1.5 text-slate-300 dark:text-slate-700">
                              ·
                            </span>
                            <span className="tabular-nums">
                              ≤ {Math.round(thresholdSec / 60)} {lang === 'te' ? 'నిమి' : 'min'}
                            </span>
                          </>
                        ) : lang === 'te' ? (
                          'అలర్ట్ ఆన్ చేయడానికి స్టాప్ ఎంచుకోండి'
                        ) : (
                          'Choose a stop to enable arrival alerts'
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        aria-label={`Select watched stop for Route ${route.code}`}
                        value={selectedStopId}
                        onChange={(e) => {
                          const nextStopId = e.target.value;
                          if (!nextStopId && sub) {
                            onToggleWatchStop(route.id, sub.stopId);
                          } else if (nextStopId) {
                            onSelectStopForRoute(route.id, nextStopId, thresholdSec);
                          }
                        }}
                        className="h-10 px-2.5 text-xs text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500 max-w-[200px]"
                      >
                        <option value="">
                          {lang === 'te' ? 'ఆఫ్ (స్టాప్ ఎంచుకోండి)' : 'Off (choose stop)'}
                        </option>
                        {route.stops.map((stop) => (
                          <option key={stop.id} value={stop.id}>
                            {stop.name}
                          </option>
                        ))}
                      </select>

                      {selectedStopId && (
                        <>
                          <select
                            aria-label={`Alert lead time for Route ${route.code}`}
                            value={thresholdSec}
                            onChange={(e) =>
                              onSelectStopForRoute(route.id, selectedStopId, Number(e.target.value))
                            }
                            className="h-10 px-2 text-xs font-mono text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                          >
                            {LEAD_TIME_OPTIONS.map((opt) => (
                              <option key={opt.seconds} value={opt.seconds}>
                                ≤ {lang === 'te' ? opt.labelTe : opt.labelEn}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => onTestPush(route.id, selectedStopId, thresholdSec)}
                            className="inline-flex items-center gap-1.5 h-10 px-3 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                            {t.testAlert}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {pushHistory.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {t.recentAlertsLog} ({pushHistory.length})
                </h2>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const csvRows = [
                        'Time,Route,Fleet Number,Stop,ETA (sec),Distance (m)',
                        ...pushHistory.map((item) =>
                          [
                            `"${item.createdAt}"`,
                            `"${item.routeCode.replace(/"/g, '""')}"`,
                            `"${item.fleetNumber.replace(/"/g, '""')}"`,
                            `"${item.stopName.replace(/"/g, '""')}"`,
                            item.etaSeconds,
                            item.distanceMeters,
                          ].join(',')
                        ),
                      ];
                      const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `busbro-alert-history-${new Date().toISOString().slice(0, 10)}.csv`;
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      URL.revokeObjectURL(url);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 rounded-lg transition-colors cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    CSV
                  </button>
                  {onClearPushHistory && (
                    <button
                      type="button"
                      onClick={onClearPushHistory}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      {lang === 'te' ? 'క్లియర్' : 'Clear'}
                    </button>
                  )}
                </div>
              </div>
              <ul className="space-y-1">
                {(showAllHistory ? pushHistory : pushHistory.slice(0, 8)).map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onTrackRoute(item.routeId, item.busId)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/60 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
                    >
                      <span className="truncate">
                        <strong className="font-mono text-slate-900 dark:text-white">
                          {item.fleetNumber}
                        </strong>{' '}
                        → <strong className="text-slate-900 dark:text-white">{item.stopName}</strong>{' '}
                        ({item.routeCode})
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {formatEta(item.etaSeconds)} · {formatDistance(item.distanceMeters)} ·{' '}
                        {formatTimeShort(item.createdAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {pushHistory.length > 8 && (
                <button
                  type="button"
                  onClick={() => setShowAllHistory((prev) => !prev)}
                  className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                >
                  {showAllHistory ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      {lang === 'te' ? 'తక్కువ చూపించు' : 'Show fewer'}
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      {lang === 'te'
                        ? `మొత్తం ${pushHistory.length} అలర్ట్లు చూపించు`
                        : `Show all ${pushHistory.length} alerts`}
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Live APSRTC Corridor Delays */}
        {(() => {
          const q = advisoryQuery.trim().toLowerCase();
          const filteredAlerts = alerts.filter((a) => {
            if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
            if (!q) return true;
            return (
              a.routeCode.toLowerCase().includes(q) ||
              a.title.toLowerCase().includes(q) ||
              a.detail.toLowerCase().includes(q)
            );
          });

          const handleCopyAdvisory = (alert: ServiceAlert, label: string) => {
            const text = `BUS_BRO Advisory · Route ${alert.routeCode} (${label})\n${alert.title}\n${alert.detail}`;
            navigator.clipboard
              ?.writeText(text)
              .then(() => {
                setCopiedAlertId(alert.id);
                window.setTimeout(() => setCopiedAlertId((cur) => (cur === alert.id ? null : cur)), 1800);
              })
              .catch(() => {});
          };

          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="font-display text-xl font-bold text-slate-950 dark:text-white">
                    {t.activeAdvisories}
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {filteredAlerts.length} {lang === 'te' ? 'యాక్టివ్' : 'active'}
                  </span>
                </div>
                {alerts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={advisoryQuery}
                        onChange={(e) => setAdvisoryQuery(e.target.value)}
                        placeholder={lang === 'te' ? 'రూట్ / కీవర్డ్...' : 'Search route or keyword...'}
                        aria-label={lang === 'te' ? 'సలహాలలో వెతకండి' : 'Search advisories'}
                        className="h-8 w-44 pl-8 pr-7 text-[11px] rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                      {advisoryQuery && (
                        <button
                          type="button"
                          onClick={() => setAdvisoryQuery('')}
                          aria-label={lang === 'te' ? 'శోధన క్లియర్' : 'Clear search'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl">
                      {(
                        [
                          { id: 'all', en: 'All', te: 'అన్నీ' },
                          { id: 'disruption', en: 'Critical', te: 'తీవ్రం' },
                          { id: 'delay', en: 'Delay', te: 'ఆలస్యం' },
                          { id: 'advisory', en: 'Info', te: 'సమాచారం' },
                        ] as const
                      ).map((chip) => {
                        const active = severityFilter === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={() => setSeverityFilter(chip.id)}
                            className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                              active
                                ? 'bg-white dark:bg-red-600 text-slate-950 dark:text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            {lang === 'te' ? chip.te : chip.en}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {filteredAlerts.length === 0 ? (
                <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center">
                  <CheckCircle2 className="w-7 h-7 text-emerald-600 dark:text-emerald-400 mx-auto" />
                  <p className="mt-2.5 font-display text-base font-bold text-slate-950 dark:text-white">
                    {alerts.length === 0
                      ? t.noActiveAdvisories
                      : lang === 'te'
                        ? 'ఈ ఫిల్టర్‌కు సలహాలు లేవు'
                        : 'No advisories match this filter'}
                  </p>
                  {alerts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSeverityFilter('all');
                        setAdvisoryQuery('');
                      }}
                      className="mt-3 min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {lang === 'te' ? 'ఫిల్టర్లు రీసెట్' : 'Reset filters'}
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredAlerts.map((alert) => {
                    const meta = getAlertSeverityMeta(alert.severity);
                    const isCopied = copiedAlertId === alert.id;
                    return (
                      <article
                        key={alert.id}
                        className={`p-5 rounded-2xl border bg-white dark:bg-[#14181F] ${meta.surfaceClass} dark:border-slate-800`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className={`font-semibold ${meta.textClass} dark:text-amber-300`}>
                                {meta.label}
                              </span>
                              <span aria-hidden="true" className="text-slate-400">·</span>
                              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                                Route {alert.routeCode}
                              </span>
                              <span aria-hidden="true" className="text-slate-400">·</span>
                              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {formatTimeShort(alert.createdAt)}
                              </span>
                            </div>
                            <h3 className="mt-1.5 font-display text-base font-bold text-slate-950 dark:text-white">
                              {alert.title}
                            </h3>
                            <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                              {alert.detail}
                            </p>
                            {(alert.severity === 'delay' || alert.severity === 'disruption') && (() => {
                              const delayedRoute = routes.find(
                                (r) => r.id === alert.routeId || r.code === alert.routeCode
                              );
                              const alternatives = findAlternativeRoutes(delayedRoute, routes, buses, 2);
                              if (alternatives.length === 0) return null;
                              return (
                                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                    {lang === 'te' ? 'ప్రత్యామ్నాయం:' : 'Try instead:'}
                                  </span>
                                  {alternatives.map((alt) => (
                                    <button
                                      key={alt.routeId}
                                      type="button"
                                      onClick={() => onTrackRoute(alt.routeId, alt.recommendedBusId)}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200 text-[11px] font-semibold hover:bg-teal-100 dark:hover:bg-teal-900/60 transition-colors cursor-pointer"
                                    >
                                      <span className="font-mono font-bold">Route {alt.routeCode}</span>
                                      <span className="opacity-75 font-mono">
                                        · {alt.liveBusCount > 0 ? `${alt.liveBusCount} live` : 'active'}
                                        {alt.avgDelayMinutes === 0 ? ' · on time' : ` · +${alt.avgDelayMinutes}m`}
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              );
                            })()}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCopyAdvisory(alert, meta.label)}
                              title={lang === 'te' ? 'సలహా కాపీ చేయండి' : 'Copy advisory summary'}
                              aria-label={lang === 'te' ? 'సలహా కాపీ చేయండి' : `Copy advisory for Route ${alert.routeCode}`}
                              className="min-h-[38px] inline-flex items-center gap-1.5 px-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                            >
                              {isCopied ? (
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span className="hidden sm:inline">
                                {isCopied
                                  ? lang === 'te'
                                    ? 'కాపీ అయింది'
                                    : 'Copied'
                                  : lang === 'te'
                                    ? 'కాపీ'
                                    : 'Copy'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onTrackRoute(alert.routeId, alert.busId)}
                              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                            >
                              <MapPin className="w-3.5 h-3.5" />
                              {lang === 'te' ? 'చూడు' : 'Inspect'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onResolveAlert(alert.id)}
                              className="min-h-[38px] px-3 text-xs font-semibold text-white bg-slate-900 dark:bg-red-600 hover:bg-slate-800 dark:hover:bg-red-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                            >
                              {t.dismissAlert}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* Right Column: Live Network Snapshot + Collapsible Advisory Composer */}
      <div className="lg:col-span-4 space-y-5">
        <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              {lang === 'te' ? 'లైవ్ నెట్‌వర్క్ సమాచారం' : 'Live Network Status'}
            </h2>
            <span
              className={`text-xs font-semibold ${
                feed.isFresh
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {feed.isFresh
                ? lang === 'te'
                  ? 'తాజా డేటా'
                  : 'Fresh (≤ 3m)'
                : lang === 'te'
                  ? 'ఆలస్యం'
                  : 'Delayed'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 pt-1">
            <div className="p-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
              <span className="block font-mono text-lg font-bold tabular-nums text-slate-950 dark:text-white">
                {feed.vizagVehicleCount}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {lang === 'te' ? 'వైజాగ్' : 'Vizag'}
              </span>
            </div>
            <div className="p-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
              <span className="block font-mono text-lg font-bold tabular-nums text-slate-950 dark:text-white">
                {feed.totalFeedVehicles}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {lang === 'te' ? 'మొత్తం AP' : 'AP total'}
              </span>
            </div>
            <div className="p-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
              <span className="block font-mono text-lg font-bold tabular-nums text-slate-950 dark:text-white">
                {feed.localRouteCount}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {lang === 'te' ? 'రూట్లు' : 'Routes'}
              </span>
            </div>
          </div>

          <div
            className={`p-3 rounded-xl border text-xs leading-relaxed ${
              feed.isFresh
                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-950 dark:text-emerald-200'
                : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-950 dark:text-amber-200'
            }`}
          >
            {feed.feedTimeEpoch
              ? `${t.lastUpdated}: ${formatEpochIst(feed.feedTimeEpoch)} (${formatRelativeEpoch(feed.feedTimeEpoch)}).`
              : lang === 'te'
                ? 'APSRTC GTFS-Realtime ఫీడ్ కోసం వేచి ఉన్నాము.'
                : 'Waiting for feed timestamp from APSRTC GTFS-Realtime.'}
          </div>
        </div>

        {/* Collapsible Dispatcher / Test Advisory Drawer */}
        <div className="bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvisoryForm((prev) => !prev)}
            className="w-full min-h-[52px] px-5 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-display text-sm font-bold text-slate-950 dark:text-white">
                {t.publishAdvisory}
              </span>
            </div>
            {showAdvisoryForm ? (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            )}
          </button>

          {showAdvisoryForm && (
            <form
              onSubmit={handleSubmit}
              className="px-5 pb-5 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-4"
            >
              <div>
                <label
                  htmlFor="sim-bus"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {lang === 'te' ? 'APSRTC బస్సు' : 'Target APSRTC Vehicle'}
                </label>
                <select
                  id="sim-bus"
                  value={targetBusId}
                  onChange={(e) => setTargetBusId(e.target.value)}
                  className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  {buses.slice(0, 40).map((bus) => (
                    <option key={bus.id} value={bus.id}>
                      {bus.fleetNumber} · Route {bus.routeCode} ({bus.routeName})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-baseline justify-between mb-1.5">
                  <label
                    htmlFor="sim-delay"
                    className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    {lang === 'te' ? 'అంచనా ఆలస్యం' : 'Estimated Delay'}
                  </label>
                  <span className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-white">
                    +{delayMinutes} min
                  </span>
                </div>
                <input
                  id="sim-delay"
                  type="range"
                  min={2}
                  max={30}
                  value={delayMinutes}
                  onChange={(e) => setDelayMinutes(Number(e.target.value))}
                  className="w-full accent-red-600"
                />
              </div>

              <div>
                <label
                  htmlFor="sim-reason"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {lang === 'te' ? 'వివరణ' : 'Advisory Note'}
                </label>
                <input
                  id="sim-reason"
                  type="text"
                  required
                  maxLength={120}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[
                    'Heavy junction traffic on NH16',
                    'Bus breakdown near stop',
                    'Traffic signal outage',
                    'Road diversion / festival rush',
                    'Waterlogging slow movement',
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setReason(preset)}
                      className="px-2 py-1 text-[10px] font-medium rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-300 transition-colors cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || buses.length === 0}
                className="w-full min-h-[42px] px-4 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-xl transition-colors cursor-pointer"
              >
                {submitting
                  ? lang === 'te'
                    ? 'పంపుతున్నాము...'
                    : 'Publishing...'
                  : t.publishAdvisory}
              </button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
