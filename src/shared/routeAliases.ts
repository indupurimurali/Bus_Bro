/**
 * Corridor-level Vizag APSRTC local bus-number hints & readable nicknames.
 * Upstream GTFS feeds expose depot codes (e.g. BB07, DS31, J082) rather than
 * familiar city bus numbers; these hints match by corridor endpoints/stops so
 * riders can search and recognize major Vizag corridors quickly.
 */
import { stopNamesInSameHub } from './stopMatch.ts';

export interface CorridorAliasRule {
  id: string;
  hubA: string;
  hubB: string;
  popularNumbers: string[];
  label: string;
  labelTe: string;
}

const CORRIDOR_ALIAS_RULES: CorridorAliasRule[] = [
  {
    id: 'gajuwaka-simhachalam',
    hubA: 'old gajuwaka',
    hubB: 'simhachalam',
    popularNumbers: ['38', '60', '68', '60C', '38H'],
    label: 'Gajuwaka ↔ Simhachalam',
    labelTe: 'గాజువాక ↔ సింహాచలం',
  },
  {
    id: 'rtc-gajuwaka',
    hubA: 'rtc complex vsp',
    hubB: 'old gajuwaka',
    popularNumbers: ['400', '38', '400N', '400K'],
    label: 'RTC Complex ↔ Gajuwaka',
    labelTe: 'RTC కాంప్లెక్స్ ↔ గాజువాక',
  },
  {
    id: 'rtc-simhachalam',
    hubA: 'rtc complex vsp',
    hubB: 'simhachalam',
    popularNumbers: ['28', '28A', '28K', '60'],
    label: 'RTC Complex ↔ Simhachalam',
    labelTe: 'RTC కాంప్లెక్స్ ↔ సింహాచలం',
  },
  {
    id: 'rtc-bheemili',
    hubA: 'rtc complex vsp',
    hubB: 'bheemili',
    popularNumbers: ['900', '900K', '900T'],
    label: 'Beach Road ↔ Bheemili',
    labelTe: 'బీచ్ రోడ్ ↔ భీమిలి',
  },
  {
    id: 'rtc-tagarapuvalasa',
    hubA: 'rtc complex vsp',
    hubB: 'tagarapuvalasa',
    popularNumbers: ['222', '222V', '111'],
    label: 'RTC Complex ↔ Tagarapuvalasa',
    labelTe: 'RTC కాంప్లెక్స్ ↔ తగరపువలస',
  },
  {
    id: 'maddilapalem-gajuwaka',
    hubA: 'maddilapalem',
    hubB: 'old gajuwaka',
    popularNumbers: ['500', '400M', '38M'],
    label: 'Maddilapalem ↔ Gajuwaka',
    labelTe: 'మద్దిలపాలెం ↔ గాజువాక',
  },
  {
    id: 'rtc-airport',
    hubA: 'rtc complex vsp',
    hubB: 'vsp airport',
    popularNumbers: ['38', '400', '10K'],
    label: 'RTC Complex ↔ Airport',
    labelTe: 'RTC కాంప్లెక్స్ ↔ విమానాశ్రయం',
  },
  {
    id: 'railway-kurmannapalem',
    hubA: 'railway station vsp',
    hubB: 'kurmannapalem',
    popularNumbers: ['38', '400', '541'],
    label: 'Railway Stn ↔ Kurmannapalem',
    labelTe: 'రైల్వే స్టేషన్ ↔ కూర్మన్నపాలెం',
  },
  {
    id: 'maddilapalem-pendurthi',
    hubA: 'maddilapalem',
    hubB: 'pendurthi',
    popularNumbers: ['28', '541', '68'],
    label: 'Maddilapalem ↔ Pendurthi',
    labelTe: 'మద్దిలపాలెం ↔ పెందుర్తి',
  },
  {
    id: 'rtc-rkbeach',
    hubA: 'rtc complex vsp',
    hubB: 'rk beach',
    popularNumbers: ['10', '10K', '900'],
    label: 'RTC Complex ↔ RK Beach',
    labelTe: 'RTC కాంప్లెక్స్ ↔ RK బీచ్',
  },
  {
    id: 'nad-simhachalam',
    hubA: 'nad x road',
    hubB: 'simhachalam',
    popularNumbers: ['28', '60', '541'],
    label: 'NAD X Road ↔ Simhachalam',
    labelTe: 'NAD జంక్షన్ ↔ సింహాచలం',
  },
  {
    id: 'gajuwaka-kurmannapalem',
    hubA: 'old gajuwaka',
    hubB: 'kurmannapalem',
    popularNumbers: ['400', '38', '600'],
    label: 'Gajuwaka ↔ Kurmannapalem',
    labelTe: 'గాజువాక ↔ కూర్మన్నపాలెం',
  },
];

function routeTouchesHub(
  route: { origin?: string; destination?: string; name?: string; stops?: Array<{ name: string }> },
  hubKey: string
): boolean {
  const candidates: string[] = [];
  if (route.origin) candidates.push(route.origin);
  if (route.destination) candidates.push(route.destination);
  if (route.name) candidates.push(route.name);
  if (route.stops) {
    for (const s of route.stops) {
      candidates.push(s.name);
    }
  }
  const keyLow = hubKey.toLowerCase();
  return candidates.some((name) => {
    const low = name.toLowerCase();
    return low.includes(keyLow) || stopNamesInSameHub(low, keyLow);
  });
}

export interface RouteAliasMatch {
  popularNumbers: string[];
  label: string;
  labelTe: string;
}

export function getRouteCorridorAlias(route: {
  origin?: string;
  destination?: string;
  name?: string;
  stops?: Array<{ name: string }>;
}): RouteAliasMatch | null {
  for (const rule of CORRIDOR_ALIAS_RULES) {
    if (routeTouchesHub(route, rule.hubA) && routeTouchesHub(route, rule.hubB)) {
      return {
        popularNumbers: rule.popularNumbers,
        label: rule.label,
        labelTe: rule.labelTe,
      };
    }
  }
  return null;
}

/**
 * Returns true if the search token matches any popular Vizag bus-number hint
 * associated with this corridor (e.g. searching "38", "60", "900K", "541").
 */
export function matchesRouteAliasNumber(
  route: {
    origin?: string;
    destination?: string;
    name?: string;
    stops?: Array<{ name: string }>;
  },
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase().replace(/^route\s+/, '');
  if (!q || !/^\d{2,3}[a-z]?$/i.test(q)) return false;
  const alias = getRouteCorridorAlias(route);
  if (!alias) return false;
  return alias.popularNumbers.some((num) => num.toLowerCase() === q || num.toLowerCase().startsWith(q));
}
