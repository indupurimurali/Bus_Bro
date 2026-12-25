/**
 * Local persistence for saved daily commutes (From -> To stop pairs) with one-tap return trips.
 */
export interface SavedCommute {
  id: string;
  label: string;
  fromStopId: string;
  fromStopName: string;
  toStopId: string;
  toStopName: string;
  createdAt: string;
}

const SAVED_COMMUTES_KEY = 'busbro_vizag_saved_commutes_v1';

export function loadSavedCommutes(): SavedCommute[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_COMMUTES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (c): c is SavedCommute =>
          Boolean(c) &&
          typeof c.id === 'string' &&
          typeof c.fromStopId === 'string' &&
          typeof c.toStopId === 'string'
      )
      .slice(0, 12);
  } catch {
    return [];
  }
}

export function saveSavedCommutes(items: SavedCommute[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SAVED_COMMUTES_KEY, JSON.stringify(items.slice(0, 12)));
  } catch {
    // Ignore storage errors
  }
}

export function mergeSavedCommutes(
  localItems: SavedCommute[],
  cloudItems: SavedCommute[]
): SavedCommute[] {
  const byKey = new Map<string, SavedCommute>();
  for (const item of [...cloudItems, ...localItems]) {
    const key = `${item.fromStopId}->${item.toStopId}`;
    const existing = byKey.get(key);
    if (
      !existing ||
      new Date(item.createdAt).getTime() > new Date(existing.createdAt).getTime()
    ) {
      byKey.set(key, item);
    }
  }
  return Array.from(byKey.values())
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 12);
}

export function exportSavedCommutesJson(items: SavedCommute[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const blob = new Blob([JSON.stringify({ app: 'BUS_BRO', commutes: items }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'busbro-vizag-commutes.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

export function parseImportedSavedCommutes(rawText: string): SavedCommute[] {
  try {
    const parsed = JSON.parse(rawText);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.commutes)
        ? parsed.commutes
        : [];
    return arr
      .filter(
        (c: unknown): c is Partial<SavedCommute> =>
          Boolean(c) &&
          typeof (c as SavedCommute).fromStopId === 'string' &&
          typeof (c as SavedCommute).toStopId === 'string'
      )
      .slice(0, 12)
      .map((c: Partial<SavedCommute>, idx: number): SavedCommute => ({
        id:
          typeof c.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(c.id)
            ? c.id
            : `imp-${Date.now()}-${idx}`,
        label:
          typeof c.label === 'string' && c.label.trim()
            ? c.label.trim().slice(0, 60)
            : `${String(c.fromStopName || c.fromStopId).slice(0, 20)} → ${String(c.toStopName || c.toStopId).slice(0, 20)}`,
        fromStopId: String(c.fromStopId).trim().slice(0, 128),
        fromStopName: String(c.fromStopName || c.fromStopId).trim().slice(0, 120),
        toStopId: String(c.toStopId).trim().slice(0, 128),
        toStopName: String(c.toStopName || c.toStopId).trim().slice(0, 120),
        createdAt: typeof c.createdAt === 'string' ? c.createdAt : new Date().toISOString(),
      }));
  } catch {
    return [];
  }
}

export type CommuteSlotKey = 'morning' | 'evening';

export interface PinnedCommuteSlots {
  morningId: string | null;
  eveningId: string | null;
}

const PINNED_SLOTS_KEY = 'busbro_pinned_commute_slots_v1';

export function getSuggestedCommuteSlot(now: Date = new Date()): CommuteSlotKey {
  return now.getHours() < 14 ? 'morning' : 'evening';
}

export function loadPinnedCommuteSlots(): PinnedCommuteSlots {
  if (typeof window === 'undefined') return { morningId: null, eveningId: null };
  try {
    const raw = window.localStorage.getItem(PINNED_SLOTS_KEY);
    if (!raw) return { morningId: null, eveningId: null };
    const parsed = JSON.parse(raw) as Partial<PinnedCommuteSlots>;
    return {
      morningId: typeof parsed.morningId === 'string' ? parsed.morningId : null,
      eveningId: typeof parsed.eveningId === 'string' ? parsed.eveningId : null,
    };
  } catch {
    return { morningId: null, eveningId: null };
  }
}

export function savePinnedCommuteSlots(slots: PinnedCommuteSlots): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PINNED_SLOTS_KEY, JSON.stringify(slots));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Orders saved commutes so the time-appropriate pinned commute (morning before 14:00,
 * evening from 14:00 onward) appears first, followed by the alternate pinned slot,
 * then the remaining commutes in their existing order.
 */
export function orderCommutesForTime(
  commutes: SavedCommute[],
  pinnedSlots: PinnedCommuteSlots,
  now: Date = new Date()
): { items: SavedCommute[]; activeSlot: CommuteSlotKey; orderedSlots: CommuteSlotKey[] } {
  const activeSlot = getSuggestedCommuteSlot(now);
  const altSlot: CommuteSlotKey = activeSlot === 'morning' ? 'evening' : 'morning';
  const orderedSlots: CommuteSlotKey[] = [activeSlot, altSlot];

  const primaryId = activeSlot === 'morning' ? pinnedSlots.morningId : pinnedSlots.eveningId;
  const secondaryId = altSlot === 'morning' ? pinnedSlots.morningId : pinnedSlots.eveningId;

  const rank = (id: string): number => {
    if (primaryId && id === primaryId) return 0;
    if (secondaryId && id === secondaryId) return 1;
    return 2;
  };

  const items = [...commutes].sort((a, b) => rank(a.id) - rank(b.id));
  return { items, activeSlot, orderedSlots };
}
