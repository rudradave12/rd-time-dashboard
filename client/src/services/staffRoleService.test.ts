import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyFirebaseSignInError,
  classifyRoleVerificationError,
  DEPLOYMENT_INVALIDATED_AUTH_MESSAGE,
  getVerifiedRoleLabel,
  INACTIVE_ACCOUNT_MESSAGE,
  parseVerifiedAccountRole,
  resolveVerifiedAccountRoleFromRpc,
  ROLE_CHECK_FAILED_MESSAGE,
  UNAUTHORIZED_ACCOUNT_MESSAGE,
} from './staffRoleModel.ts';

const TEST_SUPABASE_URL = 'https://example-project.supabase.co';
const TEST_PUBLISHABLE_KEY = 'sb_publishable_test_key_redacted';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('parseVerifiedAccountRole accepts only exact trusted admin and staff values', () => {
  assert.equal(parseVerifiedAccountRole('admin'), 'admin');
  assert.equal(parseVerifiedAccountRole('staff'), 'staff');
  assert.equal(parseVerifiedAccountRole(' ADMIN '), 'admin');
  assert.equal(parseVerifiedAccountRole('Staff'), 'staff');
});

test('parseVerifiedAccountRole fails closed on Firebase technical claim or unknown values', () => {
  assert.equal(parseVerifiedAccountRole('authenticated'), null);
  assert.equal(parseVerifiedAccountRole('owner'), null);
  assert.equal(parseVerifiedAccountRole('superadmin'), null);
  assert.equal(parseVerifiedAccountRole(''), null);
  assert.equal(parseVerifiedAccountRole('   '), null);
  assert.equal(parseVerifiedAccountRole(null), null);
  assert.equal(parseVerifiedAccountRole(undefined), null);
  assert.equal(parseVerifiedAccountRole({ role: 'admin' }), null);
  assert.equal(parseVerifiedAccountRole(123), null);
});

test('getVerifiedRoleLabel maps verified roles to clean counter labels', () => {
  assert.equal(getVerifiedRoleLabel('admin'), 'Admin');
  assert.equal(getVerifiedRoleLabel('staff'), 'Staff');
  assert.equal(getVerifiedRoleLabel(null), 'Unauthorized');
});

test('classifyFirebaseSignInError maps Firebase Auth failure codes accurately', () => {
  assert.equal(classifyFirebaseSignInError({ code: 'auth/invalid-email' }), 'Please enter a valid email address.');
  assert.equal(classifyFirebaseSignInError({ code: 'auth/invalid-credential' }), 'Incorrect email or password.');
  assert.equal(classifyFirebaseSignInError({ code: 'auth/wrong-password' }), 'Incorrect email or password.');
  assert.equal(classifyFirebaseSignInError({ code: 'auth/user-not-found' }), 'Incorrect email or password.');
  assert.equal(classifyFirebaseSignInError({ code: 'auth/user-disabled' }), INACTIVE_ACCOUNT_MESSAGE);
  assert.match(classifyFirebaseSignInError({ code: 'auth/too-many-requests' }), /Too many sign-in attempts/i);
  assert.match(classifyFirebaseSignInError({ code: 'auth/network-request-failed' }), /Could not reach the sign-in service/i);
  assert.match(classifyFirebaseSignInError({ code: 'auth/user-token-expired' }), /Reauthentication is required/i);
  assert.match(classifyFirebaseSignInError({ code: 'auth/id-token-expired' }), /Reauthentication is required/i);
  assert.match(classifyFirebaseSignInError({ code: 'auth/id-token-revoked' }), /Reauthentication is required/i);
  assert.equal(classifyFirebaseSignInError(new Error('Firebase: internal error')), 'Secure sign-in could not be completed. Please try again.');
  assert.equal(classifyFirebaseSignInError(new Error('Custom safe message')), 'Custom safe message');
});

