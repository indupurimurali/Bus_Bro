import { describe, expect, it } from 'vitest';
import { buildPinnedStopSummaries } from '../src/shared/pinnedStops.ts';
import type { BusStop, BusTelemetry } from '../src/shared/types.ts';

const stopRtc: BusStop = {
  id: 'rtc-1',
  name: 'Dwaraka Bus Station (RTC)',
  code: 'RTC',
  position: { lat: 17.7252, lng: 83.3065 },
  pathIndex: 0,
};

const stopNad: BusStop = {
  id: 'nad-1',
  name: 'NAD Junction',
  code: 'NAD',
  position: { lat: 17.7445, lng: 83.2314 },
  pathIndex: 1,
};

function makeBus(
  id: string,
  routeCode: string,
  dataSource: 'live' | 'scheduled',
  upcomingStops: BusTelemetry['upcomingStops']
): BusTelemetry {
  return {
    id,
    fleetNumber: `AP39-${id}`,
    tripId: `t-${id}`,
    routeId: `r-${routeCode}`,
    routeCode,
    routeName: `${routeCode} Corridor`,
    routeColor: '#DC2626',
    driverName: 'Crew',
    vehicleType: 'City',
    position: { lat: 17.73, lng: 83.3 },
    heading: 90,
    speedKmh: 28,
    status: 'on_time',
    delayMinutes: 0,
    passengers: null,
    capacity: null,
    nextStopId: upcomingStops[0]?.stopId ?? '',
    nextStopName: upcomingStops[0]?.stopName ?? '',
    etaSeconds: upcomingStops[0]?.etaSeconds ?? null,
    progressRatio: 0.5,
    direction: 1,
    dataSource,
    fixTimestampEpoch: Math.floor(Date.now() / 1000),
    lastUpdated: new Date().toISOString(),
    speedHistory: [],
    upcomingStops,
  };
}

describe('buildPinnedStopSummaries', () => {
  it('returns soonest 3 arrivals per pinned stop matching by ID or normalized name', () => {
    const buses = [
      makeBus('b1', '900K', 'live', [
        { stopId: 'rtc-1', stopName: 'RTC', stopCode: 'RTC', etaSeconds: 300, distanceMeters: 1200 },
      ]),
      makeBus('b2', '28', 'scheduled', [
        { stopId: 'other', stopName: 'dwaraka bus station (rtc)', stopCode: 'RTC', etaSeconds: 120, distanceMeters: 500 },
      ]),
      makeBus('b3', '400', 'live', [
        { stopId: 'rtc-1', stopName: 'Dwaraka Bus Station (RTC)', stopCode: 'RTC', etaSeconds: 480, distanceMeters: 2100 },
      ]),
      makeBus('b4', '10K', 'live', [
        { stopId: 'rtc-1', stopName: 'Dwaraka Bus Station (RTC)', stopCode: 'RTC', etaSeconds: 900, distanceMeters: 4200 },
      ]),
    ];

    const result = buildPinnedStopSummaries([stopRtc, stopNad], ['rtc-1', 'nad-1'], buses, 3);
    expect(result).toHaveLength(2);
    expect(result[0].stop.id).toBe('rtc-1');
    expect(result[0].nextArrivals.map((a) => a.routeCode)).toEqual(['28', '900K', '400']);
    expect(result[0].nextArrivals[0].isLive).toBe(false);
    expect(result[0].nextArrivals[1].isLive).toBe(true);
    expect(result[1].stop.id).toBe('nad-1');
    expect(result[1].nextArrivals).toEqual([]);
  });

  it('ignores duplicate or unknown favourite stop IDs safely', () => {
    const result = buildPinnedStopSummaries([stopRtc], ['rtc-1', 'rtc-1', 'missing-stop'], []);
    expect(result).toHaveLength(1);
    expect(result[0].stop.id).toBe('rtc-1');
    expect(result[0].nextArrivals).toEqual([]);
  });
});
