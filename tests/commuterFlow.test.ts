import { describe, expect, it } from 'vitest';
import { computeRouteBusSpacing, pickBestBusOnRoute } from '../src/shared/busSpacing.ts';
import { findMultiLegTransfers } from '../src/shared/insights.ts';
import { stopNamesInSameHub } from '../src/shared/stopMatch.ts';
import { computeDropOffStage, computeLeaveNowGuidance } from '../src/shared/transitEngine.ts';
import { computeTransitIntelligence } from '../src/shared/transitIntelligence.ts';
import type { BusTelemetry, CrowdReport, RiderSignalReport, TransitRoute } from '../src/shared/types.ts';

function makeRoute(
  id: string,
  code: string,
  stops: Array<{ id: string; name: string; lat: number; lng: number }>
): TransitRoute {
  return {
    id,
    code,
    name: `${stops[0].name} - ${stops[stops.length - 1].name}`,
    origin: stops[0].name,
    destination: stops[stops.length - 1].name,
    color: '#DC2626',
    headwayMin: 12,
    distanceKm: 14,
    activeVehicleCount: 2,
    serviceType: 'metro_express',
    stops: stops.map((s, idx) => ({
      id: s.id,
      name: s.name,
      code: s.id,
      position: { lat: s.lat, lng: s.lng },
      pathIndex: idx,
    })),
    path: stops.map((s) => ({ lat: s.lat, lng: s.lng })),
  };
}

function makeBus(overrides: Partial<BusTelemetry>): BusTelemetry {
  return {
    id: overrides.id ?? 'bus-1',
    fleetNumber: overrides.fleetNumber ?? 'AP31Z-1001',
    tripId: overrides.tripId ?? 'trip-1',
    routeId: overrides.routeId ?? 'rA',
    routeCode: overrides.routeCode ?? '900K',
    routeName: overrides.routeName ?? 'RTC Complex - Madhurawada',
    routeColor: overrides.routeColor ?? '#DC2626',
    driverName: overrides.driverName ?? 'R. Kumar',
    vehicleType: overrides.vehicleType ?? 'Metro Express',
    position: overrides.position ?? { lat: 17.724, lng: 83.307 },
    heading: overrides.heading ?? 90,
    speedKmh: overrides.speedKmh ?? 26,
    status: overrides.status ?? 'on_time',
    delayMinutes: overrides.delayMinutes ?? 0,
    passengers: overrides.passengers ?? 25,
    capacity: overrides.capacity ?? 45,
    progressRatio: overrides.progressRatio ?? 0.3,
    direction: overrides.direction ?? 1,
    nextStopId: overrides.nextStopId ?? 'MAD',
    nextStopName: overrides.nextStopName ?? 'Maddilapalem',
    etaSeconds: overrides.etaSeconds ?? 300,
    dataSource: overrides.dataSource ?? 'live',
    fixTimestampEpoch: overrides.fixTimestampEpoch ?? Math.floor(Date.now() / 1000),
    lastUpdated: overrides.lastUpdated ?? new Date().toISOString(),
    speedHistory: overrides.speedHistory ?? [],
    upcomingStops: overrides.upcomingStops ?? [],
  };
}

describe('commuter end-to-end pure flow integration', () => {
  const rtcComplex = { id: 'RTC', name: 'RTC Complex', lat: 17.724, lng: 83.307 };
  const maddilapalem = { id: 'MAD', name: 'Maddilapalem', lat: 17.737, lng: 83.321 };
  const madhurawada = { id: 'MDW', name: 'Madhurawada', lat: 17.812, lng: 83.356 };
  const rushikonda = { id: 'RSK', name: 'Rushikonda', lat: 17.783, lng: 83.385 };

  const routeA = makeRoute('rA', '900K', [rtcComplex, maddilapalem, madhurawada]);
  const routeB = makeRoute('rB', '6K', [maddilapalem, rushikonda]);

  it('recognizes Vizag hub aliases and finds 1-transfer journey options', () => {
    expect(stopNamesInSameHub('RTC Complex VSP', 'Dwaraka Bus Station')).toBe(true);
    expect(stopNamesInSameHub('Old Gajuwaka', 'Gajuwaka')).toBe(true);
    expect(stopNamesInSameHub('Maddilapalem', 'Rushikonda')).toBe(false);

    const transfers = findMultiLegTransfers('RTC Complex', 'Rushikonda', [routeA, routeB], [
      makeBus({ id: 'bA', routeId: 'rA', routeCode: '900K', etaSeconds: 240 }),
      makeBus({ id: 'bB', routeId: 'rB', routeCode: '6K', etaSeconds: 360 }),
    ]);
    expect(transfers.length).toBeGreaterThanOrEqual(1);
    expect(transfers[0].firstRoute.code).toBe('900K');
    expect(transfers[0].secondRoute.code).toBe('6K');
    expect(transfers[0].alightStopName).toBe('Maddilapalem');
    expect(transfers[0].walkTransferMeters).toBe(0);
  });

  it('pairs leave-now guidance with best-bus recommendation using crowd and AC signals', () => {
    // 300m walk (~4 min) vs 5 min ETA => leave_now
    const leaveNow = computeLeaveNowGuidance(300, 300);
    expect(leaveNow?.status).toBe('leave_now');
    expect(leaveNow?.walkMinutes).toBe(4);

    const crowdedBus = makeBus({ id: 'b1', progressRatio: 0.4, delayMinutes: 4, speedKmh: 16 });
    const seatsAcBus = makeBus({ id: 'b2', progressRatio: 0.25, delayMinutes: 0, speedKmh: 28 });
    const crowdMap: Record<string, CrowdReport> = {
      b1: { busId: 'b1', routeCode: '900K', level: 'full', count: 3, reportedAt: new Date().toISOString() },
      b2: { busId: 'b2', routeCode: '900K', level: 'seats', count: 2, reportedAt: new Date().toISOString() },
    };
    const signals: RiderSignalReport[] = [
      { busId: 'b2', routeCode: '900K', tag: 'ac_ok', count: 1, reportedAt: new Date().toISOString() },
    ];

    const pick = pickBestBusOnRoute([crowdedBus, seatsAcBus], crowdMap, signals);
    expect(pick.busId).toBe('b2');

    const spacing = computeRouteBusSpacing(seatsAcBus, [crowdedBus, seatsAcBus], crowdMap, signals);
    expect(spacing.peerCount).toBe(2);
    expect(spacing.recommendedBusId).toBe('b2');
  });

  it('scores corridor health and triggers configured drop-off stop alarm stages', () => {
    const bunched1 = makeBus({
      id: 'x1',
      routeId: 'rA',
      routeCode: '900K',
      position: { lat: 17.737, lng: 83.321 },
      progressRatio: 0.5,
      delayMinutes: 6,
    });
    const bunched2 = makeBus({
      id: 'x2',
      routeId: 'rA',
      routeCode: '900K',
      position: { lat: 17.738, lng: 83.3215 },
      progressRatio: 0.51,
      delayMinutes: 5,
    });
    const intel = computeTransitIntelligence([routeA], [bunched1, bunched2]);
    expect(intel.totalActiveRoutes).toBe(1);
    expect(intel.corridors[0].bunchingPairs).toBe(1);
    expect(intel.avgReliabilityScore).toBeLessThan(100);

    // Commuter boards with 1-stop wake-me alarm selected
    expect(computeDropOffStage(2, 6, 1)).toBeNull();
    expect(computeDropOffStage(1, 3, 1)).toBe('next');
    expect(computeDropOffStage(0, 1, 1)).toBe('arriving');
  });
});
