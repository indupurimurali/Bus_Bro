/**
 * IndexedDB offline cache for Visakhapatnam (Vizag) APSRTC route stops,
 * full route polylines, fleet telemetry, and last-known per-stop arrivals.
 *
 * Complements the small synchronous localStorage fast-boot cache so riders
 * entering cellular dead zones still have complete stop sequences and
 * last-known arrival boards without hitting localStorage's ~5 MB quota.
 */
import type { BusStop, BusTelemetry, StopArrivalEntry, TransitRoute } from '../shared/types.ts';

export const OFFLINE_IDB_NAME = 'busbro_vizag_offline_v1';
export const OFFLINE_IDB_VERSION = 1;
export const OFFLINE_IDB_STORE = 'snapshots';

const KEY_STOPS = 'stops';
const KEY_ROUTES = 'routes';
const KEY_BUSES = 'buses';
const KEY_ARRIVALS_BY_STOP = 'arrivals_by_stop';
const KEY_META = 'meta';

const MAX_STOPS = 2_500;
const MAX_ROUTES = 500;
const MAX_BUSES = 700;
const MAX_UPCOMING_STOPS_PER_BUS = 12;
const MAX_SPEED_SAMPLES_PER_BUS = 8;
const MAX_ARRIVALS_PER_STOP = 12;
const MAX_INDEXED_STOPS = 1_500;

export interface CachedStopArrivalsRecord {
  stopKey: string;
  stopName: string;
  arrivals: StopArrivalEntry[];
  savedAtMs: number;
  source: 'stop_board' | 'fleet_snapshot';
}

export interface OfflineIdbMeta {
  stopsSavedAtMs: number | null;
  routesSavedAtMs: number | null;
  busesSavedAtMs: number | null;
  arrivalsSavedAtMs: number | null;
  stopsCount: number;
  routesCount: number;
  busesCount: number;
  cachedStopsWithArrivals: number;
}

export interface OfflineIdbSnapshot {
  stops: BusStop[];
  routes: TransitRoute[];
  buses: BusTelemetry[];
  arrivalsByStop: Record<string, CachedStopArrivalsRecord>;
  meta: OfflineIdbMeta;
}

interface StoredArrayRecord<T> {
  items: T[];
  savedAtMs: number;
}

export function normalizeStopKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pure helper that projects live/scheduled bus telemetry into a compact
 * per-stop last-known arrivals index for instant dead-zone lookups.
 */
