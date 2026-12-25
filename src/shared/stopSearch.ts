import type { BusStop, BusTelemetry, TransitRoute } from './types.ts';
import { stopNamesInSameHub } from './stopMatch.ts';

/**
 * Telugu script and common phonetic/abbreviation aliases for major
 * Visakhapatnam (Vizag) APSRTC stops and corridors.
 */
const VIZAG_ALIAS_GROUPS: ReadonlyArray<{
  canonicalTokens: string[];
  aliases: string[];
}> = [
  {
    canonicalTokens: ['rtc complex', 'dwaraka'],
    aliases: ['rtc', 'rtc complex', 'dwaraka', 'dwaraka nagar', 'dwarka', 'bus stand', 'ఆర్టీసీ', 'ఆర్టిసి', 'ద్వారక', 'బస్ స్టాండ్'],
  },
  {
    canonicalTokens: ['gajuwaka'],
    aliases: ['gajuwaka', 'gajuvaka', 'gajwaka', 'old gajuwaka', 'new gajuwaka', 'గాజువాక', 'గజువాక'],
  },
  {
    canonicalTokens: ['nad'],
    aliases: ['nad', 'nad junction', 'nad x road', 'నాద్', 'ఎన్ఏడీ'],
  },
  {
    canonicalTokens: ['maddilapalem'],
    aliases: ['maddilapalem', 'madilapalem', 'maddilaplem', 'మద్దిలపాలెం'],
  },
  {
    canonicalTokens: ['madhurawada'],
    aliases: ['madhurawada', 'madurwada', 'madhurvada', 'మధురవాడ'],
  },
  {
    canonicalTokens: ['simhachalam'],
    aliases: ['simhachalam', 'simhachalm', 'simachalam', 'temple', 'సింహాచలం'],
  },
  {
    canonicalTokens: ['rk beach', 'ramakrishna beach', 'beach'],
    aliases: ['rk beach', 'beech', 'beach road', 'rama krishna beach', 'బీచ్', 'ఆర్కే బీచ్'],
  },
  {
    canonicalTokens: ['kgh', 'king george'],
    aliases: ['kgh', 'king george hospital', 'hospital', 'కేజీహెచ్', 'కెజిహెచ్', 'ఆసుపత్రి'],
  },
  {
    canonicalTokens: ['jagadamba'],
    aliases: ['jagadamba', 'jagadambha', 'jagadamba junction', 'జగదాంబ'],
  },
  {
    canonicalTokens: ['railway station', 'vizag station', 'visakhapatnam station'],
    aliases: ['railway', 'station', 'railway station', 'train', 'రైల్వే స్టేషన్', 'స్టేషన్'],
  },
  {
    canonicalTokens: ['kurmannapalem'],
    aliases: ['kurmannapalem', 'kurmanapalem', 'kurmanpalem', 'కూర్మన్నపాలెం'],
  },
  {
    canonicalTokens: ['steel plant', 'ukkunaagaram', 'ukkunagaram'],
    aliases: ['steel plant', 'steelplant', 'vsp', 'ukkunagaram', 'స్టీల్ ప్లాంట్', 'ఉక్కునగరం'],
  },
  {
    canonicalTokens: ['anakapalle', 'anakapalli'],
    aliases: ['anakapalle', 'anakapalli', 'anakapally', 'అనకాపల్లి'],
  },
  {
    canonicalTokens: ['pendurthi', 'pendurty'],
    aliases: ['pendurthi', 'pendurty', 'pendurti', 'పెందుర్తి'],
  },
  {
    canonicalTokens: ['bheemili', 'bheemunipatnam'],
    aliases: ['bheemili', 'bheemli', 'bheemunipatnam', 'bhimili', 'భీమిలి', 'భీమునిపట్నం'],
  },
  {
    canonicalTokens: ['anandapuram'],
    aliases: ['anandapuram', 'anandpuram', 'ఆనందపురం'],
  },
  {
    canonicalTokens: ['gopalapatnam'],
    aliases: ['gopalapatnam', 'gopalpatnam', 'గోపాలపట్నం'],
  },
  {
    canonicalTokens: ['kancharapalem'],
    aliases: ['kancharapalem', 'kancharpalem', 'కంచరపాలెం'],
  },
  {
    canonicalTokens: ['marripalem'],
    aliases: ['marripalem', 'maripalem', 'మర్రిపాలెం'],
  },
  {
    canonicalTokens: ['akkayyapalem'],
    aliases: ['akkayyapalem', 'akkayapalem', 'అక్కయ్యపాలెం'],
  },
  {
    canonicalTokens: ['seethammadhara'],
    aliases: ['seethammadhara', 'sithammadhara', 'seetammadhara', 'సీతమ్మధార'],
  },
  {
    canonicalTokens: ['mvp', 'mvp colony'],
    aliases: ['mvp', 'mvp colony', 'ఎంవీపీ', 'ఎంవిపి'],
  },
  {
    canonicalTokens: ['rushikonda'],
    aliases: ['rushikonda', 'rishikonda', 'రుషికొండ'],
  },
  {
    canonicalTokens: ['tagarapuvalasa'],
    aliases: ['tagarapuvalasa', 'tagarpuvalasa', 'తగరపువలస'],
  },
  {
    canonicalTokens: ['airport'],
    aliases: ['airport', 'vizag airport', 'ఎయిర్‌పోర్ట్', 'విమానాశ్రయం'],
  },
  {
    canonicalTokens: ['siripuram'],
    aliases: ['siripuram', 'sirpuram', 'సిరిపురం'],
  },
  {
    canonicalTokens: ['scindia'],
    aliases: ['scindia', 'sindia', 'స్కిందియా'],
  },
  {
    canonicalTokens: ['duvvada'],
    aliases: ['duvvada', 'duvada', 'దువ్వాడ'],
  },
  {
    canonicalTokens: ['sabbavaram'],
    aliases: ['sabbavaram', 'sabavaram', 'సబ్బవరం'],
  },
];

