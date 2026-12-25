import type { AppLanguage } from './i18n.ts';
import { buildPinnedStopSummaries } from './pinnedStops.ts';
import { getVizagTrafficPeriod } from './rushHourPrediction.ts';
import type { BusStop, BusTelemetry, FeedMeta, ServiceAlert } from './types.ts';

export interface CommuteBriefingInput {
  lang: AppLanguage;
  buses: BusTelemetry[];
  stops: BusStop[];
  favouriteStopIds: string[];
  alerts: ServiceAlert[];
  feed: FeedMeta;
  nowMs?: number;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function formatShortEtaEn(etaSec: number): string {
  if (etaSec <= 45) return 'arriving now';
  const mins = Math.max(1, Math.round(etaSec / 60));
  return mins === 1 ? 'in 1 minute' : `in ${mins} minutes`;
}

function formatShortEtaTe(etaSec: number): string {
  if (etaSec <= 45) return 'ఇప్పుడే వస్తోంది';
  const mins = Math.max(1, Math.round(etaSec / 60));
  return mins === 1 ? 'ఒక నిమిషంలో' : `${mins} నిమిషాల్లో`;
}

/**
 * Generates a concise spoken commute briefing for Visakhapatnam APSRTC riders
 * in English or Telugu, combining feed status, IST traffic period, pinned favourite
 * stops' next bus ETAs, and active disruptions.
 */
export function buildCommuteBriefingText(input: CommuteBriefingInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const istHour = new Date(nowMs + IST_OFFSET_MS).getUTCHours();
  const traffic = getVizagTrafficPeriod(nowMs);
  const activeAlerts = input.alerts.filter((a) => a.active);
  const isScheduled = Boolean(input.feed.isScheduledFallback) || (!input.feed.isFresh && input.buses.every((b) => b.dataSource === 'scheduled') && input.buses.length > 0);
  const liveCount = input.buses.filter((b) => b.dataSource === 'live').length;
  const pinnedSummaries = buildPinnedStopSummaries(input.stops, input.favouriteStopIds, input.buses, 1).slice(0, 2);

  if (input.lang === 'te') {
    const greeting =
      istHour < 12 ? 'శుభోదయం' : istHour < 17 ? 'శుభ మధ్యాహ్నం' : 'శుభ సాయంత్రం';
    const parts: string[] = [`${greeting}. వైజాగ్ బస్ బ్రో ప్రయాణ సమాచారం.`];

    if (isScheduled) {
      parts.push(
        `ప్రస్తుతం లైవ్ GPS ఆలస్యంగా ఉంది. ${input.buses.length} షెడ్యూల్డ్ బస్సుల సమాచారం అందుబాటులో ఉంది.`
      );
    } else if (liveCount === 1) {
      parts.push('ప్రస్తుతం 1 లైవ్ బస్సు నడుస్తోంది.');
    } else if (liveCount > 1) {
      parts.push(`ప్రస్తుతం ${liveCount} లైవ్ బస్సులు నడుస్తున్నాయి.`);
    } else {
      parts.push('ప్రస్తుతం వైజాగ్ బస్సుల సమాచారం అప్‌డేట్ అవుతోంది.');
    }

    parts.push(`ట్రాఫిక్ స్థితి: ${traffic.labelTe}.`);

    for (const entry of pinnedSummaries) {
      const next = entry.nextArrivals[0];
      if (next) {
        parts.push(
          `${entry.stop.name} వద్ద రూట్ ${next.routeCode} బస్సు ${formatShortEtaTe(next.etaSeconds)}.`
        );
      } else {
        parts.push(`${entry.stop.name} వద్ద ప్రస్తుతం దగ్గరలో బస్సులు లేవు.`);
      }
    }

    if (activeAlerts.length === 1) {
      parts.push('1 సర్వీస్ అలర్ట్ ఉంది.');
    } else if (activeAlerts.length > 1) {
      parts.push(`${activeAlerts.length} సర్వీస్ అలర్ట్లు ఉన్నాయి.`);
    } else {
      parts.push('ప్రస్తుతం ఎలాంటి రూట్ అంతరాయాలు లేవు.');
    }

    return parts.join(' ');
  }

  const greeting =
    istHour < 12 ? 'Good morning' : istHour < 17 ? 'Good afternoon' : 'Good evening';
  const parts: string[] = [`${greeting}. Here is your Vizag commute update.`];

  if (isScheduled) {
    parts.push(
      `Live APSRTC GPS is currently delayed, so ${input.buses.length} scheduled IST timetable ${input.buses.length === 1 ? 'bus is' : 'buses are'} shown.`
    );
  } else if (liveCount === 1) {
    parts.push('1 live Vizag bus is currently tracked.');
  } else if (liveCount > 1) {
    parts.push(`${liveCount} live Vizag buses are currently tracked.`);
  } else {
    parts.push('Live Vizag bus positions are currently refreshing.');
  }

  parts.push(`Traffic outlook: ${traffic.labelEn}.`);

  for (const entry of pinnedSummaries) {
    const next = entry.nextArrivals[0];
    if (next) {
      parts.push(
        `At ${entry.stop.name}, Route ${next.routeCode} is ${formatShortEtaEn(next.etaSeconds)}.`
      );
    } else {
      parts.push(`At ${entry.stop.name}, no buses are approaching right now.`);
    }
  }

  if (activeAlerts.length === 1) {
    parts.push(`There is 1 active alert: Route ${activeAlerts[0].routeCode}.`);
  } else if (activeAlerts.length > 1) {
    parts.push(`There are ${activeAlerts.length} active route alerts.`);
  } else {
    parts.push('No active route disruptions.');
  }

  return parts.join(' ');
}
