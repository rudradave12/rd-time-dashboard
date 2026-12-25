import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FirebaseAdminService,
  isFirebaseAdminPackageAvailable,
  type FirebaseAdminAuthLike,
  type FirebaseAdminRuntimeConfig,
} from './firebaseAdminService.js';
import {
  createDefaultDeviceSessionStore,
  DeviceSessionRegistry,
  SESSION_SUPERSEDED_MESSAGE,
  SESSION_TAKEOVER_REAUTH_MESSAGE,
} from './deviceSessionService.js';
import { verifyFirebaseIdTokenDetailed } from '../middleware/dashboardAccess.js';

function baseConfig(overrides: Partial<FirebaseAdminRuntimeConfig> = {}): FirebaseAdminRuntimeConfig {
  return {
    enabled: true,
    projectId: 'rd-time-management-web',
    credentialsPath: '/run/secrets/adc.json',
    useWorkloadIdentity: false,
    ...overrides,
  };
}

function makeFakeAuth(overrides: Partial<FirebaseAdminAuthLike> = {}): FirebaseAdminAuthLike {
  return {
    async revokeRefreshTokens() {},
    async verifyIdToken() {
      return { uid: 'uid-staff-1' };
    },
    ...overrides,
  };
}

test('firebase-admin package is installed and resolvable by backend server workspace', () => {
  assert.equal(isFirebaseAdminPackageAvailable(), true);
});

test('revocation disabled by default fails closed with ADMIN_SDK_NOT_CONFIGURED and never calls SDK', async () => {
  let sdkCalled = false;
  const service = new FirebaseAdminService({
    readConfig: () => baseConfig({ enabled: false }),
    fileExists: () => true,
    readCredentialProjectId: () => 'rd-time-management-web',
    sdkLoader: {
      async loadAuth() {
        sdkCalled = true;
        return makeFakeAuth();
      },
    },
  });

  assert.equal(service.isRevocationEnabled(), false);
  assert.equal(service.isRevocationConfigured(), false);
  const outcome = await service.revokeRefreshTokens('uid-staff-1');
  assert.deepEqual(outcome, {
    attempted: false,
    revoked: false,
    reason: 'ADMIN_SDK_NOT_CONFIGURED',
  });
  assert.equal(sdkCalled, false);
});

test('missing ADC credentials fail closed with CREDENTIALS_UNAVAILABLE for revocation and token check', async () => {
  const service = new FirebaseAdminService({
    readConfig: () => baseConfig({ credentialsPath: '/missing/adc.json' }),
    fileExists: () => false,
    readCredentialProjectId: () => null,
    sdkLoader: {
      async loadAuth() {
        throw new Error('should not load');
      },
    },
  });

  assert.equal(service.isRevocationConfigured(), false);
  assert.deepEqual(await service.revokeRefreshTokens('uid-staff-1'), {
    attempted: false,
    revoked: false,
    reason: 'CREDENTIALS_UNAVAILABLE',
  });
  assert.deepEqual(await service.verifyIdTokenWithRevocation('some-id-token'), {
    status: 'UNAVAILABLE',
    reason: 'CREDENTIALS_UNAVAILABLE',
  });

  // Also when neither credentialsPath nor workload identity is enabled
  const noSource = new FirebaseAdminService({
    readConfig: () => baseConfig({ credentialsPath: '', useWorkloadIdentity: false }),
    fileExists: () => false,
  });
  assert.equal(noSource.isRevocationConfigured(), false);
  assert.equal((await noSource.revokeRefreshTokens('uid-staff-1')).reason, 'CREDENTIALS_UNAVAILABLE');
});

test('ADC credential project_id mismatch fails closed with PROJECT_MISMATCH', async () => {
  let sdkCalled = false;
  const service = new FirebaseAdminService({
    readConfig: () => baseConfig({ projectId: 'rd-time-management-web' }),
    fileExists: () => true,
    readCredentialProjectId: () => 'wrong-firebase-project',
    sdkLoader: {
      async loadAuth() {
        sdkCalled = true;
        return makeFakeAuth();
      },
    },
  });

  assert.equal(service.isRevocationConfigured(), false);
  assert.deepEqual(await service.revokeRefreshTokens('uid-staff-1'), {
    attempted: false,
    revoked: false,
    reason: 'PROJECT_MISMATCH',
  });
  assert.equal(sdkCalled, false);
});

