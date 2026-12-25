import { describe, expect, it } from 'vitest';
import type { BusStop, BusTelemetry, StopArrivalEntry, TransitRoute } from '../src/shared/types.ts';
import {
  buildArrivalsByStopIndex,
  clearOfflineCacheIdb,
  getCachedArrivalsForStop,
  loadCachedStopArrivalsIdb,
  loadOfflineSnapshotIdb,
  normalizeStopKey,
  saveOfflineSnapshotIdb,
  saveStopArrivalsIdb,
} from '../src/utils/indexedDbCache.ts';

function makeStop(id: string, name: string, pathIndex = 0): BusStop {
  return {
    id,
    name,
    code: id.toUpperCase(),
    position: { lat: 17.7231 + pathIndex * 0.01, lng: 83.3012 + pathIndex * 0.01 },
    pathIndex,
  };
}

function makeRoute(id: string, code: string): TransitRoute {
  return {
    id,
    code,
    name: `${code} Corridor`,
    origin: 'RTC Complex VSP',
    destination: 'Gajuwaka',
    serviceType: 'City Ordinary',
    color: '#0f766e',
    headwayMin: 12,
    distanceKm: 18.4,
    activeVehicleCount: 2,
    path: [
      { lat: 17.7231, lng: 83.3012 },
      { lat: 17.7, lng: 83.22 },
    ],
    stops: [makeStop('rtc', 'RTC Complex VSP', 0), makeStop('gjk', 'Gajuwaka', 1)],
  };
}

function makeBus(overrides: Partial<BusTelemetry> & { id: string; routeCode: string }): BusTelemetry {
  return {
    fleetNumber: 'AP31Z-1234',
    tripId: 'T-1',
    routeId: 'r-1',
    routeName: 'RTC to Gajuwaka',
    routeColor: '#0f766e',
    driverName: 'Driver',
    vehicleType: 'City Ordinary',
    position: { lat: 17.7231, lng: 83.3012 },
    heading: 180,
    speedKmh: 28,
    status: 'on_time',
    delayMinutes: 0,
    passengers: 30,
    capacity: 55,
    nextStopId: 'nad',
    nextStopName: 'NAD Junction',
    etaSeconds: 240,
    progressRatio: 0.4,
    direction: 1,
    destination: 'Gajuwaka',
    dataSource: 'live',
    fixTimestampEpoch: 1766560000,
    lastUpdated: '2026-12-24T10:00:00.000Z',
    speedHistory: [{ timestamp: '2026-12-24T10:00:00.000Z', speedKmh: 28 }],
    upcomingStops: [],
    ...overrides,
  };
}

/**
 * Minimal in-memory IDBFactory shim so full IndexedDB round-trips run inside Node/Vitest.
 */