export function buildArrivalsByStopIndex(
  buses: BusTelemetry[],
  savedAtMs: number,
  maxPerStop = MAX_ARRIVALS_PER_STOP
): Record<string, CachedStopArrivalsRecord> {
  const index: Record<string, CachedStopArrivalsRecord> = {};
  const seenKeysByStop = new Map<string, Set<string>>();
  let stopCount = 0;

  for (const bus of buses) {
    if (!Array.isArray(bus.upcomingStops) || bus.upcomingStops.length === 0) continue;
    const isLive = bus.dataSource === 'live';

    for (const upcoming of bus.upcomingStops) {
      const stopKey = normalizeStopKey(upcoming.stopName || upcoming.stopId);
      if (!stopKey) continue;

      let record = index[stopKey];
      if (!record) {
        if (stopCount >= MAX_INDEXED_STOPS) continue;
        record = {
          stopKey,
          stopName: upcoming.stopName || upcoming.stopId,
          arrivals: [],
          savedAtMs,
          source: 'fleet_snapshot',
        };
        index[stopKey] = record;
        seenKeysByStop.set(stopKey, new Set());
        stopCount += 1;
      }

      const seen = seenKeysByStop.get(stopKey)!;
      const dedupeKey = `${bus.id}:${bus.routeCode}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const etaSeconds = Math.max(0, Math.round(upcoming.etaSeconds));
      record.arrivals.push({
        busId: bus.id,
        fleetNumber: bus.fleetNumber,
        routeId: bus.routeId,
        routeCode: bus.routeCode,
        routeName: bus.routeName,
        destination: bus.destination || bus.routeName,
        etaSeconds,
        arrivalTimeIso: new Date(savedAtMs + etaSeconds * 1000).toISOString(),
        isLive,
        distanceMeters: Number.isFinite(upcoming.distanceMeters)
          ? Math.round(upcoming.distanceMeters)
          : null,
      });
    }
  }

  for (const record of Object.values(index)) {
    record.arrivals.sort((a, b) => a.etaSeconds - b.etaSeconds);
    if (record.arrivals.length > maxPerStop) {
      record.arrivals = record.arrivals.slice(0, maxPerStop);
    }
  }

  return index;
}

/**
 * Looks up cached last-known arrivals by stop ID or human-readable stop name.
 */
export function getCachedArrivalsForStop(
  arrivalsByStop: Record<string, CachedStopArrivalsRecord> | null | undefined,
  stopId: string,
  stopName: string
): CachedStopArrivalsRecord | null {
  if (!arrivalsByStop) return null;
  const candidates = [
    stopId ? `id:${stopId.trim().toLowerCase()}` : '',
    normalizeStopKey(stopName),
    normalizeStopKey(stopId),
  ].filter(Boolean);

  let best: CachedStopArrivalsRecord | null = null;
  for (const key of candidates) {
    const found = arrivalsByStop[key];
    if (found && found.arrivals.length > 0) {
      if (!best || found.savedAtMs > best.savedAtMs) {
        best = found;
      }
    }
  }
  return best;
}

function getIdbFactory(override?: IDBFactory): IDBFactory | null {
  if (override) return override;
  if (typeof window !== 'undefined' && window.indexedDB) return window.indexedDB;
  if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

function openOfflineDb(factory?: IDBFactory): Promise<IDBDatabase | null> {
  const idb = getIdbFactory(factory);
  if (!idb) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const req = idb.open(OFFLINE_IDB_NAME, OFFLINE_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OFFLINE_IDB_STORE)) {
          db.createObjectStore(OFFLINE_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readRecord<T>(db: IDBDatabase, key: string): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_IDB_STORE, 'readonly');
      const store = tx.objectStore(OFFLINE_IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeRecords(db: IDBDatabase, entries: Array<[string, unknown]>): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_IDB_STORE, 'readwrite');
      const store = tx.objectStore(OFFLINE_IDB_STORE);
      for (const [key, value] of entries) {
        store.put(value, key);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

const DEFAULT_META: OfflineIdbMeta = {
  stopsSavedAtMs: null,
  routesSavedAtMs: null,
  busesSavedAtMs: null,
  arrivalsSavedAtMs: null,
  stopsCount: 0,
  routesCount: 0,
  busesCount: 0,
  cachedStopsWithArrivals: 0,
};

export interface SaveOfflineSnapshotInput {
  stops?: BusStop[];
  routes?: TransitRoute[];
  buses?: BusTelemetry[];
  savedAtMs?: number;
}

/**
 * Persists full Vizag stops, route polylines, active buses, and a derived
 * per-stop last-known arrivals index into IndexedDB. Never throws.
 */
export async function saveOfflineSnapshotIdb(
  input: SaveOfflineSnapshotInput,
  factory?: IDBFactory
): Promise<OfflineIdbMeta | null> {
  const db = await openOfflineDb(factory);
  if (!db) return null;

  try {
    const now = input.savedAtMs ?? Date.now();
    const existingMeta = (await readRecord<OfflineIdbMeta>(db, KEY_META)) ?? { ...DEFAULT_META };
    const nextMeta: OfflineIdbMeta = { ...existingMeta };
    const entries: Array<[string, unknown]> = [];

    if (Array.isArray(input.stops) && input.stops.length > 0) {
      const trimmedStops = input.stops.slice(0, MAX_STOPS);
      entries.push([KEY_STOPS, { items: trimmedStops, savedAtMs: now } satisfies StoredArrayRecord<BusStop>]);
      nextMeta.stopsSavedAtMs = now;
      nextMeta.stopsCount = trimmedStops.length;
    }

    if (Array.isArray(input.routes) && input.routes.length > 0) {
      const trimmedRoutes = input.routes.slice(0, MAX_ROUTES);
      entries.push([KEY_ROUTES, { items: trimmedRoutes, savedAtMs: now } satisfies StoredArrayRecord<TransitRoute>]);
      nextMeta.routesSavedAtMs = now;
      nextMeta.routesCount = trimmedRoutes.length;
    }

    if (Array.isArray(input.buses) && input.buses.length > 0) {
      const trimmedBuses = input.buses.slice(0, MAX_BUSES).map((bus) => ({
        ...bus,
        speedHistory: Array.isArray(bus.speedHistory)
          ? bus.speedHistory.slice(-MAX_SPEED_SAMPLES_PER_BUS)
          : [],
        upcomingStops: Array.isArray(bus.upcomingStops)
          ? bus.upcomingStops.slice(0, MAX_UPCOMING_STOPS_PER_BUS)
          : [],
      }));
      entries.push([KEY_BUSES, { items: trimmedBuses, savedAtMs: now } satisfies StoredArrayRecord<BusTelemetry>]);
      nextMeta.busesSavedAtMs = now;
      nextMeta.busesCount = trimmedBuses.length;

      const existingArrivals =
        (await readRecord<Record<string, CachedStopArrivalsRecord>>(db, KEY_ARRIVALS_BY_STOP)) ?? {};
      const freshIndex = buildArrivalsByStopIndex(trimmedBuses, now);
      const mergedArrivals: Record<string, CachedStopArrivalsRecord> = { ...existingArrivals };

      // Preserve newer per-stop board snapshots fetched directly from /api/stops/:id/arrivals
      for (const [k, v] of Object.entries(freshIndex)) {
        const prev = mergedArrivals[k];
        if (!prev || prev.source !== 'stop_board' || now >= prev.savedAtMs) {
          mergedArrivals[k] = v;
        }
      }

      entries.push([KEY_ARRIVALS_BY_STOP, mergedArrivals]);
      nextMeta.arrivalsSavedAtMs = now;
      nextMeta.cachedStopsWithArrivals = Object.keys(mergedArrivals).length;
    }

    if (entries.length === 0) return nextMeta;
    entries.push([KEY_META, nextMeta]);
    const ok = await writeRecords(db, entries);
    return ok ? nextMeta : null;
  } finally {
    db.close();
  }
}

/**
 * Persists a freshly fetched stop arrival board under both stop ID and
 * normalized stop name so dead-zone lookups match reliably.
 */
export async function saveStopArrivalsIdb(
  stopId: string,
  stopName: string,
  arrivals: StopArrivalEntry[],
  savedAtMs = Date.now(),
  factory?: IDBFactory
): Promise<boolean> {
  if (!stopId || !Array.isArray(arrivals) || arrivals.length === 0) return false;
  const db = await openOfflineDb(factory);
  if (!db) return false;

  try {
    const existing =
      (await readRecord<Record<string, CachedStopArrivalsRecord>>(db, KEY_ARRIVALS_BY_STOP)) ?? {};
    const nextMap: Record<string, CachedStopArrivalsRecord> = { ...existing };
    const trimmed = arrivals.slice(0, MAX_ARRIVALS_PER_STOP);
    const idKey = `id:${stopId.trim().toLowerCase()}`;
    const nameKey = normalizeStopKey(stopName);

    nextMap[idKey] = {
      stopKey: idKey,
      stopName: stopName || stopId,
      arrivals: trimmed,
      savedAtMs,
      source: 'stop_board',
    };
    if (nameKey) {
      nextMap[nameKey] = {
        stopKey: nameKey,
        stopName: stopName || stopId,
        arrivals: trimmed,
        savedAtMs,
        source: 'stop_board',
      };
    }

    const existingMeta = (await readRecord<OfflineIdbMeta>(db, KEY_META)) ?? { ...DEFAULT_META };
    const nextMeta: OfflineIdbMeta = {
      ...existingMeta,
      arrivalsSavedAtMs: savedAtMs,
      cachedStopsWithArrivals: Object.keys(nextMap).length,
    };
    return await writeRecords(db, [
      [KEY_ARRIVALS_BY_STOP, nextMap],
      [KEY_META, nextMeta],
    ]);
  } finally {
    db.close();
  }
}

/**
 * Loads the complete offline snapshot stored in IndexedDB.
 */
export async function loadOfflineSnapshotIdb(factory?: IDBFactory): Promise<OfflineIdbSnapshot | null> {
  const db = await openOfflineDb(factory);
  if (!db) return null;

  try {
    const [stopsRec, routesRec, busesRec, arrivalsMap, metaRec] = await Promise.all([
      readRecord<StoredArrayRecord<BusStop>>(db, KEY_STOPS),
      readRecord<StoredArrayRecord<TransitRoute>>(db, KEY_ROUTES),
      readRecord<StoredArrayRecord<BusTelemetry>>(db, KEY_BUSES),
      readRecord<Record<string, CachedStopArrivalsRecord>>(db, KEY_ARRIVALS_BY_STOP),
      readRecord<OfflineIdbMeta>(db, KEY_META),
    ]);

    const stops = Array.isArray(stopsRec?.items) ? stopsRec.items : [];
    const routes = Array.isArray(routesRec?.items) ? routesRec.items : [];
    const buses = Array.isArray(busesRec?.items) ? busesRec.items : [];
    const arrivalsByStop = arrivalsMap && typeof arrivalsMap === 'object' ? arrivalsMap : {};

    if (stops.length === 0 && routes.length === 0 && buses.length === 0 && Object.keys(arrivalsByStop).length === 0) {
      return null;
    }

    return {
      stops,
      routes,
      buses,
      arrivalsByStop,
      meta: {
        stopsSavedAtMs: stopsRec?.savedAtMs ?? metaRec?.stopsSavedAtMs ?? null,
        routesSavedAtMs: routesRec?.savedAtMs ?? metaRec?.routesSavedAtMs ?? null,
        busesSavedAtMs: busesRec?.savedAtMs ?? metaRec?.busesSavedAtMs ?? null,
        arrivalsSavedAtMs: metaRec?.arrivalsSavedAtMs ?? busesRec?.savedAtMs ?? null,
        stopsCount: stops.length,
        routesCount: routes.length,
        busesCount: buses.length,
        cachedStopsWithArrivals: Object.keys(arrivalsByStop).length,
      },
    };
  } finally {
    db.close();
  }
}

/**
 * Loads the last-known arrival board for a single stop from IndexedDB.
 */
export async function loadCachedStopArrivalsIdb(
  stopId: string,
  stopName: string,
  factory?: IDBFactory
): Promise<CachedStopArrivalsRecord | null> {
  const db = await openOfflineDb(factory);
  if (!db) return null;

  try {
    const map = await readRecord<Record<string, CachedStopArrivalsRecord>>(db, KEY_ARRIVALS_BY_STOP);
    return getCachedArrivalsForStop(map, stopId, stopName);
  } finally {
    db.close();
  }
}

/**
 * Clears all BUS_BRO offline snapshot records from IndexedDB.
 */
export async function clearOfflineCacheIdb(factory?: IDBFactory): Promise<boolean> {
  const db = await openOfflineDb(factory);
  if (!db) return false;

  try {
    return await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_IDB_STORE, 'readwrite');
        tx.objectStore(OFFLINE_IDB_STORE).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } finally {
    db.close();
  }
}
