import { useEffect, useRef, useState } from 'react';
import { Globe, Moon, RotateCcw, Search, SlidersHorizontal, Sun, SunMedium, Type } from 'lucide-react';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import type { AuthUser } from '../shared/types.ts';

export type DashboardTab = 'search' | 'dashboard' | 'map' | 'navigate' | 'fleet' | 'routes' | 'alerts';

interface TopNavProps {
  activeTab: DashboardTab;
  onSelectTab: (tab: DashboardTab) => void;
  alertCount: number;
  liveBusCount?: number;
  user: AuthUser | null;
  lang: AppLanguage;
  isDarkMode?: boolean;
  largeText?: boolean;
  sunlightMode?: boolean;
  onToggleDarkMode?: () => void;
  onToggleLang?: () => void;
  onToggleLargeText?: () => void;
  onToggleSunlightMode?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenAuth: () => void;
  onSignOut: () => void;
}

export function TopNav({
  activeTab,
  onSelectTab,
  alertCount,
  liveBusCount = 0,
  user,
  lang,
  isDarkMode = true,
  largeText = false,
  sunlightMode = false,
  onToggleDarkMode,
  onToggleLang,
  onToggleLargeText,
  onToggleSunlightMode,
  onOpenCommandPalette,
  onOpenAuth,
  onSignOut,
}: TopNavProps) {
  const t = getStrings(lang);
  const isNavMode = activeTab === 'navigate';
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!displayMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setDisplayMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDisplayMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [displayMenuOpen]);

  const hasDisplayToggles = Boolean(
    onToggleSunlightMode || onToggleLargeText || onToggleDarkMode || onToggleLang
  );
  const activeDisplayCount = (sunlightMode ? 1 : 0) + (largeText ? 1 : 0);

  const navItems: { id: DashboardTab; label: string }[] = [
    { id: 'search', label: lang === 'te' ? 'వెతకండి' : 'Search' },
    { id: 'dashboard', label: t.dashboard },
    { id: 'map', label: t.liveMap },
    { id: 'navigate', label: t.navigate },
    { id: 'routes', label: t.routesAndStops },
    { id: 'alerts', label: t.alerts },
  ];

  return (
    <header
      className={`sticky top-0 z-40 border-b transition-colors ${
        isNavMode
          ? 'bg-[#171A1F] border-white/10 text-white'
          : 'bg-white dark:bg-[#11151B] border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
      }`}
    >
      <div className="h-14 px-4 lg:px-6 flex items-center justify-between gap-6">
        {/* Zone 1: Single-element Brand Wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onSelectTab('map');
          }}
          className={`font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 rounded ${
            isNavMode ? 'text-white' : 'text-slate-900 dark:text-white'
          }`}
        >
          BUS_BRO
        </a>

        {/* Zone 2: Clean single-line typography navigation links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-6 lg:gap-7 text-sm font-medium"
        >
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            const label =
              item.id === 'alerts' && alertCount > 0
                ? `${item.label} (${alertCount})`
                : item.id === 'map' && liveBusCount > 0
                  ? `${item.label} (${liveBusCount})`
                  : item.label;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelectTab(item.id)}
                className={`relative py-4 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none ${
                  isNavMode
                    ? isActive
                      ? 'text-red-400 font-semibold'
                      : 'text-slate-300 hover:text-white'
                    : isActive
                      ? 'text-slate-950 dark:text-red-400 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className={`absolute inset-x-0 bottom-0 h-0.5 ${
                      isNavMode ? 'bg-red-500' : 'bg-red-600 dark:bg-red-500'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Quick Jump, Grouped Display Menu + Auth Action */}
        <div className="flex items-center gap-1.5 shrink-0">
          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title={`${t.quickJump} (Ctrl/⌘+K)`}
              aria-label={t.quickJump}
              className={`min-h-[40px] px-2.5 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isNavMode
                  ? 'text-slate-200 bg-white/10 hover:bg-white/15 border-white/15'
                  : 'text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700'
              }`}
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden lg:inline font-mono text-[10px] opacity-75">⌘K</span>
            </button>
          )}

          {hasDisplayToggles && (
            <div ref={menuRef} className="relative">
              <button
                type="button"
                onClick={() => setDisplayMenuOpen((prev) => !prev)}
                aria-expanded={displayMenuOpen}
                aria-haspopup="menu"
                aria-label={lang === 'te' ? 'డిస్‌ప్లే సెట్టింగ్స్' : 'Display settings'}
                title={lang === 'te' ? 'డిస్‌ప్లే సెట్టింగ్స్' : 'Display settings'}
                className={`min-h-[40px] px-2.5 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeDisplayCount > 0 || displayMenuOpen
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-900 dark:border-slate-100'
                    : isNavMode
                      ? 'text-slate-200 bg-white/10 hover:bg-white/15 border-white/15'
                      : 'text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {activeDisplayCount > 0 && (
                  <span className="font-mono text-[10px] tabular-nums">{activeDisplayCount}</span>
                )}
              </button>

              {displayMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-60 rounded-xl bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 z-50 text-slate-900 dark:text-slate-100"
                >
                  <p className="px-2.5 py-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {lang === 'te' ? 'డిస్‌ప్లే & అందుబాటు' : 'Display & Comfort'}
                  </p>

                  {onToggleDarkMode && (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isDarkMode}
                      onClick={onToggleDarkMode}
                      className="w-full min-h-[40px] px-2.5 rounded-lg flex items-center justify-between gap-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        {isDarkMode ? (
                          <Moon className="w-4 h-4 text-indigo-400" />
                        ) : (
                          <Sun className="w-4 h-4 text-amber-500" />
                        )}
                        {lang === 'te' ? 'థీమ్' : 'Theme'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                        {isDarkMode
                          ? lang === 'te'
                            ? 'డార్క్'
                            : 'DARK'
                          : lang === 'te'
                            ? 'లైట్'
                            : 'LIGHT'}
                      </span>
                    </button>
                  )}

                  {onToggleLang && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={onToggleLang}
                      className="w-full min-h-[40px] px-2.5 rounded-lg flex items-center justify-between gap-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Globe className="w-4 h-4 text-teal-500" />
                        {lang === 'te' ? 'భాష' : 'Language'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300">
                        {lang === 'te' ? 'తెలుగు → EN' : 'EN → తెలుగు'}
                      </span>
                    </button>
                  )}

                  {onToggleSunlightMode && (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={sunlightMode}
                      onClick={onToggleSunlightMode}
                      className="w-full min-h-[40px] px-2.5 rounded-lg flex items-center justify-between gap-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <SunMedium className="w-4 h-4 text-amber-500" />
                        {t.sunlightMode}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          sunlightMode
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {sunlightMode ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  )}

                  {onToggleLargeText && (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={largeText}
                      onClick={onToggleLargeText}
                      className="w-full min-h-[40px] px-2.5 rounded-lg flex items-center justify-between gap-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Type className="w-4 h-4 text-red-500" />
                        {t.largeText}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          largeText
                            ? 'bg-red-600 text-white'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {largeText ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  )}

                  {activeDisplayCount > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        if (sunlightMode && onToggleSunlightMode) onToggleSunlightMode();
                        if (largeText && onToggleLargeText) onToggleLargeText();
                      }}
                      className="mt-1 w-full min-h-[34px] px-2.5 rounded-lg flex items-center justify-center gap-1.5 text-[11px] font-semibold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/35 hover:bg-red-100 dark:hover:bg-red-950/60 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {lang === 'te' ? 'డిస్‌ప్లే రీసెట్' : 'Reset display defaults'}
                    </button>
                  )}

                  <div className="mt-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800 px-2.5 py-1 space-y-1 text-[10px] text-slate-500 dark:text-slate-400">
                    <p className="font-semibold text-[11px] text-slate-500 dark:text-slate-400">
                      {lang === 'te' ? 'కీబోర్డ్ షార్ట్‌కట్‌లు' : 'Shortcuts'}
                    </p>
                    <div className="flex items-center justify-between">
                      <span>{t.quickJump}</span>
                      <kbd className="font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">⌘K</kbd>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>{lang === 'te' ? 'ట్యాబ్ మార్చు' : 'Switch tabs'}</span>
                      <kbd className="font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">1–6</kbd>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>{lang === 'te' ? 'బస్సు వెతకండి' : 'Focus search'}</span>
                      <kbd className="font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">/</kbd>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>{lang === 'te' ? 'మూసివేయండి' : 'Close dialog'}</span>
                      <kbd className="font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">Esc</kbd>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              title={`Signed in as ${user.email} (${user.role})`}
              className={`min-h-[40px] px-3.5 py-2 text-xs font-semibold border rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                isNavMode
                  ? 'text-slate-100 bg-white/10 hover:bg-white/15 border-white/15'
                  : 'text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700'
              }`}
            >
              {user.name.split(' ')[0]} · {t.signOut}
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className={`min-h-[40px] px-4 py-2 text-xs font-semibold text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                isNavMode
                  ? 'bg-red-600 hover:bg-red-500'
                  : 'bg-red-600 hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500'
              }`}
            >
              {t.signIn}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
