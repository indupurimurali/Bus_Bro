import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Download, Link2, MessageCircle, Printer, Share2, X } from 'lucide-react';
import { estimateVizagBusFare } from '../shared/fareEstimator.ts';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { getRouteCorridorAlias } from '../shared/routeAliases.ts';
import { buildRouteTimetable } from '../shared/timetable.ts';
import type { TransitRoute } from '../shared/types.ts';
import { shareLiveTrip } from '../utils/shareTrip.ts';

interface QrTimetableCardProps {
  route: TransitRoute | null;
  lang: AppLanguage;
  onClose: () => void;
}

export function QrTimetableCard({ route, lang, onClose }: QrTimetableCardProps) {
  const t = getStrings(lang);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [showAllStops, setShowAllStops] = useState(false);

  useEffect(() => {
    setShowAllStops(false);
    if (!route) return;
    let active = true;
    const url = new URL(window.location.href);
    url.searchParams.set('route', route.code);
    url.searchParams.delete('bus');
    QRCode.toDataURL(url.toString(), {
      width: 320,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (active) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [route]);

  useEffect(() => {
    if (!route) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, onClose]);

  if (!route) return null;

  const timetable = buildRouteTimetable({
    serviceType: route.serviceType,
    distanceKm: route.distanceKm,
    activeVehicleCount: route.activeVehicleCount,
  });
  const fare = estimateVizagBusFare(route.distanceKm);
  const alias = getRouteCorridorAlias(route);
  const keyStops =
    route.stops.length > 0
      ? [
          route.stops[0],
          ...(route.stops.length > 2 ? [route.stops[Math.floor(route.stops.length / 2)]] : []),
          ...(route.stops.length > 1 ? [route.stops[route.stops.length - 1]] : []),
        ]
      : [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Route ${route.code} QR timetable card`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4 print:static print:bg-white print:p-0 print:backdrop-blur-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden print:max-w-full print:shadow-none print:border-slate-300 print:text-slate-950 print:bg-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
              BUS_BRO · APSRTC Vizag
            </p>
            <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white truncate">
              Route {route.code} · {route.name}
            </h2>
            {alias && (
              <p className="text-[11px] font-medium text-teal-700 dark:text-teal-400">
                {lang === 'te' ? 'ప్రసిద్ధ నంబర్లు' : 'Also known as'}: {alias.popularNumbers.slice(0, 3).join(', ')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="min-h-[40px] min-w-[40px] rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer print:hidden"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row items-center gap-4">
            <div className="w-36 h-36 rounded-xl bg-white p-2 border border-slate-200 shrink-0 flex items-center justify-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR code to live track Route ${route.code}`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="w-28 h-28 bg-slate-100 animate-pulse rounded" />
              )}
            </div>

            <div className="min-w-0 flex-1 text-center sm:text-left space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <p className="font-semibold text-slate-900 dark:text-white">
                  {lang === 'te' ? 'లైవ్ బస్సు ట్రాక్ చేయడానికి స్కాన్ చేయండి' : 'Scan to track live on your phone'}
                </p>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold font-mono tabular-nums ${
                    route.activeVehicleCount > 0
                      ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/80'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      route.activeVehicleCount > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                    }`}
                  />
                  {route.activeVehicleCount}{' '}
                  {lang === 'te' ? 'లైవ్' : route.activeVehicleCount === 1 ? 'bus live' : 'buses live'}
                </span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                {route.serviceType} · {route.distanceKm.toFixed(1)} km · {route.stops.length}{' '}
                {t.stopsSegment.toLowerCase()}
              </p>
              <p className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                {t.estimatedFare}: ₹{fare.ordinary} / ₹{fare.metroExpress} / ₹{fare.ac}
              </p>
              <p className="text-[11px] text-teal-700 dark:text-teal-300 font-medium font-mono tabular-nums">
                {lang === 'te'
                  ? `రాయితీ (సాధారణ): విద్యార్థి ₹${fare.studentOrdinary} · సీనియర్ ₹${fare.seniorOrdinary}`
                  : `Concession (Ord): Student ₹${fare.studentOrdinary} · Senior ₹${fare.seniorOrdinary}`}
              </p>
              <p className="text-slate-500 dark:text-slate-400 font-mono">
                {t.firstBus}: {timetable.firstBus} · {t.lastBus}: {timetable.lastBus}
              </p>
              <p className="text-slate-500 dark:text-slate-400 font-mono">
                {t.frequency}: {timetable.peakFreqMin}–{timetable.offPeakFreqMin} min
              </p>
            </div>
          </div>

          {keyStops.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {showAllStops
                    ? lang === 'te'
                      ? `అన్ని స్టాప్‌లు (${route.stops.length})`
                      : `All Stops (${route.stops.length})`
                    : lang === 'te'
                      ? 'ముఖ్యమైన స్టాప్‌లు'
                      : 'Key Stops'}
                </p>
                {route.stops.length > 3 && (
                  <button
                    type="button"
                    onClick={() => setShowAllStops((prev) => !prev)}
                    className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer print:hidden"
                  >
                    {showAllStops
                      ? lang === 'te'
                        ? 'తక్కువ చూపు'
                        : 'Show key'
                      : lang === 'te'
                        ? `మొత్తం ${route.stops.length} చూపు`
                        : `Show all ${route.stops.length}`}
                  </button>
                )}
              </div>
              {showAllStops ? (
                <div className="max-h-28 overflow-y-auto pr-1 text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                  {route.stops.map((s) => s.name).join(' → ')}
                </div>
              ) : (
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate">
                  {keyStops.map((s) => s.name).join(' → ')}
                </p>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-2">
              {t.upcomingDepartures}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {timetable.upcomingDepartures.slice(0, 6).map((dep, idx) => (
                <span
                  key={`${dep}-${idx}`}
                  className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200"
                >
                  {dep}
                </span>
              ))}
            </div>
          </div>

          {copiedNotice && (
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 text-center">
              {copiedNotice}
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void shareLiveTrip({ routeCode: route.code, lang }).then((res) => {
                  if (res === 'copied') setCopiedNotice(lang === 'te' ? 'లింక్ కాపీ అయింది!' : 'Link copied!');
                  else if (res === 'shared') setCopiedNotice(lang === 'te' ? 'షేర్ చేయబడింది' : 'Shared!');
                });
              }}
              className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              {lang === 'te' ? 'షేర్' : 'Share'}
            </button>
            <button
              type="button"
              onClick={() => {
                const liveUrl = new URL(window.location.href);
                liveUrl.searchParams.set('route', route.code);
                liveUrl.searchParams.delete('bus');
                const aliasLine = alias
                  ? `\nAlso known as: ${alias.popularNumbers.slice(0, 3).join(', ')}`
                  : '';
                const summary = [
                  `BUS_BRO · APSRTC Vizag Route ${route.code} (${route.activeVehicleCount} live)`,
                  `${route.name}${aliasLine}`,
                  `First: ${timetable.firstBus} | Last: ${timetable.lastBus} | Every ${timetable.peakFreqMin}–${timetable.offPeakFreqMin} min`,
                  `Fare (est.): Ord ₹${fare.ordinary} / Metro ₹${fare.metroExpress} / AC ₹${fare.ac}`,
                  `Concession (Ord): Student ₹${fare.studentOrdinary} / Senior ₹${fare.seniorOrdinary}`,
                  `Live tracker: ${liveUrl.toString()}`,
                ].join('\n');
                navigator.clipboard
                  ?.writeText(summary)
                  .then(() =>
                    setCopiedNotice(
                      lang === 'te' ? 'సమయ పట్టిక కాపీ అయింది!' : 'Timetable text copied!'
                    )
                  )
                  .catch(() => {});
              }}
              className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              {lang === 'te' ? 'టెక్స్ట్' : 'Copy text'}
            </button>
            <button
              type="button"
              onClick={() => {
                const liveUrl = new URL(window.location.href);
                liveUrl.searchParams.set('route', route.code);
                liveUrl.searchParams.delete('bus');
                navigator.clipboard
                  ?.writeText(liveUrl.toString())
                  .then(() =>
                    setCopiedNotice(
                      lang === 'te' ? 'QR లింక్ కాపీ అయింది!' : 'Direct QR link copied!'
                    )
                  )
                  .catch(() => {});
              }}
              className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
              {lang === 'te' ? 'లింక్' : 'Copy link'}
            </button>
            <a
              href={(() => {
                const liveUrl = new URL(window.location.href);
                liveUrl.searchParams.set('route', route.code);
                liveUrl.searchParams.delete('bus');
                const msg = `BUS_BRO · APSRTC Vizag Route ${route.code} (${route.activeVehicleCount} live)\n${route.name}\nFirst: ${timetable.firstBus} | Last: ${timetable.lastBus} | Every ${timetable.peakFreqMin}–${timetable.offPeakFreqMin} min\nFare (est.): Ord ₹${fare.ordinary} / Metro ₹${fare.metroExpress} / AC ₹${fare.ac}\nLive map: ${liveUrl.toString()}`;
                return `https://wa.me/?text=${encodeURIComponent(msg)}`;
              })()}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 cursor-pointer"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              WhatsApp
            </a>
            {qrDataUrl && (
              <a
                href={qrDataUrl}
                download={`busbro-route-${route.code.toLowerCase()}.png`}
                className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                PNG
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[40px] px-4 inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            {t.printCard}
          </button>
        </div>
      </div>
    </div>
  );
}
