import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultDeviceSessionStore,
  DeviceSessionBackendError,
  DeviceSessionRegistry,
  InMemoryDeviceSessionStore,
  SESSION_SUPERSEDED_MESSAGE,
  SupabaseDeviceSessionStore,
} from './deviceSessionService.js';

test('single-active-device lifecycle: claim, conflict without silent takeover, confirm takeover, and old-device sign-out', async () => {
  let revokeCalls = 0;
  let tick = 0;
  const registry = new DeviceSessionRegistry(
    async () => {
      revokeCalls += 1;
      return { attempted: true, revoked: true, reason: 'REVOKED' };
    },
    () => `2026-12-25T06:00:${String(tick++).padStart(2, '0')}.000Z`,
  );

  // Device 1 claims cleanly
  const d1 = await registry.checkOrClaim('uid-staff-1', 'session_device_one_0001', 'Chrome on Windows');
  assert.equal(d1.status, 'CLAIMED');
  assert.equal(d1.sessionVersion, 1);

  // Device 2 checks and sees CONFLICT — Device 1 remains valid
  const d2Conflict = await registry.checkOrClaim('uid-staff-1', 'session_device_two_0002', 'Safari on iOS');
  assert.equal(d2Conflict.status, 'CONFLICT');
  assert.equal(d2Conflict.activeDeviceLabel, 'Chrome on Windows');
  assert.equal(d2Conflict.sessionVersion, 1);
  assert.equal(revokeCalls, 0);

  // Device 1 heartbeat and request validation remain active (simulates Device 2 clicking Cancel)
  const d1StillAlive = await registry.verifyHeartbeat('uid-staff-1', 'session_device_one_0001', 1);
  assert.equal(d1StillAlive.status, 'ACTIVE_SAME_DEVICE');
  const d1ReqValid = await registry.verifyActiveRequestSession('uid-staff-1', 'session_device_one_0001', 1);
  assert.equal(d1ReqValid.valid, true);

  // Device 2 clicks Continue Here -> atomic takeover
  const d2Active = await registry.takeover('uid-staff-1', 'session_device_two_0002', 'Safari on iOS');
  assert.equal(d2Active.status, 'ACTIVE');
  assert.equal(d2Active.sessionVersion, 2);
  assert.equal(d2Active.previousSessionId, 'session_device_one_0001');
  assert.equal(d2Active.revocation.revoked, true);
  assert.equal(revokeCalls, 1);

  // Device 1 heartbeat and API request validation are now REVOKED with exact notice
  const d1Revoked = await registry.verifyHeartbeat('uid-staff-1', 'session_device_one_0001', 1);
  assert.equal(d1Revoked.status, 'REVOKED');
  assert.equal(d1Revoked.message, SESSION_SUPERSEDED_MESSAGE);

  const d1ReqRevoked = await registry.verifyActiveRequestSession('uid-staff-1', 'session_device_one_0001', 1);
  assert.equal(d1ReqRevoked.valid, false);
  assert.equal(d1ReqRevoked.message, SESSION_SUPERSEDED_MESSAGE);

  // Device 3 still sees CONFLICT against Device 2
  const d3Conflict = await registry.checkOrClaim('uid-staff-1', 'session_device_three_0003', 'Chrome on Android');
  assert.equal(d3Conflict.status, 'CONFLICT');
  assert.equal(d3Conflict.activeDeviceLabel, 'Safari on iOS');
  assert.equal(d3Conflict.sessionVersion, 2);

  // Stale sign-out from Device 1 cannot drop Device 2's active session
  const staleSignout = await registry.signOut('uid-staff-1', 'session_device_one_0001');
  assert.equal(staleSignout.released, false);
  const d2AfterStale = await registry.verifyHeartbeat('uid-staff-1', 'session_device_two_0002', 2);
  assert.equal(d2AfterStale.status, 'ACTIVE_SAME_DEVICE');
});

test('simultaneous takeover requests serialize atomically with monotonic sessionVersion', async () => {
  const registry = new DeviceSessionRegistry(async () => ({
    attempted: true,
    revoked: true,
    reason: 'REVOKED',
  }));

  await registry.checkOrClaim('uid-race-1', 'session_initial_00001', 'Counter PC');

  const results = await Promise.all([
    registry.takeover('uid-race-1', 'session_racer_a_00002', 'Phone A', 'idem-a'),
    registry.takeover('uid-race-1', 'session_racer_b_00003', 'Phone B', 'idem-b'),
    registry.takeover('uid-race-1', 'session_racer_c_00004', 'Tablet C', 'idem-c'),
  ]);

  assert.ok(results.every((r) => r.status === 'ACTIVE'));
  const versions = results.map((r) => r.sessionVersion ?? 0).sort((a, b) => a - b);
  assert.deepEqual(versions, [2, 3, 4]);

  const winner = registry.getActiveSession('uid-race-1');
  assert.ok(winner);
  assert.equal(winner.sessionVersion, 4);

  const activeCount = (
    await Promise.all(
      results.map((r) => registry.verifyHeartbeat('uid-race-1', r.sessionId, r.sessionVersion)),
    )
  ).filter((res) => res.status === 'ACTIVE_SAME_DEVICE').length;
  assert.equal(activeCount, 1);

  // Replaying winner's takeover idempotency key returns same version without incrementing
  const replayed = await registry.takeover('uid-race-1', winner.activeSessionId, winner.deviceLabel, 'idem-c');
  assert.equal(replayed.status, 'ACTIVE');
  assert.equal(replayed.sessionVersion, 4);
});

