/**
 * Pure helper utilities for matching Visakhapatnam APSRTC stop variants
 * (e.g. Simhachalam / Simhachalam Hill / Simhachalam Depot, NAD X Road variants)
 * and multi-stop corridor queries (e.g. "Old Gajuwaka to Simhachalam").
 */

import { matchesRouteAliasNumber } from './routeAliases.ts';

interface NamedStopLike {
  id: string;
  name: string;
}

const HUB_GROUPS: string[][] = [
  ['old gajuwaka', 'new gajuwaka', 'gajuwaka'],
  ['simhachalam', 'simhachalam hill', 'simhachalam depot'],
  ['nad x road', 'nad x road t', 'nad x road-vsp', 'nad junction', 'nad kotha road'],
  ['kurmannapalem', 'kurmannapalem-vsp'],
  ['maddilapalem', 'maddilapalem city bus stop', 'maddilapalem city busstop', 'vsp maddilapalem city bus station'],
  ['vsp airport', 'airport vsp', 'visakhapatnam international airport', 'visakhapatnam asr international airport'],
  ['rtc complex vsp', 'dwaraka bus station', 'dwaraka nagar'],
  ['railway station vsp', 'railway station-vsp', 'visakhapatnam railway station'],
  ['gopalapatnam', 'paathagopalapatnam'],
];

function normalizeStopName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function getHubGroupIndex(stopName: string): number {
  const norm = normalizeStopName(stopName);
  for (let i = 0; i < HUB_GROUPS.length; i += 1) {
    if (HUB_GROUPS[i].some((alias) => norm === alias)) {
      return i;
    }
  }
  return -1;
}

/**
 * Returns exact stop IDs plus same-hub variant stop IDs (e.g. Simhachalam Hill/Depot
 * when user picks Simhachalam) so direct APSRTC corridors are never missed.
 */
export function expandStopVariantIds(
  targetStop: NamedStopLike,
  allStops: NamedStopLike[]
): { exactId: string; variantIds: Set<string>; variantNameById: Map<string, string> } {
  const variantIds = new Set<string>([targetStop.id]);
  const variantNameById = new Map<string, string>([[targetStop.id, targetStop.name]]);
  const targetNorm = normalizeStopName(targetStop.name);
  const groupIdx = getHubGroupIndex(targetStop.name);

  for (const s of allStops) {
    if (s.id === targetStop.id) continue;
    const norm = normalizeStopName(s.name);
    if (norm === targetNorm) {
      variantIds.add(s.id);
      variantNameById.set(s.id, s.name);
    } else if (groupIdx >= 0 && getHubGroupIndex(s.name) === groupIdx) {
      variantIds.add(s.id);
      variantNameById.set(s.id, s.name);
    }
  }

  return { exactId: targetStop.id, variantIds, variantNameById };
}

export function stopNamesInSameHub(a: string, b: string): boolean {
  const na = normalizeStopName(a);
  const nb = normalizeStopName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ga = getHubGroupIndex(na);
  return ga >= 0 && ga === getHubGroupIndex(nb);
}

/**
 * Matches single-term queries (route code, name, stop) AND two-stop corridor queries
 * such as "Old Gajuwaka to Simhachalam", "Gajuwaka -> Simhachalam", or "Gajuwaka Simhachalam".
 */
export function matchesCorridorRouteQuery(
  route: {
    code: string;
    name: string;
    serviceType: string;
    stops: Array<{ name: string }>;
  },
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  const code = route.code.toLowerCase();
  const name = route.name.toLowerCase();
  const service = route.serviceType.toLowerCase();

  if (code.includes(q) || name.includes(q) || service.includes(q)) {
    return true;
  }
  if (matchesRouteAliasNumber(route, q)) {
    return true;
  }
  if (route.stops.some((s) => s.name.toLowerCase().includes(q))) {
    return true;
  }

  // Split explicit "A to B" / "A -> B" / "A - B" corridor queries
  const sepParts = q
    .split(/\s*(?:\bto\b|→|->|–|—|-)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);

  if (sepParts.length >= 2) {
    return sepParts.every((part) => {
      const partGroup = getHubGroupIndex(part);
      return (
        name.includes(part) ||
        route.stops.some((s) => {
          const sn = s.name.toLowerCase();
          return sn.includes(part) || (partGroup >= 0 && getHubGroupIndex(sn) === partGroup);
        })
      );
    });
  }

  // Multi-word AND matching across stop names / route name (e.g. "gajuwaka simhachalam")
  const tokens = q.split(/\s+/).filter((tok) => tok.length >= 2 && tok !== 'to' && tok !== 'bus');
  if (tokens.length >= 2) {
    return tokens.every(
      (tok) =>
        code.includes(tok) ||
        name.includes(tok) ||
        route.stops.some((s) => s.name.toLowerCase().includes(tok))
    );
  }

  return false;
}
