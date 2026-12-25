import type { AppLanguage } from '../shared/i18n.ts';

export interface ShareTripPayload {
  routeCode: string;
  busId?: string | null;
  stopName?: string | null;
  destStopName?: string | null;
  etaText?: string | null;
  lang?: AppLanguage;
}

/**
 * Generates a shareable BUS_BRO live link and invokes the Web Share API when available,
 * falling back cleanly to the clipboard. Returns 'shared' | 'copied' | 'failed'.
 */
export async function shareLiveTrip(payload: ShareTripPayload): Promise<'shared' | 'copied' | 'failed'> {
  if (typeof window === 'undefined') return 'failed';

  const url = new URL(window.location.href);
  url.searchParams.set('route', payload.routeCode);
  url.searchParams.set('shared', '1');
  if (payload.busId) {
    url.searchParams.set('bus', payload.busId);
  } else {
    url.searchParams.delete('bus');
  }
  if (payload.destStopName) {
    url.searchParams.set('dest', payload.destStopName);
  } else {
    url.searchParams.delete('dest');
  }

  const shareUrl = url.toString();
  const isTe = payload.lang === 'te';
  const parts: string[] = [
    isTe
      ? `వైజాగ్ APSRTC బస్సు ${payload.routeCode} లైవ్ ట్రాకింగ్`
      : `Live tracking Vizag APSRTC Route ${payload.routeCode}`,
  ];
  if (payload.stopName && payload.etaText) {
    parts.push(
      isTe
        ? `${payload.stopName} వద్ద ETA: ${payload.etaText}`
        : `ETA at ${payload.stopName}: ${payload.etaText}`
    );
  } else if (payload.stopName) {
    parts.push(isTe ? `స్టాప్: ${payload.stopName}` : `Stop: ${payload.stopName}`);
  }
  const text = `${parts.join(' · ')}\n${shareUrl}`;

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: `BUS_BRO · Route ${payload.routeCode}`,
        text: parts.join(' · '),
        url: shareUrl,
      });
      return 'shared';
    } catch {
      // User dismissed or share API blocked in iframe — fall through to clipboard copy
    }
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    // Ignore clipboard error
  }

  return 'failed';
}
