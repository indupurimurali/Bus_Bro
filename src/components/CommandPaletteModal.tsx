import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Bookmark,
  Bus,
  Compass,
  Languages,
  LayoutDashboard,
  Link2,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Moon,
  Navigation,
  RefreshCw,
  Route,
  Search,
  Sparkles,
  Sun,
  SunMedium,
  Type,
  X,
} from 'lucide-react';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import { getRouteCorridorAlias, matchesRouteAliasNumber } from '../shared/routeAliases.ts';
import type { SavedCommute } from '../shared/savedCommutes.ts';
import type { BusStop, BusTelemetry, LatLng, TransitRoute } from '../shared/types.ts';
import { formatEta } from '../utils/formatters.ts';
import {
  type VoiceSearchSession,
  isVoiceSearchSupported,
  startVoiceSearch,
} from '../utils/voiceSearch.ts';
import type { DashboardTab } from './TopNav.tsx';

export interface CommandPaletteHub {
  name: string;
  shortLabel: string;
  position: LatLng;
  zoom: number;
}

export const VIZAG_QUICK_HUBS: CommandPaletteHub[] = [
  { name: 'Dwaraka Bus Station (RTC Complex)', shortLabel: 'RTC Complex', position: { lat: 17.7252, lng: 83.3065 }, zoom: 15 },
  { name: 'Visakhapatnam Railway Station', shortLabel: 'Railway Station', position: { lat: 17.7219, lng: 83.2896 }, zoom: 15 },
  { name: 'NAD X Road Junction', shortLabel: 'NAD X Road', position: { lat: 17.7445, lng: 83.2323 }, zoom: 15 },
  { name: 'Simhachalam Hill / Depot', shortLabel: 'Simhachalam', position: { lat: 17.7664, lng: 83.2505 }, zoom: 14 },
  { name: 'Maddilapalem City Bus Station', shortLabel: 'Maddilapalem', position: { lat: 17.7376, lng: 83.3212 }, zoom: 15 },
  { name: 'Gajuwaka / Old Gajuwaka', shortLabel: 'Gajuwaka', position: { lat: 17.6889, lng: 83.2089 }, zoom: 14 },
  { name: 'Kurmannapalem Junction', shortLabel: 'Kurmannapalem', position: { lat: 17.6902, lng: 83.1642 }, zoom: 14 },
  { name: 'Visakhapatnam Airport', shortLabel: 'Airport', position: { lat: 17.7212, lng: 83.2245 }, zoom: 14 },
  { name: 'RK Beach / Beach Road', shortLabel: 'RK Beach', position: { lat: 17.7143, lng: 83.3236 }, zoom: 15 },
  { name: 'MVP Colony', shortLabel: 'MVP Colony', position: { lat: 17.7421, lng: 83.3372 }, zoom: 15 },
  { name: 'Bheemunipatnam (Bheemili)', shortLabel: 'Bheemili', position: { lat: 17.8902, lng: 83.4525 }, zoom: 14 },
];

interface CommandPaletteModalProps {
  isOpen: boolean;
  lang: AppLanguage;
  isDarkMode: boolean;
  sunlightMode: boolean;
  largeText: boolean;
  routes: TransitRoute[];
  stops: BusStop[];
  buses?: BusTelemetry[];
  savedCommutes?: SavedCommute[];
  onClose: () => void;
  onSelectTab: (tab: DashboardTab) => void;
  onJumpHub: (hub: CommandPaletteHub) => void;
  onTrackRoute: (routeId: string) => void;
  onSelectStop: (stop: BusStop) => void;
  onSelectBus?: (busId: string) => void;
  onSelectCommute?: (commute: SavedCommute) => void;
  onToggleLang: () => void;
  onToggleDarkMode: () => void;
  onToggleSunlightMode: () => void;
  onToggleLargeText: () => void;
  onRefreshFeed: () => void;
  onOpenNearMe?: () => void;
  onOpenAiAssistant?: () => void;
  onCopyShareLink?: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  badge?: string;
  badgeActive?: boolean;
  icon: typeof Search;
  keywords: string;
  onRun: () => void;
}

