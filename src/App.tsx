import { type ComponentType, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellRing, Clock, MapPin, Moon, Sun } from 'lucide-react';
import type { CommandPaletteHub } from './components/CommandPaletteModal.tsx';
import { ConnectionThrottleIndicator } from './components/ConnectionThrottleIndicator.tsx';
import { MobileBottomNav } from './components/MobileBottomNav.tsx';
import { OfflineBanner } from './components/OfflineBanner.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { type DashboardTab, TopNav } from './components/TopNav.tsx';

function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  retries = 2
) {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (attempt < retries) {
          await new Promise((resolve) => window.setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
    }
    throw lastError;
  });
}

const ArrivalToastStack = lazyWithRetry(() =>
  import('./components/ArrivalToastStack.tsx').then((m) => ({
    default: m.ArrivalToastStack,
  }))
);
const SharedTripBanner = lazyWithRetry(() =>
  import('./components/SharedTripBanner.tsx').then((m) => ({
    default: m.SharedTripBanner,
  }))
);

// Code-split heavy views and on-demand drawers/modals for faster mobile startup
const AlertsView = lazyWithRetry(() =>
  import('./components/AlertsView.tsx').then((m) => ({ default: m.AlertsView }))
);
const AuthModal = lazyWithRetry(() =>
  import('./components/AuthModal.tsx').then((m) => ({ default: m.AuthModal }))
);
const BusMapCanvas = lazyWithRetry(() =>
  import('./components/BusMapCanvas.tsx').then((m) => ({ default: m.BusMapCanvas }))
);
const BusTelemetryInspector = lazyWithRetry(() =>
  import('./components/BusTelemetryInspector.tsx').then((m) => ({
    default: m.BusTelemetryInspector,
  }))
);
const CommandPaletteModal = lazyWithRetry(() =>
  import('./components/CommandPaletteModal.tsx').then((m) => ({
    default: m.CommandPaletteModal,
  }))
);
const DashboardView = lazyWithRetry(() =>
  import('./components/DashboardView.tsx').then((m) => ({ default: m.DashboardView }))
);
const FleetSidebar = lazyWithRetry(() =>
  import('./components/FleetSidebar.tsx').then((m) => ({ default: m.FleetSidebar }))
);
const GeminiTransitDrawer = lazyWithRetry(() =>
  import('./components/GeminiTransitDrawer.tsx').then((m) => ({
    default: m.GeminiTransitDrawer,
  }))
);
const MobileNavigationView = lazyWithRetry(() =>
  import('./components/MobileNavigationView.tsx').then((m) => ({
    default: m.MobileNavigationView,
  }))
);
const RoutesAndStopsView = lazyWithRetry(() =>
  import('./components/RoutesAndStopsView.tsx').then((m) => ({
    default: m.RoutesAndStopsView,
  }))
);
const SearchBusesVizagView = lazyWithRetry(() =>
  import('./components/SearchBusesVizagView.tsx').then((m) => ({
    default: m.SearchBusesVizagView,
  }))
);
const StopArrivalSheet = lazyWithRetry(() =>
  import('./components/StopArrivalSheet.tsx').then((m) => ({ default: m.StopArrivalSheet }))
);
const StopsNearMeDrawer = lazyWithRetry(() =>
  import('./components/StopsNearMeDrawer.tsx').then((m) => ({ default: m.StopsNearMeDrawer }))
);

function WorkspaceChunkFallback() {
  return (
    <div className="flex-1 flex items-center justify-center p-10 text-xs font-medium text-slate-500 dark:text-slate-400">
      <div className="flex items-center gap-2.5">
        <span className="w-3.5 h-3.5 rounded-full border-2 border-red-600 border-t-transparent animate-spin" />
        <span>Loading view…</span>
      </div>
    </div>
  );
}
import {
  type AppLanguage,
  getStrings,
  loadSavedLanguage,
  saveLanguage,
} from './shared/i18n.ts';
import {
  loadOfflineBusesCache,
  loadOfflineRoutesCache,
  loadOfflineStopsCache,
  saveOfflineBusesCache,
  saveOfflineRoutesCache,
  saveOfflineStopsCache,
} from './utils/offlineCache.ts';
import {
  loadOfflineSnapshotIdb,
  saveOfflineSnapshotIdb,
} from './utils/indexedDbCache.ts';
import { type UserLocationFix, useLiveGeolocation } from './utils/useLiveGeolocation.ts';
import {
  type SavedCommute,
  loadSavedCommutes,
  mergeSavedCommutes,
  saveSavedCommutes,
} from './shared/savedCommutes.ts';
import { computeDistanceMeters } from './shared/transitEngine.ts';
import { loadFirebase } from './utils/lazyFirebase.ts';
import {
  type AlertPreferences,
  arrivalNotificationService,
  loadAlertPreferences,
} from './services/arrivalNotificationService.ts';
import {
  type StreamStatus,
  fetchCrowdReports,
  fetchCurrentUser,
  fetchFleetSnapshot,
  fetchRiderSignals,
  fetchStops,
  logoutAccount,
  refreshLiveFeed,
  reportNavigationIncident,
  resolveServiceAlert,
  subscribeToFleetStream,
  triggerBusIncident,
  updateLivePolling,
  updateUserPreferences,
} from './services/busApiClient.ts';
import type {
  AlertSeverity,
  ArrivalPushNotification,
  AuthUser,
  BusStop,
  CrowdReport,
  FeedMeta,
  FleetSnapshot,
  LatLng,
  RefreshIntervalSec,
  RiderSignalReport,
  SearchHistoryCategory,
  SearchHistoryItem,
  StartTabPreference,
  StopNote,
  TransitRoute,
  WatchedStopSubscription,
} from './shared/types.ts';
import { formatRelativeEpoch } from './utils/formatters.ts';

const SAVED_ROUTES_KEY = 'busbro_vizag_saved_routes';
const FAVOURITE_STOPS_KEY = 'busbro_vizag_fav_stops';
const WATCHED_STOPS_KEY = 'busbro_vizag_watched_stops';
const SEARCH_HISTORY_KEY = 'busbro_vizag_search_history';
const THEME_KEY = 'busbro_theme_v1';
const LARGE_TEXT_KEY = 'busbro_large_text_v1';
const SUNLIGHT_KEY = 'busbro_sunlight_v1';
const START_TAB_KEY = 'busbro_start_tab_v1';
const REFRESH_INTERVAL_KEY = 'busbro_refresh_interval_v1';
const NOTIFY_GPS_BACK_KEY = 'busbro_notify_gps_back_v1';

function loadNotifyGpsBack(): boolean {
  try {
    return window.localStorage.getItem(NOTIFY_GPS_BACK_KEY) === '1';
  } catch {
    return false;
  }
}

function loadStartTabPref(): StartTabPreference {
  try {
    const raw = window.localStorage.getItem(START_TAB_KEY);
    if (raw === 'auto' || raw === 'search' || raw === 'dashboard' || raw === 'map' || raw === 'routes') {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'auto';
}

function resolveInitialTab(pref: StartTabPreference): DashboardTab {
  if (pref !== 'auto') return pref;
  if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
    return 'dashboard';
  }
  return 'search';
}

function loadRefreshIntervalPref(): RefreshIntervalSec {
  try {
    const raw = Number(window.localStorage.getItem(REFRESH_INTERVAL_KEY));
    if (raw === 12 || raw === 30 || raw === 60 || raw === 0) return raw;
  } catch {
    // Ignore storage read errors
  }
  return 12;
}

function loadSavedLargeText(): boolean {
  try {
    return window.localStorage.getItem(LARGE_TEXT_KEY) === '1';
  } catch {
    return false;
  }
}

function loadSavedSunlightMode(): boolean {
  try {
    return window.localStorage.getItem(SUNLIGHT_KEY) === '1';
  } catch {
    return false;
  }
}

function loadSavedTheme(): boolean {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
  } catch {
    // Ignore storage read errors
  }
  return true;
}

function loadFavouriteStops(): string[] {
  try {
    const raw = window.localStorage.getItem(FAVOURITE_STOPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // Ignore storage read errors
  }
  return [];
}

function loadLocalSearchHistory(): SearchHistoryItem[] {
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.slice(0, 25) as SearchHistoryItem[];
    }
  } catch {
    // Ignore storage read errors
  }
  return [];
}

