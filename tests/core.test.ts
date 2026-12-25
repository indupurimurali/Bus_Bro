import assert from 'node:assert/strict';
import test from 'node:test';
import {
  estimateVizagBusFare,
  findOneTransferOptions,
} from '../src/shared/fareEstimator.ts';
import { parseLiveVehiclesPayload } from '../src/server/apsrtcFeedService.ts';
import { computeTransitIntelligence } from '../src/shared/transitIntelligence.ts';
import { computeDistanceMeters } from '../src/shared/transitEngine.ts';
import type { BusTelemetry, TransitRoute } from '../src/shared/types.ts';
import {
  buildResilienceDiagnostics,
  computeBackoffDelayMs,
  isQuotaOrRateLimitError,
  isRetryableFirestoreError,
} from '../src/utils/backoffQueue.ts';
import {
  computeBearingDegrees,
  formatCompass,
  formatDistance,
  formatEta,
} from '../src/utils/formatters.ts';

test('computeDistanceMeters calculates realistic Vizag stop distance', () => {
  const rtcComplex = { lat: 17.7252, lng: 83.3065 };
  const maddilapalem = { lat: 17.7376, lng: 83.3212 };
  const meters = computeDistanceMeters(rtcComplex, maddilapalem);
  assert.ok(meters > 1800 && meters < 2500, `Expected ~2.1 km, got ${meters}m`);
  assert.equal(Math.round(computeDistanceMeters(rtcComplex, rtcComplex)), 0);
});

test('formatEta and formatDistance format commuter-friendly outputs', () => {
  assert.equal(formatEta(null), 'Live GPS');
  assert.equal(formatEta(15), 'Arriving');
  assert.equal(formatEta(180), '3m 00s');
  assert.equal(formatEta(3660), '1h 1m');
  assert.equal(formatDistance(420), '420 m');
  assert.equal(formatDistance(1450), '1.4 km');
  assert.equal(formatDistance(1500), '1.5 km');
});

test('bearing and compass direction stay normalized', () => {
  const from = { lat: 17.7252, lng: 83.3065 };
  const north = { lat: 17.7452, lng: 83.3065 };
  const east = { lat: 17.7252, lng: 83.3265 };
  assert.equal(formatCompass(computeBearingDegrees(from, north)), 'N');
  assert.equal(formatCompass(computeBearingDegrees(from, east)), 'E');
  assert.equal(formatCompass(360), 'N');
  assert.equal(formatCompass(-90), 'W');
  assert.equal(formatCompass(Number.NaN), 'N');
});

test('estimateVizagBusFare returns ordered non-decreasing fare bands', () => {
  const shortTrip = estimateVizagBusFare(2);
  const longTrip = estimateVizagBusFare(18);
  assert.ok(shortTrip.ordinary > 0);
  assert.ok(longTrip.ordinary >= shortTrip.ordinary);
  assert.ok(longTrip.metroExpress >= longTrip.ordinary);
  assert.ok(longTrip.ac >= longTrip.metroExpress);
});

test('findOneTransferOptions finds hub transfers and skips identical endpoints', () => {
  const stopNames = new Map<string, string>([
    ['s1', 'Bheemili Beach'],
    ['s2', 'Maddilapalem Bus Station'],
    ['s3', 'Gajuwaka'],
  ]);
  const coords = new Map<string, { lat: number; lng: number }>([
    ['s1', { lat: 17.8902, lng: 83.4525 }],
    ['s2', { lat: 17.7376, lng: 83.3212 }],
    ['s3', { lat: 17.6889, lng: 83.2089 }],
  ]);
  const routes = [
    { id: 'r1', code: '900K', name: 'Bheemili - Maddilapalem', destination: 'Maddilapalem', stopIds: ['s1', 's2'] },
    { id: 'r2', code: '400', name: 'Maddilapalem - Gajuwaka', destination: 'Gajuwaka', stopIds: ['s2', 's3'] },
  ];

  assert.deepEqual(findOneTransferOptions('s1', 's1', routes, stopNames, coords), []);
  const options = findOneTransferOptions('s1', 's3', routes, stopNames, coords, 3);
  assert.equal(options.length, 1);
  assert.equal(options[0].firstLeg.routeCode, '900K');
  assert.equal(options[0].secondLeg.routeCode, '400');
  assert.equal(options[0].transferStopId, 's2');
});

test('backoffQueue computes equal-jitter bounds and classifies retryable errors', () => {
  for (let i = 0; i < 20; i += 1) {
    const delay1 = computeBackoffDelayMs(1, 1000, 10_000);
    assert.ok(delay1 >= 500 && delay1 <= 1000, `Expected [500, 1000], got ${delay1}`);
    const delay4 = computeBackoffDelayMs(4, 1000, 5_000);
    assert.ok(delay4 >= 2500 && delay4 <= 5000, `Expected [2500, 5000], got ${delay4}`);
  }

  assert.equal(isQuotaOrRateLimitError(new Error('429 Too Many Requests')), true);
  assert.equal(isQuotaOrRateLimitError(new Error('resource-exhausted')), true);
  assert.equal(isRetryableFirestoreError(new Error('unavailable')), true);
  assert.equal(isRetryableFirestoreError(new Error('permission-denied')), false);
  assert.equal(isRetryableFirestoreError(new Error('invalid-argument')), false);

  const parsed = JSON.parse(buildResilienceDiagnostics()) as Record<string, unknown>;
  assert.ok('capturedAt' in parsed);
  assert.ok('sse' in parsed);
  assert.ok('firestore' in parsed);
});

function makeRoute(id: string, code: string): TransitRoute {
  return {
    id,
    code,
    name: `${code} Corridor`,
    origin: 'RTC Complex',
    destination: 'Bheemili',
    serviceType: 'Metro Express',
    color: '#b91c1c',
    headwayMin: 12,
    distanceKm: 18,
    activeVehicleCount: 2,
    path: [],
    stops: [],
  };
}

