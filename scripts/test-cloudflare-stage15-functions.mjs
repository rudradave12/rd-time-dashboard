#!/usr/bin/env node
/**
 * Stage 15 Cloudflare Pages Functions E2E Suite (`wrangler pages dev`):
 *   - `/api/auth/release-invalidate`: secret validation (503 unconfigured / 401 bad secret),
 *     environment guard (400 preview/dev), idempotent generation advance
 *   - Global deployment cutoff enforcement (`401 DEPLOYMENT_INVALIDATED`) on:
 *     `/api/auth/role`, `/api/auth/session/check`, `/api/auth/session/heartbeat`, `/api/auth/session/takeover`
 *   - `/api/ready` & `/api/health` expose `globalDeploymentGeneration` & `deploymentInvalidatedAtIso`
 *   - `/api/admin/staff-access`: Admin-only provisioning, strict allowlist validation,
 *     anti-escalation (`staff` forced regardless of body), creates Identity Toolkit user + DB row
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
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

function createKeys() {
  const fb = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'jwk' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const sa = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    kid: 's15-kid-1',
    jwk: { ...fb.publicKey, kid: 's15-kid-1', use: 'sig', alg: 'RS256' },
    fbPriv: fb.privateKey,
    saPub: sa.publicKey,
    saPriv: sa.privateKey,
  };
}

function signJwt(payload, keys) {
  const h = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: keys.kid }));
  const p = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), keys.fbPriv);
  return `${h}.${p}.${base64UrlEncode(sig)}`;
}

async function startMockBackend(keys) {
  const state = {
    allowlist: new Map([
      ['uid-admin-1', 'admin'],
      ['uid-staff-1', 'staff'],
    ]),
    firebaseUsersByEmail: new Map(),
    customClaimsByUid: new Map(),
    sessions: new Map(),
    deploymentState: {
      generation: 0,
      minAuthTimeEpoch: 0,
      lastReleaseId: null,
      lastCommitSha: null,
      lastDeploymentUrl: null,
      invalidatedAtIso: null,
      invalidatedBy: null,
      updatedAtIso: null,
    },
    releaseReceipts: new Map(),
    registerPayloads: [],
  };

  function decodeSub(authHeader) {
    if (!authHeader?.startsWith('Bearer ')) return null;
    try {
      const seg = authHeader.slice(7).trim().split('.')[1];
      return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    } catch {
      return null;
    }
  }

  const srv = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = {};
      if (raw.trim() && req.headers['content-type']?.includes('application/json')) {
        try { json = JSON.parse(raw); } catch {}
      }

      if (reqUrl === '/jwks') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys: [keys.jwk] }));
        return;
      }

      if (reqUrl === '/oauth2/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-sa-token', expires_in: 300 }));
        return;
      }

      if (reqUrl.endsWith('/accounts:lookup')) {
        const email = Array.isArray(json.email) ? String(json.email[0]).toLowerCase() : null;
        const uid = Array.isArray(json.localId) ? String(json.localId[0]) : null;
        const found = email ? state.firebaseUsersByEmail.get(email) : null;
        if (email) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ users: found ? [found] : [] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          users: [{
            localId: uid,
            validSince: '0',
            customAttributes: state.customClaimsByUid.get(uid) || '{"role":"authenticated"}',
            disabled: false,
          }],
        }));
        return;
      }

      if (reqUrl.endsWith('/accounts')) {
        const email = String(json.email || '').toLowerCase();
        const newUid = `fb_staff_${crypto.randomBytes(6).toString('hex')}`;
        const created = {
          localId: newUid,
          email,
          displayName: json.displayName || null,
          disabled: false,
        };
        state.firebaseUsersByEmail.set(email, created);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(created));
        return;
      }

      if (reqUrl.endsWith('/accounts:update')) {
        if (json.localId && typeof json.customAttributes === 'string') {
          state.customClaimsByUid.set(json.localId, json.customAttributes);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ localId: json.localId }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_get_deployment_session_state') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(state.deploymentState));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_advance_deployment_cutoff') {
        const relId = String(json.p_release_id || '');
        if (state.releaseReceipts.has(relId)) {
          const prev = state.releaseReceipts.get(relId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ...prev, idempotentReplay: true }));
          return;
        }
        const nowIso = new Date().toISOString();
        const cutoff = typeof json.p_min_auth_time_epoch === 'number'
          ? json.p_min_auth_time_epoch
          : Math.floor(Date.now() / 1000);
        const invalidatedCount = state.sessions.size;
        state.sessions.clear();
        state.deploymentState = {
          generation: state.deploymentState.generation + 1,
          minAuthTimeEpoch: Math.max(state.deploymentState.minAuthTimeEpoch, cutoff),
          lastReleaseId: relId,
          lastCommitSha: json.p_commit_sha || null,
          lastDeploymentUrl: json.p_deployment_url || null,
          invalidatedAtIso: nowIso,
          invalidatedBy: json.p_actor || null,
          updatedAtIso: nowIso,
        };
        const out = {
          ok: true,
          idempotentReplay: false,
          releaseId: relId,
          generation: state.deploymentState.generation,
          minAuthTimeEpoch: state.deploymentState.minAuthTimeEpoch,
          invalidatedSessionsCount: invalidatedCount,
        };
        state.releaseReceipts.set(relId, out);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_get_current_firebase_role') {
        const claims = decodeSub(req.headers.authorization);
        const role = claims?.sub ? state.allowlist.get(claims.sub) || null : null;
        if (!role) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '42501', message: 'Not allowlisted' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ role, active: true }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_verify_staff_session') {
        const uid = String(json.p_firebase_uid || '');
        if (uid === '__rd_health_probe__') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '42501', message: 'Approved staff or admin account required.' }));
          return;
        }
        if (
          state.deploymentState.minAuthTimeEpoch > 0
          && typeof json.p_auth_time_epoch === 'number'
          && json.p_auth_time_epoch < state.deploymentState.minAuthTimeEpoch
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            status: 'DEPLOYMENT_INVALIDATED',
            globalDeploymentGeneration: state.deploymentState.generation,
            minAuthTimeEpoch: state.deploymentState.minAuthTimeEpoch,
          }));
          return;
        }
        const s = state.sessions.get(uid);
        if (!s || s.sessionId !== json.p_session_id) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'REVOKED' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ACTIVE_SAME_DEVICE', sessionId: s.sessionId, sessionVersion: s.sessionVersion }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_check_or_claim_staff_session') {
        const uid = String(json.p_firebase_uid || '');
        if (
          state.deploymentState.minAuthTimeEpoch > 0
          && typeof json.p_auth_time_epoch === 'number'
          && json.p_auth_time_epoch < state.deploymentState.minAuthTimeEpoch
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            status: 'DEPLOYMENT_INVALIDATED',
            globalDeploymentGeneration: state.deploymentState.generation,
            minAuthTimeEpoch: state.deploymentState.minAuthTimeEpoch,
          }));
          return;
        }
        const existing = state.sessions.get(uid);
        if (!existing || existing.sessionId === json.p_session_id) {
          const rec = existing || { sessionId: json.p_session_id, sessionVersion: 1 };
          state.sessions.set(uid, rec);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: existing ? 'ACTIVE_SAME_DEVICE' : 'CLAIMED', sessionId: rec.sessionId, sessionVersion: rec.sessionVersion }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'CONFLICT', sessionVersion: existing.sessionVersion }));
        return;
      }

      if (reqUrl === '/rest/v1/rpc/rd_backend_register_staff_account') {
        state.registerPayloads.push(json);
        state.allowlist.set(json.p_firebase_uid, 'staff');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          firebaseUid: json.p_firebase_uid,
          accountRole: 'staff',
          active: true,
          email: json.p_email,
          displayName: json.p_display_name,
          allowedModes: json.p_allowed_modes,
          allowedPages: json.p_allowed_pages,
        }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'PGRST202', message: `Unhandled endpoint: ${reqUrl}` }));
    });
  });

  const port = await getFreePort();
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { baseUrl: `http://127.0.0.1:${port}`, state, close: () => new Promise((r) => srv.close(r)) };
}

async function startWrangler(bindings) {
  const port = await getFreePort();
  const inspectorPort = await getFreePort();
  const wranglerCli = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const args = [wranglerCli, 'pages', 'dev', 'client/dist', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspectorPort)];
  for (const [k, v] of Object.entries(bindings)) {
    args.push('--binding', `${k}=${v}`);
  }
  const proc = spawn(process.execPath, args, { cwd: repoRoot, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 25000;
  let booted = false;
  while (Date.now() < deadline && !booted) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.status === 200 || r.status === 503) booted = true;
    } catch {}
    if (!booted) await new Promise((r) => setTimeout(r, 250));
  }
  if (!booted) {
    proc.kill('SIGTERM');
    throw new Error('wrangler pages dev failed to start in time');
  }
  return {
    baseUrl,
    stop: async () => {
      if (!proc.killed) {
        proc.kill('SIGTERM');
        await new Promise((r) => { proc.once('exit', r); setTimeout(r, 1500); });
      }
    },
  };
}

const projectId = 'rd-time-management-web';
const keys = createKeys();
const backend = await startMockBackend(keys);
const releaseSecret = `cf_s15_rel_sec_${crypto.randomBytes(12).toString('hex')}`;
const saJson = JSON.stringify({
  project_id: projectId,
  client_email: 'firebase-adminsdk@rd-time-management-web.iam.gserviceaccount.com',
  private_key: keys.saPriv,
});

const pages = await startWrangler({
  SUPABASE_URL: backend.baseUrl,
  SUPABASE_PUBLISHABLE_KEY: 'pub-key',
  SUPABASE_SECRET_KEY: 'sec-key',
  FIREBASE_PROJECT_ID: projectId,
  FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
  GOOGLE_SERVICE_ACCOUNT_JSON: saJson,
  DEPLOYMENT_INVALIDATION_SECRET: releaseSecret,
  RD_FIREBASE_JWKS_URL: `${backend.baseUrl}/jwks`,
  RD_IDENTITY_TOOLKIT_BASE_URL: `${backend.baseUrl}/v1`,
  RD_OAUTH2_TOKEN_URL: `${backend.baseUrl}/oauth2/token`,
});

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name} -> ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

try {
  console.log('\n====================================================================');
  console.log('  STAGE 15 CLOUDFLARE PAGES FUNCTIONS E2E VERIFICATION');
  console.log('====================================================================\n');

  const baseNowSec = Math.floor(Date.now() / 1000);
  const preDeployAuthTime = baseNowSec - 300;
  const cutoffEpoch = baseNowSec - 60;
  const postDeployAuthTime = baseNowSec;

  const adminTokenPre = signJwt({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'uid-admin-1',
    iat: baseNowSec - 200,
    auth_time: preDeployAuthTime,
    exp: baseNowSec + 3600,
    firebase: { sign_in_provider: 'password' },
  }, keys);

  const staffTokenPre = signJwt({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'uid-staff-1',
    iat: baseNowSec - 200,
    auth_time: preDeployAuthTime,
    exp: baseNowSec + 3600,
    firebase: { sign_in_provider: 'password' },
  }, keys);

  const staffTokenRefreshedOldAuth = signJwt({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'uid-staff-1',
    iat: baseNowSec - 5,
    auth_time: preDeployAuthTime,
    exp: baseNowSec + 3600,
    firebase: { sign_in_provider: 'password' },
  }, keys);

  const staffTokenFreshLogin = signJwt({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'uid-staff-1',
    iat: baseNowSec,
    auth_time: postDeployAuthTime,
    exp: baseNowSec + 3600,
    firebase: { sign_in_provider: 'password' },
  }, keys);

  await test('1. Pre-deploy sessions claim normally across Admin & Staff', async () => {
    const r1 = await fetch(`${pages.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTokenPre}` },
      body: JSON.stringify({ sessionId: 'sess_pre_admin_00001', deviceLabel: 'Admin PC' }),
    });
    assert.equal(r1.status, 200);
    const r2 = await fetch(`${pages.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTokenPre}` },
      body: JSON.stringify({ sessionId: 'sess_pre_staff_00001', deviceLabel: 'Staff PC' }),
    });
    assert.equal(r2.status, 200);
  });

  await test('2. /api/admin/staff-access enforces Admin-only, strict allowlists, and forces staff role', async () => {
    const unauth = await fetch(`${pages.baseUrl}/api/admin/staff-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'newdesk@rdgamezone.test', password: 'StrongPassword!1' }),
    });
    assert.equal(unauth.status, 401);

    const staffAttempt = await fetch(`${pages.baseUrl}/api/admin/staff-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTokenPre}` },
      body: JSON.stringify({ email: 'newdesk@rdgamezone.test', password: 'StrongPassword!1' }),
    });
    assert.equal(staffAttempt.status, 403);

    const badPage = await fetch(`${pages.baseUrl}/api/admin/staff-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTokenPre}` },
      body: JSON.stringify({
        email: 'newdesk@rdgamezone.test',
        password: 'StrongPassword!1',
        allowedModes: ['fixedTimer'],
        allowedPages: ['history'],
      }),
    });
    assert.equal(badPage.status, 400);

    const created = await fetch(`${pages.baseUrl}/api/admin/staff-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTokenPre}` },
      body: JSON.stringify({
        email: 'newdesk@rdgamezone.test',
        password: 'StrongPassword!1',
        displayName: 'New Desk Staff',
        role: 'admin',
        allowedModes: ['fixedTimer', 'posBills'],
        allowedPages: ['livePage'],
      }),
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.ok, true);
    assert.equal(createdBody.createdNewFirebaseUser, true);
    assert.equal(createdBody.account.accountRole, 'staff');
    assert.deepEqual(createdBody.account.allowedModes, ['fixedTimer', 'posBills']);
    assert.deepEqual(createdBody.account.allowedPages, ['livePage']);
    assert.equal(backend.state.customClaimsByUid.get(createdBody.account.firebaseUid), '{"role":"authenticated"}');
  });

  await test('3. /api/auth/release-invalidate rejects bad auth & non-production, triggers idempotent global cutoff', async () => {
    const noSecret = await fetch(`${pages.baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environment: 'production', releaseId: 'cf:r1:abc' }),
    });
    assert.equal(noSecret.status, 401);

    const previewBlocked = await fetch(`${pages.baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': releaseSecret },
      body: JSON.stringify({ environment: 'preview', releaseId: 'cf:preview:abc' }),
    });
    assert.equal(previewBlocked.status, 400);
    assert.equal(backend.state.deploymentState.generation, 0);

    const rel1 = await fetch(`${pages.baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': releaseSecret },
      body: JSON.stringify({
        environment: 'production',
        releaseId: 'cf:deploy123:commit456',
        commitSha: 'commit456',
        deploymentUrl: 'https://deploy123.rd-dashboard-web.pages.dev',
        minAuthTimeEpoch: cutoffEpoch,
      }),
    });
    assert.equal(rel1.status, 200);
    const rel1Body = await rel1.json();
    assert.equal(rel1Body.ok, true);
    assert.equal(rel1Body.generation, 1);
    assert.equal(rel1Body.idempotentReplay, false);
    assert.equal(rel1Body.invalidatedSessionsCount, 2);

    const relReplay = await fetch(`${pages.baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': releaseSecret },
      body: JSON.stringify({ environment: 'production', releaseId: 'cf:deploy123:commit456' }),
    });
    assert.equal(relReplay.status, 200);
    const relReplayBody = await relReplay.json();
    assert.equal(relReplayBody.idempotentReplay, true);
    assert.equal(relReplayBody.generation, 1);
  });

  await test('4. Post-deploy /api/ready + /api/health report generation & stale/refreshed JWTs fail with 401 DEPLOYMENT_INVALIDATED while fresh logins succeed', async () => {
    const readyRes = await fetch(`${pages.baseUrl}/api/ready`);
    assert.equal(readyRes.status, 200);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.globalDeploymentGeneration, 1);
    assert.ok(readyJson.deploymentInvalidatedAtIso);

    const healthRes = await fetch(`${pages.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.capabilities.globalDeploymentGeneration, 1);

    const roleOld = await fetch(`${pages.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTokenRefreshedOldAuth}` },
      body: '{}',
    });
    assert.equal(roleOld.status, 401);
    const roleOldBody = await roleOld.json();
    assert.equal(roleOldBody.code, 'DEPLOYMENT_INVALIDATED');

    const hbOld = await fetch(`${pages.baseUrl}/api/auth/session/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTokenRefreshedOldAuth}` },
      body: JSON.stringify({ sessionId: 'sess_pre_staff_00001', sessionVersion: 1 }),
    });
    assert.equal(hbOld.status, 401);
    assert.equal((await hbOld.json()).code, 'DEPLOYMENT_INVALIDATED');

    const freshRole = await fetch(`${pages.baseUrl}/api/auth/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTokenFreshLogin}` },
      body: '{}',
    });
    assert.equal(freshRole.status, 200);
    const freshRoleBody = await freshRole.json();
    assert.equal(freshRoleBody.allowed, true);
    assert.equal(freshRoleBody.role, 'staff');

    const freshClaim = await fetch(`${pages.baseUrl}/api/auth/session/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTokenFreshLogin}` },
      body: JSON.stringify({ sessionId: 'sess_post_staff_00002', deviceLabel: 'Fresh Chrome' }),
    });
    assert.equal(freshClaim.status, 200);
    assert.equal((await freshClaim.json()).status, 'CLAIMED');
  });
} finally {
  await pages.stop();
  await backend.close();
}

console.log(`\nSummary (Stage 15 Cloudflare Pages Functions E2E): ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