test('classifyRoleVerificationError distinguishes config, token, permission, schema, outage, and network errors', () => {
  assert.equal(classifyRoleVerificationError({ code: 'SUPABASE_NOT_CONFIGURED' }).code, 'CONFIG_MISSING');
  assert.equal(classifyRoleVerificationError({ code: 'AUTH_TOKEN_MISSING' }).code, 'AUTH_TOKEN_MISSING');

  const expired = classifyRoleVerificationError({ code: 'PGRST303', message: 'JWT expired' }, 401);
  assert.equal(expired.code, 'TOKEN_INVALID_OR_EXPIRED');
  assert.equal(expired.retryable, true);

  const invalidJwt = classifyRoleVerificationError({ code: 'PGRST301', message: 'JWT cryptographic operation failed' }, 401);
  assert.equal(invalidJwt.code, 'TOKEN_INVALID_OR_EXPIRED');
  assert.equal(invalidJwt.retryable, false);

  const permDenied = classifyRoleVerificationError({ code: '42501', message: 'permission denied for function rd_get_current_firebase_role' }, 401);
  assert.equal(permDenied.code, 'PERMISSION_DENIED');
  assert.equal(permDenied.retryable, false);

  for (const schemaCode of ['PGRST202', '42883', '42P01', '42703']) {
    const schemaErr = classifyRoleVerificationError({ code: schemaCode, message: 'does not exist' }, 404);
    assert.equal(schemaErr.code, 'SCHEMA_OR_RPC_MISSING');
    assert.equal(schemaErr.retryable, false);
  }

  const netErr = classifyRoleVerificationError({ code: 'NETWORK_ERROR', message: 'Failed to fetch' }, 0);
  assert.equal(netErr.code, 'NETWORK_ERROR');
  assert.equal(netErr.retryable, true);

  const outage = classifyRoleVerificationError({ code: 'PGRST002', message: 'Schema cache unavailable' }, 503);
  assert.equal(outage.code, 'SERVER_UNAVAILABLE');
  assert.equal(outage.retryable, true);

  const fallback = classifyRoleVerificationError({ code: 'UNKNOWN_X', message: 'unexpected' }, 400);
  assert.equal(fallback.code, 'ROLE_CHECK_FAILED');
  assert.equal(fallback.message, ROLE_CHECK_FAILED_MESSAGE);
});

test('resolveVerifiedAccountRoleFromRpc authorizes admin and staff while forwarding explicit Bearer token and empty body', async () => {
  const seenCalls: Array<{ url: string; auth: string | null; apikey: string | null; body: string }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    seenCalls.push({
      url: String(input),
      auth: headers.get('Authorization'),
      apikey: headers.get('apikey'),
      body: String(init?.body ?? ''),
    });
    return jsonResponse('admin', 200);
  };

  const adminRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: `${TEST_SUPABASE_URL}/rest/v1/`,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'fake-firebase-id-token-admin',
    fetchImpl: fetchMock,
  });
  assert.equal(adminRes.allowed, true);
  assert.equal(adminRes.role, 'admin');
  assert.equal(adminRes.error, null);
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].url, `${TEST_SUPABASE_URL}/rest/v1/rpc/rd_get_current_firebase_role`);
  assert.equal(seenCalls[0].auth, 'Bearer fake-firebase-id-token-admin');
  assert.equal(seenCalls[0].apikey, TEST_PUBLISHABLE_KEY);
  assert.equal(seenCalls[0].body, '{}');

  const staffRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'fake-firebase-id-token-staff',
    fetchImpl: async () => jsonResponse('staff', 200),
  });
  assert.equal(staffRes.allowed, true);
  assert.equal(staffRes.role, 'staff');
  assert.equal(staffRes.error, null);
});

test('resolveVerifiedAccountRoleFromRpc rejects null/unknown/inactive accounts cleanly', async () => {
  const unlisted = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'token-unlisted',
    fetchImpl: async () => jsonResponse(null, 200),
  });
  assert.equal(unlisted.allowed, false);
  assert.equal(unlisted.role, null);
  assert.equal(unlisted.code, 'ACCOUNT_NOT_AUTHORIZED');
  assert.equal(unlisted.error, UNAUTHORIZED_ACCOUNT_MESSAGE);

  const inactive = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'token-inactive',
    fetchImpl: async () => jsonResponse({ active: false, role: 'staff' }, 200),
  });
  assert.equal(inactive.allowed, false);
  assert.equal(inactive.role, null);
  assert.equal(inactive.code, 'ACCOUNT_INACTIVE');
  assert.equal(inactive.error, INACTIVE_ACCOUNT_MESSAGE);

  const unknownRole = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'token-unknown-role',
    fetchImpl: async () => jsonResponse('authenticated', 200),
  });
  assert.equal(unknownRole.allowed, false);
  assert.equal(unknownRole.code, 'ACCOUNT_NOT_AUTHORIZED');
});