function makeBus(overrides: Partial<BusTelemetry>): BusTelemetry {
  return {
    id: overrides.id ?? 'b1',
    fleetNumber: overrides.fleetNumber ?? 'AP31Z0001',
    tripId: 't1',
    routeId: overrides.routeId ?? 'r1',
    routeCode: overrides.routeCode ?? '900K',
    routeName: '900K Corridor',
    routeColor: '#b91c1c',
    driverName: 'Driver',
    vehicleType: 'Metro Express',
    position: overrides.position ?? { lat: 17.7252, lng: 83.3065 },
    heading: 0,
    speedKmh: overrides.speedKmh ?? 26,
    status: overrides.status ?? 'on_time',
    delayMinutes: overrides.delayMinutes ?? 0,
    passengers: null,
    capacity: null,
    nextStopId: 's1',
    nextStopName: 'RTC Complex',
    etaSeconds: 180,
    progressRatio: overrides.progressRatio ?? 0.25,
    direction: overrides.direction ?? 1,
    dataSource: overrides.dataSource ?? 'live',
    fixTimestampEpoch: null,
    lastUpdated: new Date().toISOString(),
    speedHistory: [],
    upcomingStops: [],
  };
}

test('computeTransitIntelligence scores smooth, bunched, and delayed corridors accurately', () => {
  const routes = [makeRoute('r-smooth', '900K'), makeRoute('r-bunch', '400'), makeRoute('r-delay', '28Z')];
  const buses: BusTelemetry[] = [
    // Smooth, evenly spaced, on-time
    makeBus({ id: 's1', routeId: 'r-smooth', routeCode: '900K', progressRatio: 0.2, position: { lat: 17.72, lng: 83.30 } }),
    makeBus({ id: 's2', routeId: 'r-smooth', routeCode: '900K', progressRatio: 0.6, position: { lat: 17.76, lng: 83.34 } }),
    // Bunched within 550m same direction
    makeBus({ id: 'b1', routeId: 'r-bunch', routeCode: '400', progressRatio: 0.40, position: { lat: 17.7300, lng: 83.3100 } }),
    makeBus({ id: 'b2', routeId: 'r-bunch', routeCode: '400', progressRatio: 0.41, position: { lat: 17.7315, lng: 83.3108 } }),
    // Delayed
    makeBus({ id: 'd1', routeId: 'r-delay', routeCode: '28Z', status: 'delayed', delayMinutes: 9, progressRatio: 0.2, position: { lat: 17.70, lng: 83.25 } }),
    makeBus({ id: 'd2', routeId: 'r-delay', routeCode: '28Z', status: 'delayed', delayMinutes: 7, progressRatio: 0.7, position: { lat: 17.75, lng: 83.29 } }),
  ];

  const report = computeTransitIntelligence(routes, buses);
  assert.equal(report.totalActiveRoutes, 3);
  assert.equal(report.bunchedCorridors, 1);
  assert.equal(report.delayedCorridors, 1);
  assert.equal(report.smoothCorridors, 1);
  assert.equal(report.totalBunchingPairs, 1);

  const smooth = report.corridors.find((c) => c.routeId === 'r-smooth')!;
  const bunched = report.corridors.find((c) => c.routeId === 'r-bunch')!;
  const delayed = report.corridors.find((c) => c.routeId === 'r-delay')!;
  assert.equal(smooth.status, 'smooth');
  assert.equal(bunched.status, 'bunched');
  assert.equal(delayed.status, 'delayed');
  assert.ok(smooth.reliabilityScore > bunched.reliabilityScore);
  assert.ok(smooth.reliabilityScore > delayed.reliabilityScore);
  assert.ok(smooth.observedHeadwayMin !== null && smooth.observedHeadwayMin > 0);
});

test('computeTransitIntelligence handles empty fleet safely', () => {
  const empty = computeTransitIntelligence([makeRoute('r1', '10K')], []);
  assert.equal(empty.totalActiveRoutes, 0);
  assert.equal(empty.avgReliabilityScore, 0);
  assert.deepEqual(empty.corridors, []);
});

test('parseLiveVehiclesPayload handles columnar schema and drops stale rows', () => {
  const nowEpoch = 1_800_000_000;
  const freshPayload = {
    t: nowEpoch - 30,
    cols: ['id', 'veh', 'lat', 'lon', 'brg', 'spd', 't', 'type'],
    buses: [
      ['trip-fresh', 'AP39Z0001', 17.7252, 83.3065, 90, 28, nowEpoch - 45, 'EXPRESS'],
      ['trip-stale-row', 'AP39Z0002', 17.7376, 83.3212, 180, 12, nowEpoch - 1200, 'ORDINARY'],
    ],
  };
  const parsedFresh = parseLiveVehiclesPayload(freshPayload, nowEpoch, 900);
  assert.equal(parsedFresh.length, 1);
  assert.equal(parsedFresh[0].id, 'trip-fresh');
  assert.equal(parsedFresh[0].label, 'AP39Z0001');
  assert.equal(parsedFresh[0].lat, 17.7252);
  assert.equal(parsedFresh[0].lon, 83.3065);
  assert.equal(parsedFresh[0].speed_kmh, 28);

  const staleSnapshot = { ...freshPayload, t: nowEpoch - 3600 };
  assert.equal(parseLiveVehiclesPayload(staleSnapshot, nowEpoch, 900).length, 0);

  const legacyObj = { vehicles: [{ id: 'v1', lat: 17.72, lon: 83.3 }] };
  assert.equal(parseLiveVehiclesPayload(legacyObj, nowEpoch, 900).length, 1);
});

