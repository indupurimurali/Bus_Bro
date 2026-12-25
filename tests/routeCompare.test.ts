import { describe, expect, it } from 'vitest';
import {
  buildRoutePolylinePoints,
  computeRouteComparison,
  findSharedStopsBetweenRoutes,
  pickDefaultComparePair,
} from '../src/shared/routeCompare.ts';
import type { BusTelemetry, TransitRoute } from '../src/shared/types.ts';

function makeRoute(overrides: Partial<TransitRoute> & { id: string; code: string }): TransitRoute {
  return {
    name: `Route ${overrides.code}`,
    origin: 'RTC Complex',
    destination: 'Beach Road',
    serviceType: 'City Ordinary',
    color: '#DC2626',
    headwayMin: 15,
    distanceKm: 12,
    activeVehicleCount: 0,
    path: [],
    stops: [],
    ...overrides,
  };
}

function makeBus(overrides: Partial<BusTelemetry> & { id: string; routeId: string; routeCode: string }): BusTelemetry {
  return {
    fleetNumber: `AP39-${overrides.id}`,
    tripId: `trip-${overrides.id}`,
    routeName: `Route ${overrides.routeCode}`,
    routeColor: '#DC2626',
    driverName: 'APSRTC Driver',
    vehicleType: 'City',
    position: { lat: 17.725, lng: 83.306 },
    heading: 90,
    speedKmh: 28,
    status: 'on_time',
    delayMinutes: 0,
    passengers: null,
    capacity: null,
    nextStopId: 's1',
    nextStopName: 'RTC Complex',
    etaSeconds: 240,
    progressRatio: 0.4,
    direction: 1,
    dataSource: 'live',
    fixTimestampEpoch: Math.floor(Date.now() / 1000),
    lastUpdated: new Date().toISOString(),
    speedHistory: [],
    upcomingStops: [],
    ...overrides,
  };
}

describe('routeCompare helper', () => {
  const stopRtc = {
    id: 'rtc-1',
    name: 'Dwaraka Bus Station (RTC)',
    code: 'RTC',
    position: { lat: 17.7252, lng: 83.3065 },
    pathIndex: 0,
  };
  const stopNad = {
    id: 'nad-1',
    name: 'NAD Junction',
    code: 'NAD',
    position: { lat: 17.7445, lng: 83.2314 },
    pathIndex: 5,
  };
  const stopMadd = {
    id: 'madd-1',
    name: 'Maddilapalem',
    code: 'MADD',
    position: { lat: 17.7374, lng: 83.3212 },
    pathIndex: 3,
  };

  it('finds shared stops by ID and normalized name without duplicates', () => {
    const a = makeRoute({ id: 'ra', code: '900K', stops: [stopRtc, stopMadd] });
    const b = makeRoute({
      id: 'rb',
      code: '28',
      stops: [
        { ...stopRtc, id: 'rtc-alt', name: 'dwaraka bus station (rtc)' },
        stopNad,
      ],
    });
    const shared = findSharedStopsBetweenRoutes(a, b);
    expect(shared).toHaveLength(1);
    expect(shared[0].name).toBe('Dwaraka Bus Station (RTC)');
  });

  it('computes live metrics and winners accurately between two routes', () => {
    const routeA = makeRoute({
      id: 'ra',
      code: '900K',
      distanceKm: 18,
      stops: [stopRtc, stopMadd],
    });
    const routeB = makeRoute({
      id: 'rb',
      code: '28',
      distanceKm: 12,
      stops: [stopRtc, stopNad],
    });
    const buses = [
      makeBus({ id: 'b1', routeId: 'ra', routeCode: '900K', etaSeconds: 180, speedKmh: 34, delayMinutes: 0 }),
      makeBus({ id: 'b2', routeId: 'ra', routeCode: '900K', etaSeconds: 600, speedKmh: 30, delayMinutes: 2 }),
      makeBus({
        id: 'b3',
        routeId: 'rb',
        routeCode: '28',
        etaSeconds: 420,
        speedKmh: 20,
        status: 'delayed',
        delayMinutes: 8,
      }),
    ];

    const summary = computeRouteComparison(routeA, routeB, buses);
    expect(summary.a.liveBuses).toBe(2);
    expect(summary.b.liveBuses).toBe(1);
    expect(summary.winner.fasterEta).toBe('a');
    expect(summary.winner.moreLiveBuses).toBe('a');
    expect(summary.winner.higherSpeed).toBe('a');
    expect(summary.winner.lowerDelay).toBe('a');
    expect(summary.winner.shorterDistance).toBe('b');
    expect(summary.sharedStops).toHaveLength(1);
  });

  it('handles routes with no active buses gracefully and falls back polyline points', () => {
    const routeA = makeRoute({
      id: 'ra',
      code: '10K',
      stops: [stopRtc, stopMadd],
    });
    const routeB = makeRoute({ id: 'rb', code: '400', stops: [] });

    const summary = computeRouteComparison(routeA, routeB, []);
    expect(summary.a.nextEtaSec).toBeNull();
    expect(summary.a.avgSpeedKmh).toBeNull();
    expect(summary.winner.fasterEta).toBe('tie');
    expect(buildRoutePolylinePoints(routeA)).toHaveLength(2);
    expect(buildRoutePolylinePoints(routeB)).toHaveLength(0);
  });

  it('prefers live buses over scheduled buses and ignores zero-bus delay', () => {
    const routeA = makeRoute({ id: 'ra', code: '900K', stops: [stopRtc, stopMadd] });
    const routeB = makeRoute({ id: 'rb', code: '28', stops: [stopRtc, stopNad] });
    const mixedBuses = [
      makeBus({ id: 'l1', routeId: 'ra', routeCode: '900K', dataSource: 'live', delayMinutes: 1 }),
      makeBus({ id: 's1', routeId: 'rb', routeCode: '28', dataSource: 'scheduled', delayMinutes: 0 }),
      makeBus({ id: 's2', routeId: 'rb', routeCode: '28', dataSource: 'scheduled', delayMinutes: 0 }),
      makeBus({ id: 's3', routeId: 'rb', routeCode: '28', dataSource: 'scheduled', delayMinutes: 0 }),
    ];
    const mixed = computeRouteComparison(routeA, routeB, mixedBuses);
    expect(mixed.winner.moreLiveBuses).toBe('a');

    const withEmpty = computeRouteComparison(routeA, routeB, [mixedBuses[0]]);
    expect(withEmpty.winner.lowerDelay).toBe('a');
  });

  it('picks a default comparison pair favoring active routes with overlapping stops', () => {
    const r1 = makeRoute({ id: 'r1', code: '900K', activeVehicleCount: 10, stops: [stopRtc, stopMadd] });
    const r2 = makeRoute({ id: 'r2', code: '999', activeVehicleCount: 9, stops: [stopNad] });
    const r3 = makeRoute({ id: 'r3', code: '28', activeVehicleCount: 8, stops: [stopRtc, stopMadd] });

    const pair = pickDefaultComparePair([r1, r2, r3], []);
    expect(pair).toEqual(['r1', 'r3']);
  });
});
