export interface FirebaseEnvInput {
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET?: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  readonly VITE_FIREBASE_MEASUREMENT_ID?: string;
  readonly VITE_FIREBASE_FIRESTORE_DATABASE_ID?: string;
  readonly VITE_FIREBASE_AUTH_EMULATOR_HOST?: string;
  readonly DEV?: boolean;
  readonly PROD?: boolean;
}

export interface FirebaseAppletFallbackConfig {
  readonly apiKey?: string;
  readonly authDomain?: string;
  readonly projectId?: string;
  readonly storageBucket?: string;
  readonly messagingSenderId?: string;
  readonly appId?: string;
  readonly measurementId?: string;
  readonly firestoreDatabaseId?: string;
}

export type FirebaseConfigSource = 'env' | 'applet-fallback' | 'incomplete-env';

export interface ResolvedFirebaseRuntimeConfig {
  readonly configSource: FirebaseConfigSource;
  readonly isConfigured: boolean;
  readonly missingKeys: readonly string[];
  readonly projectIdMisconfiguredAsNumber: boolean;
  readonly usesAiStudioApplet: boolean;
  readonly usesNamedAiStudioFirestore: boolean;
  readonly firestoreDatabaseId: string | undefined;
  readonly authEmulatorUrl: string | null;
  readonly firebaseConfig: {
    readonly apiKey: string;
    readonly authDomain: string;
    readonly projectId: string;
    readonly storageBucket: string;
    readonly messagingSenderId: string;
    readonly appId: string;
    readonly measurementId?: string;
  };
}

export interface SafeFirebaseConfigSummary {
  readonly configSource: FirebaseConfigSource;
  readonly isConfigured: boolean;
  readonly projectId: string | null;
  readonly messagingSenderId: string | null;
  readonly appId: string | null;
  readonly authDomain: string | null;
  readonly usesAiStudioApplet: boolean;
  readonly usesNamedAiStudioFirestore: boolean;
  readonly emulatorEnabled: boolean;
}

const REQUIRED_CORE_KEYS = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_APP_ID',
] as const;

function cleanEnvValue(value: unknown): string {
  return String(value ?? '').trim();
}

