import { describe, expect, it } from 'vitest';
import { buildCommuteBriefingText } from '../src/shared/commuteBriefing.ts';
import type { BusStop, BusTelemetry, FeedMeta, ServiceAlert } from '../src/shared/types.ts';

const baseFeed: FeedMeta = {
  provider: 'Reclaim City APSRTC Live GPS',
  regionName: 'Visakhapatnam (Vizag)',
  feedTimeEpoch: 1798190000,
  newestFixEpoch: 1798190000,
  isFresh: true,
  isScheduledFallback: false,
  freshnessWindowSec: 180,
  vizagVehicleCount: 2,
  totalFeedVehicles: 2,
  matchedTripCount: 2,
  localRouteCount: 530,
  localStopCount: 402,
  pollIntervalMs: 12000,
  lastCheckedIso: new Date().toISOString(),
  error: null,
};

const stopRtc: BusStop = {
  id: 'rtc-1',
  name: 'RTC Complex',
  code: 'RTC',
  position: { lat: 17.7252, lng: 83.3065 },
  pathIndex: 0,
};

const liveBus: BusTelemetry = {
  id: 'b1',
  fleetNumber: 'AP39-1',
  tripId: 't1',
  routeId: 'r900',
  routeCode: '900K',
  routeName: 'RTC - Bheemili',
  routeColor: '#DC2626',
  driverName: 'Crew',
  vehicleType: 'City',
  position: { lat: 17.73, lng: 83.31 },
  heading: 90,
  speedKmh: 28,
  status: 'on_time',
  delayMinutes: 0,
  passengers: null,
  capacity: null,
  nextStopId: 'rtc-1',
  nextStopName: 'RTC Complex',
  etaSeconds: 240,
  progressRatio: 0.5,
  direction: 1,
  dataSource: 'live',
  fixTimestampEpoch: 1798190000,
  lastUpdated: new Date().toISOString(),
  speedHistory: [],
  upcomingStops: [
    { stopId: 'rtc-1', stopName: 'RTC Complex', stopCode: 'RTC', etaSeconds: 240, distanceMeters: 900 },
  ],
};

describe('buildCommuteBriefingText', () => {
  it('builds a concise English live briefing with pinned stop ETA and alerts', () => {
    const alert: ServiceAlert = {
      id: 'a1',
      routeId: 'r28',
      routeCode: '28',
      severity: 'delay',
      title: 'Delayed',
      detail: 'Traffic',
      createdAt: new Date().toISOString(),
      active: true,
    };
    const morningUtc = Date.UTC(2026, 11, 23, 8, 30) - 5.5 * 60 * 60 * 1000;
    const text = buildCommuteBriefingText({
      lang: 'en',
      buses: [liveBus],
      stops: [stopRtc],
      favouriteStopIds: ['rtc-1'],
      alerts: [alert],
      feed: baseFeed,
      nowMs: morningUtc,
    });
    expect(text).toContain('Good morning');
    expect(text).toContain('1 live Vizag bus');
    expect(text).toContain('Morning rush');
    expect(text).toContain('RTC Complex');
    expect(text).toContain('Route 900K');
    expect(text).toContain('in 4 minutes');
    expect(text).toContain('1 active alert');
  });

  it('builds a Telugu briefing reflecting scheduled fallback honestly', () => {
    const eveningUtc = Date.UTC(2026, 11, 23, 18, 0) - 5.5 * 60 * 60 * 1000;
    const schedBus: BusTelemetry = { ...liveBus, dataSource: 'scheduled' };
    const text = buildCommuteBriefingText({
      lang: 'te',
      buses: [schedBus],
      stops: [stopRtc],
      favouriteStopIds: ['rtc-1'],
      alerts: [],
      feed: { ...baseFeed, isFresh: false, isScheduledFallback: true },
      nowMs: eveningUtc,
    });
    expect(text).toContain('శుభ సాయంత్రం');
    expect(text).toContain('లైవ్ GPS ఆలస్యంగా ఉంది');
    expect(text).toContain('సాయంత్రం రద్దీ');
    expect(text).toContain('900K');
    expect(text).toContain('అంతరాయాలు లేవు');
  });
});