test('resolveVerifiedAccountRoleFromRpc fails closed on missing token or missing config without network call', async () => {
  let called = false;
  const diagnostics: Array<Record<string, unknown>> = [];

  const missingToken = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: '   ',
    fetchImpl: async () => {
      called = true;
      return jsonResponse('admin', 200);
    },
    onDiagnostic: (d) => diagnostics.push(d),
  });

  assert.equal(called, false);
  assert.equal(missingToken.allowed, false);
  assert.equal(missingToken.code, 'AUTH_TOKEN_MISSING');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].category, 'AUTH_TOKEN_MISSING');

  const missingConfig = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: '',
    publishableKey: '',
    idToken: 'some-token',
    fetchImpl: async () => {
      called = true;
      return jsonResponse('admin', 200);
    },
    onDiagnostic: (d) => diagnostics.push(d),
  });

  assert.equal(called, false);
  assert.equal(missingConfig.allowed, false);
  assert.equal(missingConfig.code, 'CONFIG_MISSING');
});

test('resolveVerifiedAccountRoleFromRpc retries at most once on PGRST303 with refreshed token', async () => {
  let fetchCalls = 0;
  let refreshCalls = 0;
  const diagnostics: Array<Record<string, unknown>> = [];

  const okOnRetry = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'expired-token-secret-1',
    refreshToken: async () => {
      refreshCalls += 1;
      return 'fresh-token-secret-2';
    },
    fetchImpl: async (_url, init) => {
      fetchCalls += 1;
      const auth = new Headers(init?.headers).get('Authorization');
      if (auth === 'Bearer expired-token-secret-1') {
        return jsonResponse({ code: 'PGRST303', message: 'JWT expired' }, 401);
      }
      if (auth === 'Bearer fresh-token-secret-2') {
        return jsonResponse('staff', 200);
      }
      return jsonResponse({ code: '42501', message: 'unexpected token' }, 401);
    },
    onDiagnostic: (d) => diagnostics.push(d),
  });

  assert.equal(okOnRetry.allowed, true);
  assert.equal(okOnRetry.role, 'staff');
  assert.equal(fetchCalls, 2);
  assert.equal(refreshCalls, 1);
  assert.equal(diagnostics.length, 1);
  assert.equal(JSON.stringify(diagnostics).includes('expired-token-secret-1'), false);
  assert.equal(JSON.stringify(diagnostics).includes('fresh-token-secret-2'), false);
  assert.equal(JSON.stringify(diagnostics).includes(TEST_PUBLISHABLE_KEY), false);

  // Failing twice stops after 1 retry (2 total fetches)
  let failTwiceCalls = 0;
  let failTwiceRefreshes = 0;
  const failTwice = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'expired-a',
    refreshToken: async () => {
      failTwiceRefreshes += 1;
      return 'expired-b';
    },
    fetchImpl: async () => {
      failTwiceCalls += 1;
      return jsonResponse({ code: 'PGRST303', message: 'JWT expired' }, 401);
    },
    onDiagnostic: () => undefined,
  });

  assert.equal(failTwice.allowed, false);
  assert.equal(failTwice.code, 'TOKEN_INVALID_OR_EXPIRED');
  assert.equal(failTwiceCalls, 2);
  assert.equal(failTwiceRefreshes, 1);
});

