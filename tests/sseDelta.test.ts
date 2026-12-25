import { describe, expect, it } from 'vitest';
import type { BusTelemetry, FleetSnapshot } from '../src/shared/types.ts';
import {
  buildCompactFleetDelta,
  compactBusForSseDelta,
  hydrateCompactBusDelta,
} from '../src/shared/sseDelta.ts';

function makeRichBus(overrides: Partial<BusTelemetry> = {}): BusTelemetry {
  return {
    id: 'bus-900k-1',
    fleetNumber: 'AP31Z-9001',
    tripId: 'trip-1',
    routeId: 'r-900k',
    routeCode: '900K',
    routeName: 'RTC Complex to Bheemili',
    routeColor: '#0f766e',
    driverName: 'Driver A',
    vehicleType: 'City Metro',
    position: { lat: 17.723456789123, lng: 83.301234567891 },
    heading: 184.7234,
    speedKmh: 28.4,
    status: 'on_time',
    delayMinutes: 1,
    passengers: 30,
    capacity: 55,
    nextStopId: 'nad',
    nextStopName: 'NAD Junction',
    etaSeconds: 243.8,
    progressRatio: 0.45678912,
    direction: 1,
    destination: 'Bheemili',
    dataSource: 'live',
    fixTimestampEpoch: 1766560000,
    lastUpdated: '2026-12-24T10:00:00.000Z',
    speedHistory: Array.from({ length: 8 }, (_, i) => ({
      timestamp: `2026-12-24T09:5${i}:00.000Z`,
      speedKmh: 20 + i,
    })),
    upcomingStops: Array.from({ length: 14 }, (_, i) => ({
      stopId: `stop-${i}`,
      stopName: `Stop ${i}`,
      stopCode: `stop-${i}`,
      etaSeconds: (i + 1) * 120.4,
      distanceMeters: (i + 1) * 650.7,
      position: { lat: 17.72 + i * 0.00123456, lng: 83.3 + i * 0.00123456 },
    })),
    ...overrides,
  };
}

describe('sseDelta compact serializer & hydrator', () => {
  it('trims speedHistory, caps upcomingStops to 8, rounds floats, and shrinks JSON size', () => {
    const rich = makeRichBus();
    const compact = compactBusForSseDelta(rich);

    expect(compact.position.lat).toBe(17.72346);
    expect(compact.position.lng).toBe(83.30123);
    expect(compact.heading).toBe(185);
    expect(compact.speedKmh).toBe(28);
    expect(compact.etaSeconds).toBe(244);
    expect(compact.progressRatio).toBe(0.457);
    expect(compact.lastSpeed?.speedKmh).toBe(27);
    expect(compact.upcomingStops).toHaveLength(8);
    expect(compact.upcomingStops[0].stopCode).toBeUndefined();

    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(rich).length * 0.65);
  });

  it('merges newest speed sample onto rolling client history without duplicates', () => {
    const initial = makeRichBus({
      speedHistory: [{ timestamp: '2026-12-24T10:00:00.000Z', speedKmh: 22 }],
    });
    const nextCompact = compactBusForSseDelta(
      makeRichBus({
        speedHistory: [{ timestamp: '2026-12-24T10:01:00.000Z', speedKmh: 31 }],
      })
    );

    const hydrated = hydrateCompactBusDelta(nextCompact, initial);
    expect(hydrated.speedHistory).toHaveLength(2);
    expect(hydrated.speedHistory[1].speedKmh).toBe(31);
    expect(hydrated.upcomingStops[0].stopCode).toBe('stop-0');

    // Re-applying identical timestamp does not duplicate the speed sample
    const deduped = hydrateCompactBusDelta(nextCompact, hydrated);
    expect(deduped.speedHistory).toHaveLength(2);
  });

  it('builds compact fleet delta without static routes array', () => {
    const snapshot: FleetSnapshot = {
      buses: [makeRichBus()],
      routes: [
        {
          id: 'r-900k',
          code: '900K',
          name: 'RTC to Bheemili',
          origin: 'RTC',
          destination: 'Bheemili',
          serviceType: 'Metro',
          color: '#0f766e',
          headwayMin: 10,
          distanceKm: 28,
          activeVehicleCount: 3,
          path: [{ lat: 17.72, lng: 83.3 }],
          stops: [],
        },
        {
          id: 'r-idle',
          code: '10',
          name: 'Idle',
          origin: 'A',
          destination: 'B',
          serviceType: 'City',
          color: '#000',
          headwayMin: 20,
          distanceKm: 5,
          activeVehicleCount: 0,
          path: [],
          stops: [],
        },
      ],
      alerts: [],
      feed: {
        provider: 'APSRTC GTFS-Realtime',
        regionName: 'Visakhapatnam',
        feedTimeEpoch: 1766560000,
        newestFixEpoch: 1766560000,
        isFresh: true,
        isStaleFallback: false,
        freshnessWindowSec: 120,
        vizagVehicleCount: 1,
        totalFeedVehicles: 1,
        matchedTripCount: 1,
        localRouteCount: 2,
        localStopCount: 10,
        pollIntervalMs: 12000,
        lastCheckedIso: '2026-12-24T10:00:00.000Z',
        error: null,
      },
      simulation: {
        running: true,
        speedMultiplier: 1,
        tickIntervalMs: 12000,
        serverTime: '2026-12-24T10:00:00.000Z',
        activeConnections: 1,
      },
    };

    const delta = buildCompactFleetDelta(snapshot);
    expect(delta.compact).toBe(true);
    expect(delta.routeActiveCounts).toEqual({ 'r-900k': 3 });
    expect('routes' in delta).toBe(false);
  });
});
