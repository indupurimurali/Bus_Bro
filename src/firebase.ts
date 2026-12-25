import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore/lite';
import firebaseConfig from '../firebase-applet-config.json';
import type { SavedCommute } from './shared/savedCommutes.ts';
import type {
  AuthUser,
  CrowdLevel,
  CrowdReport,
  RiderSignalReport,
  RiderSignalTag,
  SearchHistoryCategory,
  SearchHistoryItem,
  StopNote,
} from './shared/types.ts';
import {
  enqueueFirestoreRetry,
  registerFirestoreReplayHandler,
  reportChannelHealthy,
  resumePersistedFirestoreQueue,
  runFirestoreReadWithBackoff,
} from './utils/backoffQueue.ts';

// Use firebase/firestore/lite (standard HTTPS REST transport) so every read and
// write connects directly over fetch without opening persistent WebChannel
// Listen streams that time out after 10 seconds in proxied or sandboxed browsers.
// Use 'silent' so aborted/transient fetch rejections inside the SDK don't emit
// spurious "RPC_ERROR HTTP error has no status" console errors; all real errors
// are surfaced explicitly through handleFirestoreError() below.
setLogLevel('silent');

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Firebase Auth 13.5.0 known SDK bug workaround:
// When a popup closes or fails origin/storage validation inside an embedded iframe,
// PopupOperation.reject() can be invoked a second time asynchronously after
// pendingPromise was already cleared to null, throwing an uncaught internal assertion.
// Suppress only that specific orphaned SDK timer assertion so it never crashes the UI.
if (typeof window !== 'undefined') {
  const isOrphanedPopupAssertion = (reason: unknown): boolean => {
    const text =
      reason instanceof Error
        ? `${reason.message}\n${reason.stack || ''}`
        : typeof reason === 'string'
          ? reason
          : '';
    return text.includes('Pending promise was never set');
  };

  window.addEventListener('unhandledrejection', (event) => {
    if (isOrphanedPopupAssertion(event.reason)) {
      event.preventDefault();
    }
  });

  window.addEventListener('error', (event) => {
    if (isOrphanedPopupAssertion(event.error ?? event.message)) {
      event.preventDefault();
    }
  });
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

// Validate Firestore server connectivity on startup (getDoc in Firestore Lite always hits server)
async function testConnection(): Promise<void> {
  if (isBrowserOffline()) return;
  try {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    if (isBrowserOffline()) return;
    await getDoc(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// Blueprint-synchronized sanitization helpers (matching firebase-blueprint.json & firestore.rules)
function sanitizeIdList(ids: string[], maxLen: number): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const clean = raw.trim().slice(0, 128);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    unique.push(clean);
    if (unique.length >= maxLen) break;
  }
  return unique;
}

function sanitizeDisplayName(raw: string | null | undefined): string {
  const clean = (raw || 'BUS_BRO Commuter').trim().slice(0, 80);
  return clean.length >= 1 ? clean : 'BUS_BRO Commuter';
}

function sanitizeEmail(raw: string | null | undefined, uid: string): string {
  const clean = (raw || `${uid}@busbro.app`).trim().toLowerCase().slice(0, 160);
  return clean.length >= 3 ? clean : `${uid}@busbro.app`;
}

function sanitizeQueryText(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, 120);
}

function sanitizeResultSummary(raw: string): string {
  return raw.trim().slice(0, 200);
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

export async function ensureFirebaseUserProfile(
  fbUser: FirebaseUser,
  initialSavedRoutes: string[] = [],
  initialSavedStops: string[] = []
): Promise<AuthUser> {
  const uid = fbUser.uid;
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  if (typeof auth.authStateReady === 'function') {
    await auth.authStateReady();
  }

  let snap;
  try {
    snap = await runFirestoreReadWithBackoff(() => getDoc(userRef), 2);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (snap.exists()) {
    const data = snap.data();
    const savedRouteIds = Array.isArray(data.savedRouteIds)
      ? data.savedRouteIds.filter((x): x is string => typeof x === 'string')
      : [];
    const savedStopIds = Array.isArray(data.savedStopIds)
      ? data.savedStopIds.filter((x): x is string => typeof x === 'string')
      : [];
    return {
      id: uid,
      name: typeof data.displayName === 'string' ? data.displayName : sanitizeDisplayName(fbUser.displayName),
      email: typeof data.email === 'string' ? data.email : sanitizeEmail(fbUser.email, uid),
      role: data.role === 'dispatcher' ? 'dispatcher' : 'commuter',
      provider: 'google',
      photoUrl: fbUser.photoURL,
      savedRouteIds,
      savedStopIds,
    };
  }

  const displayName = sanitizeDisplayName(fbUser.displayName);
  const email = sanitizeEmail(fbUser.email, uid);
  const savedRouteIds = sanitizeIdList(initialSavedRoutes, 20);
  const savedStopIds = sanitizeIdList(initialSavedStops, 30);

  try {
    await runFirestoreReadWithBackoff(
      () =>
        setDoc(userRef, {
          uid,
          displayName,
          email,
          role: 'commuter',
          savedRouteIds,
          savedStopIds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      2
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }

  return {
    id: uid,
    name: displayName,
    email,
    role: 'commuter',
    provider: 'google',
    photoUrl: fbUser.photoURL,
    savedRouteIds,
    savedStopIds,
  };
}

let activeGoogleSignIn: Promise<AuthUser> | null = null;

export async function signInWithGoogleAccount(
  initialSavedRoutes: string[] = [],
  initialSavedStops: string[] = []
): Promise<AuthUser> {
  if (activeGoogleSignIn) {
    return activeGoogleSignIn;
  }

  const runSignIn = async (): Promise<AuthUser> => {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, provider, browserPopupRedirectResolver);
    return ensureFirebaseUserProfile(result.user, initialSavedRoutes, initialSavedStops);
  };

  activeGoogleSignIn = runSignIn().finally(() => {
    activeGoogleSignIn = null;
  });

  return activeGoogleSignIn;
}

export async function signOutFirebaseAccount(): Promise<void> {
  if (auth.currentUser) {
    await signOut(auth);
  }
}

export function subscribeToFirebaseAuth(
  callback: (fbUser: FirebaseUser | null) => void
): () => void {
  return onAuthStateChanged(auth, (fbUser) => {
    if (fbUser?.uid) {
      resumePersistedFirestoreQueue(fbUser.uid);
    }
    callback(fbUser);
  });
}

export async function syncFirebasePreferences(
  uid: string,
  savedRouteIds: string[],
  savedStopIds: string[]
): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const userPath = `users/${uid}`;
  const savedRouteIdsClean = sanitizeIdList(savedRouteIds, 20);
  const savedStopIdsClean = sanitizeIdList(savedStopIds, 30);
  const writeOp = () =>
    updateDoc(doc(db, 'users', uid), {
      savedRouteIds: savedRouteIdsClean,
      savedStopIds: savedStopIdsClean,
      updatedAt: serverTimestamp(),
    });
  try {
    await writeOp();
    reportChannelHealthy('firestore');
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `prefs:${uid}`,
        label: 'Sync saved routes & stops',
        run: writeOp,
        persisted: {
          kind: 'prefs',
          uid,
          payload: { savedRouteIds: savedRouteIdsClean, savedStopIds: savedStopIdsClean },
        },
        error,
      })
    ) {
      return;
    }
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

const USER_CLOUD_CACHE_TTL_MS = 10 * 60 * 1000;

function readUserCache<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt: number; data: T };
    if (
      parsed &&
      typeof parsed.savedAt === 'number' &&
      Date.now() - parsed.savedAt < USER_CLOUD_CACHE_TTL_MS &&
      Array.isArray(parsed.data)
    ) {
      return parsed.data;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeUserCache<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // Ignore storage write errors
  }
}

function invalidateUserCache(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export async function loadCloudSearchHistory(uid: string): Promise<SearchHistoryItem[]> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || isBrowserOffline()) return [];
  const cacheKey = `busbro_cloud_history_${uid}`;
  const cached = readUserCache<SearchHistoryItem[]>(cacheKey);
  if (cached) return cached;

  const colPath = `users/${uid}/searchHistory`;
  try {
    const q = query(
      collection(db, 'users', uid, 'searchHistory'),
      where('userId', '==', uid),
      limit(15)
    );
    const snap = await runFirestoreReadWithBackoff(() => getDocs(q), 2);
    const items: SearchHistoryItem[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const cat = data.category;
      const category: SearchHistoryCategory =
        cat === 'bus' || cat === 'route' || cat === 'stop' || cat === 'ai' ? cat : 'bus';
      items.push({
        id: docSnap.id,
        query: typeof data.query === 'string' ? data.query : '',
        category,
        resultSummary: typeof data.resultSummary === 'string' ? data.resultSummary : '',
        createdAt: timestampToIso(data.createdAt),
        syncedToCloud: true,
      });
    });

    items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    writeUserCache(cacheKey, items);
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function saveCloudSearchHistoryItem(
  uid: string,
  params: { query: string; category: SearchHistoryCategory; resultSummary: string }
): Promise<SearchHistoryItem | null> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return null;
  const cleanQuery = sanitizeQueryText(params.query);
  if (!cleanQuery) return null;
  const cleanSummary = sanitizeResultSummary(params.resultSummary);
  const rand = Math.random().toString(36).slice(2, 8);
  const entryId = `sh-${Date.now()}-${rand}`;
  const docPath = `users/${uid}/searchHistory/${entryId}`;

  const payload = {
    userId: uid,
    query: cleanQuery,
    category: params.category,
    resultSummary: cleanSummary,
    createdAt: serverTimestamp(),
  };
  const writeOp = () => setDoc(doc(db, 'users', uid, 'searchHistory', entryId), payload);

  try {
    await writeOp();
    invalidateUserCache(`busbro_cloud_history_${uid}`);
    reportChannelHealthy('firestore');
    return {
      id: entryId,
      query: cleanQuery,
      category: params.category,
      resultSummary: cleanSummary,
      createdAt: new Date().toISOString(),
      syncedToCloud: true,
    };
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `search:${uid}:${params.category}:${cleanQuery.toLowerCase()}`,
        label: 'Save search history',
        run: writeOp,
        persisted: {
          kind: 'search_save',
          uid,
          payload: {
            entryId,
            query: cleanQuery,
            category: params.category,
            resultSummary: cleanSummary,
          },
        },
        error,
      })
    ) {
      return null;
    }
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function deleteCloudSearchHistoryItem(uid: string, entryId: string): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entryId)) return;
  const docPath = `users/${uid}/searchHistory/${entryId}`;
  const writeOp = () => deleteDoc(doc(db, 'users', uid, 'searchHistory', entryId));
  try {
    await writeOp();
    invalidateUserCache(`busbro_cloud_history_${uid}`);
    reportChannelHealthy('firestore');
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `search-del:${uid}:${entryId}`,
        label: 'Delete search item',
        run: writeOp,
        persisted: { kind: 'search_del', uid, payload: { entryId } },
        error,
      })
    ) {
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export async function clearCloudSearchHistory(uid: string, entryIds: string[]): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || entryIds.length === 0) return;
  const colPath = `users/${uid}/searchHistory`;
  const validIds = entryIds.slice(0, 25).filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  if (validIds.length === 0) return;
  const writeOp = () => {
    const batch = writeBatch(db);
    for (const id of validIds) {
      batch.delete(doc(db, 'users', uid, 'searchHistory', id));
    }
    return batch.commit();
  };
  try {
    await writeOp();
    invalidateUserCache(`busbro_cloud_history_${uid}`);
    reportChannelHealthy('firestore');
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `search-clear:${uid}`,
        label: 'Clear search history',
        run: writeOp,
        persisted: { kind: 'search_clear', uid, payload: { entryIds: validIds } },
        error,
      })
    ) {
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, colPath);
  }
}

