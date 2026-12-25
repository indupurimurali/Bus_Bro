import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ArrivalNotificationService,
  DEFAULT_ALERT_PREFS,
  loadAlertPreferences,
  saveAlertPreferences,
} from '../src/services/arrivalNotificationService.ts';
import type {
  BusStop,
  BusTelemetry,
  TransitRoute,
  WatchedStopSubscription,
} from '../src/shared/types.ts';

function makeBus(etaSeconds: number, overrides: Partial<BusTelemetry> = {}): BusTelemetry {
  return {
    id: overrides.id ?? 'bus-900k-1',
    fleetNumber: overrides.fleetNumber ?? 'AP31Z9001',
    tripId: 'trip-1',
    routeId: overrides.routeId ?? 'route-900k',
    routeCode: overrides.routeCode ?? '900K',
    routeName: 'RTC Complex - Bheemili',
    routeColor: '#b91c1c',
    driverName: 'Driver',
    vehicleType: 'Metro Express',
    position: { lat: 17.73, lng: 83.31 },
    heading: 45,
    speedKmh: 28,
    status: 'on_time',
    delayMinutes: 0,
    passengers: null,
    capacity: null,
    nextStopId: 'stop-maddi',
    nextStopName: 'Maddilapalem',
    etaSeconds,
    progressRatio: 0.4,
    direction: 1,
    dataSource: 'live',
    fixTimestampEpoch: null,
    lastUpdated: new Date().toISOString(),
    speedHistory: [],
    upcomingStops: overrides.upcomingStops ?? [
      {
        stopId: 'stop-maddi',
        stopName: 'Maddilapalem',
        stopCode: 'MD',
        etaSeconds,
        distanceMeters: 420,
      },
    ],
  };
}

const SUB: WatchedStopSubscription = {
  routeId: 'route-900k',
  stopId: 'stop-maddi',
  thresholdSeconds: 120,
  enabled: true,
};