test('Firebase Admin initialization failure fails closed with INIT_FAILED', async () => {
  const service = new FirebaseAdminService({
    readConfig: () => baseConfig(),
    fileExists: () => true,
    readCredentialProjectId: () => 'rd-time-management-web',
    sdkLoader: {
      async loadAuth() {
        throw new Error('bad ADC format');
      },
    },
  });

  assert.deepEqual(await service.revokeRefreshTokens('uid-staff-1'), {
    attempted: false,
    revoked: false,
    reason: 'INIT_FAILED',
  });
  assert.deepEqual(await service.verifyIdTokenWithRevocation('tok-1'), {
    status: 'UNAVAILABLE',
    reason: 'INIT_FAILED',
  });
});

test('successful token revocation returns attempted=true, revoked=true, reason=REVOKED and revocation errors fail closed', async () => {
  let revokedUid = '';
  const okService = new FirebaseAdminService({
    readConfig: () => baseConfig(),
    fileExists: () => true,
    readCredentialProjectId: () => 'rd-time-management-web',
    sdkLoader: {
      async loadAuth() {
        return makeFakeAuth({
          async revokeRefreshTokens(uid) {
            revokedUid = uid;
          },
        });
      },
    },
  });

  assert.deepEqual(await okService.revokeRefreshTokens('WzebEkJzcSWHjTqi1nk48Q7uPN02'), {
    attempted: true,
    revoked: true,
    reason: 'REVOKED',
  });
  assert.equal(revokedUid, 'WzebEkJzcSWHjTqi1nk48Q7uPN02');

  const failingService = new FirebaseAdminService({
    readConfig: () => baseConfig(),
    fileExists: () => true,
    readCredentialProjectId: () => 'rd-time-management-web',
    sdkLoader: {
      async loadAuth() {
        return makeFakeAuth({
          async revokeRefreshTokens() {
            throw new Error('IAM PERMISSION_DENIED');
          },
        });
      },
    },
  });

  assert.deepEqual(await failingService.revokeRefreshTokens('WzebEkJzcSWHjTqi1nk48Q7uPN02'), {
    attempted: true,
    revoked: false,
    reason: 'REVOCATION_FAILED',
  });
});

test('workload identity mode initializes without credentials file when explicitly opted in', async () => {
  const service = new FirebaseAdminService({
    readConfig: () => baseConfig({ credentialsPath: '', useWorkloadIdentity: true }),
    fileExists: () => false,
    sdkLoader: {
      async loadAuth(cfg) {
        assert.equal(cfg.projectId, 'rd-time-management-web');
        return makeFakeAuth();
      },
    },
  });

  assert.equal(service.isRevocationConfigured(), true);
  assert.deepEqual(await service.revokeRefreshTokens('uid-wi-1'), {
    attempted: true,
    revoked: true,
    reason: 'REVOKED',
  });
});

test('verifyFirebaseIdTokenDetailed enforces checkRevoked when revocation is enabled and fails closed on revoked, expired, and unavailable', async () => {
  const fakeIdentity = { uid: 'uid-staff-1', email: 'staff@example.com' };

  const revokedRes = await verifyFirebaseIdTokenDetailed('pre-revocation-token', {
    revocationEnabled: true,
    verifyJwt: async () => fakeIdentity,
    checkRevocation: async () => ({ status: 'REVOKED' }),
  });
  assert.equal(revokedRes.ok, false);
  if (!revokedRes.ok) {
    assert.equal(revokedRes.status, 401);
    assert.equal(revokedRes.code, 'FIREBASE_TOKEN_REVOKED');
  }

  const expiredRes = await verifyFirebaseIdTokenDetailed('expired-token', {
    revocationEnabled: true,
    verifyJwt: async () => fakeIdentity,
    checkRevocation: async () => ({ status: 'EXPIRED' }),
  });
  assert.equal(expiredRes.ok, false);
  if (!expiredRes.ok) {
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.code, 'FIREBASE_TOKEN_EXPIRED');
  }

  const unavailableRes = await verifyFirebaseIdTokenDetailed('valid-jwt-but-check-down', {
    revocationEnabled: true,
    verifyJwt: async () => fakeIdentity,
    checkRevocation: async () => ({ status: 'UNAVAILABLE', reason: 'INIT_FAILED' }),
  });
  assert.equal(unavailableRes.ok, false);
  if (!unavailableRes.ok) {
    assert.equal(unavailableRes.status, 503);
    assert.equal(unavailableRes.code, 'FIREBASE_REVOCATION_CHECK_UNAVAILABLE');
  }

  const subjectMismatchRes = await verifyFirebaseIdTokenDetailed('mismatch-token', {
    revocationEnabled: true,
    verifyJwt: async () => fakeIdentity,
    checkRevocation: async () => ({ status: 'VALID', uid: 'different-uid' }),
  });
  assert.equal(subjectMismatchRes.ok, false);
  if (!subjectMismatchRes.ok) {
    assert.equal(subjectMismatchRes.status, 401);
    assert.equal(subjectMismatchRes.code, 'FIREBASE_AUTH_REQUIRED');
  }

  const validRes = await verifyFirebaseIdTokenDetailed('fresh-post-revocation-token', {
    revocationEnabled: true,
    verifyJwt: async () => fakeIdentity,
    checkRevocation: async () => ({ status: 'VALID', uid: 'uid-staff-1' }),
  });
  assert.deepEqual(validRes, { ok: true, identity: fakeIdentity });
});

