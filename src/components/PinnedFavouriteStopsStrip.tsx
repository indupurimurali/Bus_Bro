import { useMemo } from 'react';
import { ArrowRight, MapPin, Star, X } from 'lucide-react';
import type { AppLanguage } from '../shared/i18n.ts';
import { buildPinnedStopSummaries } from '../shared/pinnedStops.ts';
import type { BusStop, BusTelemetry } from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';

interface PinnedFavouriteStopsStripProps {
  stops: BusStop[];
  favouriteStopIds: string[];
  buses: BusTelemetry[];
  lang: AppLanguage;
  showEmptyHint?: boolean;
  onLocateStop: (stop: BusStop) => void;
  onToggleFavouriteStop?: (stopId: string) => void;
}

export function PinnedFavouriteStopsStrip({
  stops,
  favouriteStopIds,
  buses,
  lang,
  showEmptyHint = false,
  onLocateStop,
  onToggleFavouriteStop,
}: PinnedFavouriteStopsStripProps) {
  const summaries = useMemo(
    () => buildPinnedStopSummaries(stops, favouriteStopIds, buses, 3),
    [stops, favouriteStopIds, buses]
  );

  if (summaries.length === 0) {
    if (!showEmptyHint) return null;
    return (
      <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 text-xs text-amber-950 dark:text-amber-100">
        <Star className="w-4 h-4 text-amber-500 shrink-0" />
        <span>
          {lang === 'te'
            ? 'రోజూ ఎక్కే స్టాప్‌లను స్టార్ చేయండి — వాటి తదుపరి 3 బస్సుల సమయాలు ఇక్కడ కనిపిస్తాయి.'
            : 'Star your daily Vizag stops below to pin a live next-3-buses arrival strip here.'}
        </span>
      </div>
    );
  }

  return (
    <div
      aria-label={lang === 'te' ? 'పిన్ చేసిన ఇష్టమైన స్టాప్‌లు' : 'Pinned favourite stops'}
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-display text-sm font-bold text-slate-950 dark:text-white">
          <Star className="w-4 h-4 text-amber-500 fill-amber-500 shrink-0" />
          {lang === 'te' ? 'పిన్ చేసిన ఇష్టమైన స్టాప్‌లు' : 'Pinned Favourite Stops'}
          <span className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
            ({summaries.length})
          </span>
        </h2>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">
          {lang === 'te' ? 'తదుపరి 3 బస్సులు · ట్యాప్ చేసి చూడండి' : 'Next 3 arrivals · Tap for board'}
        </span>
      </div>

      <div className="flex sm:grid sm:grid-cols-2 lg:grid-cols-3 gap-3 overflow-x-auto sm:overflow-visible pb-1 -mx-1 px-1 snap-x snap-mandatory">
        {summaries.map(({ stop, nextArrivals }) => (
          <div
            key={stop.id}
            className="min-w-[260px] sm:min-w-0 snap-start bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 hover:border-red-300 dark:hover:border-red-700/70 rounded-2xl p-3.5 transition-colors flex flex-col gap-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => onLocateStop(stop)}
                className="min-w-0 text-left group cursor-pointer flex-1"
              >
                <p className="font-display text-sm font-bold text-slate-950 dark:text-white group-hover:text-red-600 dark:group-hover:text-red-400 truncate transition-colors">
                  {stop.name}
                </p>
                <p className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {stop.code || stop.id}
                </p>
              </button>
              {onToggleFavouriteStop && (
                <button
                  type="button"
                  onClick={() => onToggleFavouriteStop(stop.id)}
                  aria-label={
                    lang === 'te'
                      ? `${stop.name} ను పిన్ తొలగించు`
                      : `Unpin ${stop.name}`
                  }
                  title={lang === 'te' ? 'పిన్ తొలగించు' : 'Unpin stop'}
                  className="w-9 h-9 -mr-1 -mt-1 flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {nextArrivals.length === 0 ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 py-1.5">
                {lang === 'te'
                  ? 'ప్రస్తుతం దగ్గరలో బస్సులు లేవు.'
                  : 'No buses approaching right now.'}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {nextArrivals.map((arr) => (
                  <li
                    key={`${stop.id}:${arr.busId}`}
                    className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg bg-slate-50 dark:bg-slate-900/70"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        aria-hidden="true"
                        className="w-1 h-4 rounded-sm shrink-0"
                        style={{ backgroundColor: arr.routeColor }}
                      />
                      <span className="font-mono font-bold text-slate-950 dark:text-white shrink-0">
                        {arr.routeCode}
                      </span>
                      <span className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                        {arr.destination}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[10px] font-semibold ${
                          arr.isLive
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {arr.isLive
                          ? lang === 'te'
                            ? 'లైవ్'
                            : 'Live'
                          : lang === 'te'
                            ? 'షెడ్యూల్'
                            : 'Sched'}
                      </span>
                      <span className="font-mono font-bold tabular-nums text-slate-950 dark:text-white">
                        {arr.etaSeconds <= 45
                          ? lang === 'te'
                            ? 'వస్తోంది'
                            : 'Due'
                          : formatEta(arr.etaSeconds)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <button
              type="button"
              onClick={() => onLocateStop(stop)}
              className="mt-auto pt-1 flex items-center justify-between text-[11px] font-semibold text-red-700 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                {lang === 'te' ? 'సమయాలు & మ్యాప్' : 'Arrivals & Map'}
              </span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
