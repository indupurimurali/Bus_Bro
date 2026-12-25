import type {
  AuthUser,
  BusStop,
  FeedMeta,
  FleetSnapshot,
  ServiceAlert,
  StopArrivalEntry,
  TransitRoute,
  UserRole,
} from '../shared/types.ts';
import {
  computeBackoffDelayMs,
  reportChannelBackoff,
  reportChannelHealthy,
  reportSseServerMeta,
  reportSseTransportMode,
  updateChannelState,
} from '../utils/backoffQueue.ts';
import {
  type CompactBusDelta,
  hydrateCompactBusDelta,
} from '../shared/sseDelta.ts';

const LEGACY_AUTH_TOKEN_KEY = 'busbro_auth_token';
let inMemoryAuthToken: string | null = null;

// Clean up any legacy token persisted in localStorage
if (typeof window !== 'undefined') {
  try {
    window.localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

export type StreamStatus = 'connecting' | 'live' | 'throttled' | 'reconnecting' | 'offline';

export function getStoredToken(): string | null {
  return inMemoryAuthToken;
}

export function setStoredToken(token: string | null): void {
  inMemoryAuthToken = token;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
    } catch {
      // Ignore storage restrictions
    }
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const message =
      typeof (errData as { error?: string }).error === 'string'
        ? (errData as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(message);
  }
  const text = await res.text();
  if (!text) {
    throw new Error(`Empty response (${res.status})`);
  }
  return JSON.parse(text) as T;
}

function isValidFleetSnapshot(value: unknown): value is FleetSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<FleetSnapshot>;
  return (
    Array.isArray(candidate.buses) &&
    Array.isArray(candidate.routes) &&
    Array.isArray(candidate.alerts) &&
    Boolean(candidate.feed && typeof candidate.feed === 'object') &&
    Boolean(candidate.simulation && typeof candidate.simulation === 'object')
  );
}

export async function fetchRoutes(): Promise<TransitRoute[]> {
  try {
    const data = await apiFetch<{ routes: TransitRoute[] }>('/api/routes');
    return Array.isArray(data.routes) ? data.routes : [];
  } catch {
    return [];
  }
}

export async function fetchStops(): Promise<BusStop[]> {
  try {
    const data = await apiFetch<{ stops: BusStop[] }>('/api/stops');
    return Array.isArray(data.stops) ? data.stops : [];
  } catch {
    return [];
  }
}

export interface StaticDataStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

export interface StaticDataRoute {
  id: string;
  short_name: string;
  name: string;
  agency_id: string;
  service_type?: string;
  stops: string[];
}

export interface StaticDataPayload {
  stops: StaticDataStop[];
  routes: StaticDataRoute[];
  loaded_at: number;
}

export interface LiveFeedVehicleRaw {
  id: string;
  label?: string;
  route_id?: string | null;
  trip_id?: string | null;
  lat: number;
  lon: number;
  bearing?: number | null;
  speed?: number | null;
  timestamp?: number | null;
}

export interface LiveFeedRawPayload {
  vehicles: LiveFeedVehicleRaw[];
  feed_time: number | null;
  fetched_at: number;
  vehicle_count_in_feed: number;
  vizag_vehicle_count: number;
}

export async function fetchStaticData(): Promise<StaticDataPayload | null> {
  try {
    return await apiFetch<StaticDataPayload>('/api/static-data');
  } catch {
    return null;
  }
}

export async function fetchLiveFeedRaw(): Promise<LiveFeedRawPayload | null> {
  try {
    return await apiFetch<LiveFeedRawPayload>('/api/live');
  } catch {
    return null;
  }
}

export async function fetchStopArrivals(
  stopId: string,
  limit = 3
): Promise<{ stop: BusStop; arrivals: StopArrivalEntry[]; feed: FeedMeta } | null> {
  try {
    return await apiFetch<{ stop: BusStop; arrivals: StopArrivalEntry[]; feed: FeedMeta }>(
      `/api/stops/${encodeURIComponent(stopId)}/arrivals?limit=${limit}`
    );
  } catch {
    return null;
  }
}

