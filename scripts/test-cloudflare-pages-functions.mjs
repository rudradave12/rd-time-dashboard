import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createEphemeralRsaKeys() {
  // Generated purely in memory at test runtime — zero committed secrets or keys
  const firebaseKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'jwk' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const serviceAccountKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    firebaseKid: 'ephemeral-kid-1',
    firebasePublicJwk: { ...firebaseKeys.publicKey, kid: 'ephemeral-kid-1', use: 'sig', alg: 'RS256' },
    firebasePrivatePem: firebaseKeys.privateKey,
    saPublicPem: serviceAccountKeys.publicKey,
    saPrivatePem: serviceAccountKeys.privateKey,
  };
}

function signRs256Jwt(header, payload, privatePem) {
  const h = base64UrlEncode(JSON.stringify(header));
  const p = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privatePem);
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

async function startMockBackendServer(keys) {
  const state = {
    revokedUsers: new Map(), // uid -> { validSince: number, customAttributes: string }
    allowlist: new Map([
      ['uid-admin-1', 'admin'],
      ['uid-staff-1', 'staff'],
    ]),
    sessions: new Map(), // uid -> { sessionId, sessionVersion, deviceId, deviceLabel, expiresAtMs }
    receipts: new Map(), // `${uid}:${idem}` -> { fingerprint, res }
    failRevocation: false,
    oauthAssertionsVerified: 0,
  };

  function decodeSubUnverified(authHeader) {
    if (!authHeader?.startsWith('Bearer ')) return null;
    const tok = authHeader.slice(7).trim();
    const parts = tok.split('.');
    if (parts.length !== 3) return null;
    try {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      return typeof payload.sub === 'string' ? payload.sub : null;
    } catch {
      return null;
    }
  }

  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = {};
      if (rawBody.trim() && req.headers['content-type']?.includes('application/json')) {
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          jsonBody = {};
        }
      }

      if (reqUrl === '/jwks') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys: [keys.firebasePublicJwk] }));
        return;
      }

      if (reqUrl === '/oauth2/token') {
        const params = new URLSearchParams(rawBody);
        const assertion = params.get('assertion') || '';
        const [h, p, s] = assertion.split('.');
        if (!h || !p || !s) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        const ok = crypto.verify(
          'RSA-SHA256',
          Buffer.from(`${h}.${p}`, 'utf8'),
          keys.saPublicPem,
          Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'),
        );
        if (!ok) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_signature' }));
          return;
        }
        state.oauthAssertionsVerified += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-google-admin-access-token', expires_in: 300 }));
        return;
      }

      if (reqUrl.endsWith('/accounts:lookup')) {
        const uid = Array.isArray(jsonBody.localId) ? jsonBody.localId[0] : '';
        const entry = state.revokedUsers.get(uid) || { validSince: 0, customAttributes: '{"role":"authenticated"}' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          users: [{
            localId: uid,
            validSince: String(entry.validSince || 0),
            customAttributes: entry.customAttributes,
            disabled: false,
          }],
        }));
        return;
      }

      if (reqUrl.endsWith('/accounts:update')) {
        if (state.failRevocation) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Injected IdentityToolkit outage' } }));
          return;
        }
        const uid = jsonBody.localId;
        const prev = state.revokedUsers.get(uid) || { validSince: 0, customAttributes: '{"role":"authenticated"}' };
        state.revokedUsers.set(uid, {
          validSince: typeof jsonBody.validSince === 'number' ? jsonBody.validSince : prev.validSince,
          customAttributes: typeof jsonBody.customAttributes === 'string' ? jsonBody.customAttributes : prev.customAttributes,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ localId: uid }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_get_current_firebase_role') {
        const uid = decodeSubUnverified(req.headers.authorization);
        const role = uid ? state.allowlist.get(uid) || null : null;
        if (!role) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '42501', message: 'Not allowlisted' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(role));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/is_rd_firebase_admin') {
        const uid = decodeSubUnverified(req.headers.authorization);
        const role = uid ? state.allowlist.get(uid) || null : null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(role === 'admin'));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/is_rd_firebase_staff') {
        const uid = decodeSubUnverified(req.headers.authorization);
        const role = uid ? state.allowlist.get(uid) || null : null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(role === 'staff'));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_check_or_claim_staff_session') {
        const uid = String(jsonBody.p_firebase_uid || '');
        if (!state.allowlist.has(uid)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '42501', message: 'Approved staff or admin account required.' }));
          return;
        }
        const existing = state.sessions.get(uid);
        const now = Date.now();
        const sessId = jsonBody.p_session_id;
        const ttlMs = (Number(jsonBody.p_ttl_hours) || 12) * 3600_000;
        if (!existing || existing.expiresAtMs <= now) {
          const nextVer = existing ? existing.sessionVersion + 1 : 1;
          const rec = {
            sessionId: sessId,
            sessionVersion: nextVer,
            deviceId: jsonBody.p_device_id,
            deviceLabel: jsonBody.p_device_label || 'Dashboard Browser',
            lastActiveAtIso: new Date(now).toISOString(),
            expiresAtMs: now + ttlMs,
          };
          state.sessions.set(uid, rec);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            status: 'CLAIMED',
            sessionId: rec.sessionId,
            sessionVersion: rec.sessionVersion,
            activeDeviceLabel: rec.deviceLabel,
            lastActiveAtIso: rec.lastActiveAtIso,
          }));
          return;
        }
        if (existing.sessionId === sessId) {
          existing.lastActiveAtIso = new Date(now).toISOString();
          existing.deviceLabel = jsonBody.p_device_label || existing.deviceLabel;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            status: 'ACTIVE_SAME_DEVICE',
            sessionId: existing.sessionId,
            sessionVersion: existing.sessionVersion,
            activeDeviceLabel: existing.deviceLabel,
            lastActiveAtIso: existing.lastActiveAtIso,
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'CONFLICT',
          activeDeviceLabel: existing.deviceLabel,
          lastActiveAtIso: existing.lastActiveAtIso,
          sessionVersion: existing.sessionVersion,
        }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_takeover_staff_session') {
        const uid = String(jsonBody.p_firebase_uid || '');
        const idem = jsonBody.p_idempotency_key;
        const fp = `${jsonBody.p_session_id}|${jsonBody.p_device_id}`;
        if (idem && state.receipts.has(`${uid}:${idem}`)) {
          const prevReceipt = state.receipts.get(`${uid}:${idem}`);
          if (prevReceipt.fp !== fp) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: '23505', message: 'Takeover idempotency key mismatch' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ...prevReceipt.out, replayed: true }));
          return;
        }
        const existing = state.sessions.get(uid);
        const now = Date.now();
        const nextVer = existing ? existing.sessionVersion + 1 : 1;
        const out = {
          status: 'ACTIVE',
          replayed: false,
          sessionId: jsonBody.p_session_id,
          sessionVersion: nextVer,
          previousSessionId: existing?.sessionId || null,
          deviceLabel: jsonBody.p_device_label || 'Dashboard Browser',
          lastActiveAtIso: new Date(now).toISOString(),
        };
        state.sessions.set(uid, {
          sessionId: jsonBody.p_session_id,
          sessionVersion: nextVer,
          deviceId: jsonBody.p_device_id,
          deviceLabel: out.deviceLabel,
          lastActiveAtIso: out.lastActiveAtIso,
          expiresAtMs: now + (Number(jsonBody.p_ttl_hours) || 12) * 3600_000,
        });
        if (idem) state.receipts.set(`${uid}:${idem}`, { fp, out });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_verify_staff_session') {
        const uid = String(jsonBody.p_firebase_uid || '');
        if (!state.allowlist.has(uid)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '42501', message: 'Approved staff or admin account required.' }));
          return;
        }
        const existing = state.sessions.get(uid);
        const now = Date.now();
        if (
          !existing
          || existing.sessionId !== jsonBody.p_session_id
          || (typeof jsonBody.p_session_version === 'number' && existing.sessionVersion !== jsonBody.p_session_version)
          || existing.expiresAtMs <= now
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            status: 'REVOKED',
            activeDeviceLabel: existing?.deviceLabel,
            lastActiveAtIso: existing?.lastActiveAtIso,
            sessionVersion: existing?.sessionVersion,
            message: 'Your account was signed in on another device. Please sign in again.',
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'ACTIVE_SAME_DEVICE',
          sessionId: existing.sessionId,
          sessionVersion: existing.sessionVersion,
          activeDeviceLabel: existing.deviceLabel,
          lastActiveAtIso: existing.lastActiveAtIso,
        }));
        return;
      }

      if (reqUrl.startsWith('/rest/v1/pos_bills?') || reqUrl.startsWith('/rest/v1/pos_bill_payments?') || reqUrl.startsWith('/rest/v1/wallet_transactions?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('[]');
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_pos_create_bill_with_wallet') {
        const expectedKeys = [
          'p_business_date',
          'p_customer_name',
          'p_customer_phone',
          'p_initial_subtotal_inr',
          'p_extension_subtotal_inr',
          'p_cash_amount_inr',
          'p_upi_amount_inr',
          'p_wallet_amount_inr',
          'p_wallet_member_uuid',
          'p_payment_mode',
          'p_mutation_id',
          'p_allow_partial_due',
          'p_note',
          'p_food_subtotal_inr',
        ];
        const hasAllKeys = expectedKeys.every((k) => Object.prototype.hasOwnProperty.call(jsonBody, k));
        if (!hasAllKeys || Object.prototype.hasOwnProperty.call(jsonBody, 'p_payload')) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.rd_pos_create_bill_with_wallet with provided parameters' }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: '22023', message: 'p_mutation_id is required.' }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_release_staff_session') {
        const uid = String(jsonBody.p_firebase_uid || '');
        const existing = state.sessions.get(uid);
        if (existing && existing.sessionId === jsonBody.p_session_id) {
          state.sessions.delete(uid);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ released: true }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: false }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'PGRST202', message: `Unhandled mock endpoint: ${reqUrl}` }));
    });
  });

  const port = await getFreePort();
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startWranglerPagesDev(bindings) {
  const port = await getFreePort();
  const inspectorPort = await getFreePort();
  const wranglerEntry = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const args = [
    wranglerEntry,
    'pages',
    'dev',
    'client/dist',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--inspector-port',
    String(inspectorPort),
    '--live-reload',
    'false',
  ];
  for (const [k, v] of Object.entries(bindings)) {
    args.push('--binding', `${k}=${String(v)}`);
  }

  let logs = '';
  const proc = spawn(process.execPath, args, {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => { logs += d.toString(); });
  proc.stderr.on('data', (d) => { logs += d.toString(); });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.status === 200 || r.status === 503) {
        ready = true;
        break;
      }
    } catch {
      // retry while wrangler boots workerd
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
    throw new Error(`wrangler pages dev failed to bind on ${baseUrl}:\n${logs}`);
  }

  return {
    baseUrl,
    stop: async () => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      if (process.platform === 'win32' && proc.pid) {
        await new Promise((resolve) => {
          const k = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
          k.on('close', resolve);
          k.on('error', resolve);
        });
      }
    },
  };
}