test('end-to-end takeover + revocation + reauthentication lifecycle rejects old device and lets new device re-claim with fresh token', async () => {
  let tokenRevocationEpoch = 1;
  const uid = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';

  const adminService = new FirebaseAdminService({
    readConfig: () => baseConfig(),
    fileExists: () => true,
    readCredentialProjectId: () => 'rd-time-management-web',
    sdkLoader: {
      async loadAuth() {
        return {
          async revokeRefreshTokens() {
            tokenRevocationEpoch += 1;
          },
          async verifyIdToken(idToken, checkRevoked) {
            assert.equal(checkRevoked, true);
            const parts = idToken.split(':');
            const issuedEpoch = Number(parts[1]);
            if (issuedEpoch < tokenRevocationEpoch) {
              const err = new Error('revoked') as Error & { code: string };
              err.code = 'auth/id-token-revoked';
              throw err;
            }
            return { uid: parts[0] };
          },
        };
      },
    },
  });

  const registry = new DeviceSessionRegistry((targetUid) => adminService.revokeRefreshTokens(targetUid));
  const d1Token = `${uid}:1`;
  const d2PreTakeoverToken = `${uid}:1`;

  // Device 1 claims session v1
  const d1Claim = await registry.checkOrClaim(uid, 'session_device_one_0001', 'Counter PC');
  assert.equal(d1Claim.status, 'CLAIMED');
  assert.equal(d1Claim.sessionVersion, 1);

  // Device 2 hits conflict
  const d2Conflict = await registry.checkOrClaim(uid, 'session_device_two_0002', 'Tablet B');
  assert.equal(d2Conflict.status, 'CONFLICT');

  // Device 2 confirms takeover -> revokes tokens (epoch 1 -> 2), reserves session v2, demands reauth
  const takeoverRes = await registry.takeover(uid, 'session_device_two_0002', 'Tablet B', 'idem-reauth-1');
  assert.equal(takeoverRes.status, 'ACTIVE');
  assert.equal(takeoverRes.sessionVersion, 2);
  assert.equal(takeoverRes.reauthRequired, true);
  assert.equal(takeoverRes.message, SESSION_TAKEOVER_REAUTH_MESSAGE);
  assert.equal(takeoverRes.revocation.revoked, true);

  // Idempotent retry returns same receipt without bumping epoch again
  const retryEpoch = tokenRevocationEpoch;
  const replay = await registry.takeover(uid, 'session_device_two_0002', 'Tablet B', 'idem-reauth-1');
  assert.equal(replay.replayed, true);
  assert.equal(replay.sessionVersion, 2);
  assert.equal(tokenRevocationEpoch, retryEpoch);

  // Previous Device 1 token is rejected by checkRevoked AND session check returns REVOKED
  const d1TokenCheck = await verifyFirebaseIdTokenDetailed(d1Token, {
    revocationEnabled: true,
    verifyJwt: async () => ({ uid, email: 'staff@example.com' }),
    checkRevocation: (t) => adminService.verifyIdTokenWithRevocation(t),
  });
  assert.equal(d1TokenCheck.ok, false);
  if (!d1TokenCheck.ok) assert.equal(d1TokenCheck.code, 'FIREBASE_TOKEN_REVOKED');

  const d1SessionCheck = await registry.verifyActiveRequestSession(uid, 'session_device_one_0001', 1);
  assert.equal(d1SessionCheck.valid, false);
  assert.equal(d1SessionCheck.message, SESSION_SUPERSEDED_MESSAGE);

  // Device 2's pre-takeover token is also rejected (must reauthenticate)
  const d2OldTokenCheck = await verifyFirebaseIdTokenDetailed(d2PreTakeoverToken, {
    revocationEnabled: true,
    verifyJwt: async () => ({ uid, email: 'staff@example.com' }),
    checkRevocation: (t) => adminService.verifyIdTokenWithRevocation(t),
  });
  assert.equal(d2OldTokenCheck.ok, false);
  if (!d2OldTokenCheck.ok) assert.equal(d2OldTokenCheck.code, 'FIREBASE_TOKEN_REVOKED');

  // Device 2 signs in again with fresh post-revocation token (epoch 2) and preserves its sessionId
  const d2FreshToken = `${uid}:2`;
  const d2FreshCheck = await verifyFirebaseIdTokenDetailed(d2FreshToken, {
    revocationEnabled: true,
    verifyJwt: async () => ({ uid, email: 'staff@example.com' }),
    checkRevocation: (t) => adminService.verifyIdTokenWithRevocation(t),
  });
  assert.equal(d2FreshCheck.ok, true);

  const d2Reclaim = await registry.checkOrClaim(uid, 'session_device_two_0002', 'Tablet B');
  assert.equal(d2Reclaim.status, 'ACTIVE_SAME_DEVICE');
  assert.equal(d2Reclaim.sessionVersion, 2);

  // No accidental in-memory fallback in production when DB creds are absent
  const prodStore = createDefaultDeviceSessionStore({
    nodeEnv: 'production',
    supabaseUrl: '',
    serviceRoleKey: '',
    allowInMemoryInProduction: false,
  });
  assert.equal(prodStore.isUnavailable, true);
  assert.equal(prodStore.isPersistent, false);
});

