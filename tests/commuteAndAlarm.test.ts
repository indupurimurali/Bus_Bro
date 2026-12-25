import { describe, expect, it } from 'vitest';
import {
  type SavedCommute,
  getSuggestedCommuteSlot,
  mergeSavedCommutes,
  orderCommutesForTime,
  parseImportedSavedCommutes,
} from '../src/shared/savedCommutes.ts';
import { computeDropOffStage } from '../src/shared/transitEngine.ts';

function makeCommute(id: string, label: string, from: string, to: string, createdAt: string): SavedCommute {
  return {
    id,
    label,
    fromStopId: from,
    fromStopName: from,
    toStopId: to,
    toStopName: to,
    createdAt,
  };
}

describe('savedCommutes time-aware ordering & sync', () => {
  const morningTrip = makeCommute('c-am', 'Home to Office', 'S1', 'S2', '2026-01-01T08:00:00Z');
  const eveningTrip = makeCommute('c-pm', 'Office to Home', 'S2', 'S1', '2026-01-01T09:00:00Z');
  const otherTrip = makeCommute('c-other', 'Beach Run', 'S3', 'S4', '2026-01-01T10:00:00Z');
  const slots = { morningId: 'c-am', eveningId: 'c-pm' };

  it('switches suggested slot at 14:00', () => {
    expect(getSuggestedCommuteSlot(new Date(2026, 5, 1, 9, 0))).toBe('morning');
    expect(getSuggestedCommuteSlot(new Date(2026, 5, 1, 13, 59))).toBe('morning');
    expect(getSuggestedCommuteSlot(new Date(2026, 5, 1, 14, 0))).toBe('evening');
    expect(getSuggestedCommuteSlot(new Date(2026, 5, 1, 20, 30))).toBe('evening');
  });

  it('puts morning pinned commute first before 14:00', () => {
    const res = orderCommutesForTime(
      [otherTrip, eveningTrip, morningTrip],
      slots,
      new Date(2026, 5, 1, 8, 30)
    );
    expect(res.activeSlot).toBe('morning');
    expect(res.orderedSlots).toEqual(['morning', 'evening']);
    expect(res.items.map((c) => c.id)).toEqual(['c-am', 'c-pm', 'c-other']);
  });

  it('puts evening pinned commute first from 14:00 onward', () => {
    const res = orderCommutesForTime(
      [morningTrip, otherTrip, eveningTrip],
      slots,
      new Date(2026, 5, 1, 18, 15)
    );
    expect(res.activeSlot).toBe('evening');
    expect(res.orderedSlots).toEqual(['evening', 'morning']);
    expect(res.items.map((c) => c.id)).toEqual(['c-pm', 'c-am', 'c-other']);
  });

  it('merges duplicate stop pairs by newest timestamp and caps at 12', () => {
    const older = makeCommute('old', 'Old Label', 'A', 'B', '2026-01-01T00:00:00Z');
    const newer = makeCommute('new', 'New Label', 'A', 'B', '2026-01-02T00:00:00Z');
    const merged = mergeSavedCommutes([older], [newer]);
    expect(merged).toHaveLength(1);
    expect(merged[0].label).toBe('New Label');

    const many = Array.from({ length: 15 }, (_, i) =>
      makeCommute(`m-${i}`, `Trip ${i}`, `F${i}`, `T${i}`, `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`)
    );
    expect(mergeSavedCommutes(many, [])).toHaveLength(12);
  });

  it('parses valid imported commutes and rejects invalid entries', () => {
    const raw = JSON.stringify({
      app: 'BUS_BRO',
      commutes: [
        { id: 'ok_1', label: 'College', fromStopId: 'RTC', toStopId: 'AU' },
        { label: 'Missing stops' },
      ],
    });
    const parsed = parseImportedSavedCommutes(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe('ok_1');
    expect(parsed[0].fromStopName).toBe('RTC');
    expect(parseImportedSavedCommutes('not-json')).toEqual([]);
  });
});

describe('computeDropOffStage configurable lead time', () => {
  it('respects 2-stop default lead time across all stages', () => {
    expect(computeDropOffStage(3, 10, 2)).toBeNull();
    expect(computeDropOffStage(2, 8, 2)).toBe('heads_up');
    expect(computeDropOffStage(1, 5, 2)).toBe('next');
    expect(computeDropOffStage(0, 1, 2)).toBe('arriving');
  });

  it('skips heads_up when lead time is 1 stop', () => {
    expect(computeDropOffStage(2, 8, 1)).toBeNull();
    expect(computeDropOffStage(1, 5, 1)).toBe('next');
    expect(computeDropOffStage(0, 1, 1)).toBe('arriving');
  });

  it('fires only arriving when lead time is 0 (at stop)', () => {
    expect(computeDropOffStage(2, 8, 0)).toBeNull();
    expect(computeDropOffStage(1, 2, 0)).toBeNull();
    expect(computeDropOffStage(0, 2, 0)).toBeNull();
    expect(computeDropOffStage(0, 1, 0)).toBe('arriving');
  });

  it('returns null for negative or non-finite values', () => {
    expect(computeDropOffStage(-1, 2, 2)).toBeNull();
    expect(computeDropOffStage(0, Number.NaN, 2)).toBeNull();
  });
});