function normalizeSearchText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[.,/\\\-_()]+/g, ' ')
    .replace(/\s+/g, ' ');
}

/**
 * Expands a Telugu or phonetic/misspelled Vizag search query into canonical
 * English stop tokens to match against APSRTC stop and route names.
 */
export function expandVizagSearchTerms(rawQuery: string): string[] {
  const normalized = normalizeSearchText(rawQuery);
  if (!normalized) return [];

  const terms = new Set<string>([normalized]);
  for (const group of VIZAG_ALIAS_GROUPS) {
    const hitsAlias = group.aliases.some((alias) => {
      const a = normalizeSearchText(alias);
      return a.length > 0 && (normalized.includes(a) || a.includes(normalized) && normalized.length >= 3);
    });
    if (hitsAlias) {
      for (const token of group.canonicalTokens) {
        terms.add(token);
      }
    }
  }
  return Array.from(terms);
}

/**
 * Matches a bus stop against English, phonetic, misspelled, or Telugu queries.
 */
export function matchesStopQuery(stop: Pick<BusStop, 'id' | 'name' | 'code'>, rawQuery: string): boolean {
  const terms = expandVizagSearchTerms(rawQuery);
  if (terms.length === 0) return true;
  const hay = normalizeSearchText(`${stop.name} ${stop.id} ${stop.code}`);
  return terms.some((term) => hay.includes(term));
}

/**
 * Matches a route against route code, endpoints, or Telugu/phonetic stop aliases.
 */
export function matchesRouteQueryWithAliases(route: TransitRoute, rawQuery: string): boolean {
  const terms = expandVizagSearchTerms(rawQuery);
  if (terms.length === 0) return true;
  const hay = normalizeSearchText(
    `${route.code} ${route.name} ${route.origin} ${route.destination} ${route.stops.map((s) => s.name).join(' ')}`
  );
  return terms.some((term) => hay.includes(term));
}

