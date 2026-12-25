import { useCallback, useEffect, useRef, useState } from 'react';
import type { LatLng } from '../shared/types.ts';

export type GeoPermissionState = 'prompt' | 'granted' | 'denied' | 'unsupported';

export type GeoTrackingStatus =
  | 'idle'
  | 'locating'
  | 'active'
  | 'denied'
  | 'timeout'
  | 'unavailable'
  | 'unsupported';

export interface UserLocationFix {
  coords: LatLng;
  accuracyMeters: number | null;
  heading: number | null;
  updatedAt: number;
  source: 'gps' | 'manual';
  label: string;
}

export interface LiveGeolocationController {
  permissionState: GeoPermissionState;
  status: GeoTrackingStatus;
  location: UserLocationFix | null;
  errorCode: number | null;
  errorMessage: string | null;
  isEmbeddedIframe: boolean;
  isPolicyBlocked: boolean;
  attemptCount: number;
  requestLocation: (options?: { onLocated?: (fix: UserLocationFix) => void }) => void;
  setManualLocation: (coords: LatLng, label: string) => void;
  stopTracking: () => void;
}

function detectIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function classifyGeoError(
  err: GeolocationPositionError,
  inIframe: boolean
): {
  status: GeoTrackingStatus;
  isPolicyBlocked: boolean;
  message: string;
} {
  const rawMsg = (err.message || '').toLowerCase();
  const isPolicy =
    rawMsg.includes('permissions policy') ||
    rawMsg.includes('disallowed') ||
    rawMsg.includes('feature policy');

  if (isPolicy) {
    return {
      status: 'denied',
      isPolicyBlocked: true,
      message:
        'Browser preview blocked GPS inside the embedded frame. Tap "Open in Full Tab" for live GPS, or tap "Pin on Map" / pick your area below.',
    };
  }
  if (err.code === err.PERMISSION_DENIED) {
    return {
      status: 'denied',
      isPolicyBlocked: false,
      message: inIframe
        ? 'Location permission was denied. Allow Location in browser site settings (lock/tune icon in address bar) or open in a full tab, then tap Try Again.'
        : 'Location permission was denied. Tap the lock/settings icon in your browser address bar, set Location to Allow, then tap Try Again.',
    };
  }
  if (err.code === err.POSITION_UNAVAILABLE) {
    return {
      status: 'unavailable',
      isPolicyBlocked: false,
      message:
        'Device GPS / Location Services appear turned off or unavailable. Turn on Location Services and tap Try Again.',
    };
  }
  return {
    status: 'timeout',
    isPolicyBlocked: false,
    message:
      'GPS took too long to respond. Move near a window or tap Try Again — or pin your location on the map.',
  };
}