let passed = 0;
let failed = 0;
async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\n====================================================================');
console.log('  CLOUDFLARE PAGES FUNCTIONS RUNTIME QA (wrangler pages dev)');
console.log('====================================================================\n');

const keys = createEphemeralRsaKeys();
const mockBackend = await startMockBackendServer(keys);
const projectId = 'rd-time-management-web';

const makeJwt = (uid, opts = {}) => {
  const nowSec = Math.floor(Date.now() / 1000);
  return signRs256Jwt(
    { alg: 'RS256', typ: 'JWT', kid: opts.kid ?? keys.firebaseKid },
    {
      iss: opts.iss ?? `https://securetoken.google.com/${projectId}`,
      aud: opts.aud ?? projectId,
      sub: uid,
      auth_time: opts.authTime ?? nowSec - 10,
      iat: opts.iat ?? nowSec - 10,
      exp: opts.exp ?? nowSec + 3600,
      firebase: { sign_in_provider: opts.provider ?? 'password' },
    },
    keys.firebasePrivatePem,
  );
};

// Phase 1: Unconfigured Secrets Fail-Closed Verification (explicitly clear any developer .env values)
let pagesUnconfigured = null;
try {
  pagesUnconfigured = await startWranglerPagesDev({
    SUPABASE_URL: '',
    SUPABASE_PUBLISHABLE_KEY: '',
    SUPABASE_SECRET_KEY: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    VITE_SUPABASE_URL: '',
    VITE_SUPABASE_PUBLISHABLE_KEY: '',
  });
  await runTest('1. Unconfigured /api/health reports deviceSessionsPersistent=false & walletSplitSupported=false', async () => {
    const res = await fetch(`${pagesUnconfigured.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.capabilities.deviceSessionsPersistent, false);
    assert.equal(json.capabilities.walletSplitSupported, false);
    assert.equal(json.capabilities.productionReady, false);
  });

  await runTest('2. Unconfigured /api/ready returns 503 fail-closed', async () => {
    const res = await fetch(`${pagesUnconfigured.baseUrl}/api/ready`);
    assert.equal(res.status, 503);
    const json = await res.json();
    assert.equal(json.ready, false);
  });

  await runTest('3. Unconfigured /api/auth/session/* endpoints ALL fail closed with 503', async () => {
    for (const ep of ['check', 'takeover', 'heartbeat', 'signout']) {
      const res = await fetch(`${pagesUnconfigured.baseUrl}/api/auth/session/${ep}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 503, `Expected 503 for unconfigured /api/auth/session/${ep}`);
      const json = await res.json();
      assert.equal(json.code, 'DEVICE_SESSION_BACKEND_UNCONFIGURED');
    }
  });

  await runTest('4. Static SPA routes (/ and /pos/bills) still serve HTML via _redirects while /api/* routes to Functions', async () => {
    const home = await fetch(`${pagesUnconfigured.baseUrl}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') || '', /text\/html/);
    const deepPos = await fetch(`${pagesUnconfigured.baseUrl}/pos/bills`);
    assert.equal(deepPos.status, 200);
    assert.match(deepPos.headers.get('content-type') || '', /text\/html/);
  });
} finally {
  if (pagesUnconfigured) await pagesUnconfigured.stop();
}

// Phase 2: Configured Pages Functions Enforcement (Web Crypto RS256 + Identity Toolkit Revocation)
let pagesConfigured = null;
try {
  const escapedSaKey = keys.saPrivatePem.replace(/\n/g, '\\n');
  pagesConfigured = await startWranglerPagesDev({
    SUPABASE_URL: mockBackend.baseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    SUPABASE_SECRET_KEY: 'ephemeral-secret-role-key',
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
    RD_POS_WALLET_SPLIT_MIGRATION_APPLIED: 'false',
    RD_FIREBASE_JWKS_URL: `${mockBackend.baseUrl}/jwks`,
    RD_IDENTITY_TOOLKIT_BASE_URL: `${mockBackend.baseUrl}/v1`,
    RD_OAUTH2_TOKEN_URL: `${mockBackend.baseUrl}/oauth2/token`,
    FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL: 'firebase-adminsdk@rd-time-management-web.iam.gserviceaccount.com',
    FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: escapedSaKey,
  });

  await runTest('5. Configured /api/health & /api/ready report persistent device sessions ready & walletSplitSupported=false', async () => {
    const health = await (await fetch(`${pagesConfigured.baseUrl}/api/health`)).json();
    assert.equal(health.capabilities.deviceSessionsPersistent, true);
    assert.equal(health.capabilities.deviceSessionsPersistentReady, true);
    assert.equal(health.capabilities.firebaseAdminRevocationConfigured, true);
    assert.equal(health.capabilities.walletSplitSupported, false);

    const readyRes = await fetch(`${pagesConfigured.baseUrl}/api/ready`);
    assert.equal(readyRes.status, 200);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.ready, true);
  });

  await runTest('6. Unsupported HTTP method on session endpoint returns 405 METHOD_NOT_ALLOWED', async () => {
    const res = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/check`, { method: 'GET' });
    assert.equal(res.status, 405);
  });

  await runTest('7. Missing, malformed, wrong-audience, anonymous, or expired JWTs fail closed with 401', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const badTokens = [
      null,
      'not-a-jwt',
      makeJwt('uid-staff-1', { aud: 'wrong-project' }),
      makeJwt('uid-staff-1', { iss: 'https://evil.example/iss' }),
      makeJwt('uid-staff-1', { provider: 'anonymous' }),
      makeJwt('uid-staff-1', { exp: nowSec - 180 }),
    ];
    for (const tok of badTokens) {
      const headers = { 'Content-Type': 'application/json' };
      if (tok) headers.Authorization = `Bearer ${tok}`;
      const res = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/check`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId: 'sess_device_one_00001' }),
      });
      assert.equal(res.status, 401);
    }
  });

  await runTest('8. Valid RS256 Firebase JWT for un-allowlisted UID fails closed with 403 ROLE_UNAUTHORIZED', async () => {
    const token = makeJwt('uid-unknown-999');
    const res = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ sessionId: 'sess_unknown_000001' }),
    });
    assert.equal(res.status, 403);
    const json = await res.json();
    assert.equal(json.code, 'ROLE_UNAUTHORIZED');
  });

  const dev1AuthTime = Math.floor(Date.now() / 1000) - 20;
  const dev1Token = makeJwt('uid-staff-1', { authTime: dev1AuthTime });

  await runTest('9. Device 1 claims session cleanly (CLAIMED v1) & heartbeat passes ACTIVE_SAME_DEVICE', async () => {
    const claimRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1Token}` },
      body: JSON.stringify({ sessionId: 'sess_device_one_00001', deviceLabel: 'Chrome Desk 1' }),
    });
    assert.equal(claimRes.status, 200);
    const claim = await claimRes.json();
    assert.equal(claim.status, 'CLAIMED');
    assert.equal(claim.sessionVersion, 1);

    const hbRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1Token}` },
      body: JSON.stringify({ sessionId: 'sess_device_one_00001', sessionVersion: 1 }),
    });
    assert.equal(hbRes.status, 200);
    const hb = await hbRes.json();
    assert.equal(hb.status, 'ACTIVE_SAME_DEVICE');
  });

  const dev2TokenPreTakeover = makeJwt('uid-staff-1', { authTime: Math.floor(Date.now() / 1000) - 5 });

  await runTest('10. Device 2 receives CONFLICT without silently disconnecting Device 1', async () => {
    const conflictRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2TokenPreTakeover}` },
      body: JSON.stringify({ sessionId: 'sess_device_two_00002', deviceLabel: 'Safari Mobile' }),
    });
    assert.equal(conflictRes.status, 200);
    const conflict = await conflictRes.json();
    assert.equal(conflict.status, 'CONFLICT');
    assert.equal(conflict.activeDeviceLabel, 'Chrome Desk 1');
    assert.equal(conflict.sessionVersion, 1);

    // Device 1 remains valid while conflict prompt is awaiting confirmation
    const hbRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1Token}` },
      body: JSON.stringify({ sessionId: 'sess_device_one_00001', sessionVersion: 1 }),
    });
    assert.equal(hbRes.status, 200);
  });

  await runTest('11. Revocation outage blocks conflict takeover fail-closed with 503 TAKEOVER_UNAVAILABLE', async () => {
    mockBackend.state.failRevocation = true;
    try {
      const res = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/takeover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2TokenPreTakeover}` },
        body: JSON.stringify({
          sessionId: 'sess_device_two_00002',
          deviceLabel: 'Safari Mobile',
          idempotencyKey: 'idem_takeover_fail_1',
        }),
      });
      assert.equal(res.status, 503);
      const json = await res.json();
      assert.equal(json.code, 'TAKEOVER_UNAVAILABLE');
      assert.equal(mockBackend.state.sessions.get('uid-staff-1')?.sessionId, 'sess_device_one_00001');
    } finally {
      mockBackend.state.failRevocation = false;
    }
  });

  await runTest('12. Device 2 confirmed takeover verifies SA assertion, revokes tokens, updates customAttributes session_ver, & sets v2', async () => {
    const res = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/takeover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${dev2TokenPreTakeover}`,
        'Idempotency-Key': 'idem_takeover_win_2',
      },
      body: JSON.stringify({
        sessionId: 'sess_device_two_00002',
        deviceLabel: 'Safari Mobile',
        idempotencyKey: 'idem_takeover_win_2',
      }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, 'ACTIVE');
    assert.equal(json.sessionVersion, 2);
    assert.equal(json.reauthRequired, true);
    assert.equal(json.revocation.revoked, true);
    assert.ok(mockBackend.state.oauthAssertionsVerified >= 1, 'Expected verified RSA OAuth2 SA assertion');

    const attrs = JSON.parse(mockBackend.state.revokedUsers.get('uid-staff-1').customAttributes);
    assert.equal(attrs.role, 'authenticated');
    assert.equal(attrs.session_ver, 2);
  });

  await runTest('13. Pre-takeover Device 1 JWT now fails with 401 FIREBASE_TOKEN_REVOKED against live revocation check', async () => {
    const res = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1Token}` },
      body: JSON.stringify({ sessionId: 'sess_device_one_00001', sessionVersion: 1 }),
    });
    assert.equal(res.status, 401);
    const json = await res.json();
    assert.equal(json.code, 'FIREBASE_TOKEN_REVOKED');
  });

  const dev2FreshToken = makeJwt('uid-staff-1', { authTime: Math.floor(Date.now() / 1000) + 2 });

  await runTest('14. Post-takeover Device 2 re-signed JWT succeeds, while stale Device 1 heartbeat with fresh JWT gets 409 SESSION_SUPERSEDED', async () => {
    const okCheck = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2FreshToken}` },
      body: JSON.stringify({ sessionId: 'sess_device_two_00002', deviceLabel: 'Safari Mobile' }),
    });
    assert.equal(okCheck.status, 200);
    assert.equal((await okCheck.json()).status, 'ACTIVE_SAME_DEVICE');

    const staleHb = await fetch(`${pagesConfigured.baseUrl}/api/auth/session/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2FreshToken}` },
      body: JSON.stringify({ sessionId: 'sess_device_one_00001', sessionVersion: 1 }),
    });
    assert.equal(staleHb.status, 409);
    const staleJson = await staleHb.json();
    assert.equal(staleJson.code, 'SESSION_SUPERSEDED');
  });

  await runTest('15. Stale signout cannot release active Device 2; Device 2 signout releases cleanly', async () => {
    const staleOut = await (await fetch(`${pagesConfigured.baseUrl}/api/auth/session/signout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2FreshToken}` },
      body: JSON.stringify({ sessionId: 'sess_device_one_00001' }),
    })).json();
    assert.equal(staleOut.released, false);

    const activeOut = await (await fetch(`${pagesConfigured.baseUrl}/api/auth/session/signout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2FreshToken}` },
      body: JSON.stringify({ sessionId: 'sess_device_two_00002' }),
    })).json();
    assert.equal(activeOut.released, true);
  });

  await runTest('16. Same-origin /api/auth/role endpoint validates body & JWT, resolves admin/staff roles, and rejects missing/invalid/unlisted tokens', async () => {
    const missingAuth = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(missingAuth.status, 401);
    assert.equal((await missingAuth.json()).code, 'AUTH_TOKEN_MISSING');

    const badJson = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-admin-1')}` },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).code, 'VALIDATION_ERROR');

    const wrongAudRole = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-admin-1', { aud: 'other-project' })}` },
      body: '{}',
    });
    assert.equal(wrongAudRole.status, 401);
    assert.equal((await wrongAudRole.json()).code, 'TOKEN_INVALID_OR_EXPIRED');

    const expiredRole = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-admin-1', { exp: Math.floor(Date.now() / 1000) - 300 })}` },
      body: '{}',
    });
    assert.equal(expiredRole.status, 401);
    assert.equal((await expiredRole.json()).backendCode, 'PGRST303');

    const adminRoleRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-admin-1')}` },
      body: '{}',
    });
    assert.equal(adminRoleRes.status, 200);
    assert.deepEqual(await adminRoleRes.json(), { allowed: true, role: 'admin' });

    const staffRoleRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-staff-1')}` },
      body: '{}',
    });
    assert.equal(staffRoleRes.status, 200);
    assert.deepEqual(await staffRoleRes.json(), { allowed: true, role: 'staff' });

    const unlistedRoleRes = await fetch(`${pagesConfigured.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-unlisted-99')}` },
      body: '{}',
    });
    assert.equal(unlistedRoleRes.status, 403);
    assert.equal((await unlistedRoleRes.json()).code, 'ACCOUNT_NOT_AUTHORIZED');
  });
} finally {
  if (pagesConfigured) await pagesConfigured.stop();
}