export function CommandPaletteModal({
  isOpen,
  lang,
  isDarkMode,
  sunlightMode,
  largeText,
  routes,
  stops,
  buses = [],
  savedCommutes = [],
  onClose,
  onSelectTab,
  onJumpHub,
  onTrackRoute,
  onSelectStop,
  onSelectBus,
  onSelectCommute,
  onToggleLang,
  onToggleDarkMode,
  onToggleSunlightMode,
  onToggleLargeText,
  onRefreshFeed,
  onOpenNearMe,
  onOpenAiAssistant,
  onCopyShareLink,
}: CommandPaletteModalProps) {
  const t = getStrings(lang);
  const [queryText, setQueryText] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [isListening, setIsListening] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const voiceSessionRef = useRef<VoiceSearchSession | null>(null);
  const micSupported = isVoiceSearchSupported();

  useEffect(() => {
    if (!isOpen) {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      setIsListening(false);
      return;
    }
    setQueryText('');
    setActiveIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(id);
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
    };
  }, [isOpen]);

  const handleToggleMic = () => {
    if (isListening) {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      setIsListening(false);
      return;
    }
    setIsListening(true);
    const session = startVoiceSearch({
      lang,
      onResult: (transcript) => {
        setQueryText(transcript);
        inputRef.current?.focus();
      },
      onError: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
      },
      onEnd: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
      },
    });
    if (!session) setIsListening(false);
    else voiceSessionRef.current = session;
  };

  const items = useMemo<PaletteItem[]>(() => {
    const closeAnd = (fn: () => void) => () => {
      onClose();
      fn();
    };

    const actionsGroup = lang === 'te' ? 'చర్యలు' : 'Actions';
    const shortcutLabel = (n: number) => (lang === 'te' ? `షార్ట్‌కట్: ${n}` : `Shortcut: ${n}`);

    const navItems: PaletteItem[] = [
      {
        id: 'tab-search',
        group: t.quickJump,
        label: lang === 'te' ? 'వెతకండి' : 'Search Buses',
        subtitle: shortcutLabel(1),
        icon: Search,
        keywords: 'search buses planner fare from to 1',
        onRun: closeAnd(() => onSelectTab('search')),
      },
      {
        id: 'tab-dashboard',
        group: t.quickJump,
        label: t.dashboard,
        subtitle: shortcutLabel(2),
        icon: LayoutDashboard,
        keywords: 'dashboard analytics kpi trends bunching 2',
        onRun: closeAnd(() => onSelectTab('dashboard')),
      },
      {
        id: 'tab-map',
        group: t.quickJump,
        label: t.liveMap,
        subtitle: shortcutLabel(3),
        icon: MapIcon,
        keywords: 'live map gps markers vizag 3',
        onRun: closeAnd(() => onSelectTab('map')),
      },
      {
        id: 'tab-navigate',
        group: t.quickJump,
        label: t.navigate,
        subtitle: shortcutLabel(4),
        icon: Navigation,
        keywords: 'follow bus navigate ride live alarm 4',
        onRun: closeAnd(() => onSelectTab('navigate')),
      },
      {
        id: 'tab-routes',
        group: t.quickJump,
        label: t.routesAndStops,
        subtitle: shortcutLabel(5),
        icon: Route,
        keywords: 'routes stops timetable qr 5',
        onRun: closeAnd(() => onSelectTab('routes')),
      },
      {
        id: 'tab-alerts',
        group: t.quickJump,
        label: t.alerts,
        subtitle: shortcutLabel(6),
        icon: Bell,
        keywords: 'alerts notifications advisories settings 6',
        onRun: closeAnd(() => onSelectTab('alerts')),
      },
    ];

    const actionItems: PaletteItem[] = [
      ...(onOpenNearMe
        ? [
            {
              id: 'act-near-me',
              group: actionsGroup,
              label: t.stopsNearMe,
              subtitle: lang === 'te' ? 'మీ దగ్గర ఉన్న బస్సు స్టాప్‌లు' : 'Find closest Vizag stops by GPS',
              icon: MapPin,
              keywords: 'stops near me gps walking closest location',
              onRun: closeAnd(onOpenNearMe),
            },
          ]
        : []),
      ...(onOpenAiAssistant
        ? [
            {
              id: 'act-ai',
              group: actionsGroup,
              label: lang === 'te' ? 'ట్రాన్సిట్ అసిస్టెంట్' : 'Transit Assistant',
              subtitle: lang === 'te' ? 'లైవ్ బస్సుల గురించి అడగండి' : 'Ask about live Vizag buses & delays',
              icon: Sparkles,
              keywords: 'assistant ai help question route delay',
              onRun: closeAnd(onOpenAiAssistant),
            },
          ]
        : []),
      ...(onCopyShareLink
        ? [
            {
              id: 'act-copy-link',
              group: actionsGroup,
              label: lang === 'te' ? 'యాప్ లింక్ కాపీ చేయండి' : 'Copy Share Link',
              subtitle: lang === 'te' ? 'ప్రస్తుత ట్రిప్/మ్యాప్ లింక్ కాపీ' : 'Copy current BUS_BRO view link',
              icon: Link2,
              keywords: 'copy share link url whatsapp',
              onRun: closeAnd(onCopyShareLink),
            },
          ]
        : []),
      {
        id: 'act-lang',
        group: actionsGroup,
        label: lang === 'en' ? 'Switch to Telugu (తెలుగు)' : 'Switch to English',
        icon: Languages,
        keywords: 'language telugu english translate voice',
        onRun: closeAnd(onToggleLang),
      },
      {
        id: 'act-dark',
        group: actionsGroup,
        label: isDarkMode ? t.lightMode : t.darkMode,
        icon: isDarkMode ? Sun : Moon,
        keywords: 'theme dark light mode night',
        onRun: closeAnd(onToggleDarkMode),
      },
      {
        id: 'act-sunlight',
        group: actionsGroup,
        label: sunlightMode
          ? lang === 'te'
            ? 'సన్‌లైట్ మోడ్ ఆఫ్ చేయండి'
            : 'Disable Sunlight Mode'
          : lang === 'te'
            ? `${t.sunlightMode} ఆన్ చేయండి`
            : `Enable ${t.sunlightMode}`,
        subtitle: lang === 'te' ? 'బయటి వెలుతురుకు హై-కాంట్రాస్ట్ వ్యూ' : 'High-contrast outdoor glare view',
        icon: SunMedium,
        keywords: 'sunlight outdoor high contrast bright glare',
        onRun: closeAnd(onToggleSunlightMode),
      },
      {
        id: 'act-text',
        group: actionsGroup,
        label: largeText ? t.standardText : t.largeText,
        icon: Type,
        keywords: 'font size large text accessibility zoom',
        onRun: closeAnd(onToggleLargeText),
      },
      {
        id: 'act-refresh',
        group: actionsGroup,
        label: t.refresh,
        subtitle: lang === 'te' ? 'తాజా APSRTC పొజిషన్లు పొందండి' : 'Pull latest APSRTC positions',
        icon: RefreshCw,
        keywords: 'refresh reload live gps feed update',
        onRun: closeAnd(onRefreshFeed),
      },
    ];

    const hubItems: PaletteItem[] = VIZAG_QUICK_HUBS.map((hub) => ({
      id: `hub-${hub.shortLabel}`,
      group: t.hubsLabel,
      label: hub.shortLabel,
      subtitle: hub.name,
      icon: Compass,
      keywords: `hub ${hub.shortLabel} ${hub.name} map jump`,
      onRun: closeAnd(() => onJumpHub(hub)),
    }));

    const commuteItems: PaletteItem[] = onSelectCommute
      ? savedCommutes.slice(0, 6).map((c) => ({
          id: `commute-${c.id}`,
          group: lang === 'te' ? 'సేవ్ చేసిన ప్రయాణాలు' : 'Saved Commutes',
          label: c.label,
          subtitle: `${c.fromStopName} → ${c.toStopName}`,
          icon: Bookmark,
          keywords: `commute saved ${c.label} ${c.fromStopName} ${c.toStopName}`,
          onRun: closeAnd(() => onSelectCommute(c)),
        }))
      : [];

    const q = queryText.trim().toLowerCase();
    const base = [...navItems, ...commuteItems, ...hubItems, ...actionItems];
    if (!q) {
      return base;
    }

    const matchedBase = base.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false) ||
        item.keywords.toLowerCase().includes(q)
    );

    const matchedBuses: PaletteItem[] = onSelectBus
      ? buses
          .filter(
            (b) =>
              b.fleetNumber.toLowerCase().includes(q) ||
              b.routeCode.toLowerCase().includes(q) ||
              b.routeName.toLowerCase().includes(q) ||
              b.nextStopName.toLowerCase().includes(q) ||
              (b.destination ?? '').toLowerCase().includes(q)
          )
          .slice(0, 6)
          .map((b) => ({
            id: `bus-${b.id}`,
            group: lang === 'te' ? 'లైవ్ బస్సులు' : 'Live Buses',
            label: `${b.fleetNumber} · Route ${b.routeCode}`,
            subtitle: b.destination ? `${b.nextStopName} → ${b.destination}` : b.nextStopName,
            badge:
              b.dataSource === 'live'
                ? formatEta(b.etaSeconds)
                : lang === 'te'
                  ? 'షెడ్యూల్'
                  : 'Sched',
            badgeActive: b.dataSource === 'live',
            icon: Bus,
            keywords: `${b.fleetNumber} ${b.routeCode} ${b.routeName} ${b.nextStopName} ${b.destination ?? ''}`,
            onRun: closeAnd(() => onSelectBus(b.id)),
          }))
      : [];

    const matchedRoutes: PaletteItem[] = routes
      .filter(
        (r) =>
          r.code.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q) ||
          r.origin.toLowerCase().includes(q) ||
          r.destination.toLowerCase().includes(q) ||
          matchesRouteAliasNumber(r, q)
      )
      .slice(0, 8)
      .map((r) => {
        const alias = getRouteCorridorAlias(r);
        return {
          id: `route-${r.id}`,
          group: t.routesSegment,
          label: `Route ${r.code}${alias ? ` · ${alias.popularNumbers.slice(0, 2).join('/')}` : ''}`,
          subtitle: `${r.origin} → ${r.destination}`,
          badge:
            r.activeVehicleCount > 0
              ? `${r.activeVehicleCount} ${lang === 'te' ? 'లైవ్' : 'live'}`
              : lang === 'te'
                ? 'లైవ్ లేదు'
                : 'No live',
          badgeActive: r.activeVehicleCount > 0,
          icon: Route,
          keywords: `${r.code} ${r.name} ${alias ? alias.popularNumbers.join(' ') : ''}`,
          onRun: closeAnd(() => onTrackRoute(r.id)),
        };
      });

    const matchedStops: PaletteItem[] = stops
      .filter(
        (s) => s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q)
      )
      .slice(0, 6)
      .map((s) => ({
        id: `stop-${s.id}`,
        group: t.stopsSegment,
        label: s.name,
        subtitle: `Stop #${s.code}`,
        icon: MapPin,
        keywords: `${s.name} ${s.code}`,
        onRun: closeAnd(() => onSelectStop(s)),
      }));

    return [...matchedBase, ...matchedBuses, ...matchedRoutes, ...matchedStops];
  }, [
    queryText,
    lang,
    isDarkMode,
    sunlightMode,
    largeText,
    routes,
    stops,
    buses,
    savedCommutes,
    t,
    onClose,
    onSelectTab,
    onJumpHub,
    onTrackRoute,
    onSelectStop,
    onSelectBus,
    onSelectCommute,
    onToggleLang,
    onToggleDarkMode,
    onToggleSunlightMode,
    onToggleLargeText,
    onRefreshFeed,
    onOpenNearMe,
    onOpenAiAssistant,
    onCopyShareLink,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [queryText]);

  useEffect(() => {
    if (!isOpen) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (items.length === 0 ? 0 : (prev + 1) % items.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          items.length === 0 ? 0 : (prev - 1 + items.length) % items.length
        );
      } else if (e.key === 'Enter' && items[activeIndex]) {
        e.preventDefault();
        items[activeIndex].onRun();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, items, activeIndex, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.quickJump}
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[10vh] px-4 bg-slate-950/60 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white dark:bg-[#161B22] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder={
              isListening
                ? lang === 'te'
                  ? 'వింటున్నాము...'
                  : 'Listening...'
                : t.commandSearchPlaceholder
            }
            className="flex-1 min-w-0 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          {queryText && (
            <button
              type="button"
              onClick={() => {
                setQueryText('');
                inputRef.current?.focus();
              }}
              aria-label={lang === 'te' ? 'సెర్చ్ క్లియర్ చేయండి' : 'Clear search'}
              className="px-2 py-1 rounded-md text-[10px] font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer shrink-0"
            >
              {lang === 'te' ? 'క్లియర్' : 'Clear'}
            </button>
          )}
          {micSupported && (
            <button
              type="button"
              onClick={handleToggleMic}
              aria-label={
                isListening
                  ? lang === 'te'
                    ? 'వాయిస్ సెర్చ్ ఆపండి'
                    : 'Stop voice search'
                  : lang === 'te'
                    ? 'వాయిస్ సెర్చ్'
                    : 'Voice search'
              }
              title={
                isListening
                  ? lang === 'te'
                    ? 'వాయిస్ ఆపండి'
                    : 'Stop listening'
                  : lang === 'te'
                    ? 'వాయిస్ సెర్చ్'
                    : 'Voice search'
              }
              className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
                isListening
                  ? 'bg-red-600 text-white animate-pulse'
                  : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          )}
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-200 dark:border-slate-700">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-2 busbro-scroll">
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {t.noQuickMatches}
            </p>
          ) : (
            <ul className="space-y-0.5 px-2">
              {items.map((item, idx) => {
                const Icon = item.icon;
                const isActive = idx === activeIndex;
                const showGroupHeader = idx === 0 || items[idx - 1].group !== item.group;
                return (
                  <li key={item.id}>
                    {showGroupHeader && (
                      <p className="px-2.5 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        {item.group}
                      </p>
                    )}
                    <button
                      ref={(el) => {
                        itemRefs.current[idx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={item.onRun}
                      className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-xl text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-red-600 text-white'
                          : 'text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-teal-600 dark:text-teal-400'}`} />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold truncate">{item.label}</p>
                        {item.subtitle && (
                          <p
                            className={`text-[11px] truncate ${
                              isActive ? 'text-red-100' : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {item.subtitle}
                          </p>
                        )}
                      </div>
                      {item.badge && (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold font-mono tabular-nums shrink-0 ${
                            isActive
                              ? 'bg-white/20 text-white'
                              : item.badgeActive
                                ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActive
                                ? 'bg-white'
                                : item.badgeActive
                                  ? 'bg-emerald-500'
                                  : 'bg-slate-400'
                            }`}
                          />
                          {item.badge}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-mono">
          <span>{lang === 'te' ? '↑↓ ఎంచుకోండి · ↵ తెరవండి' : '↑↓ Navigate · ↵ Open'}</span>
          <span>{lang === 'te' ? '1–6 ట్యాబ్‌లు · Ctrl/⌘+K' : '1–6 Tabs · Ctrl/⌘+K'}</span>
        </div>
      </div>
    </div>
  );
}