export interface AlternativeRouteSuggestion {
  routeId: string;
  routeCode: string;
  routeName: string;
  sharedStops: number;
  liveBusCount: number;
  avgDelayMinutes: number;
  recommendedBusId?: string;
}

/**
 * Finds active parallel/overlapping Vizag corridors that riders can switch to
 * when a service alert flags delays or disruptions on a route.
 */
export function findAlternativeRoutes(
  delayedRoute: TransitRoute | null | undefined,
  allRoutes: TransitRoute[],
  buses: BusTelemetry[],
  maxResults = 2
): AlternativeRouteSuggestion[] {
  if (!delayedRoute || allRoutes.length === 0) return [];

  const targetStopNames = delayedRoute.stops.map((s) => s.name.trim().toLowerCase()).filter(Boolean);
  const targetStopIds = new Set(delayedRoute.stops.map((s) => s.id));
  const targetOrigin = delayedRoute.origin;
  const targetDest = delayedRoute.destination;

  const busesByRoute = new Map<string, BusTelemetry[]>();
  for (const bus of buses) {
    const arr = busesByRoute.get(bus.routeId);
    if (arr) arr.push(bus);
    else busesByRoute.set(bus.routeId, [bus]);
  }

  const scored: AlternativeRouteSuggestion[] = [];

  for (const candidate of allRoutes) {
    if (candidate.id === delayedRoute.id || candidate.code === delayedRoute.code) continue;

    let sharedStops = 0;
    for (const stop of candidate.stops) {
      if (targetStopIds.has(stop.id)) {
        sharedStops += 1;
        continue;
      }
      const lower = stop.name.trim().toLowerCase();
      if (targetStopNames.includes(lower)) {
        sharedStops += 1;
      }
    }

    const sameCorridorEndpoints =
      (stopNamesInSameHub(candidate.origin, targetOrigin) &&
        stopNamesInSameHub(candidate.destination, targetDest)) ||
      (stopNamesInSameHub(candidate.origin, targetDest) &&
        stopNamesInSameHub(candidate.destination, targetOrigin));

    if (sharedStops < 2 && !sameCorridorEndpoints) continue;

    const routeBuses = busesByRoute.get(candidate.id) ?? [];
    const liveBuses = routeBuses.filter((b) => b.dataSource === 'live');
    if (routeBuses.length === 0) continue;

    const avgDelay =
      routeBuses.reduce((sum, b) => sum + Math.max(0, b.delayMinutes), 0) / routeBuses.length;
    const healthiestBus = [...routeBuses].sort(
      (a, b) =>
        (b.dataSource === 'live' ? 1 : 0) - (a.dataSource === 'live' ? 1 : 0) ||
        a.delayMinutes - b.delayMinutes
    )[0];

    scored.push({
      routeId: candidate.id,
      routeCode: candidate.code,
      routeName: candidate.name,
      sharedStops: Math.max(sharedStops, sameCorridorEndpoints ? 2 : 0),
      liveBusCount: liveBuses.length,
      avgDelayMinutes: Math.round(avgDelay),
      recommendedBusId: healthiestBus?.id,
    });
  }

  return scored
    .sort((a, b) => {
      // Prefer live buses, lower delay, and more overlapping stops
      if ((b.liveBusCount > 0 ? 1 : 0) !== (a.liveBusCount > 0 ? 1 : 0)) {
        return (b.liveBusCount > 0 ? 1 : 0) - (a.liveBusCount > 0 ? 1 : 0);
      }
      if (a.avgDelayMinutes !== b.avgDelayMinutes) {
        return a.avgDelayMinutes - b.avgDelayMinutes;
      }
      return b.sharedStops - a.sharedStops;
    })
    .slice(0, maxResults);
}
