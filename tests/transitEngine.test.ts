import { describe, expect, it } from 'vitest';
import { computeBunchingAlerts, computeRouteInsights, findMultiLegTransfers } from '../src/shared/insights.ts';
import {
  computeBearing,
  computeDistanceMeters,
  computeLeaveNowGuidance,
} from '../src/shared/transitEngine.ts';
import { computeTransitIntelligence } from '../src/shared/transitIntelligence.ts';
import type { BusTelemetry, TransitRoute } from '../src/shared/types.ts';

const RTC_COMPLEX = { lat: 17.7252, lng: 83.3065 };
const MADDILAPALEM = { lat: 17.7376, lng: 83.3212 };
const BHEEMILI = { lat: 17.8902, lng: 83.4525 };

function makeRoute(overrides: Partial<TransitRoute> = {}): TransitRoute {
  return {
    id: overrides.id ?? 'r-900k',
    code: overrides.code ?? '900K',
    name: overrides.name ?? 'RTC Complex - Bheemili',
    origin: overrides.origin ?? 'RTC Complex',
    destination: overrides.destination ?? 'Bheemili',
    serviceType: overrides.serviceType ?? 'Metro Express',
    color: overrides.color ?? '#b91c1c',
    headwayMin: overrides.headwayMin ?? 12,
    distanceKm: overrides.distanceKm ?? 24,
    activeVehicleCount: overrides.activeVehicleCount ?? 2,
    path: overrides.path ?? [],
    stops: overrides.stops ?? [],
  };
}

function makeBus(overrides: Partial<BusTelemetry> = {}): BusTelemetry {
  return {
    id: overrides.id ?? 'bus-1',
    fleetNumber: overrides.fleetNumber ?? 'AP31Z0001',
    tripId: overrides.tripId ?? 'trip-1',
    routeId: overrides.routeId ?? 'r-900k',
    routeCode: overrides.routeCode ?? '900K',
    routeName: overrides.routeName ?? 'RTC Complex - Bheemili',
    routeColor: overrides.routeColor ?? '#b91c1c',
    driverName: overrides.driverName ?? 'Driver',
    vehicleType: overrides.vehicleType ?? 'Metro Express',
    position: overrides.position ?? RTC_COMPLEX,
    heading: overrides.heading ?? 0,
    speedKmh: overrides.speedKmh === undefined ? 26 : overrides.speedKmh,
    status: overrides.status ?? 'on_time',
    delayMinutes: overrides.delayMinutes ?? 0,
    passengers: null,
    capacity: null,
    nextStopId: overrides.nextStopId ?? 's1',
    nextStopName: overrides.nextStopName ?? 'Maddilapalem',
    etaSeconds: overrides.etaSeconds === undefined ? 180 : overrides.etaSeconds,
    progressRatio: overrides.progressRatio ?? 0.25,
    direction: overrides.direction ?? 1,
    dataSource: overrides.dataSource ?? 'live',
    fixTimestampEpoch: null,
    lastUpdated: new Date().toISOString(),
    speedHistory: [],
    upcomingStops: overrides.upcomingStops ?? [],
  };
}

describe('computeDistanceMeters (Haversine)', () => {
  it('returns 0 for identical coordinates', () => {
    expect(computeDistanceMeters(RTC_COMPLEX, RTC_COMPLEX)).toBe(0);
  });

  it('is symmetric and obeys the triangle inequality', () => {
    const ab = computeDistanceMeters(RTC_COMPLEX, MADDILAPALEM);
    const ba = computeDistanceMeters(MADDILAPALEM, RTC_COMPLEX);
    const bc = computeDistanceMeters(MADDILAPALEM, BHEEMILI);
    const ac = computeDistanceMeters(RTC_COMPLEX, BHEEMILI);

    expect(ab).toBeCloseTo(ba, 6);
    expect(ac).toBeLessThanOrEqual(ab + bc);
  });

  it('matches known great-circle distances in Vizag and globally', () => {
    const rtcToMaddi = computeDistanceMeters(RTC_COMPLEX, MADDILAPALEM);
    expect(rtcToMaddi).toBeGreaterThan(2000);
    expect(rtcToMaddi).toBeLessThan(2200);

    const oneDegEquator = computeDistanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 1 });
    expect(oneDegEquator).toBeCloseTo(111_194.9, 0);

    const antipodal = computeDistanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 });
    expect(antipodal).toBeGreaterThan(20_000_000);
    expect(antipodal).toBeLessThan(20_030_000);
  });
});