export async function loadCloudSavedCommutes(uid: string): Promise<SavedCommute[]> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || isBrowserOffline()) return [];
  const cacheKey = `busbro_cloud_commutes_${uid}`;
  const cached = readUserCache<SavedCommute[]>(cacheKey);
  if (cached) return cached;

  const colPath = `users/${uid}/savedCommutes`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedCommutes'),
      where('userId', '==', uid),
      limit(10)
    );
    const snap = await runFirestoreReadWithBackoff(() => getDocs(q), 2);
    const items: SavedCommute[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (
        typeof data.fromStopId === 'string' &&
        typeof data.toStopId === 'string' &&
        typeof data.label === 'string'
      ) {
        items.push({
          id: docSnap.id,
          label: data.label,
          fromStopId: data.fromStopId,
          fromStopName: typeof data.fromStopName === 'string' ? data.fromStopName : data.fromStopId,
          toStopId: data.toStopId,
          toStopName: typeof data.toStopName === 'string' ? data.toStopName : data.toStopId,
          createdAt: timestampToIso(data.createdAt),
        });
      }
    });
    items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    writeUserCache(cacheKey, items);
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function saveCloudSavedCommute(
  uid: string,
  commute: SavedCommute
): Promise<SavedCommute | null> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return null;
  const safeId = /^[a-zA-Z0-9_-]{1,128}$/.test(commute.id)
    ? commute.id
    : `cm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const docPath = `users/${uid}/savedCommutes/${safeId}`;
  const cleanLabel = commute.label.trim().slice(0, 60) || 'Commute';
  const cleanFromId = commute.fromStopId.trim().slice(0, 128);
  const cleanFromName = commute.fromStopName.trim().slice(0, 120) || cleanFromId;
  const cleanToId = commute.toStopId.trim().slice(0, 128);
  const cleanToName = commute.toStopName.trim().slice(0, 120) || cleanToId;
  if (!cleanFromId || !cleanToId) return null;

  const writeOp = async () => {
    const docRef = doc(db, 'users', uid, 'savedCommutes', safeId);
    const existingSnap = await getDoc(docRef);
    if (existingSnap.exists()) {
      await updateDoc(docRef, {
        label: cleanLabel,
        fromStopId: cleanFromId,
        fromStopName: cleanFromName,
        toStopId: cleanToId,
        toStopName: cleanToName,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        userId: uid,
        label: cleanLabel,
        fromStopId: cleanFromId,
        fromStopName: cleanFromName,
        toStopId: cleanToId,
        toStopName: cleanToName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  };

  try {
    await writeOp();
    invalidateUserCache(`busbro_cloud_commutes_${uid}`);
    reportChannelHealthy('firestore');
    return {
      ...commute,
      id: safeId,
      label: cleanLabel,
      fromStopId: cleanFromId,
      fromStopName: cleanFromName,
      toStopId: cleanToId,
      toStopName: cleanToName,
    };
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `commute:${uid}:${safeId}`,
        label: `Save commute: ${cleanLabel}`,
        run: writeOp,
        persisted: {
          kind: 'commute_save',
          uid,
          payload: {
            id: safeId,
            label: cleanLabel,
            fromStopId: cleanFromId,
            fromStopName: cleanFromName,
            toStopId: cleanToId,
            toStopName: cleanToName,
          },
        },
        error,
      })
    ) {
      return null;
    }
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function deleteCloudSavedCommute(uid: string, commuteId: string): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(commuteId)) return;
  const docPath = `users/${uid}/savedCommutes/${commuteId}`;
  const writeOp = () => deleteDoc(doc(db, 'users', uid, 'savedCommutes', commuteId));
  try {
    await writeOp();
    invalidateUserCache(`busbro_cloud_commutes_${uid}`);
    reportChannelHealthy('firestore');
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `commute-del:${uid}:${commuteId}`,
        label: 'Delete saved commute',
        run: writeOp,
        persisted: { kind: 'commute_del', uid, payload: { commuteId } },
        error,
      })
    ) {
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export type CommunityReportKind = 'crowd' | 'signal' | 'note';

export interface CloudCommunityReportInput {
  kind: CommunityReportKind;
  busId?: string;
  routeCode?: string;
  stopId?: string;
  value: string;
}

export interface LoadedCommunityReports {
  crowdReports: CrowdReport[];
  riderSignals: RiderSignalReport[];
  stopNotes: StopNote[];
}

export async function saveCloudCommunityReport(
  uid: string,
  input: CloudCommunityReportInput
): Promise<string | null> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return null;
  if (!auth.currentUser.emailVerified) return null;

  const cleanBusId = (input.busId || '').trim().slice(0, 128);
  const cleanRouteCode = (input.routeCode || '').trim().slice(0, 32);
  const cleanStopId = (input.stopId || '').trim().slice(0, 128);
  const cleanValue = input.value.trim().slice(0, 140);
  if (!cleanValue) return null;
  if ((input.kind === 'crowd' || input.kind === 'signal') && !cleanBusId) return null;
  if (input.kind === 'note' && (!cleanStopId || cleanValue.length < 3)) return null;

  const reportId = `cr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const docPath = `communityReports/${reportId}`;

  const payload = {
    userId: uid,
    isPublic: true,
    kind: input.kind,
    busId: cleanBusId,
    routeCode: cleanRouteCode,
    stopId: cleanStopId,
    value: cleanValue,
    createdAt: serverTimestamp(),
  };
  const writeOp = () => setDoc(doc(db, 'communityReports', reportId), payload);

  try {
    await writeOp();
    reportChannelHealthy('firestore');
    return reportId;
  } catch (error) {
    if (
      enqueueFirestoreRetry({
        dedupeKey: `report:${uid}:${input.kind}:${cleanBusId || cleanStopId}:${cleanValue.slice(0, 24)}`,
        label: `Sync ${input.kind} report`,
        run: writeOp,
        persisted: {
          kind: 'community_report',
          uid,
          payload: {
            reportId,
            kind: input.kind,
            busId: cleanBusId,
            routeCode: cleanRouteCode,
            stopId: cleanStopId,
            value: cleanValue,
          },
        },
        error,
      })
    ) {
      return null;
    }
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

const COMMUNITY_CACHE_KEY = 'busbro_cloud_community_cache_v1';
const COMMUNITY_CACHE_TTL_MS = 5 * 60 * 1000;

export async function loadCloudCommunityReports(): Promise<LoadedCommunityReports> {
  if (!auth.currentUser || isBrowserOffline()) {
    return { crowdReports: [], riderSignals: [], stopNotes: [] };
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(COMMUNITY_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { savedAt: number; data: LoadedCommunityReports };
        if (
          parsed &&
          typeof parsed.savedAt === 'number' &&
          Date.now() - parsed.savedAt < COMMUNITY_CACHE_TTL_MS &&
          parsed.data
        ) {
          return parsed.data;
        }
      }
    } catch {
      // Ignore cache read errors
    }
  }
  const colPath = 'communityReports';
  try {
    const q = query(
      collection(db, 'communityReports'),
      where('isPublic', '==', true),
      limit(20)
    );
    const snap = await runFirestoreReadWithBackoff(() => getDocs(q), 2);

    const crowdCounts = new Map<string, { routeCode: string; counts: Record<CrowdLevel, number>; latestIso: string }>();
    const signalCounts = new Map<string, { busId: string; routeCode: string; tag: RiderSignalTag; count: number; latestIso: string }>();
    const stopNotes: StopNote[] = [];

    const validCrowd = (v: string): v is CrowdLevel => v === 'seats' || v === 'standing' || v === 'full';
    const validSignal = (v: string): v is RiderSignalTag =>
      v === 'traffic' || v === 'ac_ok' || v === 'ac_off' || v === 'breakdown' || v === 'missed_stop';

    const cutoffMs = Date.now() - 12 * 60 * 60 * 1000;

    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const createdAt = timestampToIso(data.createdAt);
      const createdMs = new Date(createdAt).getTime();
      if (Number.isFinite(createdMs) && createdMs < cutoffMs) return;

      const kind = data.kind;
      const busId = typeof data.busId === 'string' ? data.busId : '';
      const routeCode = typeof data.routeCode === 'string' ? data.routeCode : '';
      const stopId = typeof data.stopId === 'string' ? data.stopId : '';
      const value = typeof data.value === 'string' ? data.value : '';

      if (kind === 'crowd' && busId && validCrowd(value)) {
        const entry = crowdCounts.get(busId) ?? {
          routeCode,
          counts: { seats: 0, standing: 0, full: 0 },
          latestIso: createdAt,
        };
        entry.counts[value] += 1;
        if (createdAt > entry.latestIso) entry.latestIso = createdAt;
        crowdCounts.set(busId, entry);
      } else if (kind === 'signal' && busId && validSignal(value)) {
        const key = `${busId}:${value}`;
        const entry = signalCounts.get(key) ?? {
          busId,
          routeCode,
          tag: value,
          count: 0,
          latestIso: createdAt,
        };
        entry.count += 1;
        if (createdAt > entry.latestIso) entry.latestIso = createdAt;
        signalCounts.set(key, entry);
      } else if (kind === 'note' && stopId && value.length >= 3) {
        stopNotes.push({
          id: docSnap.id,
          stopId,
          text: value,
          createdAt,
        });
      }
    });

    const crowdReports: CrowdReport[] = [];
    for (const [busId, entry] of crowdCounts.entries()) {
      const levels: CrowdLevel[] = ['seats', 'standing', 'full'];
      let topLevel: CrowdLevel = 'seats';
      let topCount = -1;
      let total = 0;
      for (const lvl of levels) {
        total += entry.counts[lvl];
        if (entry.counts[lvl] > topCount) {
          topCount = entry.counts[lvl];
          topLevel = lvl;
        }
      }
      crowdReports.push({
        busId,
        routeCode: entry.routeCode,
        level: topLevel,
        count: total,
        reportedAt: entry.latestIso,
      });
    }

    const riderSignals: RiderSignalReport[] = Array.from(signalCounts.values())
      .map((s) => ({
        busId: s.busId,
        routeCode: s.routeCode,
        tag: s.tag,
        count: s.count,
        reportedAt: s.latestIso,
      }))
      .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));

    stopNotes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const result: LoadedCommunityReports = {
      crowdReports,
      riderSignals,
      stopNotes: stopNotes.slice(0, 20),
    };
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(
          COMMUNITY_CACHE_KEY,
          JSON.stringify({ savedAt: Date.now(), data: result })
        );
      } catch {
        // Ignore cache write errors
      }
    }
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

