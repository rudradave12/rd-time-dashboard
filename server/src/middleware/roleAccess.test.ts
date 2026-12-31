import test from 'node:test';
import assert from 'node:assert/strict';
import { requireRole, type RoleScopedRequest, type UserRole } from './auth.js';

const origTestNodeEnv = process.env.NODE_ENV;
const origTestFirebaseAuth = process.env.FIREBASE_AUTH_ENABLED;
process.env.NODE_ENV = 'test';
process.env.FIREBASE_AUTH_ENABLED = 'false';
const { parseServerAccountRole } = await import('./dashboardAccess.js');
test.after(() => {
  if (origTestNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = origTestNodeEnv;
  if (origTestFirebaseAuth === undefined) delete process.env.FIREBASE_AUTH_ENABLED;
  else process.env.FIREBASE_AUTH_ENABLED = origTestFirebaseAuth;
});

const APPROVED_ACCOUNT_MAP = new Map<string, UserRole>([
  ['2fLjhPl6w4fFrma1g5pSIH3xepD3', 'admin'], // Main Admin
  ['6ZLSMy8YlkOLRXQUeXMKpS458Q13', 'admin'], // Admin 2
  ['WzebEkJzcSWHjTqi1nk48Q7uPN02', 'staff'], // Staff
]);

function simulateResolvedRole(uid: string | null): UserRole | null {
  if (!uid) return null;
  return APPROVED_ACCOUNT_MAP.get(uid) ?? null;
}

function runRoleMiddleware(
  middleware: ReturnType<typeof requireRole>,
  reqOverrides: Partial<RoleScopedRequest> & { headers?: Record<string, string> },
) {
  let status = 200;
  let body: Record<string, unknown> | null = null;
  let nextCalled = false;

  middleware(
    { headers: {}, ...reqOverrides } as RoleScopedRequest,
    {
      status(code: number) {
        status = code;
        return this;
      },
      json(payload: Record<string, unknown>) {
        body = payload;
        return this;
      },
    } as any,
    () => {
      nextCalled = true;
    },
  );

  return { status, body: body as Record<string, unknown> | null, nextCalled };
}

test('parseServerAccountRole fails closed on technical claims, unknown strings, and nulls', () => {
  assert.equal(parseServerAccountRole('admin'), 'admin');
  assert.equal(parseServerAccountRole(' ADMIN '), 'admin');
  assert.equal(parseServerAccountRole('staff'), 'staff');
  assert.equal(parseServerAccountRole('authenticated'), null);
  assert.equal(parseServerAccountRole('owner'), null);
  assert.equal(parseServerAccountRole(''), null);
  assert.equal(parseServerAccountRole(null), null);
  assert.equal(parseServerAccountRole(undefined), null);
});

test('approved allowlist accounts map cleanly to admin-only vs staff-allowed routes', () => {
  const adminOnly = requireRole(['admin']);
  const staffAllowed = requireRole(['admin', 'staff']);

  const mainAdminRole = simulateResolvedRole('2fLjhPl6w4fFrma1g5pSIH3xepD3');
  const admin2Role = simulateResolvedRole('6ZLSMy8YlkOLRXQUeXMKpS458Q13');
  const staffRole = simulateResolvedRole('WzebEkJzcSWHjTqi1nk48Q7uPN02');
  const unapprovedRole = simulateResolvedRole('unauthorized_firebase_uid_999');

  assert.equal(mainAdminRole, 'admin');
  assert.equal(admin2Role, 'admin');
  assert.equal(staffRole, 'staff');
  assert.equal(unapprovedRole, null);

  // Main Admin and Admin 2 pass both adminOnly and staffAllowed
  assert.equal(runRoleMiddleware(adminOnly, { userRole: mainAdminRole ?? undefined }).nextCalled, true);
  assert.equal(runRoleMiddleware(adminOnly, { userRole: admin2Role ?? undefined }).nextCalled, true);
  assert.equal(runRoleMiddleware(staffAllowed, { userRole: mainAdminRole ?? undefined }).nextCalled, true);

  // Staff passes staffAllowed, blocked cleanly from adminOnly with ROLE_FORBIDDEN
  assert.equal(runRoleMiddleware(staffAllowed, { userRole: staffRole ?? undefined }).nextCalled, true);
  const staffOnAdmin = runRoleMiddleware(adminOnly, {
    userRole: staffRole ?? undefined,
    headers: { 'x-user-role': 'admin' },
  });
  assert.equal(staffOnAdmin.nextCalled, false);
  assert.equal(staffOnAdmin.status, 403);
  assert.equal(staffOnAdmin.body?.code, 'ROLE_FORBIDDEN');

  // Unapproved account (resolved role = null) fails closed on both with ROLE_REQUIRED even with spoofed headers
  const unknownOnStaff = runRoleMiddleware(staffAllowed, {
    userRole: unapprovedRole ?? undefined,
    headers: { 'x-user-role': 'staff' },
  });
  assert.equal(unknownOnStaff.nextCalled, false);
  assert.equal(unknownOnStaff.status, 403);
  assert.equal(unknownOnStaff.body?.code, 'ROLE_REQUIRED');

  const unknownOnAdmin = runRoleMiddleware(adminOnly, {
    userRole: unapprovedRole ?? undefined,
    headers: { 'x-user-role': 'admin' },
  });
  assert.equal(unknownOnAdmin.nextCalled, false);
  assert.equal(unknownOnAdmin.status, 403);
  assert.equal(unknownOnAdmin.body?.code, 'ROLE_REQUIRED');
});

test('Express HTTP routes enforce /api/health, /api/ready, public PII-free TV endpoints, and role guards', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const http = await import('node:http');
  const dbPath = path.join(os.tmpdir(), `rd-role-access-http-${Date.now()}.db`);
  const prevDbPath = process.env.DATABASE_PATH;
  const prevFirebaseAuth = process.env.FIREBASE_AUTH_ENABLED;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevWalletFlag = process.env.RD_POS_WALLET_SPLIT_MIGRATION_APPLIED;

  process.env.DATABASE_PATH = dbPath;
  process.env.FIREBASE_AUTH_ENABLED = 'false';
  process.env.NODE_ENV = 'test';
  delete process.env.RD_POS_WALLET_SPLIT_MIGRATION_APPLIED;

  const { closeDatabase, initDatabase } = await import('@rd-dashboard/database');
  initDatabase();
  const { createApp } = await import('../app.js');
  const app = createApp();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, any>;
    assert.equal(health.status, 'ok');
    assert.equal(health.capabilities.walletSplitSupported, false);
    assert.equal(health.capabilities.walletSplitOperatorEnabled, false);

    const readyRes = await fetch(`${baseUrl}/api/ready`);
    assert.equal(readyRes.status, 200);
    const ready = (await readyRes.json()) as Record<string, any>;
    assert.equal(ready.ready, true);
    assert.equal(ready.walletSplitSupported, false);

    const displayRes = await fetch(`${baseUrl}/api/display/profile`);
    assert.equal(displayRes.status, 200);
    const displayJson = JSON.stringify(await displayRes.json());
    assert.equal(displayJson.includes('customerPhone'), false);

    const sessionsRes = await fetch(`${baseUrl}/api/sessions/active`);
    assert.equal(sessionsRes.status, 200);
    const sessions = (await sessionsRes.json()) as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(sessions));
    for (const row of sessions) {
      assert.equal('customerPhone' in row, false, 'Public TV sessions endpoint must omit customerPhone');
    }

    // Protected route without Firebase enabled must STILL fail closed at requireRole(['admin','staff']) (403 ROLE_REQUIRED)
    // even when client attempts to spoof x-user-role=admin!
    const summaryRes = await fetch(`${baseUrl}/api/dashboard/summary`, {
      headers: { 'x-user-role': 'admin' },
    });
    assert.equal(summaryRes.status, 403);
    const summaryBody = (await summaryRes.json()) as Record<string, any>;
    assert.equal(summaryBody.code, 'ROLE_REQUIRED');

    const writeDisplayRes = await fetch(`${baseUrl}/api/display/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'admin' },
      body: JSON.stringify({ selectedStationIds: [] }),
    });
    assert.equal(writeDisplayRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    process.env.DATABASE_PATH = prevDbPath;
    process.env.FIREBASE_AUTH_ENABLED = prevFirebaseAuth;
    process.env.NODE_ENV = prevNodeEnv;
    if (prevWalletFlag !== undefined) {
      process.env.RD_POS_WALLET_SPLIT_MIGRATION_APPLIED = prevWalletFlag;
    }
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  }
});

test('dashboardAccess enforces persistent/unavailable device session verification even when x-rd-device-session-id header is omitted', async () => {
  const fs = await import('node:fs');
  const dashboardAccessSrc = fs.readFileSync(
    new URL('./dashboardAccess.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    dashboardAccessSrc,
    /deviceSessionRegistry\.isUnavailable[\s\S]*deviceSessionRegistry\.isPersistent[\s\S]*verifyActiveRequestSession/,
    'requireDashboardAccess must invoke verifyActiveRequestSession whenever persistent or unavailable device-session enforcement is active',
  );
});

test('resolveVerifiedFirebaseAccountRoleDetailed distinguishes AUTHORIZED, UNAUTHORIZED, and UNAVAILABLE without leaking secrets', async () => {
  const { resolveVerifiedFirebaseAccountRoleDetailed } = await import('./dashboardAccess.js');
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(JSON.stringify(args));
  };

  const secretToken = 'super-secret-firebase-id-token-value';
  const secretKey = 'sb_publishable_secret_test_key';
  const supabaseUrl = 'https://example-project.supabase.co';

  try {
    const adminRes = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () => new Response(JSON.stringify('admin'), { status: 200 }),
    });
    assert.deepEqual(adminRes, { status: 'AUTHORIZED', role: 'admin' });

    const staffRes = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () => new Response(JSON.stringify('staff'), { status: 200 }),
    });
    assert.deepEqual(staffRes, { status: 'AUTHORIZED', role: 'staff' });

    const unlistedRes = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () => new Response(JSON.stringify(null), { status: 200 }),
    });
    assert.deepEqual(unlistedRes, { status: 'UNAUTHORIZED', reason: 'NOT_ALLOWLISTED' });

    const unknownRes = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () => new Response(JSON.stringify('authenticated'), { status: 200 }),
    });
    assert.deepEqual(unknownRes, { status: 'UNAUTHORIZED', reason: 'NOT_ALLOWLISTED' });

    const missingCfg = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl: '',
      publishableKey: '',
    });
    assert.equal(missingCfg.status, 'UNAVAILABLE');
    if (missingCfg.status === 'UNAVAILABLE') {
      assert.equal(missingCfg.backendCode, 'SUPABASE_CONFIG_MISSING');
    }

    const permDenied = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: '42501', message: 'permission denied' }), { status: 401 }),
    });
    assert.equal(permDenied.status, 'UNAVAILABLE');
    if (permDenied.status === 'UNAVAILABLE') {
      assert.equal(permDenied.httpStatus, 401);
      assert.equal(permDenied.backendCode, '42501');
    }

    const fallbackAdmin = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async (url) => {
        const s = String(url);
        if (s.endsWith('/rd_get_current_firebase_role')) {
          return new Response(JSON.stringify({ code: '42501', message: 'permission denied for function rd_get_current_firebase_role' }), { status: 401 });
        }
        if (s.endsWith('/is_rd_firebase_admin')) {
          return new Response(JSON.stringify(true), { status: 200 });
        }
        return new Response(JSON.stringify(false), { status: 200 });
      },
    });
    assert.deepEqual(fallbackAdmin, { status: 'AUTHORIZED', role: 'admin' });

    const fallbackStaff = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async (url) => {
        const s = String(url);
        if (s.endsWith('/rd_get_current_firebase_role')) {
          return new Response(JSON.stringify({ code: '42501', message: 'permission denied for function rd_get_current_firebase_role' }), { status: 401 });
        }
        if (s.endsWith('/is_rd_firebase_admin')) {
          return new Response(JSON.stringify(false), { status: 200 });
        }
        if (s.endsWith('/is_rd_firebase_staff')) {
          return new Response(JSON.stringify(true), { status: 200 });
        }
        return new Response(JSON.stringify(false), { status: 200 });
      },
    });
    assert.deepEqual(fallbackStaff, { status: 'AUTHORIZED', role: 'staff' });

    const outage = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 'PGRST002', message: 'down' }), { status: 503 }),
    });
    assert.equal(outage.status, 'UNAVAILABLE');
    if (outage.status === 'UNAVAILABLE') {
      assert.equal(outage.httpStatus, 503);
      assert.equal(outage.backendCode, 'PGRST002');
    }

    const netErr = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    assert.equal(netErr.status, 'UNAVAILABLE');
    if (netErr.status === 'UNAVAILABLE') {
      assert.equal(netErr.backendCode, 'NETWORK_ERROR');
    }

    const timeoutErr = await resolveVerifiedFirebaseAccountRoleDetailed(secretToken, {
      supabaseUrl,
      publishableKey: secretKey,
      timeoutMs: 15,
      fetchImpl: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    assert.equal(timeoutErr.status, 'UNAVAILABLE');
    if (timeoutErr.status === 'UNAVAILABLE') {
      assert.equal(timeoutErr.backendCode, 'TIMEOUT');
    }

    const combinedLogs = warns.join('\n');
    assert.equal(combinedLogs.includes(secretToken), false, 'Must never log Firebase ID token');
    assert.equal(combinedLogs.includes(secretKey), false, 'Must never log Supabase key');
  } finally {
    console.warn = origWarn;
  }
});