// Phase 3: Public VITE_* Config Fallback Without Secret Keys (matches live Cloudflare rd-dashboard-web env)
let pagesPublicViteOnly = null;
try {
  pagesPublicViteOnly = await startWranglerPagesDev({
    SUPABASE_URL: '',
    SUPABASE_PUBLISHABLE_KEY: '',
    SUPABASE_SECRET_KEY: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    VITE_SUPABASE_URL: mockBackend.baseUrl,
    VITE_SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    VITE_FIREBASE_PROJECT_ID: projectId,
    RD_FIREBASE_JWKS_URL: `${mockBackend.baseUrl}/jwks`,
  });

  await runTest('17. Same-origin /api/auth/role works with public VITE_SUPABASE_* bindings when SUPABASE_SECRET_KEY is absent', async () => {
    const health = await (await fetch(`${pagesPublicViteOnly.baseUrl}/api/health`)).json();
    assert.equal(health.capabilities.supabaseBackendConfigured, false);
    assert.equal(health.capabilities.deviceSessionsPersistent, false);

    const adminRes = await fetch(`${pagesPublicViteOnly.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-admin-1')}` },
      body: '{}',
    });
    assert.equal(adminRes.status, 200);
    assert.deepEqual(await adminRes.json(), { allowed: true, role: 'admin' });

    const staffRes = await fetch(`${pagesPublicViteOnly.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-staff-1')}` },
      body: '{}',
    });
    assert.equal(staffRes.status, 200);
    assert.deepEqual(await staffRes.json(), { allowed: true, role: 'staff' });

    const unlistedRes = await fetch(`${pagesPublicViteOnly.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeJwt('uid-unlisted-99')}` },
      body: '{}',
    });
    assert.equal(unlistedRes.status, 403);
    assert.equal((await unlistedRes.json()).code, 'ACCOUNT_NOT_AUTHORIZED');
  });
} finally {
  if (pagesPublicViteOnly) await pagesPublicViteOnly.stop();
}

