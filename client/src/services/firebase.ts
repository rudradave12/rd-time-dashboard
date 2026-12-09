import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  type IdTokenResult,
  type User,
} from 'firebase/auth';

const firebaseConfig = {
  apiKey: String(import.meta.env.VITE_FIREBASE_API_KEY || '').trim(),
  authDomain: String(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
  projectId: String(import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: String(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: String(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: String(import.meta.env.VITE_FIREBASE_APP_ID || '').trim(),
  measurementId: String(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || '').trim(),
};

const requiredConfigKeys = [
  'apiKey',
  'authDomain',
  'projectId',
  'storageBucket',
  'messagingSenderId',
  'appId',
] as const;

const missingConfigKeys = requiredConfigKeys.filter((key) => !firebaseConfig[key]);
if (missingConfigKeys.length > 0) {
  throw new Error(`Firebase client configuration is missing: ${missingConfigKeys.join(', ')}.`);
}

const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

/**
 * Browser-local persistence is Firebase's normal durable web session mode.
 * Sign-in methods stay isolated in this module so future providers can be
 * added without changing dashboard routing or API authorization.
 */
export const firebaseAuth = getAuth(firebaseApp);
export const firebaseAuthPersistenceReady = setPersistence(firebaseAuth, browserLocalPersistence);

export async function signInWithFirebaseEmailPassword(email: string, password: string): Promise<User> {
  await firebaseAuthPersistenceReady;
  const credential = await signInWithEmailAndPassword(firebaseAuth, email, password);
  return credential.user;
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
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
  try {
    await firebaseAuthPersistenceReady;
  } catch {
    return null;
  }
  const user = firebaseAuth.currentUser;
  return user ? user.getIdTokenResult(forceRefresh) : null;
}

export async function signOutFromFirebase(): Promise<void> {
  await firebaseAuthPersistenceReady;
  await signOut(firebaseAuth);
}
