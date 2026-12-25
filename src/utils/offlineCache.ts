/**
 * Quota-safe offline snapshot cache for patchy 4G along Vizag corridors.
 * Stores the last known live/scheduled bus telemetry compactly so riders can
 * still browse positions, ETAs, and freshness timestamps when signal drops.
 */
import type { BusStop, BusTelemetry, TransitRoute } from '../shared/types.ts';

const OFFLINE_BUSES_KEY = 'busbro_vizag_offline_buses_v1';
const OFFLINE_META_KEY = 'busbro_vizag_offline_meta_v1';
const OFFLINE_STOPS_KEY = 'busbro_vizag_offline_stops_v1';
const OFFLINE_ROUTES_KEY = 'busbro_vizag_offline_routes_v1';

export interface OfflineBusesSnapshot {
  buses: BusTelemetry[];
  savedAtMs: number;
}

export function saveOfflineStopsCache(stops: BusStop[]): void {
  if (typeof window === 'undefined' || stops.length === 0) return;
  try {
    window.localStorage.setItem(OFFLINE_STOPS_KEY, JSON.stringify(stops.slice(0, 600)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOfflineStopsCache(): BusStop[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_STOPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BusStop[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineRoutesCache(routes: TransitRoute[]): void {
  if (typeof window === 'undefined' || routes.length === 0) return;
  try {
    // Trim dense polyline points so localStorage stays well under quota
    const compact = routes.slice(0, 180).map((r) => ({
      ...r,
      path: r.path.length > 40 ? r.path.filter((_, i) => i % Math.ceil(r.path.length / 40) === 0) : r.path,
    }));
    window.localStorage.setItem(OFFLINE_ROUTES_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOfflineRoutesCache(): TransitRoute[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_ROUTES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TransitRoute[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineBusesCache(buses: BusTelemetry[]): void {
  if (typeof window === 'undefined' || buses.length === 0) return;
  try {
    const savedAtMs = Date.now();
    // Keep snapshot tiny: trim speedHistory and limit upcomingStops per bus
    const compact: BusTelemetry[] = buses.slice(0, 140).map((b) => ({
      ...b,
      speedHistory: b.speedHistory.slice(-4),
      upcomingStops: b.upcomingStops.slice(0, 6),
    }));
    window.localStorage.setItem(OFFLINE_BUSES_KEY, JSON.stringify(compact));
    window.localStorage.setItem(
      OFFLINE_META_KEY,
      JSON.stringify({ savedAtMs, count: compact.length })
    );
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function loadOfflineBusesCache(): OfflineBusesSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const rawBuses = window.localStorage.getItem(OFFLINE_BUSES_KEY);
    if (!rawBuses) return null;
    const buses = JSON.parse(rawBuses);
    if (!Array.isArray(buses) || buses.length === 0) return null;

    let savedAtMs = 0;
    const rawMeta = window.localStorage.getItem(OFFLINE_META_KEY);
    if (rawMeta) {
      const meta = JSON.parse(rawMeta) as { savedAtMs?: number };
      if (typeof meta.savedAtMs === 'number' && Number.isFinite(meta.savedAtMs)) {
        savedAtMs = meta.savedAtMs;
      }
    }
    return { buses: buses as BusTelemetry[], savedAtMs };
  } catch {
    return null;
  }
}

export function formatFreshnessAge(
  timestampMsOrIso: number | string | null | undefined,
  nowMs: number,
  lang: 'en' | 'te' = 'en'
): { label: string; tone: 'fresh' | 'aging' | 'stale' } {
  if (!timestampMsOrIso) {
    return { label: lang === 'te' ? 'సమయం లేదు' : 'No fix', tone: 'stale' };
  }
  const ts =
    typeof timestampMsOrIso === 'string'
      ? new Date(timestampMsOrIso).getTime()
      : timestampMsOrIso;
  if (!Number.isFinite(ts) || ts <= 0) {
    return { label: lang === 'te' ? 'సమయం లేదు' : 'No fix', tone: 'stale' };
  }

  const ageSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (ageSec < 45) {
    return {
      label: lang === 'te' ? `${ageSec}సె క్రితం` : `${ageSec}s ago`,
      tone: 'fresh',
    };
  }
  if (ageSec < 180) {
    const m = Math.max(1, Math.round(ageSec / 60));
    return {
      label: lang === 'te' ? `${m}ని క్రితం` : `${m}m ago`,
      tone: 'aging',
    };
  }
  if (ageSec < 3600) {
    const m = Math.round(ageSec / 60);
    return {
      label: lang === 'te' ? `${m}ని క్రితం` : `${m}m ago`,
      tone: 'stale',
    };
  }
  const h = Math.round(ageSec / 3600);
  return {
    label: lang === 'te' ? `${h}గం క్రితం` : `${h}h ago`,
    tone: 'stale',
  };
}