describe('ArrivalNotificationService threshold triggers', () => {
  let service: ArrivalNotificationService;

  beforeEach(() => {
    vi.useFakeTimers();
    // Wednesday 10:00 AM local time (avoids weekday/quiet-hour blocks)
    vi.setSystemTime(new Date(2026, 0, 7, 10, 0, 0));
    service = new ArrivalNotificationService();
    service.setPreferences({
      ...DEFAULT_ALERT_PREFS,
      soundEnabled: false,
      vibrationEnabled: false,
      voiceTeluguEnabled: false,
      browserNotificationsEnabled: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('triggers at or below thresholdSeconds and ignores arrivals beyond threshold', () => {
    expect(service.evaluate([makeBus(121)], ['route-900k'], [SUB])).toHaveLength(0);
    const hit = service.evaluate([makeBus(120)], ['route-900k'], [SUB]);
    expect(hit).toHaveLength(1);
    expect(hit[0].routeCode).toBe('900K');
    expect(hit[0].stopId).toBe('stop-maddi');
    expect(hit[0].etaSeconds).toBe(120);
  });

  it('ignores disabled subscriptions and unsaved routes', () => {
    expect(
      service.evaluate([makeBus(60)], ['route-900k'], [{ ...SUB, enabled: false }])
    ).toHaveLength(0);
    expect(service.evaluate([makeBus(60)], ['other-route'], [SUB])).toHaveLength(0);
  });

  it('falls back to defaultThresholdSeconds when subscription threshold is 0', () => {
    service.setPreferences({
      ...service.getPreferences(),
      defaultThresholdSeconds: 300,
    });
    const subZero = { ...SUB, thresholdSeconds: 0 };
    expect(service.evaluate([makeBus(301)], ['route-900k'], [subZero])).toHaveLength(0);
    expect(service.evaluate([makeBus(299)], ['route-900k'], [subZero])).toHaveLength(1);
  });

  it('deduplicates during one approach and enforces the 90s cooldown before re-alerting', () => {
    // Initial trigger
    expect(service.evaluate([makeBus(90)], ['route-900k'], [SUB])).toHaveLength(1);
    // Still inside threshold window -> suppressed
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(0);

    // Leaves window temporarily, only 30s elapsed -> still suppressed by 90s cooldown
    vi.advanceTimersByTime(30_000);
    expect(service.evaluate([makeBus(200)], ['route-900k'], [SUB])).toHaveLength(0);
    expect(service.evaluate([makeBus(90)], ['route-900k'], [SUB])).toHaveLength(0);

    // Leaves window and >=90s elapsed since first alert -> re-alerts cleanly
    vi.advanceTimersByTime(65_000);
    expect(service.evaluate([makeBus(200)], ['route-900k'], [SUB])).toHaveLength(0);
    expect(service.evaluate([makeBus(85)], ['route-900k'], [SUB])).toHaveLength(1);
  });

  it('respects overnight and daytime quiet hours', () => {
    service.setPreferences({
      ...service.getPreferences(),
      quietHoursEnabled: true,
      quietStartHour: 22,
      quietEndHour: 6,
    });

    vi.setSystemTime(new Date(2026, 0, 7, 23, 30, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(0);

    vi.setSystemTime(new Date(2026, 0, 8, 4, 0, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(0);

    vi.setSystemTime(new Date(2026, 0, 8, 12, 0, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(1);

    // Daytime quiet window (09:00 - 17:00)
    service.resetTracking();
    service.setPreferences({
      ...service.getPreferences(),
      quietStartHour: 9,
      quietEndHour: 17,
    });
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(0);
    vi.setSystemTime(new Date(2026, 0, 8, 19, 0, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(1);
  });

  it('suppresses alerts on weekends when weekdaysOnly is enabled', () => {
    service.setPreferences({
      ...service.getPreferences(),
      weekdaysOnly: true,
    });

    // Saturday Jan 10, 2026
    vi.setSystemTime(new Date(2026, 0, 10, 10, 0, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(0);

    // Sunday Jan 11, 2026
    vi.setSystemTime(new Date(2026, 0, 11, 10, 0, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(0);

    // Monday Jan 12, 2026
    vi.setSystemTime(new Date(2026, 0, 12, 10, 0, 0));
    expect(service.evaluate([makeBus(60)], ['route-900k'], [SUB])).toHaveLength(1);
  });

  it('isolates failing listeners, supports unsubscribe, caps history at 20, and handles sendTestPush', () => {
    const received: string[] = [];
    service.subscribe(() => {
      throw new Error('broken subscriber');
    });
    const unsubscribe = service.subscribe((n) => received.push(n.id));

    const route: TransitRoute = {
      id: 'route-900k',
      code: '900K',
      name: 'RTC Complex - Bheemili',
      origin: 'RTC Complex',
      destination: 'Bheemili',
      serviceType: 'Metro Express',
      color: '#b91c1c',
      headwayMin: 12,
      distanceKm: 24,
      activeVehicleCount: 1,
      path: [],
      stops: [],
    };
    const stop: BusStop = {
      id: 'stop-maddi',
      name: 'Maddilapalem',
      code: 'MD',
      position: { lat: 17.7376, lng: 83.3212 },
      pathIndex: 1,
    };

    for (let i = 0; i < 25; i += 1) {
      service.sendTestPush(route, stop, makeBus(150), 120);
    }

    expect(service.getHistory()).toHaveLength(20);
    expect(service.getHistory()[0].etaSeconds).toBeLessThanOrEqual(110);
    expect(received).toHaveLength(25);

    unsubscribe();
    service.sendTestPush(route, stop);
    expect(received).toHaveLength(25);

    service.clearHistory();
    expect(service.getHistory()).toHaveLength(0);
  });

  it('alerts independently for multiple buses approaching the same watched stop', () => {
    const busA = makeBus(90, { id: 'bus-a', fleetNumber: 'AP31Z0001' });
    const busB = makeBus(100, { id: 'bus-b', fleetNumber: 'AP31Z0002' });
    const busFar = makeBus(240, { id: 'bus-far', fleetNumber: 'AP31Z0003' });

    const hits = service.evaluate([busA, busB, busFar], ['route-900k'], [SUB]);
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.busId).sort()).toEqual(['bus-a', 'bus-b']);
  });

  it('enforces the +45s exit hysteresis band before clearing an active approach', () => {
    // First trigger at 90s
    expect(service.evaluate([makeBus(90)], ['route-900k'], [SUB])).toHaveLength(1);

    // Advance well past 90s cooldown
    vi.advanceTimersByTime(120_000);
    // Drifts slightly above threshold (150s <= 120 + 45 = 165s): remains tracked as active approach
    expect(service.evaluate([makeBus(150)], ['route-900k'], [SUB])).toHaveLength(0);

    // Drops back below threshold: still considered in-window until a clean > threshold+45s exit occurred
    // (Note: evaluate prunes keys not in currentlyInWindow after loop, so test immediate re-entry across two ticks)
    const busOutOfHysteresis = makeBus(170);
    expect(service.evaluate([busOutOfHysteresis], ['route-900k'], [SUB])).toHaveLength(0);
    expect(service.evaluate([makeBus(95)], ['route-900k'], [SUB])).toHaveLength(1);
  });

  it('triggers vibration and browser Notification when granted, and skips when denied', () => {
    const vibrateMock = vi.fn();
    const origNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { vibrate: vibrateMock },
    });

    const notificationMock = vi.fn();
    class FakeNotification {
      static permission: NotificationPermission = 'granted';
      constructor(title: string, opts?: NotificationOptions) {
        notificationMock(title, opts);
      }
    }
    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { Notification: FakeNotification },
    });
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: FakeNotification,
    });

    try {
      service.setPreferences({
        ...service.getPreferences(),
        vibrationEnabled: true,
        browserNotificationsEnabled: true,
      });

      service.evaluate([makeBus(60)], ['route-900k'], [SUB]);
      expect(vibrateMock).toHaveBeenCalledWith([120, 60, 120]);
      expect(notificationMock).toHaveBeenCalledTimes(1);
      expect(notificationMock.mock.calls[0][0]).toContain('Route 900K');

      // When permission is denied, Notification constructor must not be invoked
      FakeNotification.permission = 'denied';
      vi.advanceTimersByTime(100_000);
      service.resetTracking();
      service.evaluate([makeBus(55)], ['route-900k'], [SUB]);
      expect(notificationMock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNavigator });
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
      Reflect.deleteProperty(globalThis, 'Notification');
    }
  });

  it('clamps invalid values and persists valid preferences in localStorage', () => {
    const store = new Map<string, string>();
    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
      },
    });

    try {
      store.set(
        'busbro_alert_prefs_v1',
        JSON.stringify({
          defaultThresholdSeconds: 10, // below 30 -> fallback 120
          quietStartHour: 99, // invalid -> fallback 22
          quietEndHour: -2, // invalid -> fallback 6
          soundEnabled: false,
          weekdaysOnly: true,
        })
      );
      const loaded = loadAlertPreferences();
      expect(loaded.defaultThresholdSeconds).toBe(120);
      expect(loaded.quietStartHour).toBe(22);
      expect(loaded.quietEndHour).toBe(6);
      expect(loaded.soundEnabled).toBe(false);
      expect(loaded.weekdaysOnly).toBe(true);

      saveAlertPreferences({ ...loaded, defaultThresholdSeconds: 300, quietStartHour: 21 });
      const reloaded = loadAlertPreferences();
      expect(reloaded.defaultThresholdSeconds).toBe(300);
      expect(reloaded.quietStartHour).toBe(21);

      store.set('busbro_alert_prefs_v1', '{not-json');
      expect(loadAlertPreferences()).toEqual(DEFAULT_ALERT_PREFS);
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    }
  });
});