describe('computeBearing', () => {
  it('computes cardinal directions normalized to [0, 360)', () => {
    const north = computeBearing({ lat: 17.7, lng: 83.3 }, { lat: 17.8, lng: 83.3 });
    const east = computeBearing({ lat: 17.7, lng: 83.3 }, { lat: 17.7, lng: 83.4 });
    const south = computeBearing({ lat: 17.8, lng: 83.3 }, { lat: 17.7, lng: 83.3 });
    const west = computeBearing({ lat: 17.7, lng: 83.4 }, { lat: 17.7, lng: 83.3 });

    expect(north).toBeCloseTo(0, 1);
    expect(east).toBeCloseTo(90, 0);
    expect(south).toBeCloseTo(180, 1);
    expect(west).toBeCloseTo(270, 0);
  });

  it('keeps diagonal bearings within [0, 360)', () => {
    const ne = computeBearing(RTC_COMPLEX, MADDILAPALEM);
    expect(ne).toBeGreaterThan(30);
    expect(ne).toBeLessThan(65);
  });
});

describe('computeRouteInsights & computeBunchingAlerts', () => {
  it('lowers on-time percentage when buses are delayed and reflects live crowd reports', () => {
    const route = makeRoute();
    const healthy = computeRouteInsights(route, [makeBus({ id: 'b1' }), makeBus({ id: 'b2' })]);
    const delayed = computeRouteInsights(
      route,
      [
        makeBus({ id: 'b1', status: 'delayed', delayMinutes: 9 }),
        makeBus({ id: 'b2', status: 'delayed', delayMinutes: 7 }),
      ],
      { b1: { busId: 'b1', routeCode: '900K', level: 'full', reportedAt: '', count: 2 } }
    );

    expect(healthy.onTimePct).toBeGreaterThan(delayed.onTimePct);
    expect(delayed.delayedCount).toBe(2);
    expect(delayed.peakCrowdLabelEn).toContain('Full');
  });

  it('detects same-direction bunching within 550m and ignores opposite directions', () => {
    const route = makeRoute();
    const sameDir = computeBunchingAlerts(
      [route],
      [
        makeBus({ id: 'b1', direction: 1, position: { lat: 17.73, lng: 83.31 } }),
        makeBus({ id: 'b2', direction: 1, position: { lat: 17.731, lng: 83.3105 } }),
      ]
    );
    const oppositeDir = computeBunchingAlerts(
      [route],
      [
        makeBus({ id: 'b1', direction: 1, position: { lat: 17.73, lng: 83.31 } }),
        makeBus({ id: 'b2', direction: -1, position: { lat: 17.731, lng: 83.3105 } }),
      ]
    );

    expect(sameDir).toHaveLength(1);
    expect(sameDir[0].distanceMeters).toBeLessThanOrEqual(550);
    expect(oppositeDir).toHaveLength(0);
  });

  it('finds 1-transfer multi-leg routes between two connected stops', () => {
    const r1 = makeRoute({
      id: 'r1',
      code: '900K',
      stops: [
        { id: 's1', name: 'Bheemili', code: 'BH', position: BHEEMILI, pathIndex: 0 },
        { id: 's2', name: 'Maddilapalem', code: 'MD', position: MADDILAPALEM, pathIndex: 1 },
      ],
    });
    const r2 = makeRoute({
      id: 'r2',
      code: '400',
      stops: [
        { id: 's2', name: 'Maddilapalem', code: 'MD', position: MADDILAPALEM, pathIndex: 0 },
        { id: 's3', name: 'RTC Complex', code: 'RTC', position: RTC_COMPLEX, pathIndex: 1 },
      ],
    });

    const options = findMultiLegTransfers('Bheemili', 'RTC Complex', [r1, r2], [makeBus({ routeId: 'r2' })]);
    expect(options).toHaveLength(1);
    expect(options[0].firstRoute.code).toBe('900K');
    expect(options[0].secondRoute.code).toBe('400');
    expect(options[0].walkTransferMeters).toBe(0);
  });
});

