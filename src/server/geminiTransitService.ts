import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { BusStop, FleetSnapshot, GeminiTransitResponse } from '../shared/types.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please verify your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildLiveTransitContext(
  question: string,
  snapshot: FleetSnapshot,
  vizagStops: BusStop[]
): string {
  const tokens = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const matchingRoutes = snapshot.routes
    .filter((r) => {
      const hay = `${r.code} ${r.name} ${r.origin} ${r.destination} ${r.stops.map((s) => s.name).join(' ')}`.toLowerCase();
      return tokens.some((tok) => hay.includes(tok));
    })
    .slice(0, 12);

  const topActiveRoutes =
    matchingRoutes.length > 0
      ? matchingRoutes
      : snapshot.routes.filter((r) => r.activeVehicleCount > 0).slice(0, 12);

  const matchingBuses = snapshot.buses
    .filter((b) => {
      const hay = `${b.fleetNumber} ${b.routeCode} ${b.routeName} ${b.nextStopName}`.toLowerCase();
      return tokens.some((tok) => hay.includes(tok));
    })
    .slice(0, 12);

  const sampleBuses =
    matchingBuses.length > 0
      ? matchingBuses
      : snapshot.buses.filter((b) => b.upcomingStops.length > 0).slice(0, 10);

  const matchingStops = vizagStops
    .filter((s) => tokens.some((tok) => s.name.toLowerCase().includes(tok)))
    .slice(0, 10);

  const routeLines = topActiveRoutes
    .map(
      (r) =>
        `- Route ${r.code} (${r.name}): ${r.activeVehicleCount} live buses; stops: ${r.stops
          .slice(0, 6)
          .map((s) => s.name)
          .join(', ') || 'live corridor'}`
    )
    .join('\n');

  const busLines = sampleBuses
    .map((b) => {
      const etaMin = b.etaSeconds !== null ? `${Math.max(1, Math.round(b.etaSeconds / 60))}m` : 'n/a';
      const speed = b.speedKmh !== null ? `${b.speedKmh} km/h` : 'GPS';
      return `- ${b.fleetNumber} on Route ${b.routeCode} (${b.routeName}): next stop ${b.nextStopName} (ETA ${etaMin}), ${speed}, status: ${b.status}${b.delayMinutes > 0 ? ` (+${b.delayMinutes}m delay)` : ''}`;
    })
    .join('\n');

  const alertLines =
    snapshot.alerts.length > 0
      ? snapshot.alerts
          .slice(0, 6)
          .map((a) => `- [${a.severity.toUpperCase()}] Route ${a.routeCode}: ${a.title}`)
          .join('\n')
      : '- No active route delays over 15 minutes reported.';

  const stopLines =
    matchingStops.length > 0
      ? matchingStops.map((s) => `- ${s.name} (ID ${s.id})`).join('\n')
      : `- Total ${vizagStops.length} Visakhapatnam APSRTC stops indexed.`;

  return [
    `LIVE VISAKHAPATNAM APSRTC FEED SNAPSHOT (${snapshot.feed.lastCheckedIso}):`,
    `- Live buses in Vizag: ${snapshot.feed.vizagVehicleCount} (Statewide APSRTC feed: ${snapshot.feed.totalFeedVehicles})`,
    `- Feed freshness: ${snapshot.feed.isFresh ? 'Fresh (within 3 min)' : 'Stale / Checking'}`,
    `- Local routes indexed: ${snapshot.routes.length}`,
    '',
    'RELEVANT ROUTES:',
    routeLines || '- None matched directly.',
    '',
    'RELEVANT LIVE BUSES:',
    busLines || '- None matched directly.',
    '',
    'MATCHING VIZAG STOPS:',
    stopLines,
    '',
    'ACTIVE DELAYS & ADVISORIES:',
    alertLines,
  ].join('\n');
}

export async function askGeminiTransitAssistant(
  question: string,
  snapshot: FleetSnapshot,
  vizagStops: BusStop[]
): Promise<GeminiTransitResponse> {
  const cleanQuestion = question.trim().slice(0, 400);
  if (!cleanQuestion) {
    throw new Error('Please enter a question about Visakhapatnam buses, routes, or stops.');
  }

  const ai = createGeminiClient();
  const contextBlock = buildLiveTransitContext(cleanQuestion, snapshot, vizagStops);

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: `${contextBlock}\n\nCOMMUTER QUESTION:\n${cleanQuestion}`,
    config: {
      systemInstruction:
        'You are the BUS_BRO Visakhapatnam APSRTC live transit assistant. Answer concisely in plain, scannable text (3 to 6 short lines max, no markdown code blocks). Rely strictly on the live APSRTC feed data provided in the prompt for bus numbers, routes, ETAs, and delays; if a specific corridor has no live GPS vehicle in the snapshot, state that clearly and suggest checking the Routes & Stops directory or arming a 2-minute stop alert.',
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.LOW,
      },
    },
  });

  const answer = (response.text ?? '').trim();
  if (!answer) {
    throw new Error('Gemini returned an empty response. Please try asking again.');
  }

  return {
    answer,
    model: GEMINI_MODEL,
    liveContextCount: {
      vizagBuses: snapshot.feed.vizagVehicleCount,
      activeRoutes: snapshot.routes.filter((r) => r.activeVehicleCount > 0).length,
      alerts: snapshot.alerts.length,
    },
    generatedAt: new Date().toISOString(),
  };
}
