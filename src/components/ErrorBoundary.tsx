import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', copied: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
      copied: false,
    };
  }

  override componentDidCatch(error: Error): void {
    console.error('BUS_BRO ErrorBoundary caught error:', error);
  }

  private handleCopyError = () => {
    const text = `BUS_BRO Error Report (${new Date().toISOString()}): ${this.state.message}`;
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        this.setState({ copied: true });
        window.setTimeout(() => this.setState({ copied: false }), 1800);
      })
      .catch(() => {});
  };

  private handleResetLayoutAndReload = () => {
    try {
      const keysToDrop = [
        'busbro_dashboard_layout_v1',
        'busbro_dashboard_filter_v1',
        'busbro_dashboard_sort_v1',
        'busbro_routes_filter_v1',
      ];
      keysToDrop.forEach((k) => window.localStorage.removeItem(k));
    } catch {
      // Ignore storage errors
    }
    window.location.reload();
  };

  private handleClearCacheAndReload = () => {
    try {
      const keysToDrop: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('busbro_vizag_offline_')) {
          keysToDrop.push(k);
        }
      }
      keysToDrop.forEach((k) => window.localStorage.removeItem(k));
    } catch {
      // Ignore storage errors
    }
    window.location.reload();
  };

  private handleGoHome = () => {
    try {
      window.location.assign(`${window.location.origin}${window.location.pathname}`);
    } catch {
      window.location.reload();
    }
  };

  override render() {
    if (this.state.hasError) {
      let displayDetail = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string };
        if (parsed.error) {
          displayDetail = `Database ${parsed.operationType || 'operation'} failed: ${parsed.error}`;
        }
      } catch {
        // Non-JSON error message
      }

      let isTe = false;
      try {
        isTe = window.localStorage.getItem('busbro_lang') === 'te';
      } catch {
        isTe = false;
      }

      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0D1117] p-6">
          <div className="w-full max-w-md bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-lg space-y-4 text-slate-900 dark:text-slate-100">
            <div className="space-y-1">
              <h1 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                {isTe ? 'BUS_BRO లో తాత్కాలిక లోపం వచ్చింది' : 'Something went wrong in BUS_BRO'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isTe
                  ? 'Something went wrong in BUS_BRO. Your saved commutes are safe.'
                  : 'BUS_BRO లో తాత్కాలిక లోపం వచ్చింది. మీ సేవ్ చేసిన ప్రయాణాలు సురక్షితంగా ఉన్నాయి.'}
              </p>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 break-words rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 p-3 font-mono text-xs">
              {displayDetail}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isTe
                ? 'మీ సేవ్ చేసిన ప్రయాణాలు మరియు ఇష్టమైనవి సురక్షితంగా ఉన్నాయి. రీలోడ్ చేయండి, హోమ్‌కు వెళ్లండి, లేదా UI లేఅవుట్ రీసెట్ చేయండి.'
                : 'Your saved commutes and favourites are safe. Reload, return home, reset the UI layout, or clear the offline map cache.'}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-xl transition-colors cursor-pointer"
              >
                {isTe ? 'యాప్ రీలోడ్' : 'Reload App'}
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
              >
                {isTe ? 'హోమ్‌కు వెళ్లండి' : 'Go Home'}
              </button>
              <button
                type="button"
                onClick={this.handleResetLayoutAndReload}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
              >
                {isTe ? 'లేఅవుట్ రీసెట్' : 'Reset UI Layout'}
              </button>
              <button
                type="button"
                onClick={this.handleClearCacheAndReload}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
              >
                {isTe ? 'క్యాష్ క్లియర్' : 'Clear Cache & Reload'}
              </button>
              <button
                type="button"
                onClick={this.handleCopyError}
                className="min-h-[40px] px-3 py-2 text-xs font-semibold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/60 border border-teal-200 dark:border-teal-800 rounded-xl transition-colors cursor-pointer"
              >
                {this.state.copied
                  ? isTe
                    ? 'కాపీ అయింది!'
                    : 'Copied!'
                  : isTe
                    ? 'వివరాలు కాపీ'
                    : 'Copy Error Details'}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
