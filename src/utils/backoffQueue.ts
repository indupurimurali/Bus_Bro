export type ResilienceChannel = 'firestore' | 'sse';

export type ChannelHealthStatus = 'healthy' | 'throttled' | 'backing_off' | 'offline';

export type SseTransportMode = 'sse' | 'polling';

export interface ResilienceEvent {
  id: string;
  atMs: number;
  channel: ResilienceChannel;
  level: 'info' | 'warn' | 'error' | 'ok';
  message: string;
}

export interface PersistedMutationSpec {
  kind: string;
  uid: string;
  payload: Record<string, unknown>;
}

export interface ChannelResilienceState {
  channel: ResilienceChannel;
  status: ChannelHealthStatus;
  attempt: number;
  nextRetryAtMs: number | null;
  queueSize: number;
  activeConnections: number | null;
  broadcastIntervalMs: number | null;
  serverThrottled: boolean;
  transportMode: SseTransportMode;
  lastError: string | null;
  lastSuccessAtMs: number | null;
  lastUpdatedAtMs: number;
}

export interface ResilienceSnapshot {
  firestore: ChannelResilienceState;
  sse: ChannelResilienceState;
  isAnyDegraded: boolean;
  totalQueued: number;
  events: ResilienceEvent[];
}

interface QueuedTask {
  id: string;
  dedupeKey: string;
  label: string;
  run: (() => Promise<unknown>) | null;
  persisted?: PersistedMutationSpec;
  attempts: number;
  maxAttempts: number;
  enqueuedAtMs: number;
  nextRunAtMs: number;
  isQuotaError?: boolean;
}

type SerializedQueuedTask = Omit<QueuedTask, 'run'>;

type ReplayHandler = (uid: string, payload: Record<string, unknown>) => Promise<unknown>;

type Listener = (snapshot: ResilienceSnapshot) => void;

const QUEUE_STORAGE_KEY = 'busbro_firestore_retry_queue_v1';
const MAX_QUEUE_SIZE = 30;
const MAX_EVENTS = 8;
const BASE_FIRESTORE_RETRY_MS = 2_000;
const BASE_QUOTA_RETRY_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;
const MIN_DRAIN_GAP_MS = 600;
const THROTTLED_DRAIN_GAP_MS = 2_000;

function makeInitialChannel(channel: ResilienceChannel): ChannelResilienceState {
  return {
    channel,
    status: 'healthy',
    attempt: 0,
    nextRetryAtMs: null,
    queueSize: 0,
    activeConnections: null,
    broadcastIntervalMs: null,
    serverThrottled: false,
    transportMode: 'sse',
    lastError: null,
    lastSuccessAtMs: null,
    lastUpdatedAtMs: Date.now(),
  };
}

const state: {
  firestore: ChannelResilienceState;
  sse: ChannelResilienceState;
} = {
  firestore: makeInitialChannel('firestore'),
  sse: makeInitialChannel('sse'),
};

const listeners = new Set<Listener>();
const firestoreQueue: QueuedTask[] = [];
const recentEvents: ResilienceEvent[] = [];
const replayHandlers = new Map<string, ReplayHandler>();
let drainTimer: ReturnType<typeof setTimeout> | null = null;
let isDraining = false;
let onlineListenerBound = false;
let queueHydrated = false;

function hasLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function persistQueue(): void {
  if (!hasLocalStorage()) return;
  try {
    const serializable: SerializedQueuedTask[] = firestoreQueue
      .filter((item) => Boolean(item.persisted))
      .slice(-MAX_QUEUE_SIZE)
      .map(({ run: _run, ...rest }) => rest);
    if (serializable.length === 0) {
      window.localStorage.removeItem(QUEUE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(serializable));
    }
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function hydrateQueueIfNeeded(): void {
  if (queueHydrated || !hasLocalStorage()) return;
  queueHydrated = true;
  try {
    const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    for (const item of parsed.slice(0, MAX_QUEUE_SIZE)) {
      if (
        item &&
        typeof item.id === 'string' &&
        typeof item.dedupeKey === 'string' &&
        typeof item.label === 'string' &&
        item.persisted &&
        typeof item.persisted.kind === 'string' &&
        typeof item.persisted.uid === 'string' &&
        item.persisted.payload &&
        typeof item.persisted.payload === 'object' &&
        typeof item.enqueuedAtMs === 'number' &&
        item.enqueuedAtMs >= cutoffMs
      ) {
        if (!firestoreQueue.some((existing) => existing.dedupeKey === item.dedupeKey)) {
          firestoreQueue.push({
            id: item.id,
            dedupeKey: item.dedupeKey,
            label: item.label,
            run: null,
            persisted: item.persisted as PersistedMutationSpec,
            attempts: typeof item.attempts === 'number' ? item.attempts : 0,
            maxAttempts: typeof item.maxAttempts === 'number' ? item.maxAttempts : 5,
            enqueuedAtMs: item.enqueuedAtMs,
            nextRunAtMs: Date.now() + 1_500,
            isQuotaError: Boolean(item.isQuotaError),
          });
        }
      }
    }
    if (firestoreQueue.length > 0) {
      state.firestore.queueSize = firestoreQueue.length;
      state.firestore.status = isBrowserOffline() ? 'offline' : 'backing_off';
      recordResilienceEvent(
        'firestore',
        'info',
        `Restored ${firestoreQueue.length} queued write${firestoreQueue.length === 1 ? '' : 's'} from previous session`
      );
    }
  } catch {
    // Ignore corrupt cache entries
  }
}

export function registerFirestoreReplayHandler(kind: string, handler: ReplayHandler): void {
  replayHandlers.set(kind, handler);
}

export function resumePersistedFirestoreQueue(uid: string): void {
  hydrateQueueIfNeeded();
  if (!uid || firestoreQueue.length === 0) return;
  const hasMatchingTask = firestoreQueue.some((t) => t.persisted?.uid === uid);
  if (!hasMatchingTask) return;
  const now = Date.now();
  for (const task of firestoreQueue) {
    if (task.persisted?.uid === uid) {
      task.nextRunAtMs = Math.min(task.nextRunAtMs, now + 800);
    }
  }
  emit();
  if (!isBrowserOffline()) {
    scheduleDrain(800);
  }
}

export function recordResilienceEvent(
  channel: ResilienceChannel,
  level: ResilienceEvent['level'],
  message: string
): void {
  const cleanMsg = message.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!cleanMsg) return;
  const latest = recentEvents[0];
  if (
    latest &&
    latest.channel === channel &&
    latest.message === cleanMsg &&
    Date.now() - latest.atMs < 4_000
  ) {
    return;
  }
  recentEvents.unshift({
    id: `re-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    atMs: Date.now(),
    channel,
    level,
    message: cleanMsg,
  });
  if (recentEvents.length > MAX_EVENTS) {
    recentEvents.length = MAX_EVENTS;
  }
}

/**
 * Exponential backoff with equal jitter to avoid thundering-herd retries
 * when many commuters reconnect concurrently under heavy traffic.
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseMs = BASE_FIRESTORE_RETRY_MS,
  maxMs = MAX_BACKOFF_MS
): number {
  const safeAttempt = Math.max(1, Math.min(attempt, 8));
  const exp = Math.min(maxMs, baseMs * 2 ** (safeAttempt - 1));
  const jitter = Math.random() * exp * 0.5;
  return Math.round(exp * 0.5 + jitter);
}

export function isQuotaOrRateLimitError(error: unknown): boolean {
  const text = extractErrorMessage(error).toLowerCase();
  return (
    text.includes('resource-exhausted') ||
    text.includes('quota exceeded') ||
    text.includes('too many requests') ||
    text.includes('429') ||
    text.includes('rate limit')
  );
}

export function isRetryableFirestoreError(error: unknown): boolean {
  const text = extractErrorMessage(error).toLowerCase();

  // Never queue permanent auth/validation/security rule failures
  if (
    text.includes('permission-denied') ||
    text.includes('missing or insufficient permissions') ||
    text.includes('unauthenticated') ||
    text.includes('invalid-argument') ||
    text.includes('not-found') ||
    text.includes('already-exists') ||
    text.includes('failed-precondition')
  ) {
    return false;
  }

  return (
    isQuotaOrRateLimitError(error) ||
    text.includes('unavailable') ||
    text.includes('deadline-exceeded') ||
    text.includes('aborted') ||
    text.includes('internal') ||
    text.includes('network') ||
    text.includes('failed to fetch') ||
    text.includes('fetch failed') ||
    text.includes('load failed') ||
    text.includes('timeout') ||
    text.includes('502') ||
    text.includes('503') ||
    text.includes('504') ||
    text.includes('500') ||
    text.includes('offline')
  );
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return String(error ?? 'Unknown error');
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function buildSnapshot(): ResilienceSnapshot {
  hydrateQueueIfNeeded();
  const firestore = { ...state.firestore, queueSize: firestoreQueue.length };
  const sse = { ...state.sse };
  const isAnyDegraded =
    firestore.status !== 'healthy' ||
    sse.status !== 'healthy' ||
    sse.transportMode === 'polling' ||
    firestore.queueSize > 0;
  return {
    firestore,
    sse,
    isAnyDegraded,
    totalQueued: firestoreQueue.length,
    events: [...recentEvents],
  };
}

export function buildResilienceDiagnostics(): string {
  const snap = buildSnapshot();
  return JSON.stringify(
    {
      capturedAt: new Date().toISOString(),
      online: !isBrowserOffline(),
      sse: snap.sse,
      firestore: snap.firestore,
      queuedLabels: firestoreQueue.map((t) => ({
        label: t.label,
        attempts: t.attempts,
        persisted: Boolean(t.persisted),
      })),
      recentEvents: snap.events.map((e) => ({
        time: new Date(e.atMs).toISOString(),
        channel: e.channel,
        level: e.level,
        message: e.message,
      })),
    },
    null,
    2
  );
}

function emit(): void {
  const snap = buildSnapshot();
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch {
      // Isolate listener errors
    }
  }
}

export function getResilienceSnapshot(): ResilienceSnapshot {
  return buildSnapshot();
}

export function subscribeResilienceState(listener: Listener): () => void {
  ensureOnlineListener();
  hydrateQueueIfNeeded();
  listeners.add(listener);
  listener(buildSnapshot());
  return () => {
    listeners.delete(listener);
  };
}

function ensureOnlineListener(): void {
  if (onlineListenerBound || typeof window === 'undefined') return;
  onlineListenerBound = true;
  window.addEventListener('online', () => {
    recordResilienceEvent('sse', 'info', 'Network restored — resuming live sync');
    if (firestoreQueue.length > 0) {
      flushFirestoreQueueNow();
    } else {
      emit();
    }
  });
  window.addEventListener('offline', () => {
    recordResilienceEvent('sse', 'warn', 'Device went offline');
    updateChannelState('firestore', {
      status: 'offline',
      lastUpdatedAtMs: Date.now(),
    });
    updateChannelState('sse', {
      status: 'offline',
      lastUpdatedAtMs: Date.now(),
    });
  });
}

export function updateChannelState(
  channel: ResilienceChannel,
  patch: Partial<ChannelResilienceState>
): void {
  state[channel] = {
    ...state[channel],
    ...patch,
    channel,
    queueSize: channel === 'firestore' ? firestoreQueue.length : 0,
    lastUpdatedAtMs: Date.now(),
  };
  emit();
}

export function reportChannelHealthy(channel: ResilienceChannel): void {
  const current = state[channel];
  const preserveThrottle = channel === 'sse' && current.serverThrottled;
  const nextStatus: ChannelHealthStatus = preserveThrottle ? 'throttled' : 'healthy';

  if (
    current.status === nextStatus &&
    current.attempt === 0 &&
    current.nextRetryAtMs === null &&
    current.lastError === null &&
    (channel !== 'sse' || current.transportMode === 'sse') &&
    (channel !== 'firestore' || firestoreQueue.length === 0)
  ) {
    state[channel].lastSuccessAtMs = Date.now();
    return;
  }

  if (current.status !== nextStatus) {
    recordResilienceEvent(
      channel,
      'ok',
      preserveThrottle
        ? 'Connected (adaptive server throttle active)'
        : channel === 'sse'
          ? 'Live SSE stream healthy'
          : 'Firestore cloud sync healthy'
    );
  }

  updateChannelState(channel, {
    status: nextStatus,
    attempt: 0,
    nextRetryAtMs: null,
    lastError: null,
    lastSuccessAtMs: Date.now(),
  });
}

export function reportSseTransportMode(mode: SseTransportMode): void {
  if (state.sse.transportMode === mode) return;
  recordResilienceEvent(
    'sse',
    mode === 'polling' ? 'warn' : 'ok',
    mode === 'polling'
      ? 'Switched to ETag HTTP polling fallback'
      : 'Restored real-time SSE stream'
  );
  updateChannelState('sse', { transportMode: mode });
}

export function reportChannelBackoff(
  channel: ResilienceChannel,
  params: {
    attempt: number;
    delayMs: number;
    error: unknown;
    throttled?: boolean;
    offline?: boolean;
  }
): void {
  const cleanMsg = extractErrorMessage(params.error).replace(/\s+/g, ' ').slice(0, 140);
  const nextStatus: ChannelHealthStatus = params.offline
    ? 'offline'
    : params.throttled || isQuotaOrRateLimitError(params.error)
      ? 'throttled'
      : 'backing_off';

  recordResilienceEvent(
    channel,
    nextStatus === 'offline' ? 'error' : 'warn',
    params.delayMs > 0
      ? `${cleanMsg} (retry in ${Math.max(1, Math.ceil(params.delayMs / 1000))}s)`
      : cleanMsg
  );

  updateChannelState(channel, {
    status: nextStatus,
    attempt: params.attempt,
    nextRetryAtMs: params.delayMs > 0 ? Date.now() + params.delayMs : null,
    lastError: cleanMsg,
  });
}

export function reportSseServerMeta(meta: {
  throttled: boolean;
  activeConnections?: number;
  broadcastIntervalMs?: number;
}): void {
  const current = state.sse;
  const nextStatus: ChannelHealthStatus =
    current.status === 'offline' || current.status === 'backing_off'
      ? current.status
      : meta.throttled
        ? 'throttled'
        : 'healthy';

  if (current.serverThrottled !== meta.throttled) {
    recordResilienceEvent(
      'sse',
      meta.throttled ? 'warn' : 'ok',
      meta.throttled
        ? `Heavy traffic (${meta.activeConnections ?? '?'} clients) — 20s throttle`
        : 'Traffic normalized — 12s cadence restored'
    );
  }

  updateChannelState('sse', {
    serverThrottled: meta.throttled,
    activeConnections:
      typeof meta.activeConnections === 'number'
        ? meta.activeConnections
        : current.activeConnections,
    broadcastIntervalMs:
      typeof meta.broadcastIntervalMs === 'number'
        ? meta.broadcastIntervalMs
        : current.broadcastIntervalMs,
    status: nextStatus,
  });
}

function scheduleDrain(delayMs?: number): void {
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  if (firestoreQueue.length === 0) return;

  const now = Date.now();
  const earliestRun = firestoreQueue.reduce(
    (min, item) => Math.min(min, item.nextRunAtMs),
    Number.POSITIVE_INFINITY
  );
  const computedDelay =
    typeof delayMs === 'number' ? Math.max(0, delayMs) : Math.max(250, earliestRun - now);

  drainTimer = setTimeout(() => {
    drainTimer = null;
    void drainFirestoreQueue();
  }, computedDelay);
}

async function executeQueuedTask(task: QueuedTask): Promise<void> {
  if (task.run) {
    await task.run();
    return;
  }
  if (task.persisted) {
    const handler = replayHandlers.get(task.persisted.kind);
    if (!handler) {
      throw new Error(`No replay handler registered for ${task.persisted.kind}`);
    }
    await handler(task.persisted.uid, task.persisted.payload);
  }
}

async function drainFirestoreQueue(): Promise<void> {
  hydrateQueueIfNeeded();
  if (isDraining || firestoreQueue.length === 0) return;
  if (isBrowserOffline()) {
    updateChannelState('firestore', {
      status: 'offline',
      nextRetryAtMs: null,
    });
    return;
  }

  isDraining = true;
  try {
    const now = Date.now();
    const readyIdx = firestoreQueue.findIndex(
      (t) =>
        t.nextRunAtMs <= now &&
        (Boolean(t.run) || (Boolean(t.persisted) && replayHandlers.has(t.persisted!.kind)))
    );
    if (readyIdx === -1) {
      scheduleDrain();
      return;
    }

    const [task] = firestoreQueue.splice(readyIdx, 1);
    persistQueue();
    updateChannelState('firestore', { queueSize: firestoreQueue.length });

    try {
      await executeQueuedTask(task);
      recordResilienceEvent('firestore', 'ok', `Synced queued: ${task.label}`);
      const gapMs =
        state.firestore.status === 'throttled' ? THROTTLED_DRAIN_GAP_MS : MIN_DRAIN_GAP_MS;
      if (firestoreQueue.length === 0) {
        reportChannelHealthy('firestore');
      } else {
        updateChannelState('firestore', {
          lastSuccessAtMs: Date.now(),
          lastError: null,
        });
        scheduleDrain(gapMs);
      }
    } catch (error) {
      if (!isRetryableFirestoreError(error) || task.attempts + 1 >= task.maxAttempts) {
        recordResilienceEvent('firestore', 'error', `Dropped queued write: ${task.label}`);
        updateChannelState('firestore', {
          status: firestoreQueue.length > 0 ? state.firestore.status : 'healthy',
          lastError: extractErrorMessage(error).slice(0, 140),
          nextRetryAtMs: null,
        });
        if (firestoreQueue.length > 0) {
          scheduleDrain(THROTTLED_DRAIN_GAP_MS);
        }
      } else {
        const isQuota = isQuotaOrRateLimitError(error) || Boolean(task.isQuotaError);
        const nextAttempt = task.attempts + 1;
        const delayMs = computeBackoffDelayMs(
          nextAttempt,
          isQuota ? BASE_QUOTA_RETRY_MS : BASE_FIRESTORE_RETRY_MS,
          MAX_BACKOFF_MS
        );
        firestoreQueue.push({
          ...task,
          attempts: nextAttempt,
          isQuotaError: isQuota,
          nextRunAtMs: Date.now() + delayMs,
        });
        persistQueue();
        reportChannelBackoff('firestore', {
          attempt: nextAttempt,
          delayMs,
          error,
          throttled: isQuota || nextAttempt >= 2,
          offline: isBrowserOffline(),
        });
        scheduleDrain(delayMs);
      }
    }
  } finally {
    isDraining = false;
  }
}

export function enqueueFirestoreRetry(params: {
  dedupeKey: string;
  label: string;
  run: () => Promise<unknown>;
  persisted?: PersistedMutationSpec;
  error: unknown;
  maxAttempts?: number;
}): boolean {
  if (!isRetryableFirestoreError(params.error)) {
    return false;
  }

  ensureOnlineListener();
  hydrateQueueIfNeeded();
  const isQuota = isQuotaOrRateLimitError(params.error);
  const existingIdx = firestoreQueue.findIndex((t) => t.dedupeKey === params.dedupeKey);
  const prevAttempts = existingIdx >= 0 ? firestoreQueue[existingIdx].attempts : 0;
  const nextAttempt = prevAttempts + 1;
  const delayMs = computeBackoffDelayMs(
    nextAttempt,
    isQuota ? BASE_QUOTA_RETRY_MS : BASE_FIRESTORE_RETRY_MS,
    MAX_BACKOFF_MS
  );

  const task: QueuedTask = {
    id: `fq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dedupeKey: params.dedupeKey,
    label: params.label,
    run: params.run,
    persisted: params.persisted,
    attempts: nextAttempt,
    maxAttempts: params.maxAttempts ?? 5,
    enqueuedAtMs: Date.now(),
    nextRunAtMs: Date.now() + delayMs,
    isQuotaError: isQuota,
  };

  if (existingIdx >= 0) {
    firestoreQueue[existingIdx] = task;
  } else {
    if (firestoreQueue.length >= MAX_QUEUE_SIZE) {
      firestoreQueue.shift();
    }
    firestoreQueue.push(task);
  }

  persistQueue();

  reportChannelBackoff('firestore', {
    attempt: nextAttempt,
    delayMs,
    error: params.error,
    throttled: isQuota || nextAttempt >= 2 || firestoreQueue.length >= 3,
    offline: isBrowserOffline(),
  });

  if (!isBrowserOffline()) {
    scheduleDrain(delayMs);
  }
  return true;
}

export function flushFirestoreQueueNow(): void {
  hydrateQueueIfNeeded();
  if (firestoreQueue.length === 0) return;
  recordResilienceEvent(
    'firestore',
    'info',
    `Manual flush requested (${firestoreQueue.length} queued)`
  );
  const now = Date.now();
  for (const task of firestoreQueue) {
    task.nextRunAtMs = now;
  }
  updateChannelState('firestore', {
    nextRetryAtMs: now,
    status: isBrowserOffline() ? 'offline' : 'backing_off',
  });
  if (!isBrowserOffline()) {
    scheduleDrain(0);
  }
}

export function clearFirestoreQueue(): void {
  firestoreQueue.length = 0;
  persistQueue();
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  recordResilienceEvent('firestore', 'info', 'Cleared retry queue');
  reportChannelHealthy('firestore');
}

export async function runFirestoreReadWithBackoff<T>(
  operation: () => Promise<T>,
  maxAttempts = 2
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      const result = await operation();
      reportChannelHealthy('firestore');
      return result;
    } catch (error) {
      attempt += 1;
      if (!isRetryableFirestoreError(error) || attempt >= maxAttempts || isBrowserOffline()) {
        if (isRetryableFirestoreError(error)) {
          const isQuota = isQuotaOrRateLimitError(error);
          reportChannelBackoff('firestore', {
            attempt,
            delayMs: isQuota ? BASE_QUOTA_RETRY_MS : 0,
            error,
            throttled: isQuota,
            offline: isBrowserOffline(),
          });
        }
        throw error;
      }
      const isQuota = isQuotaOrRateLimitError(error);
      const delayMs = computeBackoffDelayMs(
        attempt,
        isQuota ? BASE_QUOTA_RETRY_MS : 1_200,
        15_000
      );
      reportChannelBackoff('firestore', {
        attempt,
        delayMs,
        error,
        throttled: isQuota || attempt >= 2,
        offline: isBrowserOffline(),
      });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