export function useLiveGeolocation(
  onLocatedCallback?: (fix: UserLocationFix) => void,
  onErrorCallback?: (message: string) => void
): LiveGeolocationController {
  const isEmbeddedIframe = detectIframe();

  const [permissionState, setPermissionState] = useState<GeoPermissionState>(() =>
    typeof navigator !== 'undefined' && 'geolocation' in navigator ? 'prompt' : 'unsupported'
  );
  const [status, setStatus] = useState<GeoTrackingStatus>(() =>
    typeof navigator !== 'undefined' && 'geolocation' in navigator ? 'idle' : 'unsupported'
  );
  const [location, setLocation] = useState<UserLocationFix | null>(null);
  const [errorCode, setErrorCode] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPolicyBlocked, setIsPolicyBlocked] = useState<boolean>(false);
  const [attemptCount, setAttemptCount] = useState<number>(0);

  const watchIdRef = useRef<number | null>(null);
  const latestFixRef = useRef<UserLocationFix | null>(null);
  const statusRef = useRef<GeoTrackingStatus>(status);
  const onLocatedRef = useRef(onLocatedCallback);
  const onErrorRef = useRef(onErrorCallback);

  useEffect(() => {
    onLocatedRef.current = onLocatedCallback;
  }, [onLocatedCallback]);

  useEffect(() => {
    onErrorRef.current = onErrorCallback;
  }, [onErrorCallback]);

  useEffect(() => {
    latestFixRef.current = location;
  }, [location]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const clearWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const acceptPosition = useCallback(
    (
      pos: GeolocationPosition,
      isInitialFix: boolean,
      oneShotCallback?: (fix: UserLocationFix) => void
    ) => {
      const coords: LatLng = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
      };
      const accuracy =
        Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy >= 0
          ? Math.round(pos.coords.accuracy)
          : null;
      const heading =
        pos.coords.heading !== null && Number.isFinite(pos.coords.heading)
          ? Math.round(pos.coords.heading)
          : null;

      // Accuracy Guard: during continuous watch updates, reject sudden low-accuracy cell-tower jumps
      // when we already have a recent high-accuracy GPS lock (< 30s old and <= 60m accuracy).
      const prev = latestFixRef.current;
      if (
        !isInitialFix &&
        prev &&
        prev.source === 'gps' &&
        prev.accuracyMeters !== null &&
        prev.accuracyMeters <= 60 &&
        accuracy !== null &&
        accuracy > Math.max(250, prev.accuracyMeters * 4) &&
        Date.now() - prev.updatedAt < 30_000
      ) {
        return;
      }

      const fix: UserLocationFix = {
        coords,
        accuracyMeters: accuracy,
        heading,
        updatedAt: Date.now(),
        source: 'gps',
        label: accuracy !== null ? `Your live GPS (±${accuracy}m)` : 'Your live GPS location',
      };

      latestFixRef.current = fix;
      setLocation(fix);
      setPermissionState('granted');
      setStatus('active');
      setIsPolicyBlocked(false);
      setErrorCode(null);
      setErrorMessage(null);

      if (isInitialFix) {
        oneShotCallback?.(fix);
        onLocatedRef.current?.(fix);
      }
    },
    []
  );

  const startWatch = useCallback(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;
    clearWatch();
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        acceptPosition(pos, false);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          clearWatch();
          const info = classifyGeoError(err, isEmbeddedIframe);
          setPermissionState('denied');
          setStatus(info.status);
          setIsPolicyBlocked(info.isPolicyBlocked);
          setErrorCode(err.code);
          setErrorMessage(info.message);
        }
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 5_000 }
    );
  }, [acceptPosition, clearWatch, isEmbeddedIframe]);

  const requestLocation = useCallback(
    (options?: { onLocated?: (fix: UserLocationFix) => void }) => {
      setAttemptCount((c) => c + 1);

      if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
        const msg = 'Geolocation is not supported by this browser.';
        setPermissionState('unsupported');
        setStatus('unsupported');
        setErrorMessage(msg);
        onErrorRef.current?.(msg);
        return;
      }

      if (typeof window !== 'undefined' && !window.isSecureContext) {
        const msg = 'Location access requires a secure HTTPS connection.';
        setStatus('denied');
        setErrorMessage(msg);
        onErrorRef.current?.(msg);
        return;
      }

      clearWatch();
      setStatus('locating');
      setErrorCode(null);
      setErrorMessage(null);

      // Step 1: Request a fresh high-accuracy GPS fix (maximumAge: 0 guarantees no stale coordinates)
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          acceptPosition(pos, true, options?.onLocated);
          startWatch();
        },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            const info = classifyGeoError(err, isEmbeddedIframe);
            setPermissionState('denied');
            setStatus(info.status);
            setIsPolicyBlocked(info.isPolicyBlocked);
            setErrorCode(err.code);
            setErrorMessage(info.message);
            onErrorRef.current?.(info.message);
            return;
          }

          // Step 2: Automatic Wi-Fi / Network fallback when high-accuracy GPS times out or fails indoors
          navigator.geolocation.getCurrentPosition(
            (fallbackPos) => {
              acceptPosition(fallbackPos, true, options?.onLocated);
              startWatch();
            },
            (fallbackErr) => {
              const info = classifyGeoError(fallbackErr, isEmbeddedIframe);
              if (fallbackErr.code === fallbackErr.PERMISSION_DENIED) {
                setPermissionState('denied');
              }
              setStatus(info.status);
              setIsPolicyBlocked(info.isPolicyBlocked);
              setErrorCode(fallbackErr.code);
              setErrorMessage(info.message);
              onErrorRef.current?.(info.message);
            },
            { enableHighAccuracy: false, timeout: 10_000, maximumAge: 10_000 }
          );
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
      );
    },
    [acceptPosition, clearWatch, isEmbeddedIframe, startWatch]
  );

  // Monitor browser geolocation permission state AND auto-recheck when user returns from browser settings
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setPermissionState('unsupported');
      setStatus('unsupported');
      return;
    }

    let cancelled = false;
    let permStatus: PermissionStatus | null = null;

    const syncPermissionState = (state: GeoPermissionState, fromResume = false) => {
      if (cancelled) return;
      setPermissionState(state);

      if (state === 'granted') {
        setIsPolicyBlocked(false);
        setErrorCode(null);
        setErrorMessage(null);
        // If user just granted permission in browser settings while it was previously denied, immediately lock GPS!
        if (
          fromResume ||
          statusRef.current === 'denied' ||
          statusRef.current === 'timeout' ||
          statusRef.current === 'unavailable'
        ) {
          requestLocation();
        }
      } else if (state === 'prompt') {
        // User reset permission back to "Ask" in browser settings — restore ready/prompt state!
        if (statusRef.current === 'denied') {
          setStatus('idle');
          setErrorCode(null);
          setErrorMessage(null);
          setIsPolicyBlocked(false);
        }
      } else if (state === 'denied') {
        clearWatch();
        setStatus('denied');
      }
    };

    const queryPermission = (fromResume = false) => {
      if (!('permissions' in navigator) || typeof navigator.permissions.query !== 'function') {
        return;
      }
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((perm) => {
          if (cancelled) return;
          if (!permStatus) {
            permStatus = perm;
            perm.onchange = () => {
              if (!cancelled && permStatus) {
                syncPermissionState(permStatus.state as GeoPermissionState, true);
              }
            };
          }
          syncPermissionState(perm.state as GeoPermissionState, fromResume);
        })
        .catch(() => {
          // Permissions API not supported in some browsers (e.g., iOS Safari)
        });
    };

    queryPermission(false);

    const handleWindowResume = () => {
      if (document.visibilityState === 'visible') {
        queryPermission(true);
      }
    };

    window.addEventListener('focus', handleWindowResume);
    document.addEventListener('visibilitychange', handleWindowResume);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleWindowResume);
      document.removeEventListener('visibilitychange', handleWindowResume);
      if (permStatus) permStatus.onchange = null;
      clearWatch();
    };
  }, [clearWatch, requestLocation]);

  const setManualLocation = useCallback(
    (coords: LatLng, label: string) => {
      clearWatch();
      const fix: UserLocationFix = {
        coords,
        accuracyMeters: null,
        heading: null,
        updatedAt: Date.now(),
        source: 'manual',
        label,
      };
      latestFixRef.current = fix;
      setLocation(fix);
      if (statusRef.current === 'locating') {
        setStatus('idle');
      }
      onLocatedRef.current?.(fix);
    },
    [clearWatch]
  );

  const stopTracking = useCallback(() => {
    clearWatch();
    latestFixRef.current = null;
    setLocation(null);
    setStatus('idle');
    setErrorCode(null);
    setErrorMessage(null);
  }, [clearWatch]);

  return {
    permissionState,
    status,
    location,
    errorCode,
    errorMessage,
    isEmbeddedIframe,
    isPolicyBlocked,
    attemptCount,
    requestLocation,
    setManualLocation,
    stopTracking,
  };
}
