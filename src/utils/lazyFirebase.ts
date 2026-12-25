type FirebaseModule = typeof import('../firebase.ts');

let cachedModulePromise: Promise<FirebaseModule> | null = null;

/**
 * Lazily imports `src/firebase.ts` so Firebase Auth and Firestore Lite stay out
 * of the critical initial JavaScript bundle and load only when needed.
 */
export function loadFirebase(): Promise<FirebaseModule> {
  if (!cachedModulePromise) {
    cachedModulePromise = import('../firebase.ts').catch((err) => {
      cachedModulePromise = null;
      throw err;
    });
  }
  return cachedModulePromise;
}