export async function fetchFleetSnapshot(): Promise<FleetSnapshot | null> {
  try {
    const data = await apiFetch<unknown>('/api/buses');
    return isValidFleetSnapshot(data) ? data : null;
  } catch {
    return null;
  }
}

export async function refreshLiveFeed(): Promise<FleetSnapshot> {
  return apiFetch<FleetSnapshot>('/api/live/refresh', { method: 'POST' });
}

let activeSseReconnect: (() => void) | null = null;

export function triggerSseReconnectNow(): void {
  activeSseReconnect?.();
}

let lastBusesEtag: string | null = null;

async function fetchFleetSnapshotConditional(): Promise<{
  status: 'updated' | 'not_modified' | 'error';
  snapshot?: FleetSnapshot;
}> {
  try {
    const headers: Record<string, string> = {};
    if (lastBusesEtag) {
      headers['If-None-Match'] = lastBusesEtag;
    }
    const res = await fetch('/api/buses', { headers });
    if (res.status === 304) {
      return { status: 'not_modified' };
    }
    if (!res.ok) {
      return { status: 'error' };
    }
    const etag = res.headers.get('ETag');
    const data: unknown = await res.json();
    if (!isValidFleetSnapshot(data)) {
      return { status: 'error' };
    }
    if (etag) lastBusesEtag = etag;
    return { status: 'updated', snapshot: data };
  } catch {
    return { status: 'error' };
  }
}

export interface FleetStreamOptions {
  skipInitialSnapshot?: boolean;
  getInitialRoutes?: () => FleetSnapshot['routes'];
}

