import { describe, expect, it } from 'vitest';
import {
  MAX_IMPLIED_SPEED_KMH,
  computeDistanceMeters,
  detectSpeedTelemetryAnomaly,
  isReportedSpeedAnomalous,
} from '../src/shared/transitEngine.ts';

const RTC_COMPLEX = { lat: 17.7252, lng: 83.3065 };
const MADDILAPALEM = { lat: 17.7376, lng: 83.3212 }; // ~2.1 km away
const BHEEMILI = { lat: 17.8902, lng: 83.4525 }; // ~24 km away

describe('detectSpeedTelemetryAnomaly', () => {
  it('accepts stationary and normal urban Vizag GPS pings', () => {
    const stationary = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, RTC_COMPLEX, 1015);
    expect(stationary.isAnomaly).toBe(false);
    expect(stationary.reason).toBeNull();
    expect(stationary.distanceMeters).toBe(0);
    expect(stationary.impliedSpeedKmh).toBe(0);

    // ~2.1 km in 300s ≈ 25 km/h (typical city bus)
    const urban = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, MADDILAPALEM, 1300);
    expect(urban.isAnomaly).toBe(false);
    expect(urban.reason).toBeNull();
    expect(urban.impliedSpeedKmh).toBeGreaterThan(20);
    expect(urban.impliedSpeedKmh).toBeLessThan(35);
  });

  it('rejects implied speeds strictly above MAX_IMPLIED_SPEED_KMH (120 km/h)', () => {
    const distM = computeDistanceMeters(RTC_COMPLEX, MADDILAPALEM);
    // Exact boundary: dt such that implied speed is <= 120 km/h
    const okDt = Math.ceil((distM / (MAX_IMPLIED_SPEED_KMH / 3.6)));
    const atBoundary = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, MADDILAPALEM, 1000 + okDt);
    expect(atBoundary.isAnomaly).toBe(false);

    // Fast jump: ~2.1 km in 60s -> ~126 km/h (> 120 km/h)
    const tooFast = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, MADDILAPALEM, 1060);
    expect(tooFast.isAnomaly).toBe(true);
    expect(tooFast.reason).toBe('implied_speed_exceeded');
    expect(tooFast.impliedSpeedKmh).toBeGreaterThan(MAX_IMPLIED_SPEED_KMH);
  });

  it('flags short-window teleport jumps (> 2500m in < 60s)', () => {
    const teleport = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, BHEEMILI, 1030);
    expect(teleport.isAnomaly).toBe(true);
    expect(teleport.reason).toBe('teleport_jump');
    expect(teleport.distanceMeters).toBeGreaterThan(2500);
    expect(teleport.dtSec).toBe(30);
  });

  it('supports custom thresholds and isolates teleport_jump vs implied_speed_exceeded', () => {
    const customTeleport = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, MADDILAPALEM, 1050, {
      maxImpliedSpeedKmh: 500,
      maxShortWindowJumpMeters: 1500,
      shortWindowSeconds: 60,
    });
    expect(customTeleport.isAnomaly).toBe(true);
    expect(customTeleport.reason).toBe('teleport_jump');
  });

  it('clamps zero-second duplicate timestamps to 1s and handles out-of-order epochs', () => {
    const sameSpotSameSec = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1000, RTC_COMPLEX, 1000);
    expect(sameSpotSameSec.isAnomaly).toBe(false);
    expect(sameSpotSameSec.dtSec).toBe(1);

    const outOfOrderOk = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1300, MADDILAPALEM, 1000);
    expect(outOfOrderOk.isAnomaly).toBe(false);
    expect(outOfOrderOk.dtSec).toBe(300);

    const outOfOrderJump = detectSpeedTelemetryAnomaly(RTC_COMPLEX, 1010, BHEEMILI, 1000);
    expect(outOfOrderJump.isAnomaly).toBe(true);
    expect(outOfOrderJump.reason).toBe('teleport_jump');
  });
});

describe('isReportedSpeedAnomalous', () => {
  it('treats missing speed as non-anomalous and accepts valid 0..120 km/h readings', () => {
    expect(isReportedSpeedAnomalous(null)).toBe(false);
    expect(isReportedSpeedAnomalous(undefined)).toBe(false);
    expect(isReportedSpeedAnomalous(0)).toBe(false);
    expect(isReportedSpeedAnomalous(42)).toBe(false);
    expect(isReportedSpeedAnomalous(120)).toBe(false);
  });

  it('flags negative, excessive, NaN, and infinite speed readings', () => {
    expect(isReportedSpeedAnomalous(-5)).toBe(true);
    expect(isReportedSpeedAnomalous(121)).toBe(true);
    expect(isReportedSpeedAnomalous(Number.NaN)).toBe(true);
    expect(isReportedSpeedAnomalous(Number.POSITIVE_INFINITY)).toBe(true);
    expect(isReportedSpeedAnomalous(Number.NEGATIVE_INFINITY)).toBe(true);
  });
});