describe('computeTransitIntelligence', () => {
  it('ranks bunched and delayed corridors below smooth corridors', () => {
    const smoothRoute = makeRoute({ id: 'r-smooth', code: '10K', headwayMin: 12, distanceKm: 18 });
    const bunchedRoute = makeRoute({ id: 'r-bunch', code: '400', headwayMin: 12, distanceKm: 18 });
    const delayedRoute = makeRoute({ id: 'r-delay', code: '28Z', headwayMin: 12, distanceKm: 18 });

    const report = computeTransitIntelligence(
      [smoothRoute, bunchedRoute, delayedRoute],
      [
        makeBus({ id: 's1', routeId: 'r-smooth', progressRatio: 0.2, position: { lat: 17.72, lng: 83.3 } }),
        makeBus({ id: 's2', routeId: 'r-smooth', progressRatio: 0.6, position: { lat: 17.76, lng: 83.34 } }),
        makeBus({ id: 'b1', routeId: 'r-bunch', progressRatio: 0.4, position: { lat: 17.73, lng: 83.31 } }),
        makeBus({ id: 'b2', routeId: 'r-bunch', progressRatio: 0.41, position: { lat: 17.731, lng: 83.3105 } }),
        makeBus({ id: 'd1', routeId: 'r-delay', status: 'delayed', delayMinutes: 10, progressRatio: 0.2, position: { lat: 17.7, lng: 83.25 } }),
        makeBus({ id: 'd2', routeId: 'r-delay', status: 'delayed', delayMinutes: 8, progressRatio: 0.7, position: { lat: 17.75, lng: 83.29 } }),
      ]
    );

    expect(report.totalActiveRoutes).toBe(3);
    expect(report.bunchedCorridors).toBe(1);
    expect(report.delayedCorridors).toBe(1);
    expect(report.smoothCorridors).toBe(1);
    expect(report.corridors[0].status).toBe('bunched');
    expect(report.corridors[report.corridors.length - 1].status).toBe('smooth');
  });

  it('handles an empty fleet without NaN or Infinity', () => {
    const empty = computeTransitIntelligence([makeRoute()], []);
    expect(empty.totalActiveRoutes).toBe(0);
    expect(empty.avgReliabilityScore).toBe(0);
    expect(empty.corridors).toEqual([]);
  });
});

describe('computeLeaveNowGuidance', () => {
  it('returns wait, leave_now, and tight guidance based on 75 m/min walk pace', () => {
    // 300m = 4 min walk, bus in 10 min -> buffer 6 min -> wait
    const wait = computeLeaveNowGuidance(300, 600);
    expect(wait).toEqual({ status: 'wait', walkMinutes: 4, etaMinutes: 10, bufferMinutes: 6 });

    // 300m = 4 min walk, bus in 5 min -> buffer 1 min -> leave_now
    const leaveNow = computeLeaveNowGuidance(300, 300);
    expect(leaveNow).toEqual({ status: 'leave_now', walkMinutes: 4, etaMinutes: 5, bufferMinutes: 1 });

    // 450m = 6 min walk, bus in 3 min -> buffer -3 min -> tight
    const tight = computeLeaveNowGuidance(450, 180);
    expect(tight).toEqual({ status: 'tight', walkMinutes: 6, etaMinutes: 3, bufferMinutes: -3 });
  });

  it('returns null for missing, negative, or non-walkable distances', () => {
    expect(computeLeaveNowGuidance(200, null)).toBeNull();
    expect(computeLeaveNowGuidance(-10, 300)).toBeNull();
    expect(computeLeaveNowGuidance(6000, 600)).toBeNull();
    expect(computeLeaveNowGuidance(Number.NaN, 300)).toBeNull();
  });
});