export function subscribeToFleetStream(
  onSnapshot: (snapshot: FleetSnapshot) => void,
  onStatusChange: (status: StreamStatus) => void,
  options?: FleetStreamOptions
): () => void {
  let closed = false;
  let eventSource: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
  let consecutiveFailures = 0;
  let serverThrottled = false;

  const stopFallbackPolling = () => {
    if (fallbackPollTimer) {
      clearInterval(fallbackPollTimer);
      fallbackPollTimer = null;
    }
  };

  const startFallbackPolling = () => {
    if (closed || fallbackPollTimer) return;
    reportSseTransportMode('polling');
    const runPoll = async () => {
      if (closed) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const result = await fetchFleetSnapshotConditional();
      if (closed) return;
      if (result.status === 'updated' && result.snapshot) {
        onSnapshot(result.snapshot);
        onStatusChange('throttled');
      } else if (result.status === 'not_modified') {
        onStatusChange('throttled');
      }
    };
    void runPoll();
    fallbackPollTimer = setInterval(() => {
      void runPoll();
    }, 15_000);
  };

  const cleanupSocket = () => {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const connect = () => {
    if (closed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onStatusChange('offline');
      updateChannelState('sse', {
        status: 'offline',
        nextRetryAtMs: null,
        lastError: 'Device offline',
      });
      return;
    }

    onStatusChange(consecutiveFailures > 0 ? 'reconnecting' : 'connecting');

    try {
      const seededRoutes = options?.getInitialRoutes?.() ?? [];
      const shouldSkipSnapshot = Boolean(options?.skipInitialSnapshot && seededRoutes.length > 0);
      const streamUrl = shouldSkipSnapshot ? '/api/stream?skipSnapshot=1' : '/api/stream';
      eventSource = new EventSource(streamUrl);

      eventSource.addEventListener('stream_meta', (event: MessageEvent<string>) => {
        if (closed) return;
        try {
          const meta = JSON.parse(event.data) as {
            throttled?: boolean;
            activeConnections?: number;
            broadcastIntervalMs?: number;
          };
          serverThrottled = Boolean(meta.throttled);
          reportSseServerMeta({
            throttled: serverThrottled,
            activeConnections: meta.activeConnections,
            broadcastIntervalMs: meta.broadcastIntervalMs,
          });
          if (serverThrottled) {
            onStatusChange('throttled');
          }
        } catch {
          // Ignore malformed meta frame
        }
      });

      let cachedRoutes: FleetSnapshot['routes'] = options?.getInitialRoutes?.() ?? [];
      let cachedBusesById = new Map<string, FleetSnapshot['buses'][number]>();

      eventSource.addEventListener('fleet_update', (event: MessageEvent<string>) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(event.data) as FleetSnapshot;
          if (Array.isArray(parsed.routes) && parsed.routes.length > 0) {
            cachedRoutes = parsed.routes;
          }
          if (Array.isArray(parsed.buses)) {
            cachedBusesById = new Map(parsed.buses.map((b) => [b.id, b]));
          }
          consecutiveFailures = 0;
          stopFallbackPolling();
          reportSseTransportMode('sse');
          if (parsed.feed.error) {
            onStatusChange('offline');
            reportChannelBackoff('sse', {
              attempt: 1,
              delayMs: 0,
              error: parsed.feed.error,
            });
          } else {
            reportChannelHealthy('sse');
            onStatusChange(serverThrottled ? 'throttled' : 'live');
          }
          onSnapshot(parsed);
        } catch {
          // Ignore malformed event frame
        }
      });

      eventSource.addEventListener('fleet_delta', (event: MessageEvent<string>) => {
        if (closed) return;
        try {
          const delta = JSON.parse(event.data) as Omit<FleetSnapshot, 'routes' | 'buses'> & {
            compact?: boolean;
            buses: Array<FleetSnapshot['buses'][number] | CompactBusDelta>;
            routeActiveCounts?: Record<string, number>;
          };
          if (cachedRoutes.length === 0) {
            void fetchFleetSnapshot().then((full) => {
              if (closed || !full) return;
              cachedRoutes = full.routes;
              cachedBusesById = new Map(full.buses.map((b) => [b.id, b]));
              onSnapshot(full);
            });
            return;
          }
          const hydratedBuses = delta.compact
            ? (delta.buses as CompactBusDelta[]).map((b) =>
                hydrateCompactBusDelta(b, cachedBusesById.get(b.id))
              )
            : (delta.buses as FleetSnapshot['buses']);
          cachedBusesById = new Map(hydratedBuses.map((b) => [b.id, b]));

          const counts = delta.routeActiveCounts ?? {};
          const mergedRoutes = cachedRoutes.map((route) => {
            const nextCount = counts[route.id] ?? 0;
            return route.activeVehicleCount === nextCount
              ? route
              : { ...route, activeVehicleCount: nextCount };
          });
          cachedRoutes = mergedRoutes;
          const merged: FleetSnapshot = {
            buses: hydratedBuses,
            routes: mergedRoutes,
            alerts: delta.alerts,
            feed: delta.feed,
            simulation: delta.simulation,
          };
          consecutiveFailures = 0;
          stopFallbackPolling();
          reportSseTransportMode('sse');
          if (merged.feed.error) {
            onStatusChange('offline');
            reportChannelBackoff('sse', {
              attempt: 1,
              delayMs: 0,
              error: merged.feed.error,
            });
          } else {
            reportChannelHealthy('sse');
            onStatusChange(serverThrottled ? 'throttled' : 'live');
          }
          onSnapshot(merged);
        } catch {
          // Ignore malformed delta frame
        }
      });

      eventSource.onerror = () => {
        if (closed) return;
        cleanupSocket();
        consecutiveFailures += 1;
        const deviceOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const enterPollingFallback = !deviceOffline && consecutiveFailures >= 3;
        const throttled = !deviceOffline && consecutiveFailures >= 2;
        const backoffMs = enterPollingFallback
          ? computeBackoffDelayMs(consecutiveFailures, 20_000, 45_000)
          : computeBackoffDelayMs(consecutiveFailures, 2_000, 30_000);

        if (enterPollingFallback) {
          startFallbackPolling();
        }

        reportChannelBackoff('sse', {
          attempt: consecutiveFailures,
          delayMs: backoffMs,
          error: deviceOffline
            ? 'APSRTC stream unavailable (device offline)'
            : enterPollingFallback
              ? 'SSE dropped 3x · using ETag polling fallback'
              : throttled
                ? 'High traffic detected · backing off SSE reconnect'
                : 'SSE stream interrupted · retrying',
          throttled,
          offline: deviceOffline,
        });

        onStatusChange(deviceOffline ? 'offline' : throttled ? 'throttled' : 'reconnecting');
        reconnectTimer = setTimeout(connect, backoffMs);
      };
    } catch (err) {
      reportChannelBackoff('sse', {
        attempt: consecutiveFailures + 1,
        delayMs: 0,
        error: err,
        offline: true,
      });
      onStatusChange('offline');
    }
  };

  const reconnectNow = () => {
    if (closed) return;
    cleanupSocket();
    stopFallbackPolling();
    consecutiveFailures = 0;
    reportSseTransportMode('sse');
    connect();
  };

  const onOnline = () => {
    reconnectNow();
  };

  activeSseReconnect = reconnectNow;
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
  }

  connect();

  return () => {
    closed = true;
    cleanupSocket();
    stopFallbackPolling();
    if (activeSseReconnect === reconnectNow) {
      activeSseReconnect = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
    }
  };
}

