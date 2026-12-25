import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  Footprints,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { computeDistanceMeters } from '../shared/transitEngine.ts';
import type { BusStop, BusTelemetry, LatLng } from '../shared/types.ts';
import {
  buildGoogleMapsWalkingUrl,
  computeBearingDegrees,
  formatCompass,
  formatDistance,
  formatEta,
} from '../utils/formatters.ts';
import type { LiveGeolocationController } from '../utils/useLiveGeolocation.ts';
import {
  type VoiceSearchSession,
  isVoiceSearchSupported,
  startVoiceSearch,
} from '../utils/voiceSearch.ts';

interface StopsNearMeDrawerProps {
  isOpen: boolean;
  stops: BusStop[];
  buses?: BusTelemetry[];
  lang: AppLanguage;
  favouriteStopIds: string[];
  geo: LiveGeolocationController;
  onClose: () => void;
  onSelectStop: (stop: BusStop) => void;
  onFocusStopOnMap?: (stop: BusStop) => void;
  onToggleFavouriteStop: (stopId: string) => void;
  onStartMapPin?: () => void;
}

const FALLBACK_LANDMARKS: Array<{ name: string; pos: LatLng }> = [
  { name: 'Dwaraka Bus Station (RTC)', pos: { lat: 17.7252, lng: 83.3065 } },
  { name: 'Railway Station', pos: { lat: 17.7219, lng: 83.2896 } },
  { name: 'Maddilapalem', pos: { lat: 17.7374, lng: 83.3212 } },
  { name: 'NAD Junction', pos: { lat: 17.7445, lng: 83.2314 } },
  { name: 'Simhachalam', pos: { lat: 17.7664, lng: 83.2505 } },
  { name: 'Gajuwaka', pos: { lat: 17.6889, lng: 83.2089 } },
  { name: 'Kurmannapalem', pos: { lat: 17.6902, lng: 83.1642 } },
  { name: 'MVP Colony', pos: { lat: 17.7421, lng: 83.3372 } },
  { name: 'RK Beach', pos: { lat: 17.7143, lng: 83.3236 } },
  { name: 'Siripuram', pos: { lat: 17.7204, lng: 83.3168 } },
];