function loadSavedRoutes(): string[] {
  try {
    const raw = window.localStorage.getItem(SAVED_ROUTES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // Ignore storage read errors
  }
  return [];
}

function loadWatchedStops(): WatchedStopSubscription[] {
  try {
    const raw = window.localStorage.getItem(WATCHED_STOPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as WatchedStopSubscription[];
    }
  } catch {
    // Ignore storage read errors
  }
  return [];
}

function subscriptionsFromStopIds(
  routes: TransitRoute[],
  stopIds: string[]
): WatchedStopSubscription[] {
  const stopSet = new Set(stopIds);
  const subs: WatchedStopSubscription[] = [];
  for (const route of routes) {
    for (const stop of route.stops) {
      if (stopSet.has(stop.id)) {
        subs.push({
          routeId: route.id,
          stopId: stop.id,
          thresholdSeconds: loadAlertPreferences().defaultThresholdSeconds,
          enabled: true,
        });
      }
    }
  }
  return subs;
}

const DEFAULT_FEED_META: FeedMeta = {
  provider: 'Reclaim City APSRTC GTFS-Realtime',
  regionName: 'Visakhapatnam (Vizag)',
  feedTimeEpoch: null,
  newestFixEpoch: null,
  isFresh: false,
  freshnessWindowSec: 180,
  vizagVehicleCount: 0,
  totalFeedVehicles: 0,
  matchedTripCount: 0,
  localRouteCount: 0,
  localStopCount: 0,
  pollIntervalMs: 15000,
  lastCheckedIso: new Date().toISOString(),
  error: null,
};

export default function App() {
  const [startTabPref, setStartTabPref] = useState<StartTabPreference>(loadStartTabPref);
  const [refreshIntervalSec, setRefreshIntervalSec] = useState<RefreshIntervalSec>(loadRefreshIntervalPref);
  const [activeTab, setActiveTab] = useState<DashboardTab>(() => resolveInitialTab(loadStartTabPref()));
  const [navRouteNumber, setNavRouteNumber] = useState<string | null>(null);
  const [followedBusId, setFollowedBusId] = useState<string | null>(null);
  const [lang, setLang] = useState<AppLanguage>(loadSavedLanguage);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(loadSavedTheme);
  const [selectedStopForSheet, setSelectedStopForSheet] = useState<BusStop | null>(null);
  const [nearMeOpen, setNearMeOpen] = useState<boolean>(false);
  const [isPinningLocation, setIsPinningLocation] = useState<boolean>(false);

  const [snapshot, setSnapshot] = useState<FleetSnapshot | null>(null);
  const [vizagStops, setVizagStops] = useState<BusStop[]>([]);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [isLoadingInitial, setIsLoadingInitial] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastCacheSavedAt, setLastCacheSavedAt] = useState<number | null>(null);

  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [followSelected, setFollowSelected] = useState(false);
  const [sharedTripMeta, setSharedTripMeta] = useState<{
    busId: string;
    destStopName: string | null;
  } | null>(null);
  const [focusTarget, setFocusTarget] = useState<{
    position: LatLng;
    zoom?: number;
    version: number;
  } | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [routeFilterId, setRouteFilterId] = useState<string>('all');
  const [onlySaved, setOnlySaved] = useState(false);
  const [isCompareOpen, setIsCompareOpen] = useState(false);
  const [compareRouteIds, setCompareRouteIds] = useState<[string | null, string | null]>([null, null]);

  // Authentication, saved routes, favourite stops, watched stops & persistent search history
  const [user, setUser] = useState<AuthUser | null>(null);
  const [savedRouteIds, setSavedRouteIds] = useState<string[]>(loadSavedRoutes);
  const [favouriteStopIds, setFavouriteStopIds] = useState<string[]>(loadFavouriteStops);
  const [watchedStops, setWatchedStops] =
    useState<WatchedStopSubscription[]>(loadWatchedStops);
  const [searchHistory, setSearchHistory] =
    useState<SearchHistoryItem[]>(loadLocalSearchHistory);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Real browser arrival alert preferences (lead time, sound chime, vibration, push)
  const [alertPrefs, setAlertPrefs] = useState<AlertPreferences>(loadAlertPreferences);
  const [activePushToasts, setActivePushToasts] = useState<ArrivalPushNotification[]>([]);
  const [pushHistory, setPushHistory] = useState<ArrivalPushNotification[]>([]);

  const handleUpdateAlertPrefs = useCallback((next: AlertPreferences) => {
    setAlertPrefs(next);
    arrivalNotificationService.setPreferences(next);
  }, []);

  // Google Maps Platform Demo Key quota banner state
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  // Live rider crowd reports (Seats / Standing / Full), issue signals & cloud stop notes
  const [crowdReportsByBusId, setCrowdReportsByBusId] = useState<Record<string, CrowdReport>>({});
  const [riderSignals, setRiderSignals] = useState<RiderSignalReport[]>([]);
  const [cloudStopNotes, setCloudStopNotes] = useState<StopNote[]>([]);
  const [largeText, setLargeText] = useState<boolean>(loadSavedLargeText);
  const [sunlightMode, setSunlightMode] = useState<boolean>(loadSavedSunlightMode);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [savedCommutes, setSavedCommutes] = useState<SavedCommute[]>(loadSavedCommutes);
  const [notifyGpsBack, setNotifyGpsBack] = useState<boolean>(loadNotifyGpsBack);
  const prevScheduledFallbackRef = useRef<boolean | null>(null);

  const t = getStrings(lang);

  // Apply Tailwind v4 dark mode class to <html> and persist preference
  useEffect(() => {
    const root = document.documentElement;
    if (isDarkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_KEY, isDarkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [isDarkMode]);

  // Apply high-legibility large-text scaling class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (largeText) {
      root.classList.add('busbro-large-text');
    } else {
      root.classList.remove('busbro-large-text');
    }
    try {
      window.localStorage.setItem(LARGE_TEXT_KEY, largeText ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [largeText]);

  // Apply sunlight high-contrast outdoor mode class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (sunlightMode) {
      root.classList.add('busbro-sunlight');
    } else {
      root.classList.remove('busbro-sunlight');
    }
    try {
      window.localStorage.setItem(SUNLIGHT_KEY, sunlightMode ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [sunlightMode]);

  // Global keyboard shortcuts: Ctrl/Cmd+K command palette and 1-6 tab jump
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      const tabByKey: Record<string, DashboardTab> = {
        '1': 'search',
        '2': 'dashboard',
        '3': 'map',
        '4': 'navigate',
        '5': 'routes',
        '6': 'alerts',
      };
      const nextTab = tabByKey[e.key];
      if (nextTab) {
        setActiveTab(nextTab);
        return;
      }
      if (e.key.toLowerCase() === 'l' && activeTab === 'map' && selectedBusId) {
        e.preventDefault();
        setFollowSelected((prev) => !prev);
      } else if (
        e.key === 'Escape' &&
        activeTab === 'map' &&
        selectedBusId &&
        !commandPaletteOpen &&
        !nearMeOpen &&
        !aiDrawerOpen &&
        !selectedStopForSheet
      ) {
        setSelectedBusId(null);
        setFollowSelected(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, selectedBusId, commandPaletteOpen, nearMeOpen, aiDrawerOpen, selectedStopForSheet]);

  // Keep saved commutes persisted in localStorage
  useEffect(() => {
    saveSavedCommutes(savedCommutes);
  }, [savedCommutes]);

  // Load & merge cloud-synced saved commutes and community reports when signed in with Google
  useEffect(() => {
    if (!user || user.provider !== 'google') return;
    let cancelled = false;
    void loadFirebase()
      .then((fb) => {
        if (cancelled) return;
        fb.loadCloudSavedCommutes(user.id)
          .then((cloud) => {
            if (cancelled || cloud.length === 0) return;
            setSavedCommutes((prev) => mergeSavedCommutes(prev, cloud));
          })
          .catch(() => {
            // Keep local commutes when offline or restricted
          });
        fb.loadCloudCommunityReports()
          .then((cloud) => {
            if (cancelled) return;
            if (cloud.crowdReports.length > 0) {
              setCrowdReportsByBusId((prev) => {
                const next = { ...prev };
                for (const r of cloud.crowdReports) {
                  if (!next[r.busId] || r.reportedAt > next[r.busId].reportedAt) {
                    next[r.busId] = r;
                  }
                }
                return next;
              });
            }
            if (cloud.riderSignals.length > 0) {
              setRiderSignals((prev) => {
                const map = new Map<string, RiderSignalReport>();
                for (const s of [...prev, ...cloud.riderSignals]) {
                  const key = `${s.busId}:${s.tag}`;
                  const existing = map.get(key);
                  if (!existing || s.reportedAt > existing.reportedAt) {
                    map.set(key, s);
                  }
                }
                return Array.from(map.values()).sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));
              });
            }
            if (cloud.stopNotes.length > 0) {
              setCloudStopNotes(cloud.stopNotes);
            }
          })
          .catch(() => {
            // Keep API-backed reports when offline or restricted
          });
      })
      .catch(() => {
        // Offline / deferred Firebase load
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.provider]);

  const handleToggleLang = useCallback(() => {
    setLang((prev) => {
      const next: AppLanguage = prev === 'en' ? 'te' : 'en';
      saveLanguage(next);
      return next;
    });
  }, []);

  const handleToggleDarkMode = useCallback(() => {
    setIsDarkMode((prev) => !prev);
  }, []);

  const handleToggleLargeText = useCallback(() => {
    setLargeText((prev) => !prev);
  }, []);

  const handleToggleSunlightMode = useCallback(() => {
    setSunlightMode((prev) => {
      const next = !prev;
      if (next) setIsDarkMode(false);
      return next;
    });
  }, []);

  const handleJumpToQuickHub = useCallback((hub: CommandPaletteHub) => {
    setFollowSelected(false);
    setFocusTarget({ position: hub.position, zoom: hub.zoom, version: Date.now() });
    setActiveTab('map');
  }, []);

  const handleCrowdReportedWithSync = useCallback(
    (report: CrowdReport) => {
      setCrowdReportsByBusId((prev) => ({ ...prev, [report.busId]: report }));
      if (user?.provider === 'google') {
        void loadFirebase()
          .then((fb) =>
            fb.saveCloudCommunityReport(user.id, {
              kind: 'crowd',
              busId: report.busId,
              routeCode: report.routeCode,
              value: report.level,
            })
          )
          .catch(() => {});
      }
    },
    [user]
  );

  const handleSignalReportedWithSync = useCallback(
    (report: RiderSignalReport) => {
      setRiderSignals((prev) => {
        const filtered = prev.filter((s) => !(s.busId === report.busId && s.tag === report.tag));
        return [report, ...filtered].slice(0, 60);
      });
      if (user?.provider === 'google') {
        void loadFirebase()
          .then((fb) =>
            fb.saveCloudCommunityReport(user.id, {
              kind: 'signal',
              busId: report.busId,
              routeCode: report.routeCode,
              value: report.tag,
            })
          )
          .catch(() => {});
      }
    },
    [user]
  );

  const handleStopNotePostedWithSync = useCallback(
    (note: StopNote) => {
      setCloudStopNotes((prev) => [note, ...prev].slice(0, 40));
      if (user?.provider === 'google') {
        void loadFirebase()
          .then((fb) =>
            fb.saveCloudCommunityReport(user.id, {
              kind: 'note',
              stopId: note.stopId,
              value: note.text,
            })
          )
          .catch(() => {});
      }
    },
    [user]
  );

  const handleUpdateStartTabPref = useCallback((next: StartTabPreference) => {
    setStartTabPref(next);
    try {
      window.localStorage.setItem(START_TAB_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleUpdateRefreshInterval = useCallback((next: RefreshIntervalSec) => {
    setRefreshIntervalSec(next);
    try {
      window.localStorage.setItem(REFRESH_INTERVAL_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
    void updateLivePolling(next !== 0).catch(() => {});
  }, []);

  const handleSaveCommute = useCallback(
    (entry: SavedCommute) => {
      setSavedCommutes((prev) => {
        const next = mergeSavedCommutes([entry], prev);
        return next;
      });
      if (user?.provider === 'google') {
        void loadFirebase()
          .then((fb) => fb.saveCloudSavedCommute(user.id, entry))
          .catch(() => {
            // Local copy already saved
          });
      }
    },
    [user]
  );

  const handleDeleteCommute = useCallback(
    (id: string) => {
      setSavedCommutes((prev) => prev.filter((item) => item.id !== id));
      if (user?.provider === 'google') {
        void loadFirebase()
          .then((fb) => fb.deleteCloudSavedCommute(user.id, id))
          .catch(() => {
            // Local delete already applied
          });
      }
    },
    [user]
  );

  const handleReplaceCommutes = useCallback(
    (items: SavedCommute[]) => {
      setSavedCommutes(items.slice(0, 12));
      if (user?.provider === 'google') {
        void loadFirebase()
          .then((fb) => {
            for (const item of items.slice(0, 12)) {
              void fb.saveCloudSavedCommute(user.id, item).catch(() => {});
            }
          })
          .catch(() => {});
      }
    },
    [user]
  );

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const handleUserLocated = useCallback(
    (fix: UserLocationFix) => {
      setFollowSelected(false);
      setFocusTarget({
        position: fix.coords,
        zoom: fix.source === 'gps' ? 16 : 15,
        version: Date.now(),
      });
      if (fix.source === 'gps') {
        showToast(
          fix.accuracyMeters !== null
            ? `Live GPS locked (±${fix.accuracyMeters}m) — centered on your location.`
            : 'Live GPS locked — centered on your location.'
        );
      }
    },
    [showToast]
  );

  const geo = useLiveGeolocation(handleUserLocated, showToast);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => setToastMessage(null), 4500);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  useEffect(() => {
    const handleQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
  }, []);

  // Persist local preferences, favourite stops & search history
  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_ROUTES_KEY, JSON.stringify(savedRouteIds));
      window.localStorage.setItem(FAVOURITE_STOPS_KEY, JSON.stringify(favouriteStopIds));
      window.localStorage.setItem(WATCHED_STOPS_KEY, JSON.stringify(watchedStops));
      window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(searchHistory.slice(0, 25)));
    } catch {
      // Ignore storage errors
    }
  }, [savedRouteIds, favouriteStopIds, watchedStops, searchHistory]);

  // Subscribe to Firebase Google Auth state & hydrate cloud profile + search history (lazy-loaded)
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    void loadFirebase()
      .then((fb) => {
        if (!active) return;
        unsubscribe = fb.subscribeToFirebaseAuth((fbUser) => {
          if (!active || !fbUser) return;
          fb.ensureFirebaseUserProfile(fbUser, loadSavedRoutes(), [])
            .then(async (profile) => {
              if (!active) return;
              setUser(profile);
              if (profile.savedRouteIds.length > 0) {
                setSavedRouteIds(profile.savedRouteIds);
              }
              const cloudHistory = await fb.loadCloudSearchHistory(profile.id).catch(() => []);
              if (active && cloudHistory.length > 0) {
                setSearchHistory((prev) => {
                  const seen = new Set(cloudHistory.map((h) => `${h.category}:${h.query.toLowerCase()}`));
                  const merged = [
                    ...cloudHistory,
                    ...prev.filter((h) => !seen.has(`${h.category}:${h.query.toLowerCase()}`)),
                  ];
                  return merged.slice(0, 25);
                });
              }
            })
            .catch(() => {
              // Profile load errors logged by handleFirestoreError
            });
        });
      })
      .catch(() => {
        // Offline / deferred Firebase load
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  // Subscribe to ArrivalNotificationService push stream
  useEffect(() => {
    const timers: Record<string, ReturnType<typeof setTimeout>> = {};
    const unsubscribe = arrivalNotificationService.subscribe((notification) => {
      setActivePushToasts((prev) => [notification, ...prev].slice(0, 3));
      setPushHistory(arrivalNotificationService.getHistory());

      timers[notification.id] = setTimeout(() => {
        setActivePushToasts((prev) => prev.filter((item) => item.id !== notification.id));
        delete timers[notification.id];
      }, 8500);
    });

    return () => {
      unsubscribe();
      for (const timer of Object.values(timers)) {
        clearTimeout(timer);
      }
    };
  }, []);

  // Initial load + offline snapshot fallback (fast localStorage + full IndexedDB) + live SSE stream
  useEffect(() => {
    let active = true;
    let receivedLiveStops = false;
    let receivedLiveSnapshot = false;

    const cachedStops = loadOfflineStopsCache();
    if (cachedStops.length > 0) {
      setVizagStops((prev) => (prev.length > 0 ? prev : cachedStops));
    }

    // Hydrate richer full stops, route polylines, and active buses from IndexedDB for dead zones
    void loadOfflineSnapshotIdb().then((idbSnap) => {
      if (!active || !idbSnap) return;
      if (!receivedLiveStops && idbSnap.stops.length > 0) {
        setVizagStops((prev) => (idbSnap.stops.length >= prev.length ? idbSnap.stops : prev));
      }
      if (!receivedLiveSnapshot && (idbSnap.routes.length > 0 || idbSnap.buses.length > 0)) {
        const cachedAt = idbSnap.meta.busesSavedAtMs ?? idbSnap.meta.routesSavedAtMs;
        if (cachedAt) {
          setLastCacheSavedAt((prev) => prev ?? cachedAt);
        }
        setSnapshot((prev) => {
          if (prev && !prev.feed.isStaleFallback) return prev;
          if (prev && prev.buses.length >= idbSnap.buses.length && prev.routes.length >= idbSnap.routes.length) {
            return prev;
          }
          return {
            buses: idbSnap.buses,
            routes: idbSnap.routes,
            alerts: [],
            feed: {
              ...DEFAULT_FEED_META,
              isStaleFallback: true,
            },
            simulation: {
              running: false,
              speedMultiplier: 1,
              tickIntervalMs: 15000,
              serverTime: new Date().toISOString(),
              activeConnections: 0,
            },
          };
        });
        setIsLoadingInitial(false);
      }
    });

    fetchStops().then((loadedStops) => {
      if (active && loadedStops.length > 0) {
        receivedLiveStops = true;
        setVizagStops(loadedStops);
        saveOfflineStopsCache(loadedStops);
        void saveOfflineSnapshotIdb({ stops: loadedStops });
      }
    });

    let lastSaveMs = 0;
    let seededRoutes: TransitRoute[] = [];
    let unsubscribeStream: (() => void) | null = null;

    fetchFleetSnapshot()
      .then((initial) => {
        if (active && initial && Array.isArray(initial.routes) && Array.isArray(initial.buses)) {
          receivedLiveSnapshot = true;
          seededRoutes = initial.routes;
          setSnapshot((prev) => (prev && !prev.feed.isStaleFallback ? prev : initial));
          if (initial.routes.length > 0) {
            saveOfflineRoutesCache(initial.routes);
          }
          if (initial.buses.length > 0) {
            saveOfflineBusesCache(initial.buses);
            setLastCacheSavedAt(Date.now());
          }
          void saveOfflineSnapshotIdb({
            routes: initial.routes,
            buses: initial.buses,
            savedAtMs: Date.now(),
          });
          setIsLoadingInitial(false);
        } else if (active) {
          const cachedRoutes = loadOfflineRoutesCache();
          const cachedBusesSnap = loadOfflineBusesCache();
          if (cachedRoutes.length > 0) {
            seededRoutes = cachedRoutes;
          }
          if (cachedBusesSnap?.savedAtMs) {
            setLastCacheSavedAt((prev) => prev ?? cachedBusesSnap.savedAtMs);
          }
          if (cachedRoutes.length > 0 || (cachedBusesSnap && cachedBusesSnap.buses.length > 0)) {
            setSnapshot((prev) =>
              prev ?? {
                buses: cachedBusesSnap?.buses ?? [],
                routes: cachedRoutes,
                alerts: [],
                feed: {
                  ...DEFAULT_FEED_META,
                  isStaleFallback: true,
                },
                simulation: {
                  running: false,
                  speedMultiplier: 1,
                  tickIntervalMs: 15000,
                  serverTime: new Date().toISOString(),
                  activeConnections: 0,
                },
              }
            );
          }
          setIsLoadingInitial(false);
        }
      })
      .finally(() => {
        if (!active) return;
        unsubscribeStream = subscribeToFleetStream(
          (nextSnapshot) => {
            if (active && nextSnapshot && Array.isArray(nextSnapshot.routes) && Array.isArray(nextSnapshot.buses)) {
              receivedLiveSnapshot = true;
              if (nextSnapshot.routes.length > 0) {
                seededRoutes = nextSnapshot.routes;
              }
              setSnapshot(nextSnapshot);
              setIsLoadingInitial(false);
              const now = Date.now();
              if (nextSnapshot.buses.length > 0 && now - lastSaveMs > 25000) {
                lastSaveMs = now;
                saveOfflineBusesCache(nextSnapshot.buses);
                setLastCacheSavedAt(now);
                void saveOfflineSnapshotIdb({
                  routes: nextSnapshot.routes,
                  buses: nextSnapshot.buses,
                  savedAtMs: now,
                });
              }
            }
          },
          (nextStatus) => {
            if (active) setStreamStatus(nextStatus);
          },
          {
            skipInitialSnapshot: true,
            getInitialRoutes: () => seededRoutes,
          }
        );
      });

    fetchCurrentUser().then((currentUser) => {
      if (active && currentUser) {
        setUser(currentUser);
        if (currentUser.savedRouteIds.length > 0) {
          setSavedRouteIds(currentUser.savedRouteIds);
        }
      }
    });

    const loadCrowd = () => {
      void fetchCrowdReports().then((reports) => {
        if (!active) return;
        const map: Record<string, CrowdReport> = {};
        for (const r of reports) {
          map[r.busId] = r;
        }
        setCrowdReportsByBusId(map);
      });
      void fetchRiderSignals().then((data) => {
        if (active) setRiderSignals(data.signals);
      });
    };
    loadCrowd();
    const pollMs =
      refreshIntervalSec === 0
        ? 0
        : alertPrefs.dataSaverMode
          ? Math.max(60_000, refreshIntervalSec * 1000)
          : Math.max(12_000, refreshIntervalSec * 1000);
    const crowdTimer =
      pollMs > 0
        ? window.setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            loadCrowd();
          }, pollMs)
        : null;
    const onVisibility = () => {
      if (!document.hidden) loadCrowd();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      if (crowdTimer !== null) window.clearInterval(crowdTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribeStream?.();
    };
  }, [alertPrefs.dataSaverMode, refreshIntervalSec]);

  const buses = snapshot?.buses ?? [];
  const routes = snapshot?.routes ?? [];
  const alerts = snapshot?.alerts ?? [];
  const feed = snapshot?.feed ?? DEFAULT_FEED_META;
  const simulation = snapshot?.simulation ?? {
    running: true,
    speedMultiplier: 1 as const,
    tickIntervalMs: 15000,
    serverTime: new Date().toISOString(),
    activeConnections: 1,
  };

  // Honor shared deep-link query params (?route=...&bus=... / ?trackBus=...&dest=...) or auto-select first live bus
  useEffect(() => {
    if (buses.length === 0) return;
    if (!selectedBusId) {
      const params = new URLSearchParams(window.location.search);
      const sharedBusId = params.get('bus') || params.get('trackBus');
      const sharedRouteCode = params.get('route');
      const sharedDest = params.get('dest')?.trim() || null;
      const isSharedLink = params.get('shared') === '1' || Boolean(sharedBusId);
      if (sharedBusId) {
        const found = buses.find((b) => b.id === sharedBusId || b.fleetNumber === sharedBusId);
        if (found) {
          setSelectedBusId(found.id);
          setActiveTab('map');
          setFollowSelected(true);
          if (isSharedLink) setSharedTripMeta({ busId: found.id, destStopName: sharedDest });
          setFocusTarget({ position: found.position, zoom: 15, version: Date.now() });
          return;
        }
      }
      if (sharedRouteCode) {
        const foundByRoute = buses.find(
          (b) => b.routeCode.toLowerCase() === sharedRouteCode.toLowerCase()
        );
        if (foundByRoute) {
          setSelectedBusId(foundByRoute.id);
          setRouteFilterId(foundByRoute.routeId);
          setActiveTab('map');
          if (isSharedLink) setSharedTripMeta({ busId: foundByRoute.id, destStopName: sharedDest });
          setFocusTarget({ position: foundByRoute.position, zoom: 14, version: Date.now() });
          return;
        }
      }
      const preferred = buses.find((b) => b.upcomingStops.length > 0) ?? buses[0];
      setSelectedBusId(preferred.id);
    }
  }, [buses, selectedBusId]);

  // Evaluate live APSRTC GPS telemetry against saved routes & watched stops on every update
  useEffect(() => {
    if (buses.length === 0) return;
    arrivalNotificationService.evaluate(buses, savedRouteIds, watchedStops);
  }, [buses, savedRouteIds, watchedStops]);

  const activeWatchedStopIds = useMemo(
    () =>
      watchedStops
        .filter((w) => w.enabled && savedRouteIds.includes(w.routeId))
        .map((w) => w.stopId),
    [watchedStops, savedRouteIds]
  );

  const filteredBuses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return buses.filter((bus) => {
      if (onlySaved && savedRouteIds.length > 0 && !savedRouteIds.includes(bus.routeId)) {
        return false;
      }
      if (!onlySaved && routeFilterId !== 'all' && bus.routeId !== routeFilterId) {
        return false;
      }
      if (!q) return true;
      return (
        bus.fleetNumber.toLowerCase().includes(q) ||
        bus.routeCode.toLowerCase().includes(q) ||
        bus.routeName.toLowerCase().includes(q) ||
        bus.nextStopName.toLowerCase().includes(q) ||
        (bus.tripId?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [buses, searchQuery, routeFilterId, onlySaved, savedRouteIds]);

  const selectedBus = useMemo(
    () => buses.find((b) => b.id === selectedBusId) ?? null,
    [buses, selectedBusId]
  );

  const syncAccountPreferences = useCallback(
    async (nextRouteIds: string[], nextWatches: WatchedStopSubscription[]) => {
      if (!user) return;
      const enabledStopIds = nextWatches.filter((w) => w.enabled).map((w) => w.stopId);
      try {
        if (user.provider === 'google') {
          const fb = await loadFirebase();
          await fb.syncFirebasePreferences(user.id, nextRouteIds, enabledStopIds);
        } else {
          const updated = await updateUserPreferences({
            savedRouteIds: nextRouteIds,
            savedStopIds: enabledStopIds,
          });
          setUser(updated);
        }
      } catch {
        // Retain local preference state
      }
    },
    [user]
  );

  const handleSaveSearch = useCallback(
    async (rawQuery: string, category: SearchHistoryCategory, resultSummary: string) => {
      const cleanQuery = rawQuery.trim().replace(/\s+/g, ' ').slice(0, 120);
      if (cleanQuery.length < 2) return;

      // Skip consecutive duplicate queries of the same category
      const existingSame = searchHistory.find(
        (h) => h.category === category && h.query.toLowerCase() === cleanQuery.toLowerCase()
      );
      if (existingSame && searchHistory[0]?.id === existingSame.id) {
        return;
      }

      const localEntry: SearchHistoryItem = {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        query: cleanQuery,
        category,
        resultSummary: resultSummary.slice(0, 200),
        createdAt: new Date().toISOString(),
        syncedToCloud: false,
      };

      setSearchHistory((prev) => {
        const filtered = prev.filter(
          (h) => !(h.category === category && h.query.toLowerCase() === cleanQuery.toLowerCase())
        );
        return [localEntry, ...filtered].slice(0, 25);
      });

      if (user?.provider === 'google') {
        try {
          const fb = await loadFirebase();
          const cloudItem = await fb.saveCloudSearchHistoryItem(user.id, {
            query: cleanQuery,
            category,
            resultSummary,
          });
          if (cloudItem) {
            setSearchHistory((prev) =>
              prev.map((h) => (h.id === localEntry.id ? cloudItem : h))
            );
          }
        } catch {
          // Retain local history entry if cloud write fails
        }
      }
    },
    [searchHistory, user]
  );

  const handleRemoveSearchHistory = useCallback(
    async (entryId: string) => {
      setSearchHistory((prev) => prev.filter((item) => item.id !== entryId));
      if (user?.provider === 'google' && !entryId.startsWith('local-')) {
        try {
          const fb = await loadFirebase();
          await fb.deleteCloudSearchHistoryItem(user.id, entryId);
        } catch {
          // Ignore delete error
        }
      }
    },
    [user]
  );

  const handleClearSearchHistory = useCallback(async () => {
    const cloudIds = searchHistory
      .filter((h) => h.syncedToCloud && !h.id.startsWith('local-'))
      .map((h) => h.id);
    setSearchHistory([]);
    if (user?.provider === 'google' && cloudIds.length > 0) {
      try {
        const fb = await loadFirebase();
        await fb.clearCloudSearchHistory(user.id, cloudIds);
      } catch {
        // Ignore clear error
      }
    }
    showToast('Search history cleared.');
  }, [searchHistory, user, showToast]);

  const handleToggleRunning = useCallback(async () => {
    try {
      const next = await updateLivePolling(!simulation.running);
      setSnapshot(next);
      showToast(
        next.simulation.running
          ? 'Live 15-second APSRTC polling resumed.'
          : 'Auto-refresh paused.'
      );
    } catch {
      showToast('Could not update polling state.');
    }
  }, [simulation.running, showToast]);

  const handleRefreshNow = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const next = await refreshLiveFeed();
      setSnapshot(next);
      showToast(
        `APSRTC feed refreshed · ${next.feed.vizagVehicleCount} live Vizag vehicles (${formatRelativeEpoch(next.feed.feedTimeEpoch)}).`
      );
    } catch {
      showToast('Could not reach live APSRTC feed.');
    } finally {
      setIsRefreshing(false);
    }
  }, [showToast]);

  const handleTriggerDelay = useCallback(
    async (busId: string, delayMinutes = 10, reason?: string) => {
      try {
        const res = await triggerBusIncident(busId, delayMinutes, reason);
        setSnapshot(res.snapshot);
        if (res.alert) {
          showToast(`Advisory published for Route ${res.alert.routeCode}.`);
        }
      } catch {
        showToast('Could not publish advisory.');
      }
    },
    [showToast]
  );

  const handleResolveAlert = useCallback(
    async (alertId: string) => {
      try {
        const next = await resolveServiceAlert(alertId);
        setSnapshot(next);
        showToast('Alert dismissed.');
      } catch {
        showToast('Could not dismiss alert.');
      }
    },
    [showToast]
  );

  const handleReportNavigationIncident = useCallback(
    async (params: {
      routeId: string;
      severity: AlertSeverity;
      title: string;
      detail: string;
    }) => {
      const res = await reportNavigationIncident(params);
      setSnapshot(res.snapshot);
    },
    []
  );

  const handleStartNavigationForRoute = useCallback((routeCode: string, busId?: string) => {
    setNavRouteNumber(routeCode);
    setFollowedBusId(busId ?? null);
    if (busId) {
      setSelectedBusId(busId);
    }
    setActiveTab('navigate');
  }, []);

  const handleToggleFavouriteStop = useCallback(
    (stopId: string) => {
      const exists = favouriteStopIds.includes(stopId);
      setFavouriteStopIds((prev) =>
        exists ? prev.filter((id) => id !== stopId) : [...prev, stopId]
      );
      showToast(exists ? 'Stop removed from favourites.' : 'Stop starred to favourites.');
    },
    [favouriteStopIds, showToast]
  );

  const handleOpenStopById = useCallback(
    (stopId: string) => {
      const found = vizagStops.find((s) => s.id === stopId);
      if (found) {
        setSelectedStopForSheet(found);
      }
    },
    [vizagStops]
  );

  const handleSelectBusFromRoster = useCallback((busId: string) => {
    setSelectedBusId(busId);
    setActiveTab('map');
  }, []);

  const handleTrackRoute = useCallback(
    (routeId: string, busId?: string) => {
      setOnlySaved(false);
      setRouteFilterId(routeId);
      if (busId) {
        setSelectedBusId(busId);
      } else {
        const firstOnRoute = buses.find((b) => b.routeId === routeId);
        if (firstOnRoute) setSelectedBusId(firstOnRoute.id);
      }
      setActiveTab('map');
    },
    [buses]
  );

  const handleAddRouteToCompare = useCallback(
    (routeId: string) => {
      const targetRoute = routes.find((r) => r.id === routeId);
      setCompareRouteIds((prev) => {
        const [a, b] = prev;
        if (a === routeId || b === routeId) return prev;
        if (!a) return [routeId, b];
        return [a, routeId];
      });
      setIsCompareOpen(true);
      setActiveTab('map');
      if (targetRoute) {
        showToast(
          lang === 'te'
            ? `రూట్ ${targetRoute.code} పోలికలో చేర్చబడింది.`
            : `Added Route ${targetRoute.code} to live map comparison.`
        );
      }
    },
    [routes, lang, showToast]
  );

  const handleLocateStop = useCallback(
    (stop: BusStop) => {
      setFollowSelected(false);
      setFocusTarget({
        position: stop.position,
        zoom: 16,
        version: Date.now(),
      });
      setSelectedStopForSheet(stop);
      setActiveTab('map');
    },
    []
  );

  const handleToggleSaveRoute = useCallback(
    async (routeId: string) => {
      const exists = savedRouteIds.includes(routeId);
      const nextIds = exists
        ? savedRouteIds.filter((id) => id !== routeId)
        : [...savedRouteIds, routeId];
      const nextWatches = exists
        ? watchedStops.filter((w) => w.routeId !== routeId)
        : watchedStops;

      setSavedRouteIds(nextIds);
      setWatchedStops(nextWatches);
      await syncAccountPreferences(nextIds, nextWatches);

      showToast(
        exists
          ? 'Route removed from saved list.'
          : 'Route saved. Tap any stop bell to arm 2-minute arrival push alerts.'
      );
    },
    [savedRouteIds, watchedStops, syncAccountPreferences, showToast]
  );

  const handleToggleWatchStop = useCallback(
    async (routeId: string, stopId: string) => {
      const route = routes.find((r) => r.id === routeId);
      const stop =
        route?.stops.find((s) => s.id === stopId) ?? vizagStops.find((s) => s.id === stopId);
      const alreadyWatched = watchedStops.some(
        (w) => w.routeId === routeId && w.stopId === stopId && w.enabled
      );

      let nextRouteIds = savedRouteIds;
      let nextWatches: WatchedStopSubscription[];

      if (alreadyWatched) {
        nextWatches = watchedStops.filter(
          (w) => !(w.routeId === routeId && w.stopId === stopId)
        );
        showToast(stop ? `2-minute alerts disabled for ${stop.name}.` : 'Stop alert disabled.');
      } else {
        if (!savedRouteIds.includes(routeId)) {
          nextRouteIds = [...savedRouteIds, routeId];
        }
        nextWatches = [
          ...watchedStops.filter((w) => !(w.routeId === routeId && w.stopId === stopId)),
          {
            routeId,
            stopId,
            thresholdSeconds: alertPrefs.defaultThresholdSeconds,
            enabled: true,
          },
        ];
        const mins = Math.max(1, Math.round(alertPrefs.defaultThresholdSeconds / 60));
        showToast(
          stop && route
            ? `Alert armed for ${stop.name} (Route ${route.code}, ≤ ${mins} min).`
            : `Stop arrival alert armed (≤ ${mins} min).`
        );
      }

      setSavedRouteIds(nextRouteIds);
      setWatchedStops(nextWatches);
      await syncAccountPreferences(nextRouteIds, nextWatches);
    },
    [routes, vizagStops, savedRouteIds, watchedStops, syncAccountPreferences, showToast, alertPrefs.defaultThresholdSeconds]
  );

  const handleSelectStopForRoute = useCallback(
    async (routeId: string, stopId: string, thresholdSeconds?: number) => {
      const route = routes.find((r) => r.id === routeId);
      const stop =
        route?.stops.find((s) => s.id === stopId) ?? vizagStops.find((s) => s.id === stopId);
      const nextThreshold = thresholdSeconds ?? alertPrefs.defaultThresholdSeconds;
      const nextRouteIds = savedRouteIds.includes(routeId)
        ? savedRouteIds
        : [...savedRouteIds, routeId];
      const nextWatches: WatchedStopSubscription[] = [
        ...watchedStops.filter((w) => w.routeId !== routeId),
        {
          routeId,
          stopId,
          thresholdSeconds: nextThreshold,
          enabled: true,
        },
      ];

      setSavedRouteIds(nextRouteIds);
      setWatchedStops(nextWatches);
      await syncAccountPreferences(nextRouteIds, nextWatches);
      if (stop && route) {
        const mins = Math.max(1, Math.round(nextThreshold / 60));
        showToast(`Watching ${stop.name} on Route ${route.code} (≤ ${mins} min alert).`);
      }
    },
    [routes, vizagStops, savedRouteIds, watchedStops, syncAccountPreferences, showToast, alertPrefs.defaultThresholdSeconds]
  );

  const handleTestPush = useCallback(
    (routeId: string, stopId: string, thresholdSeconds?: number) => {
      const route = routes.find((r) => r.id === routeId);
      const stop =
        route?.stops.find((s) => s.id === stopId) ?? vizagStops.find((s) => s.id === stopId);
      if (!route || !stop) return;
      const nearestBus = buses.find((b) => b.routeId === routeId);
      arrivalNotificationService.sendTestPush(route, stop, nearestBus, thresholdSeconds);
    },
    [routes, vizagStops, buses]
  );

  const snoozeTimersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timerId of snoozeTimersRef.current) {
        window.clearTimeout(timerId);
      }
      snoozeTimersRef.current = [];
    };
  }, []);

  const handleDismissPushToast = useCallback((id: string) => {
    setActivePushToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleSnoozePushToast = useCallback(
    (item: ArrivalPushNotification) => {
      setActivePushToasts((prev) => prev.filter((n) => n.id !== item.id));
      showToast(
        lang === 'te'
          ? `${item.routeCode} అలర్ట్ 2 నిమిషాలు స్నూజ్ చేయబడింది.`
          : `Snoozed Route ${item.routeCode} alert for 2 minutes.`
      );
      const timerId = window.setTimeout(() => {
        const resurfaced: ArrivalPushNotification = {
          ...item,
          id: `${item.id}-snoozed-${Date.now()}`,
          createdAt: new Date().toISOString(),
        };
        setActivePushToasts((prev) => [resurfaced, ...prev].slice(0, 3));
      }, 120_000);
      snoozeTimersRef.current.push(timerId);
    },
    [lang, showToast]
  );

  const handleSignOut = useCallback(async () => {
    await Promise.allSettled([
      loadFirebase().then((fb) => fb.signOutFirebaseAccount()),
      logoutAccount(),
    ]);
    setUser(null);
    setOnlySaved(false);
    showToast('Signed out of BUS_BRO.');
  }, [showToast]);

  const isScheduledFallback =
    feed.isScheduledFallback || feed.provider.includes('Scheduled, not live') || feed.provider.includes('Schedule (IST)');
  const hasAnyLiveBus = buses.some((b) => b.dataSource === 'live');
  const lastUpdatedText = feed.lastCheckedIso
    ? new Date(feed.lastCheckedIso).toLocaleTimeString('en-IN', {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      })
    : '—';

  const handleToggleNotifyGpsBack = useCallback(async () => {
    const next = !notifyGpsBack;
    if (next && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch {
        // Toast fallback still works even if browser notifications are blocked
      }
    }
    setNotifyGpsBack(next);
    try {
      window.localStorage.setItem(NOTIFY_GPS_BACK_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    showToast(
      next
        ? lang === 'te'
          ? 'లైవ్ APSRTC GPS తిరిగి వచ్చిన వెంటనే మీకు తెలియజేస్తాము.'
          : "We'll alert you as soon as live APSRTC GPS returns."
        : lang === 'te'
          ? 'GPS రికవరీ అలర్ట్ ఆఫ్ చేయబడింది.'
          : 'Live GPS return alert turned off.'
    );
  }, [lang, notifyGpsBack, showToast]);

  useEffect(() => {
    if (isLoadingInitial) return;
    const wasFallback = prevScheduledFallbackRef.current;
    prevScheduledFallbackRef.current = isScheduledFallback;
    if (wasFallback === true && !isScheduledFallback && hasAnyLiveBus) {
      const message =
        lang === 'te'
          ? 'లైవ్ APSRTC GPS తిరిగి వచ్చింది! ఇప్పుడు లైవ్ బస్సులు కనిపిస్తున్నాయి.'
          : 'Live APSRTC GPS is back online! Showing real-time buses now.';
      showToast(message);
      if (notifyGpsBack) {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification('BUS_BRO · Live GPS is back', { body: message });
          } catch {
            // Ignore notification errors in restricted iframes
          }
        }
        setNotifyGpsBack(false);
        try {
          window.localStorage.setItem(NOTIFY_GPS_BACK_KEY, '0');
        } catch {
          // Ignore storage errors
        }
      }
    }
  }, [hasAnyLiveBus, isLoadingInitial, isScheduledFallback, lang, notifyGpsBack, showToast]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 transition-colors">
      {/* Required Google Maps Platform Demo Key Quota Banner */}
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Strict 3-Zone Top Navigation Bar (hidden on standalone mobile Search Buses screen which renders its own red header) */}
      {activeTab !== 'search' && (
        <TopNav
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          alertCount={alerts.length}
          liveBusCount={buses.length}
          user={user}
          lang={lang}
          isDarkMode={isDarkMode}
          largeText={largeText}
          sunlightMode={sunlightMode}
          onToggleDarkMode={handleToggleDarkMode}
          onToggleLang={handleToggleLang}
          onToggleLargeText={handleToggleLargeText}
          onToggleSunlightMode={handleToggleSunlightMode}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenAuth={() => setAuthModalOpen(true)}
          onSignOut={handleSignOut}
        />
      )}

      {/* Compact Utility & Last Updated Status Strip (hidden in full-screen dark navigation and mobile search modes) */}
      {activeTab !== 'navigate' && activeTab !== 'search' && (
        <div className="bg-white dark:bg-[#14181F] border-b border-slate-200 dark:border-slate-800">
          {/* Missing / Delayed / Scheduled Fallback Banner */}
          {(isScheduledFallback || feed.isStaleFallback || Boolean(feed.error)) && (
            <div className="px-4 lg:px-6 py-2.5 bg-amber-50 dark:bg-amber-950/45 border-b border-amber-200 dark:border-amber-900/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-amber-950 dark:text-amber-100">
              <span className="font-medium inline-flex flex-wrap items-center gap-x-2 gap-y-1 leading-snug">
                <span>
                  {isScheduledFallback
                    ? feed.error || t.scheduledFallbackNotice
                    : feed.isStaleFallback || feed.error
                      ? t.staleDataNotice
                      : t.scheduledFallbackNotice}
                </span>
                {isScheduledFallback && (
                  <span className="text-[11px] font-normal text-amber-800 dark:text-amber-200/90">
                    {lang === 'te' ? '· ఆటో చెక్ ప్రతి 15 సె.' : '· Auto-checking for live GPS'}
                  </span>
                )}
                {lastCacheSavedAt && !isScheduledFallback && (
                  <span className="font-mono text-[11px] font-semibold tabular-nums text-amber-800 dark:text-amber-200">
                    · {lang === 'te' ? 'క్యాష్ వయస్సు' : 'Cache age'}:{' '}
                    {formatRelativeEpoch(Math.floor(lastCacheSavedAt / 1000))}
                  </span>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isScheduledFallback && (
                  <button
                    type="button"
                    onClick={() => void handleToggleNotifyGpsBack()}
                    aria-pressed={notifyGpsBack}
                    className={`min-h-[36px] sm:min-h-[30px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                      notifyGpsBack
                        ? 'bg-emerald-600 border-emerald-700 text-white hover:bg-emerald-700'
                        : 'bg-white/80 dark:bg-amber-900/40 border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/70'
                    }`}
                  >
                    {notifyGpsBack ? (
                      <BellRing className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Bell className="w-3.5 h-3.5 shrink-0" />
                    )}
                    {notifyGpsBack
                      ? lang === 'te'
                        ? 'అలర్ట్ ఆన్'
                        : 'Alert on'
                      : lang === 'te'
                        ? 'GPS రాగానే తెలియజేయి'
                        : 'Alert when live'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleRefreshNow()}
                  disabled={isRefreshing}
                  className="min-h-[36px] sm:min-h-[30px] px-3 py-1 rounded-lg bg-amber-200/90 dark:bg-amber-900/85 hover:bg-amber-300 dark:hover:bg-amber-800 text-amber-950 dark:text-amber-50 text-[11px] font-bold transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {isRefreshing
                    ? lang === 'te'
                      ? 'చెక్ చేస్తోంది…'
                      : 'Checking…'
                    : lang === 'te'
                      ? 'మళ్లీ ప్రయత్నించు'
                      : 'Retry live'}
                </button>
              </div>
            </div>
          )}

          <div className="px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span className="text-slate-600 dark:text-slate-300">
                {isScheduledFallback
                  ? lang === 'te'
                    ? 'షెడ్యూల్డ్ బస్సులు (IST)'
                    : 'Scheduled (IST)'
                  : t.vizagLiveBuses}:{' '}
                <strong className="font-mono text-slate-950 dark:text-white tabular-nums">
                  {feed.vizagVehicleCount}
                </strong>
              </span>
              <span className="text-slate-600 dark:text-slate-300">
                {t.vizagRoutes}:{' '}
                <strong className="font-mono text-slate-950 dark:text-white tabular-nums">
                  {feed.localRouteCount}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                <Clock className="w-3 h-3 shrink-0" />
                {t.lastUpdated}: {lastUpdatedText}
              </span>
              <ConnectionThrottleIndicator lang={lang} />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setNearMeOpen(true)}
                className="min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-200 border border-teal-200 dark:border-teal-800 text-xs font-semibold hover:bg-teal-100 dark:hover:bg-teal-900/60 transition-colors cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5" />
                {t.stopsNearMe}
              </button>
              <button
                type="button"
                onClick={handleToggleLang}
                className="min-h-[40px] sm:min-h-[36px] px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-bold hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                {lang === 'en' ? 'తెలుగు' : 'English'}
              </button>
              <PWAInstallButton lang={lang} compact />
              <button
                type="button"
                onClick={handleToggleDarkMode}
                aria-label={isDarkMode ? t.lightMode : t.darkMode}
                className="min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-amber-300 border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                {isDarkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{isDarkMode ? t.lightMode : t.darkMode}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Responsive Workspace */}
      <main className="flex-1 flex flex-col min-h-0">
        <Suspense fallback={<WorkspaceChunkFallback />}>
        {activeTab === 'search' && (
          <SearchBusesVizagView
            buses={buses}
            routes={routes}
            vizagStops={vizagStops}
            feed={feed}
            lang={lang}
            geo={geo}
            favouriteStopIds={favouriteStopIds}
            savedRouteIds={savedRouteIds}
            onToggleLang={handleToggleLang}
            onToggleFavouriteStop={handleToggleFavouriteStop}
            onBackToMap={() => setActiveTab('map')}
            onOpenNearMe={() => setNearMeOpen(true)}
            onOpenStopArrivalSheet={(stop) => setSelectedStopForSheet(stop)}
            onFollowBus={handleStartNavigationForRoute}
            onStartMapPin={() => {
              setActiveTab('map');
              setIsPinningLocation(true);
            }}
            onRefreshLiveFeed={handleRefreshNow}
            crowdReportsByBusId={crowdReportsByBusId}
            onCrowdReported={handleCrowdReportedWithSync}
            savedCommutes={savedCommutes}
            isCommutesCloudSynced={user?.provider === 'google'}
            onSaveCommute={handleSaveCommute}
            onDeleteCommute={handleDeleteCommute}
            onReplaceCommutes={handleReplaceCommutes}
            largeText={largeText}
            onToggleLargeText={handleToggleLargeText}
          />
        )}

        {activeTab === 'dashboard' && (
          <DashboardView
            buses={buses}
            routes={routes}
            stops={vizagStops}
            alerts={alerts}
            feed={feed}
            lang={lang}
            isLoading={isLoadingInitial}
            isRefreshing={isRefreshing}
            crowdReportsByBusId={crowdReportsByBusId}
            riderSignals={riderSignals}
            savedCommutes={savedCommutes}
            favouriteStopIds={favouriteStopIds}
            savedRouteIds={savedRouteIds}
            watchedStops={watchedStops}
            onRefresh={handleRefreshNow}
            onNavigateTab={setActiveTab}
            onTrackRoute={handleTrackRoute}
            onFollowBus={handleStartNavigationForRoute}
            onOpenStop={(stop) => setSelectedStopForSheet(stop)}
            onResolveAlert={handleResolveAlert}
          />
        )}

        {activeTab === 'navigate' && (
          <MobileNavigationView
            buses={buses}
            selectedBus={selectedBus}
            followedBusId={followedBusId}
            initialRouteNumber={navRouteNumber}
            lang={lang}
            onExitNavigation={() => setActiveTab('map')}
            onReportIncident={handleReportNavigationIncident}
            onRecordSearch={(q, cat, summary) => void handleSaveSearch(q, cat, summary)}
            crowdReport={
              followedBusId
                ? (crowdReportsByBusId[followedBusId] ?? null)
                : selectedBus
                  ? (crowdReportsByBusId[selectedBus.id] ?? null)
                  : null
            }
            onCrowdReported={handleCrowdReportedWithSync}
            onSignalReported={handleSignalReportedWithSync}
          />
        )}

        {activeTab === 'map' && (
          <div className="flex-1 flex flex-col-reverse lg:flex-row lg:h-[calc(100vh-112px)] min-h-0">
            {/* Left Live APSRTC Fleet Sidebar */}
            <FleetSidebar
              buses={filteredBuses}
              allBuses={buses}
              routes={routes}
              stops={vizagStops}
              selectedBusId={selectedBusId}
              searchQuery={searchQuery}
              routeFilterId={routeFilterId}
              savedRouteIds={savedRouteIds}
              favouriteStopIds={favouriteStopIds}
              onlySaved={onlySaved}
              lang={lang}
              isLoading={isLoadingInitial}
              searchHistory={searchHistory}
              crowdReportsByBusId={crowdReportsByBusId}
              onSearchChange={setSearchQuery}
              onSaveSearch={(q, cat, summary) => void handleSaveSearch(q, cat, summary)}
              onRemoveSearchHistory={(id) => void handleRemoveSearchHistory(id)}
              onClearSearchHistory={() => void handleClearSearchHistory()}
              onOpenAiAssistant={() => setAiDrawerOpen(true)}
              onOpenNearMe={() => setNearMeOpen(true)}
              onSelectStop={(stop) => setSelectedStopForSheet(stop)}
              onToggleSaveRoute={handleToggleSaveRoute}
              onFollowBus={handleStartNavigationForRoute}
              onRouteFilterChange={(id) => {
                setOnlySaved(false);
                setRouteFilterId(id);
              }}
              onToggleOnlySaved={() => setOnlySaved((prev) => !prev)}
              onSelectBus={(id) => setSelectedBusId(id)}
            />

            {/* Right Interactive Vizag Map + Live Telemetry Inspector */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0">
              {sharedTripMeta && (() => {
                const tracked = buses.find((b) => b.id === sharedTripMeta.busId);
                if (!tracked) return null;
                return (
                  <Suspense fallback={null}>
                    <SharedTripBanner
                      bus={tracked}
                      destStopName={sharedTripMeta.destStopName}
                      lang={lang}
                      isFollowing={followSelected && selectedBusId === tracked.id}
                      onToggleFollow={() => {
                        setSelectedBusId(tracked.id);
                        setFollowSelected((prev) => !prev);
                      }}
                      onDismiss={() => setSharedTripMeta(null)}
                      onShareFeedback={showToast}
                    />
                  </Suspense>
                );
              })()}
              <BusMapCanvas
                buses={filteredBuses}
                allBuses={buses}
                routes={routes}
                vizagStops={vizagStops}
                selectedBusId={selectedBusId}
                watchedStopIds={activeWatchedStopIds}
                feed={feed}
                simulation={simulation}
                streamStatus={streamStatus}
                followSelected={followSelected}
                isRefreshing={isRefreshing}
                lang={lang}
                isDarkMode={isDarkMode}
                focusTarget={focusTarget}
                geo={geo}
                isPinningLocation={isPinningLocation}
                crowdReportsByBusId={crowdReportsByBusId}
                isCompareOpen={isCompareOpen}
                compareRouteIds={compareRouteIds}
                onChangeCompareRouteIds={setCompareRouteIds}
                onToggleCompareOpen={setIsCompareOpen}
                onStartMapPin={() => {
                  setActiveTab('map');
                  setIsPinningLocation(true);
                }}
                onCancelMapPin={() => setIsPinningLocation(false)}
                onFinishMapPin={(coords) => {
                  setIsPinningLocation(false);
                  geo.setManualLocation(
                    coords,
                    `Pinned (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`
                  );
                  setNearMeOpen(true);
                  showToast('Location pinned — showing nearest Visakhapatnam stops.');
                }}
                onSelectBus={(id) => setSelectedBusId(id)}
                onSelectStop={(stop) => setSelectedStopForSheet(stop)}
                onToggleFollow={() => setFollowSelected((prev) => !prev)}
                onToggleRunning={handleToggleRunning}
                onRefreshNow={handleRefreshNow}
                onNavigateTab={setActiveTab}
                onOpenAiAssistant={() => setAiDrawerOpen(true)}
                onOpenNearMe={() => setNearMeOpen(true)}
                onToggleLang={handleToggleLang}
                onToggleDarkMode={handleToggleDarkMode}
              />

              {selectedBus && (
                <BusTelemetryInspector
                  bus={selectedBus}
                  lang={lang}
                  isSavedRoute={savedRouteIds.includes(selectedBus.routeId)}
                  watchedStopIds={activeWatchedStopIds}
                  isFollowing={followSelected}
                  onClose={() => {
                    setSelectedBusId(null);
                    setFollowSelected(false);
                  }}
                  onToggleFollow={() => setFollowSelected((prev) => !prev)}
                  onToggleSaveRoute={handleToggleSaveRoute}
                  onToggleWatchStop={handleToggleWatchStop}
                  onFlagAdvisory={(busId) => handleTriggerDelay(busId, 10)}
                  onStartNavigation={handleStartNavigationForRoute}
                  onSelectStopId={handleOpenStopById}
                  onSelectBusId={(id) => setSelectedBusId(id)}
                  allBuses={buses}
                  crowdReportsByBusId={crowdReportsByBusId}
                  riderSignals={riderSignals}
                  crowdReport={crowdReportsByBusId[selectedBus.id] ?? null}
                  onCrowdReported={handleCrowdReportedWithSync}
                  onShareFeedback={showToast}
                />
              )}
            </div>
          </div>
        )}

        {activeTab === 'fleet' && (
          <FleetSidebar
            buses={filteredBuses}
            allBuses={buses}
            routes={routes}
            stops={vizagStops}
            selectedBusId={selectedBusId}
            searchQuery={searchQuery}
            routeFilterId={routeFilterId}
            savedRouteIds={savedRouteIds}
            favouriteStopIds={favouriteStopIds}
            onlySaved={onlySaved}
            lang={lang}
            isLoading={isLoadingInitial}
            fullPageMode
            searchHistory={searchHistory}
            crowdReportsByBusId={crowdReportsByBusId}
            onSearchChange={setSearchQuery}
            onSaveSearch={(q, cat, summary) => void handleSaveSearch(q, cat, summary)}
            onRemoveSearchHistory={(id) => void handleRemoveSearchHistory(id)}
            onClearSearchHistory={() => void handleClearSearchHistory()}
            onOpenAiAssistant={() => setAiDrawerOpen(true)}
            onOpenNearMe={() => setNearMeOpen(true)}
            onSelectStop={(stop) => setSelectedStopForSheet(stop)}
            onToggleSaveRoute={handleToggleSaveRoute}
            onFollowBus={handleStartNavigationForRoute}
            onRouteFilterChange={(id) => {
              setOnlySaved(false);
              setRouteFilterId(id);
            }}
            onToggleOnlySaved={() => setOnlySaved((prev) => !prev)}
            onSelectBus={handleSelectBusFromRoster}
          />
        )}

        {activeTab === 'routes' && (
          <RoutesAndStopsView
            routes={routes}
            stops={vizagStops}
            buses={buses}
            lang={lang}
            defaultThresholdSeconds={alertPrefs.defaultThresholdSeconds}
            savedRouteIds={savedRouteIds}
            favouriteStopIds={favouriteStopIds}
            watchedStops={watchedStops}
            isDarkMode={isDarkMode}
            crowdReportsByBusId={crowdReportsByBusId}
            onTrackRoute={(routeId) => handleTrackRoute(routeId)}
            compareRouteIds={compareRouteIds}
            onCompareRoute={handleAddRouteToCompare}
            onLocateStop={handleLocateStop}
            onToggleSaveRoute={handleToggleSaveRoute}
            onToggleFavouriteStop={handleToggleFavouriteStop}
            onToggleWatchStop={handleToggleWatchStop}
            onTestPush={handleTestPush}
            onSaveSearch={(q, cat, summary) => void handleSaveSearch(q, cat, summary)}
          />
        )}

        {activeTab === 'alerts' && (
          <AlertsView
            stops={vizagStops}
            routes={routes}
            alerts={alerts}
            buses={buses}
            feed={feed}
            lang={lang}
            savedRouteIds={savedRouteIds}
            watchedStops={watchedStops}
            pushHistory={pushHistory}
            alertPrefs={alertPrefs}
            startTabPref={startTabPref}
            refreshIntervalSec={refreshIntervalSec}
            onUpdateStartTabPref={handleUpdateStartTabPref}
            onUpdateRefreshInterval={handleUpdateRefreshInterval}
            onUpdateAlertPrefs={handleUpdateAlertPrefs}
            onTriggerIncident={handleTriggerDelay}
            onResolveAlert={handleResolveAlert}
            onTrackRoute={handleTrackRoute}
            onSelectStopForRoute={handleSelectStopForRoute}
            onToggleWatchStop={handleToggleWatchStop}
            onTestPush={handleTestPush}
            onClearPushHistory={() => {
              arrivalNotificationService.clearHistory();
              setPushHistory([]);
            }}
          />
        )}
        </Suspense>
      </main>

      {/* Stop Arrival Board Bottom Sheet (Next 3 Buses + Live / Scheduled tag + Follow Bus) */}
      {selectedStopForSheet && (
        <Suspense fallback={null}>
          <StopArrivalSheet
            stop={selectedStopForSheet}
            lang={lang}
            isFavourite={favouriteStopIds.includes(selectedStopForSheet.id)}
            dataSaverMode={alertPrefs.dataSaverMode}
            soundEnabled={alertPrefs.soundEnabled}
            onToggleSound={() =>
              handleUpdateAlertPrefs({ ...alertPrefs, soundEnabled: !alertPrefs.soundEnabled })
            }
            walkMinutes={
              geo.location?.coords
                ? Math.max(
                    1,
                    Math.round(
                      computeDistanceMeters(geo.location.coords, selectedStopForSheet.position) / 80
                    )
                  )
                : null
            }
            cloudNotes={cloudStopNotes}
            onNotePosted={handleStopNotePostedWithSync}
            onClose={() => setSelectedStopForSheet(null)}
            onToggleFavouriteStop={handleToggleFavouriteStop}
            onFollowBus={handleStartNavigationForRoute}
            onCenterStop={(stop) => {
              setFollowSelected(false);
              setFocusTarget({ position: stop.position, zoom: 16, version: Date.now() });
              setActiveTab('map');
            }}
          />
        </Suspense>
      )}

      {/* Quick Command Palette (Ctrl/Cmd+K) */}
      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPaletteModal
            isOpen={commandPaletteOpen}
            lang={lang}
            isDarkMode={isDarkMode}
            sunlightMode={sunlightMode}
            largeText={largeText}
            routes={routes}
            stops={vizagStops}
            buses={buses}
            savedCommutes={savedCommutes}
            onClose={() => setCommandPaletteOpen(false)}
            onSelectTab={setActiveTab}
            onJumpHub={handleJumpToQuickHub}
            onTrackRoute={(routeId) => handleTrackRoute(routeId)}
            onSelectStop={(stop) => setSelectedStopForSheet(stop)}
            onSelectBus={(busId) => {
              setSelectedBusId(busId);
              setFollowSelected(false);
              setActiveTab('map');
            }}
            onSelectCommute={(commute) => {
              setActiveTab('search');
              showToast(
                lang === 'te'
                  ? `${commute.label}: ${commute.fromStopName} → ${commute.toStopName}`
                  : `Opened ${commute.label}: ${commute.fromStopName} → ${commute.toStopName}`
              );
            }}
            onToggleLang={handleToggleLang}
            onToggleDarkMode={handleToggleDarkMode}
            onToggleSunlightMode={handleToggleSunlightMode}
            onToggleLargeText={handleToggleLargeText}
            onRefreshFeed={() => void handleRefreshNow()}
            onOpenNearMe={() => setNearMeOpen(true)}
            onOpenAiAssistant={() => setAiDrawerOpen(true)}
            onCopyShareLink={() => {
              navigator.clipboard
                ?.writeText(window.location.href)
                .then(() =>
                  showToast(lang === 'te' ? 'BUS_BRO లింక్ కాపీ అయింది!' : 'Share link copied to clipboard!')
                )
                .catch(() => {});
            }}
          />
        </Suspense>
      )}

      {/* Stops Near Me Mobile Sheet (Haversine Distance + Walk Time + GPS Permission Fallback) */}
      {nearMeOpen && (
        <Suspense fallback={null}>
          <StopsNearMeDrawer
            isOpen={nearMeOpen}
            stops={vizagStops}
            buses={buses}
            lang={lang}
            favouriteStopIds={favouriteStopIds}
            geo={geo}
            onClose={() => setNearMeOpen(false)}
            onSelectStop={(stop) => setSelectedStopForSheet(stop)}
            onFocusStopOnMap={(stop) => {
              setFollowSelected(false);
              setFocusTarget({ position: stop.position, zoom: 16, version: Date.now() });
              setActiveTab('map');
            }}
            onToggleFavouriteStop={handleToggleFavouriteStop}
            onStartMapPin={() => {
              setActiveTab('map');
              setIsPinningLocation(true);
            }}
          />
        </Suspense>
      )}

      {/* Fixed Mobile Bottom Navigation Bar */}
      <MobileBottomNav
        activeTab={activeTab}
        alertCount={alerts.length}
        isTrackingTrip={Boolean(navRouteNumber)}
        hasLiveBuses={buses.some((b) => b.dataSource === 'live')}
        lang={lang}
        onSelectTab={setActiveTab}
      />

      {/* Floating Connection Throttling Indicator on full-screen Search / Navigate views (shown only when degraded or queued) */}
      {(activeTab === 'search' || activeTab === 'navigate') && (
        <ConnectionThrottleIndicator lang={lang} floatingOnlyWhenDegraded />
      )}

      {/* Offline Connectivity Banner */}
      <OfflineBanner
        lang={lang}
        cachedAtMs={lastCacheSavedAt}
        cachedBusCount={buses.length}
        cachedStopCount={vizagStops.length}
        onRetry={() => void handleRefreshNow()}
      />

      {/* Non-intrusive Action Feedback Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-18 md:bottom-4 left-4 right-4 md:right-auto z-50 px-4 py-2.5 bg-slate-900 dark:bg-slate-800 border border-white/10 text-white text-xs font-medium rounded-xl shadow-lg"
        >
          {toastMessage}
        </div>
      )}

      {/* Simulated 2-Minute Arrival Push Notification Toast Stack */}
      {activePushToasts.length > 0 && (
        <Suspense fallback={null}>
          <ArrivalToastStack
            notifications={activePushToasts}
            lang={lang}
            onDismiss={handleDismissPushToast}
            onSnooze={handleSnoozePushToast}
            onTrackBus={handleTrackRoute}
            onFollowBus={handleStartNavigationForRoute}
          />
        </Suspense>
      )}

      {/* Gemini AI Live Transit Assistant Drawer */}
      {aiDrawerOpen && (
        <Suspense fallback={null}>
          <GeminiTransitDrawer
            isOpen={aiDrawerOpen}
            onClose={() => setAiDrawerOpen(false)}
            lang={lang}
            recentAiQueries={searchHistory.filter((h) => h.category === 'ai')}
            onRecordAiSearch={(q, summary) => void handleSaveSearch(q, 'ai', summary)}
          />
        </Suspense>
      )}

      {/* User Authentication Modal (Google Sign-In + Direct Login + Email) */}
      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            isOpen={authModalOpen}
            lang={lang}
            onClose={() => setAuthModalOpen(false)}
            initialSavedRouteIds={savedRouteIds}
            initialSavedStopIds={activeWatchedStopIds}
            onAuthenticated={(loggedInUser) => {
              setUser(loggedInUser);
              if (loggedInUser.savedRouteIds.length > 0) {
                setSavedRouteIds(loggedInUser.savedRouteIds);
              }
              if (loggedInUser.savedStopIds.length > 0 && routes.length > 0) {
                setWatchedStops(subscriptionsFromStopIds(routes, loggedInUser.savedStopIds));
              }
              if (loggedInUser.provider === 'google') {
                void loadFirebase()
                  .then((fb) => fb.loadCloudSearchHistory(loggedInUser.id))
                  .then((cloudHistory) => {
                    if (cloudHistory.length > 0) {
                      setSearchHistory(cloudHistory);
                    }
                  })
                  .catch(() => {
                    // Keep local history
                  });
              }
              showToast(
                loggedInUser.provider === 'google'
                  ? `Signed in with Google as ${loggedInUser.name}. Search history synced.`
                  : `Signed in as ${loggedInUser.name}.`
              );
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
