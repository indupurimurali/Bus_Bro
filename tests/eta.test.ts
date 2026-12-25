import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPEED_KMH,
  MAX_SPEED_KMH,
  MIN_SPEED_KMH,
  computeSnappedEtaSeconds,
  cumulativeDistances,
  formatSnappedEta,
  haversineMeters,
  pickSpeedKmh,
  snapBusToRoutePolyline,
} from '../src/shared/eta.ts';
import { formatDistance, formatEta } from '../src/utils/formatters.ts';

// Straight eastbound test corridor near Vizag (~1.06 km per 0.01 deg lng at 17.725 deg lat)
const CORRIDOR = [
  { lat: 17.725, lng: 83.3 },
  { lat: 17.725, lng: 83.31 },
  { lat: 17.725, lng: 83.32 },
];

describe('eta.ts Haversine & cumulativeDistances', () => {
  it('computes 0 for identical points and monotonic cumulative distances', () => {
    expect(haversineMeters(17.725, 83.3, 17.725, 83.3)).toBe(0);
    expect(cumulativeDistances([])).toEqual([]);
    expect(cumulativeDistances([CORRIDOR[0]])).toEqual([0]);

    const cum = cumulativeDistances(CORRIDOR);
    expect(cum).toHaveLength(3);
    expect(cum[0]).toBe(0);
    expect(cum[1]).toBeGreaterThan(1000);
    expect(cum[2]).toBeCloseTo(cum[1] * 2, 0);
  });
});

describe('pickSpeedKmh', () => {
  it('accepts realistic speeds inside [5, 70] km/h including boundaries', () => {
    expect(pickSpeedKmh(MIN_SPEED_KMH)).toBe(MIN_SPEED_KMH);
    expect(pickSpeedKmh(36)).toBe(36);
    expect(pickSpeedKmh(MAX_SPEED_KMH)).toBe(MAX_SPEED_KMH);
  });

  it('falls back to DEFAULT_SPEED_KMH (25) for missing, NaN, too-slow, or too-fast values', () => {
    expect(pickSpeedKmh(null)).toBe(DEFAULT_SPEED_KMH);
    expect(pickSpeedKmh(undefined)).toBe(DEFAULT_SPEED_KMH);
    expect(pickSpeedKmh(Number.NaN)).toBe(DEFAULT_SPEED_KMH);
    expect(pickSpeedKmh(0)).toBe(DEFAULT_SPEED_KMH);
    expect(pickSpeedKmh(4.9)).toBe(DEFAULT_SPEED_KMH);
    expect(pickSpeedKmh(70.1)).toBe(DEFAULT_SPEED_KMH);
  });
});

describe('snapBusToRoutePolyline', () => {
  it('snaps a nearby GPS coordinate onto the route with segment heading', () => {
    // ~22m north of the midpoint of segment 0->1
    const snapped = snapBusToRoutePolyline(CORRIDOR, 17.7252, 83.305);
    expect(snapped.snapped).toBe(true);
    expect(snapped.position.lat).toBeCloseTo(17.725, 4);
    expect(snapped.position.lng).toBeCloseTo(83.305, 4);
    expect(snapped.offRouteM).toBeGreaterThan(15);
    expect(snapped.offRouteM).toBeLessThan(35);
    expect(snapped.heading).toBe(90);
  });

  it('returns snapped=false when off route beyond maxSnapMeters or fewer than 2 points', () => {
    const far = snapBusToRoutePolyline(CORRIDOR, 17.727, 83.305, 75);
    expect(far.snapped).toBe(false);
    expect(far.heading).toBeNull();
    expect(far.offRouteM).toBeGreaterThan(150);

    const short = snapBusToRoutePolyline([CORRIDOR[0]], 17.725, 83.3);
    expect(short.snapped).toBe(false);
    expect(short.offRouteM).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('computeSnappedEtaSeconds', () => {
  it('computes remaining distance and ETA using exact speed / 3.6 formula', () => {
    // Bus at start (index 0), target stop at index 1 (~1060m east), speed = 36 km/h (10 m/s)
    const res = computeSnappedEtaSeconds(CORRIDOR, 17.725, 83.3, 1, 36);
    expect(res).not.toBeNull();
    expect(res!.speed_kmh).toBe(36);
    expect(res!.distance_m).toBeGreaterThan(1000);
    expect(res!.eta_s).toBeCloseTo(res!.distance_m / 10, 1);
  });

  it('falls back to 25 km/h when recent speed is invalid', () => {
    const res = computeSnappedEtaSeconds(CORRIDOR, 17.725, 83.3, 1, 120);
    expect(res).not.toBeNull();
    expect(res!.speed_kmh).toBe(DEFAULT_SPEED_KMH);
    expect(res!.eta_s).toBeCloseTo(res!.distance_m / (DEFAULT_SPEED_KMH / 3.6), 1);
  });

  it('returns 0 remaining distance and 0 ETA when barely past stop (within 30m)', () => {
    // ~11m past stop 1 (0.0001 deg lng at 17.725 lat is ~10.6m)
    const res = computeSnappedEtaSeconds(CORRIDOR, 17.725, 83.3101, 1, 30);
    expect(res).not.toBeNull();
    expect(res!.distance_m).toBe(0);
    expect(res!.eta_s).toBe(0);
  });

  it('returns null when >30m past stop, >150m off route, or target index is invalid', () => {
    expect(computeSnappedEtaSeconds(CORRIDOR, 17.725, 83.311, 1, 30)).toBeNull();
    expect(computeSnappedEtaSeconds(CORRIDOR, 17.728, 83.305, 1, 30)).toBeNull();
    expect(computeSnappedEtaSeconds(CORRIDOR, 17.725, 83.3, -1, 30)).toBeNull();
    expect(computeSnappedEtaSeconds(CORRIDOR, 17.725, 83.3, 5, 30)).toBeNull();
    expect(computeSnappedEtaSeconds([CORRIDOR[0]], 17.725, 83.3, 0, 30)).toBeNull();
  });
});

describe('ETA & distance formatters', () => {
  it('formats snapped ETA and countdown strings cleanly', () => {
    expect(formatSnappedEta(0)).toBe('Arriving');
    expect(formatSnappedEta(25)).toBe('Arriving');
    expect(formatSnappedEta(30)).toBe('1 min');
    expect(formatSnappedEta(300)).toBe('5 min');

    expect(formatEta(null)).toBe('Live GPS');
    expect(formatEta(15)).toBe('Arriving');
    expect(formatEta(180)).toBe('3m 00s');
    expect(formatEta(3660)).toBe('1h 1m');

    expect(formatDistance(420)).toBe('420 m');
    expect(formatDistance(1500)).toBe('1.5 km');
  });
});
