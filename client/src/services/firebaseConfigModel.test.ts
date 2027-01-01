import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isLoopbackEmulatorHost,
  resolveFirebaseRuntimeConfig,
  summarizeFirebaseConfigSafely,
} from './firebaseConfigModel.ts';

const MOCK_APPLET_FALLBACK = {
  apiKey: 'fake-applet-key-redacted',
  authDomain: 'rd-time-management-web.firebaseapp.com',
  projectId: 'rd-time-management-web',
  storageBucket: 'rd-time-management-web.firebasestorage.app',
  messagingSenderId: '158103083115',
  appId: '1:158103083115:web:29976e590fc07c6e54392e',
  measurementId: '',
  firestoreDatabaseId: 'ai-studio-rdtimedashboard-25ed778c-23a3-459a-9c7b-68b917344af2',
};

const PROD_RD_TIME_WEB_ENV = {
  VITE_FIREBASE_API_KEY: 'fake-prod-key-redacted',
  VITE_FIREBASE_AUTH_DOMAIN: 'rd-time-management-web.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'rd-time-management-web',
  VITE_FIREBASE_STORAGE_BUCKET: 'rd-time-management-web.firebasestorage.app',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '158103083115',
  VITE_FIREBASE_APP_ID: '1:158103083115:web:6c3d11245833952654392e',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-2Q25Y4WSQD',
};

test('prefers explicit rd-time-web env vars and decouples AI Studio firestoreDatabaseId', () => {
  const resolved = resolveFirebaseRuntimeConfig(
    { ...PROD_RD_TIME_WEB_ENV, DEV: false, PROD: true },
    MOCK_APPLET_FALLBACK,
  );
  assert.equal(resolved.isConfigured, true);
  assert.equal(resolved.configSource, 'env');
  assert.equal(resolved.firebaseConfig.appId, PROD_RD_TIME_WEB_ENV.VITE_FIREBASE_APP_ID);
  assert.equal(resolved.firebaseConfig.measurementId, 'G-2Q25Y4WSQD');
  assert.equal(resolved.usesAiStudioApplet, false);
  assert.equal(resolved.usesNamedAiStudioFirestore, false);
  assert.equal(resolved.firestoreDatabaseId, undefined);
  assert.equal(resolved.authEmulatorUrl, null);
});

test('fails closed on partial VITE_FIREBASE_* env vars instead of mixing rd-time-web and applet registrations', () => {
  const partial = resolveFirebaseRuntimeConfig(
    {
      VITE_FIREBASE_PROJECT_ID: 'rd-time-management-web',
      VITE_FIREBASE_APP_ID: PROD_RD_TIME_WEB_ENV.VITE_FIREBASE_APP_ID,
      DEV: false,
      PROD: true,
    },
    MOCK_APPLET_FALLBACK,
  );
  assert.equal(partial.isConfigured, false);
  assert.equal(partial.configSource, 'incomplete-env');
  assert.deepEqual(partial.missingKeys, ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN']);
  assert.equal(partial.firebaseConfig.apiKey, '');
  assert.equal(partial.usesAiStudioApplet, false);
  assert.equal(partial.firestoreDatabaseId, undefined);
});

test('rejects numeric Project Number mistakenly passed as projectId', () => {
  const numericPid = resolveFirebaseRuntimeConfig(
    {
      ...PROD_RD_TIME_WEB_ENV,
      VITE_FIREBASE_PROJECT_ID: '158103083115',
      DEV: false,
      PROD: true,
    },
    MOCK_APPLET_FALLBACK,
  );
  assert.equal(numericPid.projectIdMisconfiguredAsNumber, true);
  assert.equal(numericPid.isConfigured, false);
});

test('uses applet fallback only when zero env core vars are set, preserving AI Studio firestoreDatabaseId only for applet mode', () => {
  const resolved = resolveFirebaseRuntimeConfig({ DEV: false, PROD: true }, MOCK_APPLET_FALLBACK);
  assert.equal(resolved.isConfigured, true);
  assert.equal(resolved.configSource, 'applet-fallback');
  assert.equal(resolved.usesAiStudioApplet, true);
  assert.equal(resolved.usesNamedAiStudioFirestore, true);
  assert.equal(resolved.firestoreDatabaseId, MOCK_APPLET_FALLBACK.firestoreDatabaseId);
});

test('keeps Auth Emulator strictly isolated to local DEV loopback hosts and ignores it in PROD', () => {
  assert.equal(isLoopbackEmulatorHost('127.0.0.1:9099'), true);
  assert.equal(isLoopbackEmulatorHost('localhost:9099'), true);
  assert.equal(isLoopbackEmulatorHost('evil.example.com:9099'), false);

  const prodAttempt = resolveFirebaseRuntimeConfig(
    { ...PROD_RD_TIME_WEB_ENV, VITE_FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', DEV: false, PROD: true },
    MOCK_APPLET_FALLBACK,
  );
  assert.equal(prodAttempt.authEmulatorUrl, null);

  const nonLoopbackDev = resolveFirebaseRuntimeConfig(
    { ...PROD_RD_TIME_WEB_ENV, VITE_FIREBASE_AUTH_EMULATOR_HOST: 'remote.attacker.test:9099', DEV: true, PROD: false },
    MOCK_APPLET_FALLBACK,
  );
  assert.equal(nonLoopbackDev.authEmulatorUrl, null);

  const validDev = resolveFirebaseRuntimeConfig(
    { ...PROD_RD_TIME_WEB_ENV, VITE_FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', DEV: true, PROD: false },
    MOCK_APPLET_FALLBACK,
  );
  assert.equal(validDev.authEmulatorUrl, 'http://127.0.0.1:9099');
});

test('summarizeFirebaseConfigSafely never exposes API key or secret fields', () => {
  const resolved = resolveFirebaseRuntimeConfig(
    { ...PROD_RD_TIME_WEB_ENV, DEV: false, PROD: true },
    MOCK_APPLET_FALLBACK,
  );
  const summary = summarizeFirebaseConfigSafely(resolved);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('fake-prod-key-redacted'), false);
  assert.equal(serialized.includes('apiKey'), false);
  assert.equal(summary.projectId, 'rd-time-management-web');
  assert.equal(summary.appId, PROD_RD_TIME_WEB_ENV.VITE_FIREBASE_APP_ID);
});