test('retained device-session ID cannot grant ACTIVE_SAME_DEVICE to a different Firebase UID or expired session', async () => {
  const { InMemoryDeviceSessionStore } = await import('./deviceSessionService.js');
  let nowMs = Date.parse('2026-12-25T10:00:00.000Z');
  const store = new InMemoryDeviceSessionStore(() => new Date(nowMs).toISOString(), 60 * 60 * 1000);
  const registry = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    () => new Date(nowMs).toISOString(),
    store,
  );

  const sharedSessionId = 'session_retained_owner_001';
  const ownerUid = '2fLjhPl6w4fFrma1g5pSIH3xepD3';
  const otherUid = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';

  // Victim claims session v1
  const ownerClaim = await registry.checkOrClaim(ownerUid, sharedSessionId, 'Owner Laptop');
  assert.equal(ownerClaim.status, 'CLAIMED');
  assert.equal(ownerClaim.sessionVersion, 1);

  // Another Firebase UID submitting the stolen sessionId gets isolated to its own row — never touches owner's session
  const otherClaim = await registry.checkOrClaim(otherUid, sharedSessionId, 'Other Browser');
  assert.equal(otherClaim.status, 'CLAIMED');
  assert.equal(otherClaim.sessionVersion, 1);
  assert.equal(registry.getActiveSession(ownerUid)?.deviceLabel, 'Owner Laptop');

  // After TTL expires, even the owner submitting the retained sessionId cannot receive ACTIVE_SAME_DEVICE
  nowMs += 60 * 60 * 1000 + 1000;
  const expiredOwnerCheck = await registry.checkOrClaim(ownerUid, sharedSessionId, 'Owner Laptop');
  assert.equal(expiredOwnerCheck.status, 'CLAIMED');
  assert.equal(expiredOwnerCheck.sessionVersion, 2);

  // Heartbeat with expired/old version fails with REVOKED
  const oldVerHeartbeat = await registry.verifyHeartbeat(ownerUid, sharedSessionId, 1);
  assert.equal(oldVerHeartbeat.status, 'REVOKED');
});

test('DashboardAccessGate preserves reauth prompt across onIdTokenChanged(null) after takeover sign-out', async () => {
  const fs = await import('node:fs');
  const gateSrc = fs.readFileSync(
    new URL('../../../client/src/components/auth/DashboardAccessGate.tsx', import.meta.url),
    'utf8',
  );
  assert.match(gateSrc, /pendingReauthMessageRef\.current = reauthMsg;[\s\S]*signOutFromFirebase\(\)/);
  assert.match(gateSrc, /setAuthError\(pendingReauthMessageRef\.current\)/);
});