test('takeover fails closed and preserves Device 1 when Firebase Admin revocation is unconfigured', async () => {
  const registry = new DeviceSessionRegistry(async () => ({
    attempted: false,
    revoked: false,
    reason: 'ADMIN_SDK_NOT_CONFIGURED',
  }));

  await registry.checkOrClaim('uid-fail-closed', 'session_primary_00001', 'Counter Desktop');
  const rejected = await registry.takeover('uid-fail-closed', 'session_second_00002', 'Phone B', 'idem-fail');
  assert.equal(rejected.status, 'REVOCATION_UNAVAILABLE');
  assert.equal(rejected.revocation.revoked, false);

  // Device 1 remains valid and untouched
  const stillPrimary = await registry.verifyHeartbeat('uid-fail-closed', 'session_primary_00001', 1);
  assert.equal(stillPrimary.status, 'ACTIVE_SAME_DEVICE');
});

test('expired session is reclaimed cleanly with incremented sessionVersion', async () => {
  let currentMs = Date.parse('2026-12-25T06:00:00.000Z');
  const store = new InMemoryDeviceSessionStore(() => new Date(currentMs).toISOString(), 60 * 60 * 1000);
  const registry = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    () => new Date(currentMs).toISOString(),
    store,
  );

  const first = await registry.checkOrClaim('uid-exp-1', 'session_old_00000001', 'Counter PC');
  assert.equal(first.status, 'CLAIMED');
  assert.equal(first.sessionVersion, 1);

  // Advance clock past TTL (1h + 1s)
  currentMs += 60 * 60 * 1000 + 1000;

  const reclaimed = await registry.checkOrClaim('uid-exp-1', 'session_new_00000002', 'Manager Phone');
  assert.equal(reclaimed.status, 'CLAIMED');
  assert.equal(reclaimed.sessionVersion, 2);
});

