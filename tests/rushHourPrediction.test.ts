import { describe, expect, it } from 'vitest';
import {
  getVizagTrafficPeriod,
  predictArrivalConfidence,
} from '../src/shared/rushHourPrediction.ts';

function istToUtcMs(year: number, month1: number, day: number, hour: number, minute = 0): number {
  const istMs = Date.UTC(year, month1 - 1, day, hour, minute);
  return istMs - 5.5 * 60 * 60 * 1000;
}

describe('rushHourPrediction', () => {
  it('classifies Vizag weekday and weekend IST traffic periods accurately', () => {
    // Wednesday 2026-12-23
    expect(getVizagTrafficPeriod(istToUtcMs(2026, 12, 23, 8, 30)).period).toBe('morning_rush');
    expect(getVizagTrafficPeriod(istToUtcMs(2026, 12, 23, 13, 0)).period).toBe('midday');
    expect(getVizagTrafficPeriod(istToUtcMs(2026, 12, 23, 18, 15)).period).toBe('evening_rush');
    expect(getVizagTrafficPeriod(istToUtcMs(2026, 12, 23, 22, 45)).period).toBe('night');

    // Sunday 2026-12-20 softens rush-hour multiplier
    const weekdayRush = getVizagTrafficPeriod(istToUtcMs(2026, 12, 23, 18, 0));
    const sundayRush = getVizagTrafficPeriod(istToUtcMs(2026, 12, 20, 18, 0));
    expect(sundayRush.isWeekend).toBe(true);
    expect(sundayRush.factor).toBeLessThan(weekdayRush.factor);
  });

  it('gives higher confidence to fresh live GPS in light traffic than stale rush-hour estimates', () => {
    const freshNight = predictArrivalConfidence({
      etaSeconds: 600,
      isLive: true,
      isStale: false,
      fixAgeSec: 20,
      speedKmh: 30,
      delayMinutes: 0,
      nowMs: istToUtcMs(2026, 12, 23, 22, 0),
    });

    const staleRush = predictArrivalConfidence({
      etaSeconds: 600,
      isLive: false,
      isStale: true,
      fixAgeSec: 420,
      speedKmh: 6,
      delayMinutes: 12,
      nowMs: istToUtcMs(2026, 12, 23, 18, 0),
    });

    expect(freshNight.tier).toBe('high');
    expect(freshNight.confidencePct).toBeGreaterThan(staleRush.confidencePct);
    expect(staleRush.tier).toBe('low');
    expect(staleRush.addedDelayMin).toBeGreaterThan(0);
    expect(staleRush.highMin).toBeGreaterThan(freshNight.highMin);
  });

  it('never produces negative ETA bounds or out-of-range confidence percentages', () => {
    const arriving = predictArrivalConfidence({
      etaSeconds: 15,
      isLive: true,
      nowMs: istToUtcMs(2026, 12, 23, 9, 0),
    });
    expect(arriving.lowMin).toBe(0);
    expect(arriving.highMin).toBeGreaterThanOrEqual(1);
    expect(arriving.confidencePct).toBeGreaterThanOrEqual(25);
    expect(arriving.confidencePct).toBeLessThanOrEqual(96);
  });
});
