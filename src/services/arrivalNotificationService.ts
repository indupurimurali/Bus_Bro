import type {
  ArrivalPushNotification,
  BusStop,
  BusTelemetry,
  TransitRoute,
  WatchedStopSubscription,
} from '../shared/types.ts';
import { buildSingleArrivalTeluguText, speakTelugu } from '../utils/teluguSpeech.ts';

export const DEFAULT_ARRIVAL_THRESHOLD_SECONDS = 120; // 2 minutes
export const LEAD_TIME_OPTIONS = [
  { seconds: 60, labelEn: '1 min', labelTe: '1 నిమి' },
  { seconds: 120, labelEn: '2 min', labelTe: '2 నిమి' },
  { seconds: 300, labelEn: '5 min', labelTe: '5 నిమి' },
  { seconds: 600, labelEn: '10 min', labelTe: '10 నిమి' },
] as const;

const COOLDOWN_MS = 90_000;
const PREFS_KEY = 'busbro_alert_prefs_v1';

export interface AlertPreferences {
  defaultThresholdSeconds: number;
  browserNotificationsEnabled: boolean;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  voiceTeluguEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  weekdaysOnly: boolean;
  dataSaverMode: boolean;
}

export const DEFAULT_ALERT_PREFS: AlertPreferences = {
  defaultThresholdSeconds: DEFAULT_ARRIVAL_THRESHOLD_SECONDS,
  browserNotificationsEnabled: false,
  soundEnabled: true,
  vibrationEnabled: true,
  voiceTeluguEnabled: false,
  quietHoursEnabled: false,
  quietStartHour: 22,
  quietEndHour: 6,
  weekdaysOnly: false,
  dataSaverMode: false,
};
const DEFAULT_PREFS = DEFAULT_ALERT_PREFS;

export function loadAlertPreferences(): AlertPreferences {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<AlertPreferences>;
    const threshold =
      typeof parsed.defaultThresholdSeconds === 'number' && parsed.defaultThresholdSeconds >= 30
        ? parsed.defaultThresholdSeconds
        : DEFAULT_ARRIVAL_THRESHOLD_SECONDS;
    return {
      defaultThresholdSeconds: threshold,
      browserNotificationsEnabled: Boolean(parsed.browserNotificationsEnabled),
      soundEnabled: parsed.soundEnabled !== false,
      vibrationEnabled: parsed.vibrationEnabled !== false,
      voiceTeluguEnabled: Boolean(parsed.voiceTeluguEnabled),
      quietHoursEnabled: Boolean(parsed.quietHoursEnabled),
      quietStartHour:
        typeof parsed.quietStartHour === 'number' && parsed.quietStartHour >= 0 && parsed.quietStartHour <= 23
          ? Math.floor(parsed.quietStartHour)
          : 22,
      quietEndHour:
        typeof parsed.quietEndHour === 'number' && parsed.quietEndHour >= 0 && parsed.quietEndHour <= 23
          ? Math.floor(parsed.quietEndHour)
          : 6,
      weekdaysOnly: Boolean(parsed.weekdaysOnly),
      dataSaverMode: Boolean(parsed.dataSaverMode),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveAlertPreferences(prefs: AlertPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  try {
    if (Notification.permission === 'granted') return 'granted';
    return await Notification.requestPermission();
  } catch {
    return Notification.permission ?? 'denied';
  }
}

export function playGentleChime(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const harmonic = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now); // D5
    osc.frequency.setValueAtTime(880, now + 0.11); // A5
    harmonic.type = 'triangle';
    harmonic.frequency.setValueAtTime(1174.66, now); // D6 subtle shimmer
    harmonic.frequency.setValueAtTime(1760, now + 0.11); // A6 subtle shimmer
    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(0.03, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.14, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    osc.connect(gain);
    harmonic.connect(harmonicGain);
    harmonicGain.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    harmonic.start(now);
    osc.stop(now + 0.38);
    harmonic.stop(now + 0.38);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 550);
    return true;
  } catch {
    // Audio playback blocked before user gesture — fail silently
    return false;
  }
}

function triggerVibration(): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate([120, 60, 120]);
  } catch {
    // Ignore unsupported vibration API
  }
}

function dispatchSystemNotification(notification: ArrivalPushNotification): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  const mins = Math.max(1, Math.round(notification.etaSeconds / 60));
  const title = `Route ${notification.routeCode} arriving in ~${mins} min`;
  const body = `${notification.stopName} (${notification.fleetNumber}) · ${Math.round(notification.distanceMeters)}m away`;
  try {
    new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      tag: `${notification.routeId}:${notification.stopId}`,
    });
  } catch {
    // Ignore restricted notification context (e.g., certain iframes)
  }
}

type NotificationListener = (notification: ArrivalPushNotification) => void;

/**
 * Real-time proximity arrival alert service for BUS_BRO.
 * Evaluates live bus GPS telemetry against saved routes & watched stops,
 * emitting in-app toasts plus optional Browser Notifications, sound chime, and vibration.
 */
export class ArrivalNotificationService {
  private listeners = new Set<NotificationListener>();
  private lastNotifiedAt: Record<string, number> = {};
  private inWindowKeys = new Set<string>();
  private history: ArrivalPushNotification[] = [];
  private prefs: AlertPreferences = loadAlertPreferences();

  public setPreferences(next: AlertPreferences): void {
    this.prefs = next;
    saveAlertPreferences(next);
  }