test('resolveVerifiedAccountRoleFromRpc recovers via authoritative boolean RPCs ONLY on 42501 and fails closed otherwise', async () => {
  // 1. rd_get_current_firebase_role -> 42501, is_rd_firebase_admin -> true => admin
  const callsAdmin: string[] = [];
  const recoveredAdmin = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'token-admin-fallback',
    fetchImpl: async (url) => {
      const s = String(url);
      callsAdmin.push(s.split('/').pop() || '');
      if (s.endsWith('/rd_get_current_firebase_role')) {
        return jsonResponse({ code: '42501', message: 'permission denied for function rd_get_current_firebase_role' }, 401);
      }
      if (s.endsWith('/is_rd_firebase_admin')) {
        return jsonResponse(true, 200);
      }
      return jsonResponse(false, 200);
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(recoveredAdmin.allowed, true);
  assert.equal(recoveredAdmin.role, 'admin');
  assert.deepEqual(callsAdmin, ['rd_get_current_firebase_role', 'is_rd_firebase_admin']);

  // 2. rd_get_current_firebase_role -> 42501, is_rd_firebase_admin -> false, is_rd_firebase_staff -> true => staff
  const callsStaff: string[] = [];
  const recoveredStaff = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'token-staff-fallback',
    fetchImpl: async (url) => {
      const s = String(url);
      callsStaff.push(s.split('/').pop() || '');
      if (s.endsWith('/rd_get_current_firebase_role')) {
        return jsonResponse({ code: '42501', message: 'permission denied for function rd_get_current_firebase_role' }, 401);
      }
      if (s.endsWith('/is_rd_firebase_admin')) {
        return jsonResponse(false, 200);
      }
      if (s.endsWith('/is_rd_firebase_staff')) {
        return jsonResponse(true, 200);
      }
      return jsonResponse(false, 200);
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(recoveredStaff.allowed, true);
  assert.equal(recoveredStaff.role, 'staff');
  assert.deepEqual(callsStaff, ['rd_get_current_firebase_role', 'is_rd_firebase_admin', 'is_rd_firebase_staff']);

  // 3. Both boolean fallbacks return false => ACCOUNT_NOT_AUTHORIZED
  const deniedUnlisted = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'token-unlisted-fallback',
    fetchImpl: async (url) => {
      const s = String(url);
      if (s.endsWith('/rd_get_current_firebase_role')) {
        return jsonResponse({ code: '42501', message: 'permission denied for function rd_get_current_firebase_role' }, 401);
      }
      return jsonResponse(false, 200);
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(deniedUnlisted.allowed, false);
  assert.equal(deniedUnlisted.code, 'ACCOUNT_NOT_AUTHORIZED');
  assert.equal(deniedUnlisted.error, UNAUTHORIZED_ACCOUNT_MESSAGE);

  // 4. Schema-level 42501 across all RPCs fails closed with safe Ref tag (no table/UID/token leak)
  const deniedSchema = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-token-never-shown',
    fetchImpl: async () =>
      jsonResponse({ code: '42501', message: 'permission denied for schema rd_internal' }, 403),
    onDiagnostic: () => undefined,
  });
  assert.equal(deniedSchema.allowed, false);
  assert.equal(deniedSchema.code, 'PERMISSION_DENIED');
  assert.match(deniedSchema.error || '', /Ref: 42501 · schema/);
  assert.equal((deniedSchema.error || '').includes('rd_internal'), false);
  assert.equal((deniedSchema.error || '').includes('secret-token-never-shown'), false);
});

test('resolveVerifiedAccountRoleFromRpc does not retry PGRST301/42501/PGRST202 and handles 503/network/timeout safely', async () => {
  for (const scenario of [
    { name: 'PGRST301', status: 401, body: { code: 'PGRST301', message: 'JWT cryptographic operation failed' }, expected: 'TOKEN_INVALID_OR_EXPIRED', expectedCalls: 1 },
    { name: '42501', status: 401, body: { code: '42501', message: 'permission denied' }, expected: 'PERMISSION_DENIED', expectedCalls: 2 },
    { name: 'PGRST202', status: 404, body: { code: 'PGRST202', message: 'Could not find the function' }, expected: 'SCHEMA_OR_RPC_MISSING', expectedCalls: 1 },
    { name: '503', status: 503, body: { code: 'PGRST002', message: 'unavailable' }, expected: 'SERVER_UNAVAILABLE', expectedCalls: 1 },
  ]) {
    let calls = 0;
    let refreshed = false;
    const res = await resolveVerifiedAccountRoleFromRpc({
      supabaseUrl: TEST_SUPABASE_URL,
      publishableKey: TEST_PUBLISHABLE_KEY,
      idToken: `secret-${scenario.name}`,
      refreshToken: async () => {
        refreshed = true;
        return 'other-token';
      },
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(scenario.body, scenario.status);
      },
      onDiagnostic: () => undefined,
    });
    assert.equal(res.allowed, false, scenario.name);
    assert.equal(res.code, scenario.expected, scenario.name);
    assert.equal(calls, scenario.expectedCalls, `${scenario.name} call count mismatch`);
    assert.equal(refreshed, false, `${scenario.name} must not trigger token refresh`);
  }

  const netRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-net',
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(netRes.allowed, false);
  assert.equal(netRes.code, 'NETWORK_ERROR');

  const timeoutRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-timeout',
    timeoutMs: 15,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    onDiagnostic: () => undefined,
  });
  assert.equal(timeoutRes.allowed, false);
  assert.equal(timeoutRes.code, 'NETWORK_ERROR');
  assert.equal(timeoutRes.httpStatus, 0);
});

