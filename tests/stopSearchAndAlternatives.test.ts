import { describe, expect, it } from 'vitest';
import type { BusStop, BusTelemetry, TransitRoute } from '../src/shared/types.ts';
import {
  expandVizagSearchTerms,
  findAlternativeRoutes,
  matchesRouteQueryWithAliases,
  matchesStopQuery,
} from '../src/shared/stopSearch.ts';

function makeStop(id: string, name: string, pathIndex = 0): BusStop {
  return {
    id,
    name,
    code: id.toUpperCase(),
    position: { lat: 17.72 + pathIndex * 0.01, lng: 83.3 + pathIndex * 0.01 },
    pathIndex,
  };
}

function makeRoute(
  id: string,
  code: string,
  origin: string,
  destination: string,
  stopNames: string[]
): TransitRoute {
  return {
    id,
    code,
    name: `${origin} - ${destination}`,
    origin,
    destination,
    serviceType: 'City Ordinary',
    color: '#0f766e',
    headwayMin: 12,
    distanceKm: 16,
    activeVehicleCount: 2,
    path: [
      { lat: 17.72, lng: 83.3 },
      { lat: 17.7, lng: 83.22 },
    ],
    stops: stopNames.map((n, i) => makeStop(`${id}-${i}`, n, i)),
  };
}

function makeBus(overrides: Partial<BusTelemetry> & { id: string; routeId: string; routeCode: string }): BusTelemetry {
  return {
    fleetNumber: 'AP31Z-0001',
    tripId: 'T-1',
    routeName: 'Corridor',
    routeColor: '#0f766e',
    driverName: 'Driver',
    vehicleType: 'City Ordinary',
    position: { lat: 17.72, lng: 83.3 },
    heading: 0,
    speedKmh: 28,
    status: 'on_time',
    delayMinutes: 0,
    passengers: 24,
    capacity: 55,
    nextStopId: 's1',
    nextStopName: 'NAD Junction',
    etaSeconds: 240,
    progressRatio: 0.4,
    direction: 1,
    destination: 'Gajuwaka',
    dataSource: 'live',
    fixTimestampEpoch: 1766560000,
    lastUpdated: '2026-12-24T10:00:00.000Z',
    speedHistory: [],
    upcomingStops: [],
    ...overrides,
  };
}

describe('Vizag Telugu & phonetic stop/route search', () => {
  it('expands Telugu script and phonetic misspellings into canonical English stop tokens', () => {
    expect(expandVizagSearchTerms('గాజువాక')).toContain('gajuwaka');
    expect(expandVizagSearchTerms('gajuvaka')).toContain('gajuwaka');
    expect(expandVizagSearchTerms('సింహాచలం')).toContain('simhachalam');
    expect(expandVizagSearchTerms('beech')).toContain('rk beach');
    expect(expandVizagSearchTerms('ఆర్టీసీ')).toContain('rtc complex');
  });

  it('matches stops and routes using Telugu script and common typos', () => {
    const gajuwaka = makeStop('gjk', 'Old Gajuwaka');
    const beach = makeStop('rkb', 'RK Beach Road');
    const kgh = makeStop('kgh', 'KGH Hospital');

    expect(matchesStopQuery(gajuwaka, 'గాజువాక')).toBe(true);
    expect(matchesStopQuery(gajuwaka, 'gajuvaka')).toBe(true);
    expect(matchesStopQuery(beach, 'బీచ్')).toBe(true);
    expect(matchesStopQuery(beach, 'beech')).toBe(true);
    expect(matchesStopQuery(kgh, 'కేజీహెచ్')).toBe(true);
    expect(matchesStopQuery(gajuwaka, 'simhachalam')).toBe(false);

    const route900k = makeRoute('r-900k', '900K', 'RTC Complex VSP', 'Tagarapuvalasa', [
      'RTC Complex VSP',
      'Maddilapalem',
      'Madhurawada',
    ]);
    expect(matchesRouteQueryWithAliases(route900k, 'మధురవాడ')).toBe(true);
    expect(matchesRouteQueryWithAliases(route900k, 'madurwada')).toBe(true);
    expect(matchesRouteQueryWithAliases(route900k, 'gajuwaka')).toBe(false);
  });
});

describe('findAlternativeRoutes for delayed lines', () => {
  it('ranks healthier overlapping live routes ahead of delayed or unrelated corridors', () => {
    const delayed = makeRoute('r-28', '28A', 'RTC Complex VSP', 'Gajuwaka', [
      'RTC Complex VSP',
      'Kancharapalem',
      'NAD Junction',
      'Gajuwaka',
    ]);
    const altFast = makeRoute('r-38', '38Y', 'RTC Complex VSP', 'Old Gajuwaka', [
      'RTC Complex VSP',
      'NAD Junction',
      'Gajuwaka',
      'Kurmannapalem',
    ]);
    const altSlow = makeRoute('r-400', '400N', 'RTC Complex VSP', 'Gajuwaka', [
      'RTC Complex VSP',
      'NAD Junction',
      'Gajuwaka',
    ]);
    const unrelated = makeRoute('r-999', '999', 'Bheemili', 'Anandapuram', [
      'Bheemili',
      'Anandapuram',
    ]);

    const buses: BusTelemetry[] = [
      makeBus({ id: 'b-28', routeId: 'r-28', routeCode: '28A', delayMinutes: 14, status: 'delayed' }),
      makeBus({ id: 'b-38', routeId: 'r-38', routeCode: '38Y', delayMinutes: 0, status: 'on_time', dataSource: 'live' }),
      makeBus({ id: 'b-400', routeId: 'r-400', routeCode: '400N', delayMinutes: 7, status: 'delayed', dataSource: 'live' }),
      makeBus({ id: 'b-999', routeId: 'r-999', routeCode: '999', delayMinutes: 0, status: 'on_time', dataSource: 'live' }),
    ];

    const alts = findAlternativeRoutes(delayed, [delayed, altSlow, altFast, unrelated], buses, 2);
    expect(alts).toHaveLength(2);
    expect(alts[0].routeCode).toBe('38Y');
    expect(alts[0].avgDelayMinutes).toBe(0);
    expect(alts[0].recommendedBusId).toBe('b-38');
    expect(alts[1].routeCode).toBe('400N');
  });
});