function createMemoryIdbFactory(): IDBFactory {
  const dbs = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();

  const makeReq = <T,>(run: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = run();
        if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') (req.onerror as () => void)();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  return {
    open(name: string) {
      let stores = dbs.get(name);
      const isNew = !stores;
      if (!stores) {
        stores = new Map();
        dbs.set(name, stores);
      }

      const db = {
        objectStoreNames: {
          contains: (s: string) => stores!.has(s),
        },
        createObjectStore: (s: string) => {
          if (!stores!.has(s)) stores!.set(s, new Map());
        },
        close: () => {},
        transaction: (storeName: string) => {
          const storeMap = stores!.get(storeName)!;
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              get: (key: IDBValidKey) => makeReq(() => storeMap.get(key)),
              put: (val: unknown, key: IDBValidKey) =>
                makeReq(() => {
                  storeMap.set(key, val);
                  queueMicrotask(() => {
                    if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                  });
                  return key;
                }),
              clear: () =>
                makeReq(() => {
                  storeMap.clear();
                  queueMicrotask(() => {
                    if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                  });
                  return undefined;
                }),
            }),
          };
          return tx;
        },
      };

      const openReq: Record<string, unknown> = {
        result: db,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        if (isNew && typeof openReq.onupgradeneeded === 'function') {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === 'function') {
          (openReq.onsuccess as () => void)();
        }
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('indexedDbCache pure helpers', () => {
  it('normalizes stop names consistently for dead-zone lookup', () => {
    expect(normalizeStopKey('  RTC Complex-VSP  ')).toBe('rtc complex vsp');
    expect(normalizeStopKey('NAD  Junction!')).toBe('nad junction');
  });

  it('indexes upcoming stops sorted by ETA and deduplicates repeated bus entries', () => {
    const savedAt = 1_766_560_000_000;
    const busFast = makeBus({
      id: 'b-fast',
      routeCode: '900K',
      upcomingStops: [
        { stopId: 'nad', stopName: 'NAD Junction', stopCode: 'NAD', etaSeconds: 180, distanceMeters: 900 },
        { stopId: 'nad', stopName: 'NAD Junction', stopCode: 'NAD', etaSeconds: 210, distanceMeters: 950 },
      ],
    });
    const busSlow = makeBus({
      id: 'b-slow',
      routeCode: '38Y',
      dataSource: 'scheduled',
      upcomingStops: [
        { stopId: 'nad', stopName: 'NAD Junction', stopCode: 'NAD', etaSeconds: 600, distanceMeters: 3100 },
      ],
    });

    const index = buildArrivalsByStopIndex([busSlow, busFast], savedAt);
    const hit = getCachedArrivalsForStop(index, 'nad', '  nad-junction ');

    expect(hit).not.toBeNull();
    expect(hit!.arrivals).toHaveLength(2);
    expect(hit!.arrivals[0].routeCode).toBe('900K');
    expect(hit!.arrivals[0].isLive).toBe(true);
    expect(hit!.arrivals[1].routeCode).toBe('38Y');
    expect(hit!.arrivals[1].isLive).toBe(false);
    expect(getCachedArrivalsForStop(index, 'unknown', 'No Such Stop')).toBeNull();
  });
});

describe('indexedDbCache round-trip persistence', () => {
  it('saves full stops, routes, buses, and per-stop arrival boards and clears cleanly', async () => {
    const idb = createMemoryIdbFactory();
    const t0 = 1_766_560_000_000;
    const stops = [makeStop('rtc', 'RTC Complex VSP', 0), makeStop('nad', 'NAD Junction', 1)];
    const routes = [makeRoute('r-1', '900K')];
    const buses = [
      makeBus({
        id: 'b-1',
        routeCode: '900K',
        upcomingStops: [
          { stopId: 'nad', stopName: 'NAD Junction', stopCode: 'NAD', etaSeconds: 300, distanceMeters: 1500 },
        ],
      }),
    ];

    const meta = await saveOfflineSnapshotIdb({ stops, routes, buses, savedAtMs: t0 }, idb);
    expect(meta).not.toBeNull();
    expect(meta!.stopsCount).toBe(2);
    expect(meta!.routesCount).toBe(1);
    expect(meta!.busesCount).toBe(1);

    const loaded = await loadOfflineSnapshotIdb(idb);
    expect(loaded).not.toBeNull();
    expect(loaded!.stops).toHaveLength(2);
    expect(loaded!.routes).toHaveLength(1);
    expect(loaded!.buses).toHaveLength(1);

    const stopHitFromFleet = await loadCachedStopArrivalsIdb('nad', 'NAD Junction', idb);
    expect(stopHitFromFleet?.arrivals[0].routeCode).toBe('900K');
    expect(stopHitFromFleet?.source).toBe('fleet_snapshot');

    const boardEntries: StopArrivalEntry[] = [
      {
        busId: 'b-99',
        fleetNumber: 'AP31Z-9999',
        routeId: 'r-28',
        routeCode: '28A',
        routeName: 'RK Beach to Simhachalam',
        destination: 'Simhachalam',
        etaSeconds: 120,
        arrivalTimeIso: new Date(t0 + 122_000).toISOString(),
        isLive: true,
        distanceMeters: 620,
      },
    ];
    expect(await saveStopArrivalsIdb('nad', 'NAD Junction', boardEntries, t0 + 5_000, idb)).toBe(true);

    const stopHitFromBoard = await loadCachedStopArrivalsIdb('nad', 'NAD Junction', idb);
    expect(stopHitFromBoard?.source).toBe('stop_board');
    expect(stopHitFromBoard?.arrivals[0].routeCode).toBe('28A');

    // Older fleet snapshot must not overwrite newer direct stop_board snapshot
    await saveOfflineSnapshotIdb({ buses, savedAtMs: t0 + 1_000 }, idb);
    const preserved = await loadCachedStopArrivalsIdb('nad', 'NAD Junction', idb);
    expect(preserved?.source).toBe('stop_board');
    expect(preserved?.arrivals[0].routeCode).toBe('28A');

    expect(await clearOfflineCacheIdb(idb)).toBe(true);
    expect(await loadOfflineSnapshotIdb(idb)).toBeNull();
  });

  it('returns null safely when indexedDB is unavailable', async () => {
    expect(await loadOfflineSnapshotIdb(undefined)).toBeNull();
    expect(await loadCachedStopArrivalsIdb('nad', 'NAD Junction', undefined)).toBeNull();
    expect(await saveOfflineSnapshotIdb({ stops: [makeStop('a', 'A')] }, undefined)).toBeNull();
  });
});