export function isLoopbackEmulatorHost(rawHost: string): boolean {
  const normalized = cleanEnvValue(rawHost).replace(/^https?:\/\//i, '');
  if (!normalized) return false;
  const hostOnly = normalized.split('/')[0].split(':')[0].toLowerCase();
  return hostOnly === '127.0.0.1' || hostOnly === 'localhost' || hostOnly === '[::1]';
}

/**
 * Resolves a single coherent Firebase Web App configuration without mixing
 * production (`rd-time-web`) env vars with the Google AI Studio applet fallback
 * (`firebase-applet-config.json`), and keeps emulator endpoints strictly
 * isolated to non-production dev environments.
 */
export function resolveFirebaseRuntimeConfig(
  env: FirebaseEnvInput,
  appletFallback?: FirebaseAppletFallbackConfig | null,
): ResolvedFirebaseRuntimeConfig {
  const envCore = {
    apiKey: cleanEnvValue(env.VITE_FIREBASE_API_KEY),
    authDomain: cleanEnvValue(env.VITE_FIREBASE_AUTH_DOMAIN),
    projectId: cleanEnvValue(env.VITE_FIREBASE_PROJECT_ID),
    storageBucket: cleanEnvValue(env.VITE_FIREBASE_STORAGE_BUCKET),
    messagingSenderId: cleanEnvValue(env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    appId: cleanEnvValue(env.VITE_FIREBASE_APP_ID),
    measurementId: cleanEnvValue(env.VITE_FIREBASE_MEASUREMENT_ID),
    firestoreDatabaseId: cleanEnvValue(env.VITE_FIREBASE_FIRESTORE_DATABASE_ID),
  };

  const hasAnyEnvCore = REQUIRED_CORE_KEYS.some((key) => cleanEnvValue(env[key]).length > 0);
  const fallbackAppId = cleanEnvValue(appletFallback?.appId);
  const fallbackFirestoreDb = cleanEnvValue(appletFallback?.firestoreDatabaseId);

  let selectedSource: FirebaseConfigSource;
  let selectedConfig: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
    measurementId?: string;
  };

  if (hasAnyEnvCore) {
    selectedSource = 'env';
    selectedConfig = {
      apiKey: envCore.apiKey,
      authDomain: envCore.authDomain,
      projectId: envCore.projectId,
      storageBucket: envCore.storageBucket,
      messagingSenderId: envCore.messagingSenderId,
      appId: envCore.appId,
      ...(envCore.measurementId ? { measurementId: envCore.measurementId } : {}),
    };
  } else {
    selectedSource = 'applet-fallback';
    const fbMeasurement = cleanEnvValue(appletFallback?.measurementId);
    selectedConfig = {
      apiKey: cleanEnvValue(appletFallback?.apiKey),
      authDomain: cleanEnvValue(appletFallback?.authDomain),
      projectId: cleanEnvValue(appletFallback?.projectId),
      storageBucket: cleanEnvValue(appletFallback?.storageBucket),
      messagingSenderId: cleanEnvValue(appletFallback?.messagingSenderId),
      appId: fallbackAppId,
      ...(fbMeasurement ? { measurementId: fbMeasurement } : {}),
    };
  }

  const missingKeys = REQUIRED_CORE_KEYS.filter((key) => {
    switch (key) {
      case 'VITE_FIREBASE_API_KEY':
        return !selectedConfig.apiKey;
      case 'VITE_FIREBASE_AUTH_DOMAIN':
        return !selectedConfig.authDomain;
      case 'VITE_FIREBASE_PROJECT_ID':
        return !selectedConfig.projectId;
      case 'VITE_FIREBASE_APP_ID':
        return !selectedConfig.appId;
    }
  });

  if (hasAnyEnvCore && missingKeys.length > 0) {
    selectedSource = 'incomplete-env';
  }

  const projectIdMisconfiguredAsNumber = /^\d+$/.test(selectedConfig.projectId);
  const isConfigured = missingKeys.length === 0 && !projectIdMisconfiguredAsNumber;

  const usesAiStudioApplet =
    Boolean(selectedConfig.appId) &&
    Boolean(fallbackAppId) &&
    selectedConfig.appId === fallbackAppId;

  // Never bind the production `rd-time-web` app to the AI Studio named Firestore database.
  const firestoreDatabaseId = envCore.firestoreDatabaseId
    ? envCore.firestoreDatabaseId
    : usesAiStudioApplet && fallbackFirestoreDb
      ? fallbackFirestoreDb
      : undefined;

  const usesNamedAiStudioFirestore = Boolean(
    firestoreDatabaseId && fallbackFirestoreDb && firestoreDatabaseId === fallbackFirestoreDb,
  );

  // Strictly block Auth Emulator URLs outside local dev mode or on non-loopback hosts.
  const rawEmulatorHost = cleanEnvValue(env.VITE_FIREBASE_AUTH_EMULATOR_HOST);
  const isStrictlyDev = Boolean(env.DEV) && !Boolean(env.PROD);
  const authEmulatorUrl =
    isStrictlyDev && rawEmulatorHost && isLoopbackEmulatorHost(rawEmulatorHost)
      ? `http://${rawEmulatorHost.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`
      : null;

  return {
    configSource: selectedSource,
    isConfigured,
    missingKeys,
    projectIdMisconfiguredAsNumber,
    usesAiStudioApplet,
    usesNamedAiStudioFirestore,
    firestoreDatabaseId,
    authEmulatorUrl,
    firebaseConfig: selectedConfig,
  };
}

export function summarizeFirebaseConfigSafely(
  resolved: ResolvedFirebaseRuntimeConfig,
): SafeFirebaseConfigSummary {
  return {
    configSource: resolved.configSource,
    isConfigured: resolved.isConfigured,
    projectId: resolved.firebaseConfig.projectId || null,
    messagingSenderId: resolved.firebaseConfig.messagingSenderId || null,
    appId: resolved.firebaseConfig.appId || null,
    authDomain: resolved.firebaseConfig.authDomain || null,
    usesAiStudioApplet: resolved.usesAiStudioApplet,
    usesNamedAiStudioFirestore: resolved.usesNamedAiStudioFirestore,
    emulatorEnabled: Boolean(resolved.authEmulatorUrl),
  };
}
