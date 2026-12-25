import type { BusStop, BusTelemetry } from './types.ts';

export interface PinnedStopArrival {
  busId: string;
  routeId: string;
  routeCode: string;
  routeColor: string;
  destination: string;
  etaSeconds: number;
  isLive: boolean;
  delayMinutes: number;
}

export interface PinnedStopSummary {
  stop: BusStop;
  nextArrivals: PinnedStopArrival[];
}

function normalizeStopName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Builds up to `limitPerStop` soonest approaching buses for each starred favourite stop,
 * matching by stop ID or normalized stop name against live/scheduled bus telemetry.
 */
export function buildPinnedStopSummaries(
  stops: BusStop[],
  favouriteStopIds: string[],
  buses: BusTelemetry[],
  limitPerStop = 3
): PinnedStopSummary[] {
  if (favouriteStopIds.length === 0 || stops.length === 0) return [];

  const stopById = new Map<string, BusStop>();
  for (const s of stops) {
    stopById.set(s.id, s);
  }

  const orderedFavStops: BusStop[] = [];
  const seenFav = new Set<string>();
  for (const id of favouriteStopIds) {
    if (seenFav.has(id)) continue;
    const stop = stopById.get(id);
    if (stop) {
      seenFav.add(id);
      orderedFavStops.push(stop);
    }
  }

  return orderedFavStops.map((stop) => {
    const targetId = stop.id.toLowerCase();
    const targetName = normalizeStopName(stop.name);
    const bestByBus = new Map<string, PinnedStopArrival>();

    for (const bus of buses) {
      for (const upcoming of bus.upcomingStops) {
        const matchesId = upcoming.stopId.toLowerCase() === targetId;
        const matchesName =
          targetName.length > 0 && normalizeStopName(upcoming.stopName) === targetName;
        if (!matchesId && !matchesName) continue;

        const etaSec = Math.max(0, Math.round(upcoming.etaSeconds));
        const existing = bestByBus.get(bus.id);
        if (!existing || etaSec < existing.etaSeconds) {
          bestByBus.set(bus.id, {
            busId: bus.id,
            routeId: bus.routeId,
            routeCode: bus.routeCode,
            routeColor: bus.routeColor,
            destination: bus.destination || bus.routeName,
            etaSeconds: etaSec,
            isLive: bus.dataSource === 'live',
            delayMinutes: Math.max(0, bus.delayMinutes),
          });
        }
      }
    }

    const nextArrivals = Array.from(bestByBus.values())
      .sort((a, b) => a.etaSeconds - b.etaSeconds)
      .slice(0, limitPerStop);

    return { stop, nextArrivals };
  });
}
