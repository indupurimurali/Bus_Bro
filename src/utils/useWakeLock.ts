import { useCallback, useEffect, useRef, useState } from 'react';

const WAKE_LOCK_PREF_KEY = 'busbro_wake_lock_v1';

export type WakeLockStatus = 'off' | 'active' | 'pending' | 'blocked' | 'unsupported';

function loadWakeLockPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(WAKE_LOCK_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

function saveWakeLockPref(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WAKE_LOCK_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export interface WakeLockController {
  supported: boolean;
  enabled: boolean;
  active: boolean;
  status: WakeLockStatus;
  toggle: () => Promise<boolean>;
  enable: () => Promise<boolean>;
  disable: () => Promise<void>;
}

/**
 * Robust Screen Wake Lock hook following the W3C Screen Wake Lock API:
 * - Persists rider preference in localStorage
 * - Automatically re-acquires the lock on `visibilitychange` when returning to the tab
 * - Handles double-taps, race conditions, and unmounts without leaking sentinels
 */
export function useWakeLock(options?: {
  onStatusChange?: (status: WakeLockStatus) => void;
}): WakeLockController {
  const supported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof navigator.wakeLock?.request === 'function';

  const [enabled, setEnabled] = useState<boolean>(() => (supported ? loadWakeLockPref() : false));
  const [active, setActive] = useState<boolean>(false);
  const [status, setStatus] = useState<WakeLockStatus>(() =>
    supported ? 'off' : 'unsupported'
  );

  const sentinelRef = useRef<WakeLockSentinel | null>(null);
  const desiredRef = useRef<boolean>(supported ? loadWakeLockPref() : false);
  const mountedRef = useRef<boolean>(true);
  const requestingRef = useRef<boolean>(false);
  const onStatusChangeRef = useRef(options?.onStatusChange);

  useEffect(() => {
    onStatusChangeRef.current = options?.onStatusChange;
  }, [options?.onStatusChange]);

  const updateStatus = useCallback((next: WakeLockStatus) => {
    if (!mountedRef.current) return;
    setStatus(next);
    onStatusChangeRef.current?.(next);
  }, []);

  const releaseSentinel = useCallback(async () => {
    const current = sentinelRef.current;
    sentinelRef.current = null;
    if (current && !current.released) {
      try {
        await current.release();
      } catch {
        // Ignore release errors when browser already dropped the lock
      }
    }
    if (mountedRef.current) {
      setActive(false);
    }
  }, []);

  const acquireSentinel = useCallback(
    async (silent = false): Promise<boolean> => {
      if (!supported) {
        updateStatus('unsupported');
        return false;
      }
      if (sentinelRef.current && !sentinelRef.current.released) {
        if (mountedRef.current) {
          setActive(true);
        }
        return true;
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return false;
      }
      if (requestingRef.current) {
        return false;
      }

      requestingRef.current = true;
      if (!silent && mountedRef.current) {
        setStatus('pending');
      }

      try {
        const sentinel = await navigator.wakeLock.request('screen');
        // Handle race condition where user disabled or component unmounted while awaiting
        if (!mountedRef.current || !desiredRef.current) {
          await sentinel.release().catch(() => {});
          return false;
        }

        sentinelRef.current = sentinel;
        setActive(true);
        if (!silent) {
          updateStatus('active');
        } else {
          setStatus('active');
        }

        sentinel.addEventListener('release', () => {
          if (sentinelRef.current === sentinel) {
            sentinelRef.current = null;
          }
          if (mountedRef.current) {
            setActive(false);
            if (!desiredRef.current) {
              setStatus('off');
            }
          }
        });

        return true;
      } catch {
        if (mountedRef.current) {
          setActive(false);
          if (!silent) {
            updateStatus('blocked');
          } else {
            setStatus('blocked');
          }
        }
        return false;
      } finally {
        requestingRef.current = false;
      }
    },
    [supported, updateStatus]
  );

  const enable = useCallback(async (): Promise<boolean> => {
    if (!supported) {
      updateStatus('unsupported');
      return false;
    }
    desiredRef.current = true;
    setEnabled(true);
    saveWakeLockPref(true);
    return acquireSentinel(false);
  }, [supported, acquireSentinel, updateStatus]);

  const disable = useCallback(async (): Promise<void> => {
    desiredRef.current = false;
    setEnabled(false);
    saveWakeLockPref(false);
    await releaseSentinel();
    updateStatus('off');
  }, [releaseSentinel, updateStatus]);

  const toggle = useCallback(async (): Promise<boolean> => {
    if (desiredRef.current && (active || status === 'pending')) {
      await disable();
      return false;
    }
    return enable();
  }, [active, status, enable, disable]);

  // Auto-acquire on mount if user previously enabled it, and re-acquire whenever tab becomes visible
  useEffect(() => {
    mountedRef.current = true;
    if (supported && desiredRef.current && document.visibilityState === 'visible') {
      void acquireSentinel(true);
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && desiredRef.current) {
        void acquireSentinel(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      const current = sentinelRef.current;
      sentinelRef.current = null;
      if (current && !current.released) {
        void current.release().catch(() => {});
      }
    };
  }, [supported, acquireSentinel]);

  return {
    supported,
    enabled,
    active,
    status,
    toggle,
    enable,
    disable,
  };
}