test('SupabaseDeviceSessionStore persists active session state across simulated backend restarts', async () => {
  // Simulate shared PostgreSQL rd_internal.staff_device_sessions table across two server instances
  const pgTable = new Map<string, {
    activeSessionId: string;
    sessionVersion: number;
    deviceLabel: string;
    lastActiveAtIso: string;
  }>();
  const rpcCalls: string[] = [];

  const simulatedPgFetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const rpcName = String(input).split('/rpc/')[1];
    rpcCalls.push(rpcName);
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, any>;
    const uid = String(body.p_firebase_uid || '');
    const sess = String(body.p_session_id || '');
    const nowIso = '2026-12-25T07:00:00.000Z';

    if (rpcName === 'rd_backend_check_or_claim_staff_session') {
      const existing = pgTable.get(uid);
      if (!existing) {
        pgTable.set(uid, {
          activeSessionId: sess,
          sessionVersion: 1,
          deviceLabel: String(body.p_device_label || 'Device'),
          lastActiveAtIso: nowIso,
        });
        return new Response(JSON.stringify({
          status: 'CLAIMED',
          sessionId: sess,
          sessionVersion: 1,
          activeDeviceLabel: body.p_device_label,
          lastActiveAtIso: nowIso,
        }), { status: 200 });
      }
      if (existing.activeSessionId === sess) {
        return new Response(JSON.stringify({
          status: 'ACTIVE_SAME_DEVICE',
          sessionId: sess,
          sessionVersion: existing.sessionVersion,
          activeDeviceLabel: existing.deviceLabel,
          lastActiveAtIso: nowIso,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        status: 'CONFLICT',
        activeDeviceLabel: existing.deviceLabel,
        lastActiveAtIso: existing.lastActiveAtIso,
        sessionVersion: existing.sessionVersion,
      }), { status: 200 });
    }

    if (rpcName === 'rd_backend_takeover_staff_session') {
      const existing = pgTable.get(uid);
      const nextVersion = existing ? existing.sessionVersion + 1 : 1;
      const prevSession = existing?.activeSessionId ?? null;
      pgTable.set(uid, {
        activeSessionId: sess,
        sessionVersion: nextVersion,
        deviceLabel: String(body.p_device_label || 'Device'),
        lastActiveAtIso: nowIso,
      });
      return new Response(JSON.stringify({
        status: 'ACTIVE',
        replayed: false,
        sessionId: sess,
        sessionVersion: nextVersion,
        previousSessionId: prevSession,
        deviceLabel: body.p_device_label,
        lastActiveAtIso: nowIso,
      }), { status: 200 });
    }

    if (rpcName === 'rd_backend_verify_staff_session') {
      const existing = pgTable.get(uid);
      if (!existing || existing.activeSessionId !== sess) {
        return new Response(JSON.stringify({
          status: 'REVOKED',
          message: SESSION_SUPERSEDED_MESSAGE,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        status: 'ACTIVE_SAME_DEVICE',
        sessionId: existing.activeSessionId,
        sessionVersion: existing.sessionVersion,
        activeDeviceLabel: existing.deviceLabel,
        lastActiveAtIso: nowIso,
      }), { status: 200 });
    }

    if (rpcName === 'rd_backend_release_staff_session') {
      const existing = pgTable.get(uid);
      if (existing && existing.activeSessionId === sess) {
        pgTable.delete(uid);
        return new Response(JSON.stringify({ released: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ released: false }), { status: 200 });
    }

    return new Response(JSON.stringify({ error: 'Unknown RPC' }), { status: 404 });
  };

  // Instance 1 claims Device A
  const instance1 = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    undefined,
    new SupabaseDeviceSessionStore({
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-role-test-key',
      fetchFn: simulatedPgFetch,
    }),
  );
  assert.equal(instance1.isPersistent, true);

  const claimA = await instance1.checkOrClaim('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'session_instance1_deviceA', 'Admin PC');
  assert.equal(claimA.status, 'CLAIMED');

  // Simulated server restart: fresh Instance 2 still sees Device A active and rejects Device B with CONFLICT
  const instance2 = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    undefined,
    new SupabaseDeviceSessionStore({
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-role-test-key',
      fetchFn: simulatedPgFetch,
    }),
  );
  const conflictB = await instance2.checkOrClaim('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'session_instance2_deviceB', 'Laptop B');
  assert.equal(conflictB.status, 'CONFLICT');
  assert.equal(conflictB.activeDeviceLabel, 'Admin PC');

  // Takeover on Instance 2 succeeds and revokes Device A even on Instance 1
  const takeoverB = await instance2.takeover('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'session_instance2_deviceB', 'Laptop B', 'idem-restart');
  assert.equal(takeoverB.status, 'ACTIVE');
  assert.equal(takeoverB.sessionVersion, 2);

  const deviceACheckOnInstance1 = await instance1.verifyHeartbeat('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'session_instance1_deviceA');
  assert.equal(deviceACheckOnInstance1.status, 'REVOKED');
  assert.ok(rpcCalls.includes('rd_backend_check_or_claim_staff_session'));
  assert.ok(rpcCalls.includes('rd_backend_takeover_staff_session'));
  assert.ok(rpcCalls.includes('rd_backend_verify_staff_session'));
});

test('createDefaultDeviceSessionStore fails closed in production without SUPABASE credentials unless explicitly allowed', async () => {
  const unavailableStore = createDefaultDeviceSessionStore({
    nodeEnv: 'production',
    supabaseUrl: '',
    serviceRoleKey: '',
    allowInMemoryInProduction: false,
  });
  const registry = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    undefined,
    unavailableStore,
  );
  assert.equal(registry.isUnavailable, true);
  await assert.rejects(
    () => registry.checkOrClaim('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'sess_prod_missing_db_1', 'Counter PC'),
    (err: unknown) =>
      err instanceof DeviceSessionBackendError
      && err.code === 'DEVICE_SESSION_DB_UNAVAILABLE'
      && err.status === 503,
  );

  // Explicit development fallback remains in-memory when non-production
  const devRegistry = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    undefined,
    createDefaultDeviceSessionStore({
      nodeEnv: 'development',
      supabaseUrl: '',
      serviceRoleKey: '',
      allowInMemoryInProduction: false,
    }),
  );
  assert.equal(devRegistry.isUnavailable, false);
  const claimed = await devRegistry.checkOrClaim('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'sess_dev_local_0001', 'Dev PC');
  assert.equal(claimed.status, 'CLAIMED');
});

test('SupabaseDeviceSessionStore maps missing RPC (PGRST202/42883/404) to 503 MIGRATION_NOT_APPLIED and network failures to 503 DEVICE_SESSION_DB_UNAVAILABLE', async () => {
  const missingMigrationStore = new SupabaseDeviceSessionStore({
    supabaseUrl: 'https://example.supabase.co',
    serviceRoleKey: 'service-role-test-key',
    fetchFn: async () =>
      new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.rd_backend_check_or_claim_staff_session' }), {
        status: 404,
      }),
  });
  await assert.rejects(
    () => missingMigrationStore.checkOrClaim('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'sess_mig_missing_01', 'Counter PC'),
    (err: unknown) =>
      err instanceof DeviceSessionBackendError
      && err.code === 'MIGRATION_NOT_APPLIED'
      && err.status === 503,
  );

  const networkErrorStore = new SupabaseDeviceSessionStore({
    supabaseUrl: 'https://example.supabase.co',
    serviceRoleKey: 'service-role-test-key',
    fetchFn: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  await assert.rejects(
    () => networkErrorStore.checkOrClaim('2fLjhPl6w4fFrma1g5pSIH3xepD3', 'sess_net_down_0001', 'Counter PC'),
    (err: unknown) =>
      err instanceof DeviceSessionBackendError
      && err.code === 'DEVICE_SESSION_DB_UNAVAILABLE'
      && err.status === 503,
  );
});

test('multi-hop takeover idempotency replay never clobbers a newer active device and rejects mismatched payloads', async () => {
  const registry = new DeviceSessionRegistry(async () => ({
    attempted: true,
    revoked: true,
    reason: 'REVOKED',
  }));

  await registry.checkOrClaim('uid-idem-multihop', 'session_device_a_0001', 'Counter PC');
  const bTakeover = await registry.takeover('uid-idem-multihop', 'session_device_b_0002', 'Phone B', 'idem-takeover-b');
  assert.equal(bTakeover.status, 'ACTIVE');
  assert.equal(bTakeover.sessionVersion, 2);

  // Device C takes over later
  const cTakeover = await registry.takeover('uid-idem-multihop', 'session_device_c_0003', 'Tablet C', 'idem-takeover-c');
  assert.equal(cTakeover.status, 'ACTIVE');
  assert.equal(cTakeover.sessionVersion, 3);

  // Delayed retry of Device B's takeover returns original receipt without overwriting Device C
  const delayedReplayB = await registry.takeover('uid-idem-multihop', 'session_device_b_0002', 'Phone B', 'idem-takeover-b');
  assert.equal(delayedReplayB.status, 'ACTIVE');
  assert.equal(delayedReplayB.replayed, true);
  assert.equal(delayedReplayB.sessionId, 'session_device_b_0002');
  assert.equal(delayedReplayB.sessionVersion, 2);

  // Device C remains the sole active session at version 3
  const cActive = await registry.verifyHeartbeat('uid-idem-multihop', 'session_device_c_0003', 3);
  assert.equal(cActive.status, 'ACTIVE_SAME_DEVICE');
  const bRevoked = await registry.verifyHeartbeat('uid-idem-multihop', 'session_device_b_0002', 2);
  assert.equal(bRevoked.status, 'REVOKED');

  // Reusing an idempotency key with a different sessionId fails with conflict error
  await assert.rejects(
    () => registry.takeover('uid-idem-multihop', 'session_device_d_0004', 'Phone D', 'idem-takeover-b'),
    (err: unknown) => err instanceof DeviceSessionBackendError && err.status === 409,
  );
});

test('verifyActiveRequestSession fails closed when persistent store has missing header or store is unavailable', async () => {
  const persistentRegistry = new DeviceSessionRegistry(
    async () => ({ attempted: true, revoked: true, reason: 'REVOKED' }),
    undefined,
    new SupabaseDeviceSessionStore({
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-role-test-key',
      fetchFn: async () => new Response(JSON.stringify({ status: 'ACTIVE_SAME_DEVICE' }), { status: 200 }),
    }),
  );

  const missingHeaderRes = await persistentRegistry.verifyActiveRequestSession('2fLjhPl6w4fFrma1g5pSIH3xepD3', null, null);
  assert.equal(missingHeaderRes.valid, false);
  assert.equal(missingHeaderRes.message, SESSION_SUPERSEDED_MESSAGE);

  const validHeaderRes = await persistentRegistry.verifyActiveRequestSession(
    '2fLjhPl6w4fFrma1g5pSIH3xepD3',
    'session_valid_device_01',
    1,
  );
  assert.equal(validHeaderRes.valid, true);

  const unavailableRegistry = new DeviceSessionRegistry(
    async () => ({ attempted: false, revoked: false, reason: 'ADMIN_SDK_NOT_CONFIGURED' }),
    undefined,
    createDefaultDeviceSessionStore({
      nodeEnv: 'production',
      supabaseUrl: '',
      serviceRoleKey: '',
      allowInMemoryInProduction: false,
    }),
  );

  await assert.rejects(
    () => unavailableRegistry.verifyActiveRequestSession('2fLjhPl6w4fFrma1g5pSIH3xepD3', null, null),
    (err: unknown) =>
      err instanceof DeviceSessionBackendError
      && err.code === 'DEVICE_SESSION_DB_UNAVAILABLE'
      && err.status === 503,
  );
});