// Register durable replay handlers so queued mutations survive page reloads
registerFirestoreReplayHandler('prefs', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const savedRouteIds = Array.isArray(payload.savedRouteIds)
    ? sanitizeIdList(payload.savedRouteIds.filter((x): x is string => typeof x === 'string'), 20)
    : [];
  const savedStopIds = Array.isArray(payload.savedStopIds)
    ? sanitizeIdList(payload.savedStopIds.filter((x): x is string => typeof x === 'string'), 30)
    : [];
  await updateDoc(doc(db, 'users', uid), {
    savedRouteIds,
    savedStopIds,
    updatedAt: serverTimestamp(),
  });
});

registerFirestoreReplayHandler('search_save', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const entryId = typeof payload.entryId === 'string' ? payload.entryId : '';
  const queryText = typeof payload.query === 'string' ? sanitizeQueryText(payload.query) : '';
  const cat = payload.category;
  const category: SearchHistoryCategory =
    cat === 'bus' || cat === 'route' || cat === 'stop' || cat === 'ai' ? cat : 'bus';
  const resultSummary =
    typeof payload.resultSummary === 'string' ? sanitizeResultSummary(payload.resultSummary) : '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entryId) || !queryText) return;
  await setDoc(doc(db, 'users', uid, 'searchHistory', entryId), {
    userId: uid,
    query: queryText,
    category,
    resultSummary,
    createdAt: serverTimestamp(),
  });
});

