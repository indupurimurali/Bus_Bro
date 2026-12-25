import { Check, Crosshair, Share2, X } from 'lucide-react';
import { useState } from 'react';
import type { AppLanguage } from '../shared/i18n.ts';
import type { BusTelemetry } from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';
import { shareLiveTrip } from '../utils/shareTrip.ts';

interface SharedTripBannerProps {
  bus: BusTelemetry;
  destStopName?: string | null;
  lang: AppLanguage;
  isFollowing: boolean;
  onToggleFollow: () => void;
  onDismiss: () => void;
  onShareFeedback?: (msg: string) => void;
}

/**
 * Compact banner shown when a commuter opens a shared live bus tracking URL (?bus= / ?trackBus=).
 */
export function SharedTripBanner({
  bus,
  destStopName,
  lang,
  isFollowing,
  onToggleFollow,
  onDismiss,
  onShareFeedback,
}: SharedTripBannerProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const outcome = await shareLiveTrip({
      routeCode: bus.routeCode,
      busId: bus.id,
      stopName: bus.nextStopName || null,
      destStopName: destStopName || null,
      etaText: bus.etaSeconds !== null ? formatEta(bus.etaSeconds) : null,
      lang,
    });
    if (outcome === 'copied') {
      setCopied(true);
      onShareFeedback?.(lang === 'te' ? 'లైవ్ లింక్ కాపీ అయింది!' : 'Live trip link copied.');
      window.setTimeout(() => setCopied(false), 1800);
    } else if (outcome === 'shared') {
      onShareFeedback?.(lang === 'te' ? 'లైవ్ లింక్ షేర్ అయింది.' : 'Shared live trip link.');
    }
  };

  return (
    <div
      role="status"
      className="px-3 py-2 bg-slate-950 text-white border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs z-20"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold text-[10px] shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
          {lang === 'te' ? 'షేర్ ట్రిప్' : 'LIVE TRIP'}
        </span>
        <span className="font-mono font-bold text-red-400 shrink-0">{bus.routeCode}</span>
        <span className="font-mono text-slate-300 shrink-0">{bus.fleetNumber}</span>
        <span className="text-slate-400 truncate">
          {destStopName
            ? lang === 'te'
              ? `గమ్యం: ${destStopName}`
              : `To ${destStopName}`
            : bus.nextStopName
              ? lang === 'te'
                ? `తర్వాత: ${bus.nextStopName}`
                : `Next: ${bus.nextStopName}`
              : ''}
          {bus.etaSeconds !== null ? ` · ${formatEta(bus.etaSeconds)}` : ''}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleFollow}
          className={`min-h-[28px] inline-flex items-center gap-1 px-2 rounded-md border text-[11px] font-semibold cursor-pointer transition-colors ${
            isFollowing
              ? 'bg-red-600 border-red-500 text-white'
              : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
          }`}
        >
          <Crosshair className="w-3 h-3" />
          {isFollowing ? (lang === 'te' ? 'లాక్ అయింది' : 'Following') : lang === 'te' ? 'లాక్' : 'Follow'}
        </button>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="min-h-[28px] inline-flex items-center gap-1 px-2 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Share2 className="w-3 h-3" />}
          {copied ? (lang === 'te' ? 'కాపీ అయింది' : 'Copied') : lang === 'te' ? 'షేర్' : 'Share'}
        </button>

        <button
          type="button"
          onClick={onDismiss}
          aria-label={lang === 'te' ? 'బ్యానర్ మూసివేయండి' : 'Dismiss shared trip banner'}
          className="min-h-[28px] w-7 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