  public getPreferences(): AlertPreferences {
    return this.prefs;
  }

  public subscribe(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getHistory(): ArrivalPushNotification[] {
    return this.history;
  }

  public clearHistory(): void {
    this.history = [];
  }

  public resetTracking(): void {
    this.lastNotifiedAt = {};
    this.inWindowKeys.clear();
  }

  public evaluate(
    buses: BusTelemetry[],
    savedRouteIds: string[],
    subscriptions: WatchedStopSubscription[]
  ): ArrivalPushNotification[] {
    const savedSet = new Set(savedRouteIds);
    const activeSubs = subscriptions.filter(
      (sub) => sub.enabled && savedSet.has(sub.routeId)
    );

    if (activeSubs.length === 0) {
      this.inWindowKeys.clear();
      return [];
    }

    const nowDate = new Date();
    if (this.prefs.weekdaysOnly) {
      const day = nowDate.getDay();
      if (day === 0 || day === 6) return [];
    }
    if (this.prefs.quietHoursEnabled) {
      const hr = nowDate.getHours();
      const s = this.prefs.quietStartHour;
      const e = this.prefs.quietEndHour;
      const inQuiet = s > e ? hr >= s || hr < e : hr >= s && hr < e;
      if (inQuiet) return [];
    }

    const now = nowDate.getTime();
    const currentlyInWindow = new Set<string>();
    const emitted: ArrivalPushNotification[] = [];

    for (const sub of activeSubs) {
      const threshold = sub.thresholdSeconds || this.prefs.defaultThresholdSeconds || DEFAULT_ARRIVAL_THRESHOLD_SECONDS;
      const routeBuses = buses.filter((b) => b.routeId === sub.routeId);

      for (const bus of routeBuses) {
        const stopEta = bus.upcomingStops.find((s) => s.stopId === sub.stopId);
        const key = `${bus.id}:${sub.stopId}`;

        if (!stopEta || stopEta.etaSeconds > threshold) {
          if (!stopEta || stopEta.etaSeconds > threshold + 45) {
            this.inWindowKeys.delete(key);
          }
          continue;
        }

        currentlyInWindow.add(key);

        const lastSent = this.lastNotifiedAt[key] ?? 0;
        const alreadyAlertedThisApproach = this.inWindowKeys.has(key);

        if (!alreadyAlertedThisApproach && now - lastSent >= COOLDOWN_MS) {
          this.inWindowKeys.add(key);
          this.lastNotifiedAt[key] = now;

          const notification: ArrivalPushNotification = {
            id: `push-${now}-${bus.id}-${sub.stopId}`,
            busId: bus.id,
            fleetNumber: bus.fleetNumber,
            routeId: bus.routeId,
            routeCode: bus.routeCode,
            routeName: bus.routeName,
            routeColor: bus.routeColor,
            stopId: stopEta.stopId,
            stopName: stopEta.stopName,
            stopCode: stopEta.stopCode,
            etaSeconds: stopEta.etaSeconds,
            distanceMeters: stopEta.distanceMeters,
            createdAt: new Date(now).toISOString(),
          };

          this.emit(notification);
          emitted.push(notification);
        }
      }
    }

    for (const key of Array.from(this.inWindowKeys)) {
      if (!currentlyInWindow.has(key)) {
        this.inWindowKeys.delete(key);
      }
    }

    return emitted;
  }

  public sendTestPush(
    route: TransitRoute,
    stop: BusStop,
    nearestBus?: BusTelemetry,
    thresholdSeconds?: number
  ): ArrivalPushNotification {
    const now = Date.now();
    const stopEta = nearestBus?.upcomingStops.find((s) => s.stopId === stop.id);
    const maxPreview = Math.max(45, (thresholdSeconds ?? this.prefs.defaultThresholdSeconds) - 10);

    const notification: ArrivalPushNotification = {
      id: `push-test-${now}-${stop.id}`,
      busId: nearestBus?.id ?? `bus-${route.code}-a`,
      fleetNumber: nearestBus?.fleetNumber ?? `BB-${route.code}A`,
      routeId: route.id,
      routeCode: route.code,
      routeName: route.name,
      routeColor: route.color,
      stopId: stop.id,
      stopName: stop.name,
      stopCode: stop.code,
      etaSeconds: Math.min(maxPreview, stopEta?.etaSeconds ?? 85),
      distanceMeters: stopEta?.distanceMeters ?? 340,
      createdAt: new Date(now).toISOString(),
    };

    this.emit(notification);
    return notification;
  }

  private emit(notification: ArrivalPushNotification): void {
    this.history = [notification, ...this.history].slice(0, 20);
    if (this.prefs.soundEnabled) playGentleChime();
    if (this.prefs.vibrationEnabled) triggerVibration();
    if (this.prefs.voiceTeluguEnabled) {
      speakTelugu(
        buildSingleArrivalTeluguText({
          routeCode: notification.routeCode,
          stopName: notification.stopName,
          etaSeconds: notification.etaSeconds,
          isLive: true,
          distanceMeters: notification.distanceMeters,
        })
      );
    }
    if (this.prefs.browserNotificationsEnabled) dispatchSystemNotification(notification);

    for (const listener of this.listeners) {
      try {
        listener(notification);
      } catch {
        // Isolate subscriber errors
      }
    }
  }
}

export const arrivalNotificationService = new ArrivalNotificationService();