test('resolveVerifiedAccountRoleFromRpc retries transient network failures when enabled and uses same-origin edge fallback safely', async () => {
  let attemptCount = 0;
  const recoveredOnRetry = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-transient-retry',
    maxTransientRetries: 2,
    retryDelayMs: 0,
    fetchImpl: async () => {
      attemptCount += 1;
      if (attemptCount < 3) {
        throw new TypeError('Failed to fetch');
      }
      return jsonResponse('admin', 200);
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(recoveredOnRetry.allowed, true);
  assert.equal(recoveredOnRetry.role, 'admin');
  assert.equal(attemptCount, 3);

  const seenUrls: string[] = [];
  const recoveredViaEdgeFallback = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-edge-fallback',
    maxTransientRetries: 1,
    retryDelayMs: 0,
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      const s = String(url);
      seenUrls.push(s);
      if (s === '/api/auth/role') {
        return jsonResponse({ allowed: true, role: 'staff' }, 200);
      }
      throw new TypeError('Failed to fetch');
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(recoveredViaEdgeFallback.allowed, true);
  assert.equal(recoveredViaEdgeFallback.role, 'staff');
  assert.equal(seenUrls.filter((u) => u === '/api/auth/role').length, 1);

  const deniedViaEdgeFallback = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-edge-denied',
    maxTransientRetries: 0,
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      if (String(url) === '/api/auth/role') {
        return jsonResponse({ allowed: false, code: 'ACCOUNT_NOT_AUTHORIZED' }, 403);
      }
      throw new TypeError('Failed to fetch');
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(deniedViaEdgeFallback.allowed, false);
  assert.equal(deniedViaEdgeFallback.code, 'ACCOUNT_NOT_AUTHORIZED');
});

test('resolveVerifiedAccountRoleFromRpc avoids browser Illegal invocation when fetch receiver is checked and classifies fallback errors cleanly', async () => {
  function strictWindowStyleFetch(this: unknown, url: string | URL | Request): Promise<Response> {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    if (String(url).includes('/rest/v1/rpc/rd_get_current_firebase_role')) {
      return Promise.resolve(jsonResponse('admin', 200));
    }
    return Promise.resolve(jsonResponse({ allowed: true, role: 'staff' }, 200));
  }

  const directOk = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-strict-receiver-ok',
    fetchImpl: strictWindowStyleFetch as unknown as typeof fetch,
    onDiagnostic: () => undefined,
  });
  assert.equal(directOk.allowed, true);
  assert.equal(directOk.role, 'admin');

  const configMissingDiag: unknown[] = [];
  const configMissingRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-edge-unconfigured',
    maxTransientRetries: 0,
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      if (String(url) === '/api/auth/role') {
        return jsonResponse({ code: 'SUPABASE_NOT_CONFIGURED', error: 'Supabase role verification backend is not configured.' }, 503);
      }
      throw new TypeError('Failed to fetch');
    },
    onDiagnostic: (d) => configMissingDiag.push(d),
  });
  assert.equal(configMissingRes.allowed, false);
  assert.equal(configMissingRes.code, 'CONFIG_MISSING');
  assert.equal(configMissingRes.httpStatus, 503);

  const nonJsonDiag: Array<{ backendCode: string | null; httpStatus: number | null; category: string }> = [];
  const nonJsonFallbackRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-edge-404',
    maxTransientRetries: 0,
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      if (String(url) === '/api/auth/role') {
        return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
      }
      throw new TypeError('Failed to fetch');
    },
    onDiagnostic: (d) => nonJsonDiag.push({ backendCode: d.backendCode, httpStatus: d.httpStatus, category: d.category }),
  });
  assert.equal(nonJsonFallbackRes.allowed, false);
  assert.equal(nonJsonFallbackRes.code, 'SCHEMA_OR_RPC_MISSING');
  assert.equal(nonJsonFallbackRes.httpStatus, 404);
  assert.match(nonJsonFallbackRes.error || '', /HTTP 404/i);
  assert.ok(nonJsonDiag.some((d) => d.backendCode === 'EDGE_ENDPOINT_NOT_ROUTED_HTTP_404' && d.httpStatus === 404));

  const edge500Res = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'secret-edge-500',
    maxTransientRetries: 0,
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      if (String(url) === '/api/auth/role') {
        return jsonResponse({ code: 'INTERNAL_FUNCTION_ERROR', error: 'Unexpected error' }, 500);
      }
      throw new TypeError('Failed to fetch');
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(edge500Res.allowed, false);
  assert.equal(edge500Res.code, 'SERVER_UNAVAILABLE');
  assert.equal(edge500Res.httpStatus, 500);
  assert.equal(edge500Res.retryable, false);
  assert.match(edge500Res.error || '', /HTTP 500/i);

  const direct404Res = classifyRoleVerificationError({}, 404);
  assert.equal(direct404Res.code, 'SCHEMA_OR_RPC_MISSING');
  assert.match(direct404Res.message, /HTTP 404/i);

  const direct500Res = classifyRoleVerificationError({}, 500);
  assert.equal(direct500Res.code, 'SERVER_UNAVAILABLE');
  assert.equal(direct500Res.retryable, false);
  assert.match(direct500Res.message, /HTTP 500/i);
});