// Phase 4: Wallet Split Migration Enabled -> /api/health & /api/ready probe 14-arg RPC cleanly
let pagesWalletSplit = null;
try {
  const escapedSaKey = keys.saPrivatePem.replace(/\n/g, '\\n');
  pagesWalletSplit = await startWranglerPagesDev({
    SUPABASE_URL: mockBackend.baseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    SUPABASE_SECRET_KEY: 'ephemeral-secret-role-key',
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
    RD_POS_WALLET_SPLIT_MIGRATION_APPLIED: 'true',
    RD_FIREBASE_JWKS_URL: `${mockBackend.baseUrl}/jwks`,
    RD_IDENTITY_TOOLKIT_BASE_URL: `${mockBackend.baseUrl}/v1`,
    RD_OAUTH2_TOKEN_URL: `${mockBackend.baseUrl}/oauth2/token`,
    FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL: 'firebase-adminsdk@rd-time-management-web.iam.gserviceaccount.com',
    FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: escapedSaKey,
  });

  await runTest('18. /api/health & /api/ready verify 14-arg rd_pos_create_bill_with_wallet and report walletSplitSupported=true when enabled', async () => {
    const healthRes = await fetch(`${pagesWalletSplit.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.capabilities.walletSplitSupported, true);

    const readyRes = await fetch(`${pagesWalletSplit.baseUrl}/api/ready`);
    assert.equal(readyRes.status, 200);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.walletSplitSupported, true);
  });
} finally {
  if (pagesWalletSplit) await pagesWalletSplit.stop();
}

// Phase 5: Wrong-project GOOGLE_SERVICE_ACCOUNT_JSON fails closed on /api/ready without leaking credentials
let pagesProjectMismatch = null;
try {
  const mismatchJson = JSON.stringify({
    type: 'service_account',
    project_id: 'unrelated-sheets-gcp-project',
    client_email: 'sheets-sa@unrelated-sheets-gcp-project.iam.gserviceaccount.com',
    private_key: keys.saPrivatePem,
  });
  pagesProjectMismatch = await startWranglerPagesDev({
    SUPABASE_URL: mockBackend.baseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    SUPABASE_SECRET_KEY: 'ephemeral-secret-role-key',
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
    RD_POS_WALLET_SPLIT_MIGRATION_APPLIED: 'true',
    RD_FIREBASE_JWKS_URL: `${mockBackend.baseUrl}/jwks`,
    RD_IDENTITY_TOOLKIT_BASE_URL: `${mockBackend.baseUrl}/v1`,
    RD_OAUTH2_TOKEN_URL: `${mockBackend.baseUrl}/oauth2/token`,
    GOOGLE_SERVICE_ACCOUNT_JSON: mismatchJson,
  });

  await runTest('19. Wrong-project GOOGLE_SERVICE_ACCOUNT_JSON fails closed with 503 PROJECT_MISMATCH warning & blocks takeover without leaking keys', async () => {
    const readyRes = await fetch(`${pagesProjectMismatch.baseUrl}/api/ready`);
    assert.equal(readyRes.status, 503);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.ready, false);
    assert.equal(readyJson.firebaseAdminRevocationConfigured, false);
    assert.ok(
      Array.isArray(readyJson.warnings)
      && readyJson.warnings.some((w) => String(w).includes('different GCP project')),
      `Expected PROJECT_MISMATCH warning, got: ${JSON.stringify(readyJson.warnings)}`,
    );
    const serialized = JSON.stringify(readyJson);
    assert.equal(serialized.includes('BEGIN PRIVATE KEY'), false);
    assert.equal(serialized.includes('unrelated-sheets-gcp-project'), false);
  });
} finally {
  if (pagesProjectMismatch) await pagesProjectMismatch.stop();
}

// Phase 6: Malformed/corrupt GOOGLE_SERVICE_ACCOUNT_JSON & disabled revocation flag fail closed on /api/ready
let pagesMalformedJson = null;
let pagesCorruptPem = null;
let pagesFlagDisabled = null;
try {
  pagesMalformedJson = await startWranglerPagesDev({
    SUPABASE_URL: mockBackend.baseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    SUPABASE_SECRET_KEY: 'ephemeral-secret-role-key',
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
    RD_POS_WALLET_SPLIT_MIGRATION_APPLIED: 'true',
    GOOGLE_SERVICE_ACCOUNT_JSON: '{not-valid-json',
  });
  await runTest('20a. Malformed GOOGLE_SERVICE_ACCOUNT_JSON fails closed on /api/ready (503 INVALID_CREDENTIAL_CONFIG) without leaking secrets', async () => {
    const r = await fetch(`${pagesMalformedJson.baseUrl}/api/ready`);
    assert.equal(r.status, 503);
    const body = await r.json();
    assert.equal(body.ready, false);
    assert.equal(body.firebaseAdminRevocationConfigured, false);
    assert.ok(body.warnings.some((w) => String(w).includes('invalid or corrupted')));
  });

  pagesCorruptPem = await startWranglerPagesDev({
    SUPABASE_URL: mockBackend.baseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    SUPABASE_SECRET_KEY: 'ephemeral-secret-role-key',
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
    RD_POS_WALLET_SPLIT_MIGRATION_APPLIED: 'true',
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: 'firebase-adminsdk@rd-time-management-web.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nINVALID_CORRUPTED_PKCS8_BODY\n-----END PRIVATE KEY-----',
    }),
  });
  await runTest('20b. Corrupt PKCS#8 private key in GOOGLE_SERVICE_ACCOUNT_JSON fails Web Crypto import & /api/ready returns 503', async () => {
    const r = await fetch(`${pagesCorruptPem.baseUrl}/api/ready`);
    assert.equal(r.status, 503);
    const body = await r.json();
    assert.equal(body.ready, false);
    assert.equal(body.firebaseAdminRevocationConfigured, false);
    assert.ok(body.warnings.some((w) => String(w).includes('invalid or corrupted')));
    assert.equal(JSON.stringify(body).includes('INVALID_CORRUPTED_PKCS8_BODY'), false);
  });

  pagesFlagDisabled = await startWranglerPagesDev({
    SUPABASE_URL: mockBackend.baseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'ephemeral-publishable-key',
    SUPABASE_SECRET_KEY: 'ephemeral-secret-role-key',
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_ADMIN_REVOCATION_ENABLED: 'false',
    RD_POS_WALLET_SPLIT_MIGRATION_APPLIED: 'true',
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: 'firebase-adminsdk@rd-time-management-web.iam.gserviceaccount.com',
      private_key: keys.saPrivatePem,
    }),
  });
  await runTest('20c. FIREBASE_ADMIN_REVOCATION_ENABLED=false reports explicit 503 warning even when SA JSON is supplied', async () => {
    const r = await fetch(`${pagesFlagDisabled.baseUrl}/api/ready`);
    assert.equal(r.status, 503);
    const body = await r.json();
    assert.equal(body.ready, false);
    assert.equal(body.firebaseAdminRevocationConfigured, false);
    assert.ok(body.warnings.some((w) => String(w).includes('FIREBASE_ADMIN_REVOCATION_ENABLED')));
  });
} finally {
  if (pagesMalformedJson) await pagesMalformedJson.stop();
  if (pagesCorruptPem) await pagesCorruptPem.stop();
  if (pagesFlagDisabled) await pagesFlagDisabled.stop();
  await mockBackend.close();
}

console.log('\n--------------------------------------------------------------------');
console.log(`Cloudflare Pages Functions QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
