import { Bell, LayoutDashboard, Map as MapIcon, Navigation, Route, Search } from 'lucide-react';
import { type AppLanguage, getStrings } from '../shared/i18n.ts';
import type { DashboardTab } from './TopNav.tsx';

interface MobileBottomNavProps {
  activeTab: DashboardTab;
  alertCount: number;
  isTrackingTrip?: boolean;
  hasLiveBuses?: boolean;
  lang: AppLanguage;
  onSelectTab: (tab: DashboardTab) => void;
}

export function MobileBottomNav({
  activeTab,
  alertCount,
  isTrackingTrip = false,
  hasLiveBuses = false,
  lang,
  onSelectTab,
}: MobileBottomNavProps) {
  const t = getStrings(lang);

  const items: { id: DashboardTab; label: string; icon: typeof Search }[] = [
    { id: 'search', label: t.searchTab, icon: Search },
    { id: 'dashboard', label: t.dashboardShort, icon: LayoutDashboard },
    { id: 'map', label: t.mapTab, icon: MapIcon },
    { id: 'navigate', label: t.followTab, icon: Navigation },
    { id: 'routes', label: t.routesTab, icon: Route },
    { id: 'alerts', label: t.alertsTab, icon: Bell },
  ];

  return (
    <nav
      aria-label="Mobile navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#0D1117]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)] print:hidden"
    >
      <div className="grid grid-cols-6 h-15 items-stretch">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          const ariaLabel =
            item.id === 'alerts' && alertCount > 0
              ? lang === 'te'
                ? `${item.label}, ${alertCount} అలర్ట్లు`
                : `${item.label}, ${alertCount} active ${alertCount === 1 ? 'alert' : 'alerts'}`
              : item.id === 'navigate' && isTrackingTrip
                ? lang === 'te'
                  ? `${item.label}, లైవ్ ట్రిప్ యాక్టివ్`
                  : `${item.label}, live trip active`
                : undefined;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (isActive) {
                  try {
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  } catch {
                    window.scrollTo(0, 0);
                  }
                  return;
                }
                try {
                  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                    navigator.vibrate(10);
                  }
                } catch {
                  // Ignore vibration errors
                }
                onSelectTab(item.id);
              }}
              aria-label={ariaLabel}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[52px] text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-500 ${
                isActive
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-3 h-0.5 bg-red-600 dark:bg-red-500 rounded-b"
                />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-5 h-5" strokeWidth={isActive ? 2.4 : 1.9} />
                {item.id === 'map' && hasLiveBuses && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#0D1117] animate-pulse"
                  />
                )}
                {item.id === 'alerts' && alertCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[9px] font-bold flex items-center justify-center tabular-nums"
                  >
                    {alertCount > 9 ? '9+' : alertCount}
                  </span>
                )}
                {item.id === 'navigate' && isTrackingTrip && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#0D1117] animate-pulse"
                  />
                )}
              </span>
              <span className="leading-tight tracking-tight">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