test('resolveVerifiedAccountRoleFromRpc disambiguates DEPLOYMENT_INVALIDATED via same-origin /api/auth/role when DB RPC returns null while remaining fail-closed', async () => {
  const invalidatedRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'pre-deploy-token',
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      if (String(url) === '/api/auth/role') {
        return jsonResponse({ code: 'DEPLOYMENT_INVALIDATED', error: DEPLOYMENT_INVALIDATED_AUTH_MESSAGE }, 401);
      }
      return jsonResponse(null, 200);
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(invalidatedRes.allowed, false);
  assert.equal(invalidatedRes.role, null);
  assert.equal(invalidatedRes.code, 'DEPLOYMENT_INVALIDATED');
  assert.equal(invalidatedRes.error, DEPLOYMENT_INVALIDATED_AUTH_MESSAGE);

  const failClosedRes = await resolveVerifiedAccountRoleFromRpc({
    supabaseUrl: TEST_SUPABASE_URL,
    publishableKey: TEST_PUBLISHABLE_KEY,
    idToken: 'null-rpc-must-stay-closed',
    sameOriginFallbackPath: '/api/auth/role',
    fetchImpl: async (url) => {
      if (String(url) === '/api/auth/role') {
        return jsonResponse({ allowed: true, role: 'admin' }, 200);
      }
      return jsonResponse(null, 200);
    },
    onDiagnostic: () => undefined,
  });
  assert.equal(failClosedRes.allowed, false);
  assert.equal(failClosedRes.role, null);
  assert.equal(failClosedRes.code, 'ACCOUNT_NOT_AUTHORIZED');
});