registerFirestoreReplayHandler('search_del', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const entryId = typeof payload.entryId === 'string' ? payload.entryId : '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(entryId)) return;
  await deleteDoc(doc(db, 'users', uid, 'searchHistory', entryId));
});

registerFirestoreReplayHandler('search_clear', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const ids = Array.isArray(payload.entryIds)
    ? payload.entryIds
        .filter((x): x is string => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x))
        .slice(0, 25)
    : [];
  if (ids.length === 0) return;
  const batch = writeBatch(db);
  for (const id of ids) {
    batch.delete(doc(db, 'users', uid, 'searchHistory', id));
  }
  await batch.commit();
});

registerFirestoreReplayHandler('commute_save', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const safeId = typeof payload.id === 'string' ? payload.id : '';
  const cleanLabel = typeof payload.label === 'string' ? payload.label.trim().slice(0, 60) : 'Commute';
  const cleanFromId = typeof payload.fromStopId === 'string' ? payload.fromStopId.trim().slice(0, 128) : '';
  const cleanFromName =
    typeof payload.fromStopName === 'string' ? payload.fromStopName.trim().slice(0, 120) : cleanFromId;
  const cleanToId = typeof payload.toStopId === 'string' ? payload.toStopId.trim().slice(0, 128) : '';
  const cleanToName =
    typeof payload.toStopName === 'string' ? payload.toStopName.trim().slice(0, 120) : cleanToId;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(safeId) || !cleanFromId || !cleanToId) return;
  const docRef = doc(db, 'users', uid, 'savedCommutes', safeId);
  const existingSnap = await getDoc(docRef);
  if (existingSnap.exists()) {
    await updateDoc(docRef, {
      label: cleanLabel,
      fromStopId: cleanFromId,
      fromStopName: cleanFromName,
      toStopId: cleanToId,
      toStopName: cleanToName,
      updatedAt: serverTimestamp(),
    });
  } else {
    await setDoc(docRef, {
      userId: uid,
      label: cleanLabel,
      fromStopId: cleanFromId,
      fromStopName: cleanFromName,
      toStopId: cleanToId,
      toStopName: cleanToName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
});

registerFirestoreReplayHandler('commute_del', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const commuteId = typeof payload.commuteId === 'string' ? payload.commuteId : '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(commuteId)) return;
  await deleteDoc(doc(db, 'users', uid, 'savedCommutes', commuteId));
});

registerFirestoreReplayHandler('community_report', async (uid, payload) => {
  if (!auth.currentUser || auth.currentUser.uid !== uid || !auth.currentUser.emailVerified) return;
  const reportId = typeof payload.reportId === 'string' ? payload.reportId : '';
  const kind = payload.kind;
  if (kind !== 'crowd' && kind !== 'signal' && kind !== 'note') return;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(reportId)) return;
  const cleanValue = typeof payload.value === 'string' ? payload.value.trim().slice(0, 140) : '';
  if (!cleanValue) return;
  await setDoc(doc(db, 'communityReports', reportId), {
    userId: uid,
    isPublic: true,
    kind,
    busId: typeof payload.busId === 'string' ? payload.busId.trim().slice(0, 128) : '',
    routeCode: typeof payload.routeCode === 'string' ? payload.routeCode.trim().slice(0, 32) : '',
    stopId: typeof payload.stopId === 'string' ? payload.stopId.trim().slice(0, 128) : '',
    value: cleanValue,
    createdAt: serverTimestamp(),
  });
});
