import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  getAuth,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type IdTokenResult,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  type Firestore,
} from 'firebase/firestore';
import appletFirebaseConfig from '../../../firebase-applet-config.json';
import {
  resolveFirebaseRuntimeConfig,
  summarizeFirebaseConfigSafely,
  type SafeFirebaseConfigSummary,
} from './firebaseConfigModel.ts';

const resolvedFirebaseRuntime = resolveFirebaseRuntimeConfig(
  {
    VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    VITE_FIREBASE_STORAGE_BUCKET: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
    VITE_FIREBASE_MEASUREMENT_ID: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
    VITE_FIREBASE_FIRESTORE_DATABASE_ID: import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID,
    VITE_FIREBASE_AUTH_EMULATOR_HOST: import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST,
    DEV: import.meta.env.DEV,
    PROD: import.meta.env.PROD,
  },
  appletFirebaseConfig,
);

const firebaseConfig = resolvedFirebaseRuntime.firebaseConfig;
const firestoreDatabaseId = resolvedFirebaseRuntime.firestoreDatabaseId || '';

export const missingFirebaseConfigKeys = [...resolvedFirebaseRuntime.missingKeys];
export const isFirebaseConfigured = resolvedFirebaseRuntime.isConfigured;

export function getFirebaseClientDiagnostics(): SafeFirebaseConfigSummary {
  return summarizeFirebaseConfigSafely(resolvedFirebaseRuntime);
}

if (!isFirebaseConfigured) {
  console.warn(
    `[Firebase] Client configuration is incomplete (${resolvedFirebaseRuntime.configSource}): ${missingFirebaseConfigKeys.join(', ')}.`,
  );
}

const firebaseApp = isFirebaseConfigured
  ? (getApps().length > 0 ? getApp() : initializeApp(firebaseConfig))
  : null;

/**
 * Browser-local persistence is Firebase's normal durable web session mode.
 * Sign-in methods stay isolated in this module so future providers can be
 * added without changing dashboard routing or API authorization.
 */
export const firebaseAuth: Auth | null = (() => {
  if (!firebaseApp) return null;
  const authInstance = getAuth(firebaseApp);
  if (import.meta.env.DEV && !import.meta.env.PROD && resolvedFirebaseRuntime.authEmulatorUrl) {
    connectAuthEmulator(authInstance, resolvedFirebaseRuntime.authEmulatorUrl, {
      disableWarnings: true,
    });
  }
  return authInstance;
})();
export const auth = firebaseAuth;
export const db: Firestore | null = firebaseApp
  ? (firestoreDatabaseId ? getFirestore(firebaseApp, firestoreDatabaseId) : getFirestore(firebaseApp))
  : null;
export const firebaseAuthPersistenceReady: Promise<void> = firebaseAuth
  ? setPersistence(firebaseAuth, browserLocalPersistence)
  : Promise.resolve();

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
  path: string | null,
): never {
  const currentUser = firebaseAuth?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ? '[redacted]' : null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email ? '[redacted]' : null,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function signInWithFirebaseEmailPassword(email: string, password: string): Promise<User> {
  if (!firebaseAuth) {
    throw new Error('Firebase authentication is not configured in this environment. Set VITE_FIREBASE_* or firebase-applet-config.json to sign in.');
  }
  await firebaseAuthPersistenceReady;
  const credential = await signInWithEmailAndPassword(firebaseAuth, email, password);
  return credential.user;
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (import.meta.env.DEV) {
    const { getActiveDevAuthFixture } = await import('./devAuthFixture.ts');
    const fixture = getActiveDevAuthFixture();
    if (fixture) {
      return fixture.token || `dev-fixture-jwt-${fixture.uid}`;
    }
  }
  if (!firebaseAuth) return null;
  try {
    await firebaseAuthPersistenceReady;
  } catch {
    // The public TV route can still read its deliberately public endpoints in
    // browsers that decline persistent browser storage.
    return null;
  }

  const user = firebaseAuth.currentUser;
  return user ? user.getIdToken(forceRefresh) : null;
}

export async function getFirebaseIdTokenResult(forceRefresh = false): Promise<IdTokenResult | null> {
  if (import.meta.env.DEV) {
    const { getActiveDevAuthFixture } = await import('./devAuthFixture.ts');
    const fixture = getActiveDevAuthFixture();
    if (fixture) {
      return {
        token: fixture.token || `dev-fixture-jwt-${fixture.uid}`,
        claims: { sub: fixture.uid, role: 'authenticated' },
      } as unknown as IdTokenResult;
    }
  }
  if (!firebaseAuth) return null;
  try {
    await firebaseAuthPersistenceReady;
  } catch {
    return null;
  }
  const user = firebaseAuth.currentUser;
  return user ? user.getIdTokenResult(forceRefresh) : null;
}

export async function signOutFromFirebase(): Promise<void> {
  if (import.meta.env.DEV) {
    const { clearDevAuthFixture } = await import('./devAuthFixture.ts');
    clearDevAuthFixture();
  }
  if (!firebaseAuth) return;
  await firebaseAuthPersistenceReady;
  await signOut(firebaseAuth);
}