export function StopsNearMeDrawer({
  isOpen,
  stops,
  buses = [],
  lang,
  favouriteStopIds,
  geo,
  onClose,
  onSelectStop,
  onFocusStopOnMap,
  onToggleFavouriteStop,
  onStartMapPin,
}: StopsNearMeDrawerProps) {
  const t = getStrings(lang);
  const [areaSearch, setAreaSearch] = useState('');
  const [radiusFilterM, setRadiusFilterM] = useState<0 | 500 | 1000 | 2000>(0);
  const [liveOnly, setLiveOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'distance' | 'buses'>('distance');
  const [copiedStopId, setCopiedStopId] = useState<string | null>(null);
  const [copiedGps, setCopiedGps] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const voiceSessionRef = useState<{ current: VoiceSearchSession | null }>({ current: null })[0];
  const micSupported = isVoiceSearchSupported();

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
      onResult: (transcript) => setAreaSearch(transcript),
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

  useEffect(() => {
    if (!isOpen) {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      setIsListening(false);
    }
  }, [isOpen, voiceSessionRef]);

  // If browser permission is already granted when opening the drawer and we don't yet have a GPS fix, fetch immediately.
  useEffect(() => {
    if (!isOpen) return;
    if (
      geo.permissionState === 'granted' &&
      geo.status === 'idle' &&
      (!geo.location || geo.location.source !== 'gps')
    ) {
      geo.requestLocation();
    }
  }, [isOpen, geo.permissionState, geo.status, geo.location, geo.requestLocation]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const anchorPos = geo.location?.coords ?? null;
  const anchorLabel = geo.location?.label ?? '';
  const isUsingLiveGps = geo.location?.source === 'gps';
  const accuracyMeters = geo.location?.accuracyMeters ?? null;

  const matchingAreaStops = useMemo(() => {
    const q = areaSearch.trim().toLowerCase();
    if (!q) return [];
    return stops
      .filter((s) => s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q))
      .slice(0, 6);
  }, [areaSearch, stops]);

  const { liveBusCountByStop, soonestLiveByStop } = useMemo(() => {
    const counts = new Map<string, number>();
    const soonest = new Map<string, { routeCode: string; etaSeconds: number }>();
    for (const b of buses) {
      if (b.dataSource !== 'live') continue;
      for (const u of b.upcomingStops) {
        counts.set(u.stopId, (counts.get(u.stopId) ?? 0) + 1);
        const existing = soonest.get(u.stopId);
        if (
          typeof u.etaSeconds === 'number' &&
          Number.isFinite(u.etaSeconds) &&
          u.etaSeconds >= 0 &&
          (!existing || u.etaSeconds < existing.etaSeconds)
        ) {
          soonest.set(u.stopId, { routeCode: b.routeCode, etaSeconds: u.etaSeconds });
        }
      }
    }
    return { liveBusCountByStop: counts, soonestLiveByStop: soonest };
  }, [buses]);

  const nearestStops = useMemo(() => {
    if (!anchorPos || stops.length === 0) return [];
    const list = stops
      .map((stop) => {
        const distM = Math.round(computeDistanceMeters(anchorPos, stop.position));
        // Average brisk city walking pace: 80 meters/minute (~4.8 km/h)
        const walkMin = Math.max(1, Math.round(distM / 80));
        const bearing = computeBearingDegrees(anchorPos, stop.position);
        const walkDir = formatCompass(bearing);
        const liveBusCount = liveBusCountByStop.get(stop.id) ?? 0;
        const nextArrival = soonestLiveByStop.get(stop.id) ?? null;
        return { stop, distM, walkMin, walkDir, liveBusCount, nextArrival };
      })
      .filter((x) => {
        if (radiusFilterM > 0 && x.distM > radiusFilterM) return false;
        if (liveOnly && x.liveBusCount === 0) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'buses' && b.liveBusCount !== a.liveBusCount) {
          return b.liveBusCount - a.liveBusCount;
        }
        return a.distM - b.distM;
      });
    return list.slice(0, 12);
  }, [anchorPos, stops, radiusFilterM, liveOnly, sortBy, liveBusCountByStop, soonestLiveByStop]);

  const isOutsideVizag =
    isUsingLiveGps && nearestStops.length > 0 && nearestStops[0].distM > 25_000;

  const showPermissionPromptCard =
    !anchorPos &&
    (geo.status === 'idle' || geo.status === 'locating') &&
    geo.permissionState !== 'denied' &&
    geo.permissionState !== 'unsupported';

  const showErrorBanner =
    geo.status === 'denied' ||
    geo.status === 'timeout' ||
    geo.status === 'unavailable' ||
    geo.status === 'unsupported';

  const permissionBadge =
    geo.permissionState === 'granted'
      ? {
          label: lang === 'te' ? 'అనుమతి: ఆన్' : 'Permission: Allowed',
          cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300',
        }
      : geo.permissionState === 'denied'
        ? {
            label: lang === 'te' ? 'అనుమతి: బ్లాక్' : 'Permission: Blocked',
            cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300',
          }
        : {
            label: lang === 'te' ? 'అనుమతి: అడగండి' : 'Permission: Ask',
            cls: 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300',
          };

  const fullAppHref = typeof window !== 'undefined' ? window.location.href : '/';

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.stopsNearMe}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-[#161B22] text-slate-900 dark:text-slate-100 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
          <span className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 pt-3 pb-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                {t.stopsNearMe}
              </h2>
              <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${permissionBadge.cls}`}>
                {permissionBadge.label}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {geo.status === 'locating'
                ? t.waitingForPermission
                : isUsingLiveGps && accuracyMeters !== null
                  ? `${t.gpsActive} · ±${accuracyMeters}m`
                  : anchorLabel || t.allowLocationTitle}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => geo.requestLocation()}
              disabled={geo.status === 'locating'}
              className="min-h-[44px] px-3 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {geo.status === 'locating' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LocateFixed className="w-4 h-4" />
              )}
              {geo.status === 'locating' ? t.locating : t.useMyLocation}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t.close}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Explicit Location Permission Request Card */}
        {showPermissionPromptCard && (
          <div className="px-4 sm:px-5 py-4 bg-red-50/80 dark:bg-red-950/25 border-b border-red-200 dark:border-red-900/50 space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-red-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                {geo.status === 'locating' ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Navigation className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                  {t.allowLocationTitle}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                  {geo.status === 'locating' ? t.waitingForPermission : t.allowLocationDesc}
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={() => geo.requestLocation()}
                disabled={geo.status === 'locating'}
                className="flex-1 min-h-[46px] px-4 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
              >
                {geo.status === 'locating' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t.locating}
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    {t.allowLocationBtn}
                  </>
                )}
              </button>
              {onStartMapPin && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onStartMapPin();
                  }}
                  className="min-h-[46px] px-3.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                >
                  <Crosshair className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  {lang === 'te' ? 'మ్యాప్‌లో పిన్ చేయండి' : 'Pin on Map'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Permission Denied / Timeout / Unavailable Banner + Retry + Open in Full Tab + Pin on Map */}
        {showErrorBanner && (
          <div className="px-4 sm:px-5 py-3.5 bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-900/60 space-y-2.5">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-950 dark:text-amber-100 space-y-0.5">
                <p className="font-semibold">
                  {geo.status === 'timeout' ? t.gpsTimeout : t.locationDenied}
                </p>
                <p className="text-amber-800 dark:text-amber-200/90 leading-relaxed">
                  {geo.errorMessage || t.enableInBrowserHint}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {geo.status !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => geo.requestLocation()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {t.tryAgain}
                </button>
              )}
              {geo.isEmbeddedIframe && (
                <a
                  href={fullAppHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[40px] px-3.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {lang === 'te' ? 'పూర్తి ట్యాబ్‌లో GPS తెరవండి' : 'Open in Full Tab for GPS'}
                </a>
              )}
              {onStartMapPin && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onStartMapPin();
                  }}
                  className="min-h-[40px] px-3.5 rounded-xl bg-white dark:bg-slate-800 border border-amber-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-amber-100/60 dark:hover:bg-slate-700 cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  {lang === 'te' ? 'మ్యాప్‌లో పిన్ చేయండి' : 'Pin on Map'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Active Live GPS Banner */}
        {anchorPos && isUsingLiveGps && !showErrorBanner && (
          <div className="border-b border-slate-200 dark:border-slate-800">
            <div className="px-4 sm:px-5 py-2 bg-emerald-50 dark:bg-emerald-950/30 flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-300">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                {t.gpsActive}
                {accuracyMeters !== null ? ` (±${accuracyMeters}m)` : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  const coords = `${anchorPos.lat.toFixed(5)}, ${anchorPos.lng.toFixed(5)}`;
                  navigator.clipboard
                    ?.writeText(coords)
                    .then(() => {
                      setCopiedGps(true);
                      window.setTimeout(() => setCopiedGps(false), 1800);
                    })
                    .catch(() => {});
                }}
                title={lang === 'te' ? 'GPS కోఆర్డినేట్లు కాపీ చేయండి' : 'Copy GPS coordinates'}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-700 dark:text-emerald-300 hover:underline tabular-nums cursor-pointer"
              >
                <span>
                  {anchorPos.lat.toFixed(5)}, {anchorPos.lng.toFixed(5)}
                </span>
                {copiedGps ? (
                  <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3 h-3 opacity-75" />
                )}
              </button>
            </div>

            {isOutsideVizag && (
              <div className="px-4 sm:px-5 py-2 bg-amber-50 dark:bg-amber-950/25 border-t border-amber-200/70 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200">
                {t.outsideVizagHint}
              </div>
            )}
          </div>
        )}

        {/* Quick Vizag Area Search + Landmark Switcher */}
        <div className="px-4 sm:px-5 py-2.5 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={areaSearch}
              onChange={(e) => setAreaSearch(e.target.value)}
              placeholder={
                lang === 'te'
                  ? 'వైజాగ్ ఏరియా / స్టాప్ వెతకండి (MVP, జగదాంబ, మధురవాడ)...'
                  : 'Or type your Vizag area / stop (MVP, Jagadamba, Madhurawada)...'
              }
              className={`w-full min-h-[40px] pl-9 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 ${
                micSupported ? 'pr-16' : 'pr-8'
              }`}
            />
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {areaSearch && (
                <button
                  type="button"
                  onClick={() => setAreaSearch('')}
                  aria-label={lang === 'te' ? 'సెర్చ్ క్లియర్ చేయండి' : 'Clear search'}
                  className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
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
                        ? 'వాయిస్ ఏరియా సెర్చ్'
                        : 'Voice area search'
                  }
                  className={`p-1 rounded-lg transition-colors cursor-pointer ${
                    isListening
                      ? 'bg-red-600 text-white animate-pulse'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {isListening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
          </div>

          {matchingAreaStops.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {matchingAreaStops.map((stop) => (
                <button
                  key={stop.id}
                  type="button"
                  onClick={() => {
                    geo.setManualLocation(stop.position, stop.name);
                    setAreaSearch('');
                  }}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-200 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900 cursor-pointer"
                >
                  {stop.name}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1.5 overflow-x-auto busbro-scroll pb-0.5">
            {onStartMapPin && anchorPos && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onStartMapPin();
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 inline-flex items-center gap-1"
              >
                <Crosshair className="w-3.5 h-3.5" />
                {lang === 'te' ? 'మ్యాప్ పిన్' : 'Pin on Map'}
              </button>
            )}
            {FALLBACK_LANDMARKS.map((lm) => (
              <button
                key={lm.name}
                type="button"
                onClick={() => geo.setManualLocation(lm.pos, lm.name)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  anchorLabel === lm.name
                    ? 'bg-slate-900 dark:bg-teal-600 text-white'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                }`}
              >
                {lm.name}
              </button>
            ))}
          </div>
          {anchorPos && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {(
                [
                  { id: 0, label: lang === 'te' ? 'అన్నీ' : 'All' },
                  { id: 500, label: '500m' },
                  { id: 1000, label: '1 km' },
                  { id: 2000, label: '2 km' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRadiusFilterM(opt.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                    radiusFilterM === opt.id
                      ? 'bg-teal-700 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              {buses.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setLiveOnly((prev) => !prev)}
                    aria-pressed={liveOnly}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors inline-flex items-center gap-1 ${
                      liveOnly
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-1.5 h-1.5 rounded-full ${liveOnly ? 'bg-white' : 'bg-emerald-500'}`}
                    />
                    {lang === 'te' ? 'లైవ్ బస్సులు' : 'Live buses'}
                  </button>

                  <select
                    aria-label={lang === 'te' ? 'స్టాప్‌లను క్రమబద్ధీకరించండి' : 'Sort nearby stops'}
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'distance' | 'buses')}
                    className="ml-auto h-7 px-2 rounded-md text-[11px] font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                  >
                    <option value="distance">{lang === 'te' ? 'దగ్గరివి' : 'Sort: Nearest'}</option>
                    <option value="buses">{lang === 'te' ? 'ఎక్కువ బస్సులు' : 'Most live buses'}</option>
                  </select>
                </>
              )}
            </div>
          )}
        </div>

        {/* Closest Stops List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {nearestStops.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
              <p>
                {radiusFilterM > 0 && anchorPos
                  ? lang === 'te'
                    ? `${radiusFilterM >= 1000 ? `${radiusFilterM / 1000} కి.మీ.` : `${radiusFilterM} మీ.`} పరిధిలో స్టాప్‌లు లేవు`
                    : `No stops within ${radiusFilterM >= 1000 ? `${radiusFilterM / 1000} km` : `${radiusFilterM}m`}.`
                  : geo.status === 'locating'
                    ? t.locatingYou
                    : t.allowLocationDesc}
              </p>
              {(radiusFilterM > 0 || liveOnly) && anchorPos && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRadiusFilterM(0);
                      setLiveOnly(false);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    {lang === 'te' ? 'అన్ని స్టాప్‌లు చూపించు' : 'Show all nearby stops'}
                  </button>
                  {onStartMapPin && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onStartMapPin();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      {lang === 'te' ? 'మ్యాప్‌లో పిన్ మార్చండి' : 'Move pin on map'}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            nearestStops.map(({ stop, distM, walkMin, walkDir, liveBusCount, nextArrival }) => {
              const isFav = favouriteStopIds.includes(stop.id);
              const walkUrl = buildGoogleMapsWalkingUrl(anchorPos, stop.position);
              return (
                <div
                  key={stop.id}
                  className="px-4 sm:px-5 py-3 flex items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onSelectStop(stop);
                    }}
                    className="flex-1 min-w-0 text-left min-h-[44px] flex flex-col justify-center cursor-pointer"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <MapPin className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                      <span className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                        {stop.name}
                      </span>
                      {liveBusCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-mono font-bold tabular-nums shrink-0">
                          {liveBusCount} {lang === 'te' ? 'లైవ్' : 'live'}
                        </span>
                      )}
                      {nextArrival && (
                        <span className="px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-950/50 border border-red-200/80 dark:border-red-900/60 text-red-700 dark:text-red-300 text-[10px] font-mono font-bold tabular-nums shrink-0">
                          {nextArrival.routeCode} · {formatEta(nextArrival.etaSeconds)}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-wrap">
                      <span className="font-mono font-semibold text-red-600 dark:text-red-400 tabular-nums">
                        {formatDistance(distM)}
                      </span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Footprints className="w-3.5 h-3.5" />
                        {walkMin} {t.walkMin} ({t.walkHead} {walkDir})
                      </span>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {onFocusStopOnMap && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onFocusStopOnMap(stop);
                        }}
                        aria-label={lang === 'te' ? `${stop.name} మ్యాప్‌లో చూడండి` : `Jump to ${stop.name} on map`}
                        title={lang === 'te' ? 'మ్యాప్‌లో చూడండి' : 'Jump to stop on map'}
                        className="min-h-[40px] min-w-[40px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                      >
                        <MapIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const text = `${stop.name} (APSRTC Stop #${stop.code})`;
                        navigator.clipboard?.writeText(text).then(() => {
                          setCopiedStopId(stop.id);
                          window.setTimeout(
                            () => setCopiedStopId((prev) => (prev === stop.id ? null : prev)),
                            1600
                          );
                        }).catch(() => {});
                      }}
                      aria-label={lang === 'te' ? `${stop.name} కాపీ చేయండి` : `Copy ${stop.name}`}
                      title={lang === 'te' ? 'స్టాప్ పేరు కాపీ చేయండి' : 'Copy stop name'}
                      className="min-h-[40px] min-w-[40px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                    >
                      {copiedStopId === stop.id ? (
                        <Check className="w-4 h-4 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <a
                      href={walkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${t.walkDirections}: ${stop.name}`}
                      className="min-h-[40px] px-2.5 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/60 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">{t.walkDirections}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => onToggleFavouriteStop(stop.id)}
                      aria-label={isFav ? t.removeFavourite : t.addFavourite}
                      className={`min-h-[40px] min-w-[40px] rounded-xl border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                        isFav
                          ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/40 text-amber-600 dark:text-amber-400'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                      }`}
                    >
                      <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