export async function updateLivePolling(running: boolean): Promise<FleetSnapshot> {
  return apiFetch<FleetSnapshot>('/api/simulation', {
    method: 'POST',
    body: JSON.stringify({ running }),
  });
}

export async function triggerBusIncident(
  busId: string,
  delayMinutes = 10,
  reason?: string
): Promise<{ alert: ServiceAlert | null; snapshot: FleetSnapshot }> {
  return apiFetch<{ alert: ServiceAlert; snapshot: FleetSnapshot }>(
    '/api/simulation/incident',
    {
      method: 'POST',
      body: JSON.stringify({ busId, delayMinutes, reason }),
    }
  );
}

export async function resolveServiceAlert(alertId: string): Promise<FleetSnapshot> {
  const res = await apiFetch<{ snapshot: FleetSnapshot }>('/api/simulation/resolve-alert', {
    method: 'POST',
    body: JSON.stringify({ alertId }),
  });
  return res.snapshot;
}

export async function reportNavigationIncident(params: {
  routeId: string;
  severity: 'advisory' | 'delay' | 'disruption';
  title: string;
  detail: string;
}): Promise<{ alert: ServiceAlert; snapshot: FleetSnapshot }> {
  return apiFetch<{ alert: ServiceAlert; snapshot: FleetSnapshot }>('/api/reports', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

// --- Authentication Client ---

export async function loginAccount(
  email: string,
  password: string
): Promise<{ token: string; user: AuthUser }> {
  const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setStoredToken(res.token);
  return res;
}

export async function registerAccount(params: {
  name: string;
  email: string;
  password: string;
  role: UserRole;
}): Promise<{ token: string; user: AuthUser }> {
  const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  setStoredToken(res.token);
  return res;
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  if (!getStoredToken()) return null;
  try {
    const res = await apiFetch<{ user: AuthUser }>('/api/auth/me');
    return res.user;
  } catch {
    setStoredToken(null);
    return null;
  }
}

export async function updateUserPreferences(params: {
  savedRouteIds?: string[];
  savedStopIds?: string[];
}): Promise<AuthUser> {
  const res = await apiFetch<{ user: AuthUser }>('/api/auth/preferences', {
    method: 'PUT',
    body: JSON.stringify(params),
  });
  return res.user;
}

export async function directLogin(
  role: UserRole = 'commuter'
): Promise<{ token: string; user: AuthUser }> {
  const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/direct', {
    method: 'POST',
    body: JSON.stringify({ role }),
  });
  setStoredToken(res.token);
  return res;
}

export async function askTransitAssistant(
  question: string
): Promise<import('../shared/types.ts').GeminiTransitResponse> {
  return apiFetch<import('../shared/types.ts').GeminiTransitResponse>(
    '/api/ai/transit-assistant',
    {
      method: 'POST',
      body: JSON.stringify({ question }),
    }
  );
}

export async function logoutAccount(): Promise<void> {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // Ignore network errors on logout
  } finally {
    setStoredToken(null);
  }
}

export async function fetchCrowdReports(): Promise<import('../shared/types.ts').CrowdReport[]> {
  try {
    const res = await fetch('/api/crowd-reports');
    if (!res.ok) return [];
    const data = (await res.json()) as { reports?: import('../shared/types.ts').CrowdReport[] };
    return Array.isArray(data.reports) ? data.reports : [];
  } catch {
    return [];
  }
}

export async function submitCrowdReport(params: {
  busId: string;
  routeCode: string;
  level: import('../shared/types.ts').CrowdLevel;
}): Promise<import('../shared/types.ts').CrowdReport | null> {
  try {
    const res = await apiFetch<{ report: import('../shared/types.ts').CrowdReport }>(
      '/api/crowd-reports',
      {
        method: 'POST',
        body: JSON.stringify(params),
      }
    );
    return res.report;
  } catch {
    return null;
  }
}

export async function fetchRiderSignals(stopId?: string): Promise<{
  signals: import('../shared/types.ts').RiderSignalReport[];
  confirmations: import('../shared/types.ts').ArrivalConfirmation[];
  notes: import('../shared/types.ts').StopNote[];
}> {
  try {
    const qs = stopId ? `?stopId=${encodeURIComponent(stopId)}` : '';
    const res = await fetch(`/api/rider-signals${qs}`);
    if (!res.ok) return { signals: [], confirmations: [], notes: [] };
    const data = (await res.json()) as {
      signals?: import('../shared/types.ts').RiderSignalReport[];
      confirmations?: import('../shared/types.ts').ArrivalConfirmation[];
      notes?: import('../shared/types.ts').StopNote[];
    };
    return {
      signals: Array.isArray(data.signals) ? data.signals : [],
      confirmations: Array.isArray(data.confirmations) ? data.confirmations : [],
      notes: Array.isArray(data.notes) ? data.notes : [],
    };
  } catch {
    return { signals: [], confirmations: [], notes: [] };
  }
}

export async function submitRiderSignal(params: {
  busId: string;
  routeCode: string;
  tag: import('../shared/types.ts').RiderSignalTag;
}): Promise<import('../shared/types.ts').RiderSignalReport | null> {
  try {
    const res = await apiFetch<{ signal: import('../shared/types.ts').RiderSignalReport }>(
      '/api/rider-signals',
      { method: 'POST', body: JSON.stringify(params) }
    );
    return res.signal;
  } catch {
    return null;
  }
}

export async function submitArrivalConfirmation(params: {
  routeId: string;
  stopId: string;
  vote: 'up' | 'down';
}): Promise<import('../shared/types.ts').ArrivalConfirmation | null> {
  try {
    const res = await apiFetch<{ confirmation: import('../shared/types.ts').ArrivalConfirmation }>(
      '/api/arrival-confirm',
      { method: 'POST', body: JSON.stringify(params) }
    );
    return res.confirmation;
  } catch {
    return null;
  }
}

export async function fetchStopNotes(stopId: string): Promise<import('../shared/types.ts').StopNote[]> {
  try {
    const res = await fetch(`/api/stop-notes?stopId=${encodeURIComponent(stopId)}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { notes?: import('../shared/types.ts').StopNote[] };
    return Array.isArray(data.notes) ? data.notes : [];
  } catch {
    return [];
  }
}

export async function submitStopNote(params: {
  stopId: string;
  text: string;
}): Promise<import('../shared/types.ts').StopNote | null> {
  try {
    const res = await apiFetch<{ note: import('../shared/types.ts').StopNote }>('/api/stop-notes', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return res.note;
  } catch {
    return null;
  }
}

export async function fetchTransitIntelligence(): Promise<
  import('../shared/types.ts').TransitIntelligenceReport | null
> {
  try {
    const res = await fetch('/api/intelligence');
    if (!res.ok) return null;
    const data = (await res.json()) as import('../shared/types.ts').TransitIntelligenceReport;
    return data && Array.isArray(data.corridors) ? data : null;
  } catch {
    return null;
  }
}

export async function fetchIntelligenceHistory(): Promise<
  import('../shared/types.ts').IntelligenceHistoryPoint[]
> {
  try {
    const res = await fetch('/api/intelligence/history');
    if (!res.ok) return [];
    const data = (await res.json()) as {
      points?: import('../shared/types.ts').IntelligenceHistoryPoint[];
    };
    return Array.isArray(data.points) ? data.points : [];
  } catch {
    return [];
  }
}


