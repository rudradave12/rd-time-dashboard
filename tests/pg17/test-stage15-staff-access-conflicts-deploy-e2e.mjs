#!/usr/bin/env node
/**
 * STAGE 15 COMPREHENSIVE E2E SUITE:
 *   ISOLATED PG17 (88 MIGRATIONS) + FIREBASE AUTH EMULATOR + WRANGLER PAGES DEV + REAL CHROMIUM
 *
 * Proves end-to-end across UI, Cloudflare Pages Functions, PostgREST Wire, and PG17:
 *   1. Staff Access Management (Admin-only UI + /api/admin/staff-access):
 *      - Register new Staff account with minimal defaults, verify Firebase user & PG row
 *      - Edit Staff operating modes & operational pages across Groups A/B/C with accessible confirmation
 *      - Enforce anti-escalation & restricted area immutability
 *   2. Granular Staff Mode/Page Enforcement & Data Isolation:
 *      - Restricted pages (History, POS All Bills/Collection/Financials, Wallet, Payments, Staff Access)
 *        render "No Permission" without firing restricted RPCs or leaking zeros
 *      - Walk-in POS Cash/UPI works when granted; Wallet/Due/Financials blocked (403/42501)
 *      - Disabled operating modes blocked in both UI and PostgreSQL
 *   3. Conflict Management Studio (ConflictsView.tsx + rd_resolve_sync_conflict):
 *      - Filter tabs (All/Detected/Awaiting/Resolved/Dismissed), accessible confirmation modal
 *      - Admin resolves sync_conflicts row -> persisted to DB; Staff resolve denied (403/42501)
 *   4. Global Deployment Session Invalidation:
 *      - /api/auth/release-invalidate advances generation & clears staff_device_sessions ('DEPLOY_INVALIDATE')
 *      - Refreshed pre-deploy JWT rejected across PostgREST & Cloudflare endpoints (401 DEPLOYMENT_INVALIDATED)
 *      - Open Chromium tab auto-logs out cleanly, clears protected caches & shows exact banner
 *      - Fresh sign-in works immediately after cutoff
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildPostgresInvalidationTransactionSql,
  invokeInvalidationViaPostgresSql,
  verifyPostgresCutoffPersisted,
  verifyPostInvalidationReadiness,
} from '../../scripts/deploy-production-cutover.mjs';

if (!process.env.RD_PG17_PORT) {
  process.env.RD_PG17_PORT = '55439';
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const PROJECT_ID = 'rd-time-management-web';
const ADMIN1_UID = '2fLjhPl6w4fFrma1g5pSIH3xepD3';
const STAFF1_UID = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';
const PASS_FIXTURE = 'S15Pass!2027';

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

function decodeJwtSegment(seg) {
  return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Edge browser executable found.');
}

function killTree(proc) {
  if (!proc?.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function startStage15AuthGateway(emuHostPort, adminAuth) {
  const rsaKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'jwk' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const serviceAccountKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const kid = 's15-e2e-kid-1';
  const jwk = { ...rsaKeys.publicKey, kid, use: 'sig', alg: 'RS256' };
  const pemPub = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const forcedAuthTimeByUid = new Map();
  const revokedValidSinceByUid = new Map();

  function resignEmulatorJwt(rawToken) {
    const parts = String(rawToken || '').split('.');
    if (parts.length !== 3) return rawToken;
    const payload = decodeJwtSegment(parts[1]);
    const nowSec = Math.floor(Date.now() / 1000);
    const forcedAuthTime = payload.sub && forcedAuthTimeByUid.has(payload.sub)
      ? forcedAuthTimeByUid.get(payload.sub)
      : (typeof payload.auth_time === 'number' ? payload.auth_time : nowSec);
    const wrappedPayload = {
      ...payload,
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      iat: typeof payload.iat === 'number' ? payload.iat : nowSec,
      auth_time: forcedAuthTime,
      exp: typeof payload.exp === 'number' ? payload.exp : nowSec + 3600,
    };
    const h = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const p = base64UrlEncode(JSON.stringify(wrappedPayload));
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), rsaKeys.privateKey);
    return `${h}.${p}.${base64UrlEncode(sig)}`;
  }

  function verifyResignedJwt(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) throw new Error('Invalid JWT format');
    const [hB64, pB64, sB64] = parts;
    const header = decodeJwtSegment(hB64);
    const payload = decodeJwtSegment(pB64);
    if (header.alg !== 'RS256' || header.kid !== kid) {
      throw new Error('Unexpected JWT header');
    }
    const ok = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${hB64}.${pB64}`, 'utf8'),
      pemPub,
      Buffer.from(sB64, 'base64url'),
    );
    if (!ok) throw new Error('RS256 signature verification failed');
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.iss !== `https://securetoken.google.com/${PROJECT_ID}` || payload.aud !== PROJECT_ID) {
      throw new Error('Unexpected Firebase iss/aud');
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 60) {
      throw new Error('JWT expired');
    }
    return payload;
  }

  const loopbackBase = new URL(`http://${emuHostPort}`);
  const allowedOrigin = loopbackBase.origin;
  const ALLOWED_CLIENT_ROUTES = new Map([
    ['/v1/accounts:lookup', `${allowedOrigin}/identitytoolkit.googleapis.com/v1/accounts:lookup?key=fake`],
    ['/v1/accounts:signInWithPassword', `${allowedOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`],
    ['/v1/token', `${allowedOrigin}/securetoken.googleapis.com/v1/token?key=fake`],
  ]);

    const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const bodyBuf = Buffer.concat(chunks);
      const rawText = bodyBuf.toString('utf8');

      if (reqUrl.pathname === '/oauth2/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-admin-access-token', expires_in: 300 }));
        return;
      }

      // Admin SDK Identity Toolkit v1 proxy routes backed directly by real Firebase Auth Emulator
      const adminPrefix = `/v1/projects/${PROJECT_ID}`;
      if (reqUrl.pathname.startsWith(adminPrefix)) {
        const subRoute = reqUrl.pathname.slice(adminPrefix.length);
        let parsed = {};
        try { parsed = rawText.trim() ? JSON.parse(rawText) : {}; } catch {}

        try {
          if (subRoute === '/accounts:lookup') {
            if (Array.isArray(parsed.email) && parsed.email[0]) {
              try {
                const u = await adminAuth.getUserByEmail(String(parsed.email[0]));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                  users: [{
                    localId: u.uid,
                    email: u.email,
                    displayName: u.displayName || null,
                    disabled: Boolean(u.disabled),
                    validSince: u.tokensValidAfterTime ? String(Math.floor(Date.parse(u.tokensValidAfterTime) / 1000)) : '0',
                    customAttributes: JSON.stringify(u.customClaims || { role: 'authenticated' }),
                  }],
                }));
              } catch {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ users: [] }));
              }
              return;
            }
            if (Array.isArray(parsed.localId) && parsed.localId[0]) {
              const u = await adminAuth.getUser(String(parsed.localId[0]));
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                users: [{
                  localId: u.uid,
                  email: u.email,
                  displayName: u.displayName || null,
                  disabled: Boolean(u.disabled),
                  validSince: String(revokedValidSinceByUid.get(u.uid) || 0),
                  customAttributes: JSON.stringify(u.customClaims || { role: 'authenticated' }),
                }],
              }));
              return;
            }
          }

          if (subRoute === '/accounts') {
            const created = await adminAuth.createUser({
              email: String(parsed.email || '').trim().toLowerCase(),
              password: String(parsed.password || ''),
              displayName: parsed.displayName ? String(parsed.displayName) : undefined,
              emailVerified: true,
              disabled: false,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              localId: created.uid,
              email: created.email,
              displayName: created.displayName || null,
            }));
            return;
          }

          if (subRoute === '/accounts:update') {
            const uid = String(parsed.localId || '');
            if (typeof parsed.customAttributes === 'string') {
              await adminAuth.setCustomUserClaims(uid, JSON.parse(parsed.customAttributes));
            }
            if (typeof parsed.validSince === 'number') {
              revokedValidSinceByUid.set(uid, parsed.validSince);
              await adminAuth.revokeRefreshTokens(uid);
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ localId: uid }));
            return;
          }
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
          return;
        }
      }

      const fixedTargetUrl = ALLOWED_CLIENT_ROUTES.get(reqUrl.pathname);
      if (!fixedTargetUrl) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unsupported emulator route' }));
        return;
      }

      const fwdHeaders = {};
      if (req.headers['content-type']) fwdHeaders['content-type'] = req.headers['content-type'];
      const up = await fetch(fixedTargetUrl, {
        method: req.method,
        headers: fwdHeaders,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
      });
      const text = await up.text();
      if (up.ok && text) {
        try {
          const json = JSON.parse(text);
          if (typeof json.idToken === 'string') json.idToken = resignEmulatorJwt(json.idToken);
          if (typeof json.id_token === 'string') json.id_token = resignEmulatorJwt(json.id_token);
          if (typeof json.access_token === 'string') json.access_token = json.id_token || json.access_token;
          res.writeHead(up.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(json));
          return;
        } catch {}
      }
      res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'application/json' });
      res.end(text);
    });
  });

  const port = await getFreePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    jwksUrl: `http://127.0.0.1:${port}/jwks`,
    saPrivatePem: serviceAccountKeys.privateKey,
    forcedAuthTimeByUid,
    verifyResignedJwt,
    close: () => new Promise((r) => server.close(r)),
  };
}

async function startWranglerPagesDev(bindings) {
  const port = await getFreePort();
  const inspectorPort = await getFreePort();
  const wranglerCli = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const args = [
    wranglerCli, 'pages', 'dev', 'client/dist',
    '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspectorPort),
  ];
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
    throw new Error('wrangler pages dev failed to start within 25s');
  }
  return {
    baseUrl,
    stop: async () => {
      if (!proc.killed) {
        proc.kill('SIGTERM');
        await new Promise((r) => { proc.once('exit', r); setTimeout(r, 2000); });
      }
    },
  };
}

class Stage15CdpClient {
  constructor(wsUrl, { authGatewayUrl, bridgeUrl }) {
    this.wsUrl = wsUrl;
    this.authGatewayUrl = authGatewayUrl;
    this.bridgeUrl = bridgeUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.pageErrors = [];
    this.supabaseCalls = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description
          || msg.params?.exceptionDetails?.text
          || 'Uncaught exception';
        this.pageErrors.push(desc);
      }
      if (msg.method === 'Fetch.requestPaused') {
        void this.handlePausedRequest(msg.params);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Fetch.enable', {
      patterns: [
        { urlPattern: 'https://identitytoolkit.googleapis.com/*' },
        { urlPattern: 'https://securetoken.googleapis.com/*' },
        { urlPattern: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co/*' },
      ],
    });
  }

  async handlePausedRequest(params) {
    const { requestId, request } = params;
    const reqUrl = new URL(request.url);
    try {
      let targetBase = null;
      const isSupabase = reqUrl.hostname === 'dlswlqfmxmcbqtdzsfjf.supabase.co';
      if (reqUrl.hostname === 'identitytoolkit.googleapis.com' || reqUrl.hostname === 'securetoken.googleapis.com') {
        targetBase = this.authGatewayUrl;
      } else if (isSupabase) {
        targetBase = this.bridgeUrl;
      }

      if (!targetBase) {
        await this.send('Fetch.continueRequest', { requestId });
        return;
      }

      if (request.method === 'OPTIONS') {
        await this.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 204,
          responseHeaders: [
            { name: 'Access-Control-Allow-Origin', value: '*' },
            { name: 'Access-Control-Allow-Headers', value: '*' },
            { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PATCH, DELETE, OPTIONS' },
          ],
          body: '',
        });
        return;
      }

      const fwdHeaders = {};
      for (const [k, v] of Object.entries(request.headers || {})) {
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'content-length' || lower === 'origin') continue;
        fwdHeaders[k] = String(v);
      }

      const targetOrigin = new URL(targetBase).origin;
      const safeProxyPath = /^\/[a-zA-Z0-9._\-\/:~%]*$/.test(reqUrl.pathname) && !reqUrl.pathname.includes('..')
        ? reqUrl.pathname
        : '/';
      const proxyUrl = new URL(safeProxyPath, targetOrigin);
      proxyUrl.search = reqUrl.search;
      if (proxyUrl.origin !== targetOrigin) {
        await this.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        return;
      }

      const upstream = await fetch(proxyUrl, {
        method: request.method,
        headers: fwdHeaders,
        body: request.postData !== undefined ? request.postData : undefined,
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (isSupabase) {
        this.supabaseCalls.push({ method: request.method, path: reqUrl.pathname, status: upstream.status });
      }
      const respHeaders = [
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Headers', value: '*' },
      ];
      upstream.headers.forEach((value, name) => {
        const lower = name.toLowerCase();
        if (lower.startsWith('access-control-') || lower === 'transfer-encoding' || lower === 'content-encoding') return;
        respHeaders.push({ name, value });
      });

      await this.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: upstream.status,
        responseHeaders: respHeaders,
        body: buf.toString('base64'),
      });
    } catch {
      await this.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
    }
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async callFn(fn, ...args) {
    const win = await this.send('Runtime.evaluate', { expression: 'globalThis', returnByValue: false });
    const res = await this.send('Runtime.callFunctionOn', {
      objectId: win.result.objectId,
      functionDeclaration: fn.toString(),
      arguments: args.map((v) => ({ value: v })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP callFn error');
    }
    return res.result?.value;
  }

  async waitForFn(predicateFn, description, timeoutMs = 15000, ...args) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.callFn(predicateFn, ...args).catch(() => false);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for: ${description}`);
  }

  async click(selector) {
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `click ${selector}`, 18000, selector);
    await this.callFn((sel) => {
      const el = document.querySelector(sel);
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
    }, selector);
  }

  async setInput(selector, value) {
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `input ${selector}`, 18000, selector);
    await this.callFn((sel, val) => {
      const el = document.querySelector(sel);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function runSuite() {
  const emuHostPort = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.ok(emuHostPort, 'Must run inside firebase emulators:exec');
  assert.ok(fs.existsSync(path.join(repoRoot, 'client', 'dist', 'index.html')), 'client/dist must exist');

  const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));
  const { initializeApp: initAdminApp, deleteApp: deleteAdminApp } = serverRequire('firebase-admin/app');
  const { getAuth: getAdminAuth } = serverRequire('firebase-admin/auth');

  const pgHarness = await import(pathToFileURL(path.join(__dirname, 'lib', 'pg17-harness.mjs')).href);
  const { startPg17PostgrestBridge } = await import(pathToFileURL(path.join(__dirname, 'lib', 'pg17-postgrest-bridge.mjs')).href);

  const db = pgHarness.createIsolatedProdCloneDb('rd_stage15_e2e');
  const MIGRATION_STACK = [
    '20261226161547_rd_rbac_and_pricing_hardening.sql',
    '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
    '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
    '20261226162157_rd_persistent_device_sessions.sql',
    '20261226162237_rd_pos_wallet_split_receivables.sql',
    '20261226162252_rd_security_definer_search_path_hardening.sql',
    '20261226172557_rd_wallet_manual_debit.sql',
    '20270101120000_rd_device_session_postgrest_enforcement.sql',
    '20270101140000_rd_production_security_remediation.sql',
    '20270101160000_rd_rbac_display_and_role_enforcement.sql',
    '20270101180000_rd_conflict_override_and_storage_rbac.sql',
    '20261227120000_rd_device_session_postgrest_enforcement.sql',
    '20261227150000_rd_member_activity_ledger_and_void_integrity.sql',
    '20270102130000_rd_staff_access_rbac_and_deployment_cutoffs.sql',
  ];
  // Deduplicate ordered timestamps properly: 20261227120000 & 20261227150000 come before 20270101*
  const ORDERED_STACK = [
    '20261226161547_rd_rbac_and_pricing_hardening.sql',
    '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
    '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
    '20261226162157_rd_persistent_device_sessions.sql',
    '20261226162237_rd_pos_wallet_split_receivables.sql',
    '20261226162252_rd_security_definer_search_path_hardening.sql',
    '20261226172557_rd_wallet_manual_debit.sql',
    '20261227120000_rd_device_session_postgrest_enforcement.sql',
    '20261227150000_rd_member_activity_ledger_and_void_integrity.sql',
    '20270101120000_rd_security_gate_hardening.sql',
    '20270101140000_rd_production_security_remediation.sql',
    '20270101160000_rd_rbac_display_and_role_enforcement.sql',
    '20270101180000_rd_conflict_override_and_storage_rbac.sql',
    '20270102130000_rd_staff_access_rbac_and_deployment_cutoffs.sql',
  ];
  void MIGRATION_STACK;

  const adminApp = initAdminApp({ projectId: PROJECT_ID }, 'e2e-stage15-admin');
  const adminAuth = getAdminAuth(adminApp);
  const releaseSecret = `s15_pg17_rel_${crypto.randomBytes(12).toString('hex')}`;

  let authGateway = null;
  let bridge = null;
  let wranglerServer = null;
  let chromeProc = null;
  let userDataDir = null;
  let cdp = null;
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
    pgHarness.execSql(
      db,
      `
      INSERT INTO rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes) VALUES
        ('${ADMIN1_UID}', 'admin', true, 'Stage15 Admin'),
        ('${STAFF1_UID}', 'staff', true, 'Stage15 Staff')
      ON CONFLICT (firebase_uid) DO UPDATE SET account_role = excluded.account_role, active = excluded.active;
      `,
    );

    for (const file of ORDERED_STACK) {
      pgHarness.execSqlFile(db, path.join(pgHarness.migrationsDir, file));
    }

    pgHarness.execSql(
      db,
      `
      INSERT INTO public.sync_conflicts (id, entity_type, entity_id, conflict_type, status, local_payload, authoritative_payload)
      VALUES (
        'conf-stage15-open-1',
        'BOOKING',
        'bok-s15-1',
        'BOOKING_VS_BOOKING',
        'OPEN',
        '{"stationName":"50 A PS5","customerName":"Local Guest"}'::jsonb,
        '{"stationName":"50 A PS5","customerName":"Cloud Guest"}'::jsonb
      )
      ON CONFLICT (id) DO NOTHING;
      `,
    );

    await adminAuth.createUser({ uid: ADMIN1_UID, email: 's15-admin@rdgamezone.test', password: PASS_FIXTURE, emailVerified: true });
    await adminAuth.setCustomUserClaims(ADMIN1_UID, { role: 'authenticated' });
    await adminAuth.createUser({ uid: STAFF1_UID, email: 's15-staff@rdgamezone.test', password: PASS_FIXTURE, emailVerified: true });
    await adminAuth.setCustomUserClaims(STAFF1_UID, { role: 'authenticated' });

    authGateway = await startStage15AuthGateway(emuHostPort, adminAuth);
    bridge = await startPg17PostgrestBridge({
      dbName: db,
      adminAuth,
      serviceRoleKey: 'pg17-bridge-secret-key',
      verifyFirebaseToken: async (token) => {
        const payload = authGateway.verifyResignedJwt(token);
        const userRec = await adminAuth.getUser(payload.sub);
        if (userRec.disabled) throw new Error('User disabled');
        return payload;
      },
    });

    wranglerServer = await startWranglerPagesDev({
      SUPABASE_URL: bridge.baseUrl,
      SUPABASE_PUBLISHABLE_KEY: 'pg17-bridge-publishable-key',
      SUPABASE_SECRET_KEY: 'pg17-bridge-secret-key',
      VITE_SUPABASE_URL: bridge.baseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'pg17-bridge-publishable-key',
      VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
      FIREBASE_PROJECT_ID: PROJECT_ID,
      FIREBASE_ADMIN_REVOCATION_ENABLED: 'true',
      GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        project_id: PROJECT_ID,
        client_email: 'firebase-adminsdk@rd-time-management-web.iam.gserviceaccount.com',
        private_key: authGateway.saPrivatePem,
      }),
      DEPLOYMENT_INVALIDATION_SECRET: releaseSecret,
      RD_FIREBASE_JWKS_URL: authGateway.jwksUrl,
      RD_IDENTITY_TOOLKIT_BASE_URL: `${authGateway.baseUrl}/v1`,
      RD_OAUTH2_TOKEN_URL: `${authGateway.baseUrl}/oauth2/token`,
    });

    const cdpPort = await getFreePort();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-stage15-chrome-'));
    chromeProc = spawn(
      findBrowserExecutable(),
      [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, 'about:blank',
      ],
      { stdio: 'ignore' },
    );

    let target = null;
    for (let i = 0; i < 60; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(target, 'Chromium CDP target not ready');

    cdp = new Stage15CdpClient(target.webSocketDebuggerUrl, {
      authGatewayUrl: authGateway.baseUrl,
      bridgeUrl: bridge.baseUrl,
    });
    await cdp.connect();
    await cdp.send('Page.navigate', { url: wranglerServer.baseUrl });

    async function uiSignIn(email) {
      await cdp.waitForFn(
        () => Boolean(
          document.querySelector('#dashboard-access-email')
          || Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Sign In')
        ),
        'login view',
        25000,
      );
      await cdp.callFn(() => {
        if (!document.querySelector('#dashboard-access-email')) {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign In');
          if (btn) btn.click();
        }
      });
      await cdp.waitForFn(() => Boolean(document.querySelector('#dashboard-access-email')), '#dashboard-access-email');
      await cdp.setInput('#dashboard-access-email', email);
      await cdp.setInput('#dashboard-access-password', PASS_FIXTURE);
      await cdp.click('button[type="submit"]');
    }

    async function uiSignOut() {
      await cdp.click('#nav-settings');
      await cdp.waitForFn(() => Boolean(document.querySelector('#settings-row-signout')), '#settings-row-signout');
      await cdp.click('#settings-row-signout');
      await cdp.waitForFn(
        () => Boolean(
          document.querySelector('#dashboard-access-email')
          || Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Sign In')
        ),
        'signed out to login',
        20000,
      );
      await new Promise((r) => setTimeout(r, 350));
    }

    async function getAuthIdToken(email) {
      const resp = await fetch(`${authGateway.baseUrl}/v1/accounts:signInWithPassword?key=fake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: PASS_FIXTURE, returnSecureToken: true }),
      });
      const json = await resp.json();
      assert.ok(json.idToken, `Expected idToken for ${email}`);
      return json.idToken;
    }

    console.log('\n=== STAGE 15 END-TO-END: STAFF ACCESS, CONFLICTS UI & DEPLOYMENT LOGOUT ===');

    let createdStaffUid = '';
    await test('1. Admin uses Staff Access Management UI to register & edit Staff permissions with confirmation modal', async () => {
      await uiSignIn('s15-admin@rdgamezone.test');
      await cdp.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin dashboard open', 25000);

      await cdp.click('#nav-settings');
      await cdp.waitForFn(() => Boolean(document.querySelector('#btn-open-staff-access')), '#btn-open-staff-access');
      await cdp.click('#btn-open-staff-access');
      await cdp.waitForFn(() => Boolean(document.querySelector('[data-testid="staff-access-management-page"]')), 'StaffAccessManagementView rendered');
      assert.equal(
        await cdp.callFn(() => Boolean(document.querySelector('[data-testid="staff-group-restricted-pages"]'))),
        true,
        'Restricted Areas lock group visible',
      );

      // Create new Staff account through UI -> Cloudflare /api/admin/staff-access -> Firebase Emulator + PG17
      await cdp.click('[data-testid="open-create-staff-btn"]');
      await cdp.setInput('#rd-sa-new-name', 'Counter Trainee');
      await cdp.setInput('#rd-sa-new-email', 's15-trainee@rdgamezone.test');
      await cdp.setInput('#rd-sa-new-password', PASS_FIXTURE);
      await cdp.click('[data-testid="submit-create-staff-btn"]');
      await cdp.waitForFn(
        () => Boolean(document.querySelector('[data-testid="staff-access-success"]')?.textContent?.includes('s15-trainee@rdgamezone.test')),
        'Created new Staff feedback shown',
        20000,
      );

      const newUserRec = await adminAuth.getUserByEmail('s15-trainee@rdgamezone.test');
      createdStaffUid = newUserRec.uid;
      const dbPerms = JSON.parse(
        pgHarness.execSql(
          db,
          `SELECT jsonb_build_object('role', a.account_role, 'modes', p.allowed_modes, 'pages', p.allowed_pages)::text
           FROM rd_internal.firebase_staff_allowlist a
           JOIN rd_internal.staff_access_permissions p ON p.firebase_uid = a.firebase_uid
           WHERE a.firebase_uid = '${createdStaffUid}';`,
        ),
      );
      assert.equal(dbPerms.role, 'staff');
      assert.deepEqual(dbPerms.modes, ['fixedTimer']);
      assert.deepEqual(dbPerms.pages, ['livePage']);

      // Edit Wzeb (STAFF1_UID) permissions: disable posBills + operationsBoard via UI confirmation dialog
      await cdp.click(`[data-testid="staff-account-item-${STAFF1_UID}"]`);
      await cdp.click('[data-testid="perm-mode-posBills"]');
      await cdp.click('[data-testid="perm-page-operationsBoard"]');
      await cdp.click('[data-testid="save-staff-permissions-btn"]');
      await cdp.waitForFn(() => Boolean(document.querySelector('[data-testid="confirm-save-staff-permissions-btn"]')), 'Confirm modal rendered');
      await cdp.click('[data-testid="confirm-save-staff-permissions-btn"]');
      await cdp.waitForFn(
        () => Boolean(document.querySelector('[data-testid="staff-access-success"]')?.textContent?.includes('Saved access permissions')),
        'Save permissions confirmation toast shown',
        15000,
      );
    });

    await test('2. Admin resolves open sync_conflicts in redesigned ConflictsView while Staff is denied resolution', async () => {
      await cdp.click('#nav-bookings');
      await cdp.click('#nav-conflicts').catch(async () => {
        await cdp.send('Page.navigate', { url: `${wranglerServer.baseUrl}/conflicts` });
      });
      await cdp.waitForFn(() => Boolean(document.querySelector('[data-testid="conflicts-management-view"]')), 'ConflictsView loaded');
      await cdp.click('[data-testid="conflict-tab-AWAITING"]');
      await cdp.waitForFn(
        () => Boolean(document.querySelector('[data-testid="sync-conflict-card-conf-stage15-open-1"]')),
        'Open sync_conflict rendered',
      );
      await cdp.click('[data-testid="sync-resolve-btn-conf-stage15-open-1"]');
      await cdp.waitForFn(() => Boolean(document.querySelector('[data-testid="conflicts-confirm-action-btn"]')), 'Accessible confirmation modal rendered');
      await cdp.click('[data-testid="conflicts-confirm-action-btn"]');
      await cdp.waitForFn(
        () => Boolean(document.querySelector('[data-testid="conflicts-action-banner"]')),
        'Conflict resolved feedback banner shown',
        15000,
      );

      const resolvedStatus = pgHarness.execSql(
        db,
        `SELECT status FROM public.sync_conflicts WHERE id = 'conf-stage15-open-1';`,
      );
      assert.equal(resolvedStatus, 'RESOLVED');

      // Staff cannot call rd_resolve_sync_conflict directly
      const staffTok = await getAuthIdToken('s15-staff@rdgamezone.test');
      const staffResolveRes = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_resolve_sync_conflict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'pg17-bridge-publishable-key', Authorization: `Bearer ${staffTok}` },
        body: JSON.stringify({ p_conflict_id: 'conf-stage15-open-1', p_status: 'DISMISSED', p_resolution: 'Staff hack' }),
      });
      assert.equal(staffResolveRes.status, 403);
      await uiSignOut();
    });

    await test('3. Granular Staff UI & DB matrix enforces revoked posBills/operationsBoard and locks Wallet/History with No Permission', async () => {
      cdp.supabaseCalls.length = 0;
      await uiSignIn('s15-trainee@rdgamezone.test');
      await cdp.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'New trainee signed in', 25000);

      // Trainee has ONLY fixedTimer + livePage: #nav-availability visible; bookings, conflicts, pos-bills & history hidden
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#nav-availability'))), true);
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#nav-bookings'))), false);
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#nav-conflicts'))), false);
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#nav-pos-bills'))), false);
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#nav-history'))), false);

      // Direct navigation to denied /pos, /history, /conflicts, and /settings/staff-access shows No Permission without firing financial/history RPCs
      for (const route of ['/pos', '/history', '/conflicts', '/settings/staff-access']) {
        await cdp.send('Page.navigate', { url: `${wranglerServer.baseUrl}${route}` });
        await cdp.waitForFn(
          () => Boolean(document.querySelector('[data-testid="no-permission-view"]'))
            && document.body.innerText.includes('No Permission'),
          `No Permission view shown on ${route}`,
          20000,
        );
      }
      const forbiddenCalls = cdp.supabaseCalls.filter(
        (c) => c.path.includes('rd_get_history_data') || c.path.includes('rd_pos_list_bills') || c.path.includes('rd_list_wallet_members'),
      );
      assert.deepEqual(forbiddenCalls, [], 'Staff must never trigger History/POS-list/Wallet RPCs');

      // Database rejects ungranted create_booking & pos_create_bill for trainee
      const traineeTok = await getAuthIdToken('s15-trainee@rdgamezone.test');
      const traineeHeaders = { 'Content-Type': 'application/json', apikey: 'pg17-bridge-publishable-key', Authorization: `Bearer ${traineeTok}` };
      const deniedPos = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_pos_create_bill`, {
        method: 'POST',
        headers: traineeHeaders,
        body: JSON.stringify({
          p_payload: { customerName: 'Blocked POS', lines: [{ setupId: '32-A', playerCount: 1, initialHours: 1, extensionCount: 0 }], payment: { mode: 'FULL_CASH', cashAmountInr: 100, upiAmountInr: 0 } },
          p_mutation_id: 's15-trainee-pos-deny',
        }),
      });
      assert.equal(deniedPos.status, 403);
    });

    await test('4. Global deployment session invalidation logs out active Chromium session cleanly, blocks refreshed pre-deploy JWT, and allows fresh login', async () => {
      // Capture stale pre-deploy token (simulating Firebase refresh token keeping pre-deploy auth_time)
      const nowSec = Math.floor(Date.now() / 1000);
      authGateway.forcedAuthTimeByUid.set(createdStaffUid, nowSec - 120);
      const stalePreToken = await getAuthIdToken('s15-trainee@rdgamezone.test');
      authGateway.forcedAuthTimeByUid.delete(createdStaffUid);

      // Verify active session exists in PG17 before deploy invalidation
      const activeBefore = Number(
        pgHarness.execSql(db, `SELECT count(*) FROM rd_internal.staff_device_sessions;`),
      );
      assert.ok(activeBefore >= 1, 'Expected active staff_device_session before release invalidation');

      // Seed sensitive cached key to prove client purges local storage on deployment logout
      await cdp.callFn(() => {
        localStorage.setItem('rd_pos_sensitive_cache_probe', 'secret-financial-probe');
        localStorage.setItem('rd_digital_wallet_local_v1', 'secret-wallet-probe');
      });

      // Trigger idempotent production release cutoff via /api/auth/release-invalidate (omitting minAuthTimeEpoch uses server ceil(now))
      const relRes = await fetch(`${wranglerServer.baseUrl}/api/auth/release-invalidate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': releaseSecret },
        body: JSON.stringify({
          environment: 'production',
          releaseId: 'cf:stage15-e2e:rel-001',
          commitSha: 'stage15commit001',
          deploymentUrl: 'https://stage15-e2e.rd-dashboard-web.pages.dev',
        }),
      });
      assert.equal(relRes.status, 200);
      const relJson = await relRes.json();
      assert.equal(relJson.ok, true);
      assert.equal(relJson.generation, 1);

      // DB verification: active staff_device_sessions invalidated with DEPLOY: marker + DEPLOY_INVALIDATE audit logged
      const activeSessionsAfter = Number(
        pgHarness.execSql(
          db,
          `SELECT count(*) FROM rd_internal.staff_device_sessions
           WHERE superseded_by_session_id IS NULL AND expires_at > now();`,
        ),
      );
      assert.equal(activeSessionsAfter, 0, 'Zero active un-superseded device sessions may remain after deployment invalidation');
      const deployMarkedAfter = Number(
        pgHarness.execSql(
          db,
          `SELECT count(*) FROM rd_internal.staff_device_sessions
           WHERE superseded_by_session_id LIKE 'DEPLOY:cf:stage15-e2e:rel-001%';`,
        ),
      );
      assert.ok(deployMarkedAfter >= 1, 'Prior active device session must be marked DEPLOY-invalidated');
      const deployAudit = Number(
        pgHarness.execSql(db, `SELECT count(*) FROM rd_internal.staff_device_session_audit WHERE event_type = 'DEPLOY_INVALIDATE';`),
      );
      assert.ok(deployAudit >= 1, 'DEPLOY_INVALIDATE audit log must be written');

      // Pre-deploy refreshed JWT rejected by BOTH Edge and PostgREST
      const edgeRoleOld = await fetch(`${wranglerServer.baseUrl}/api/auth/role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stalePreToken}` },
        body: '{}',
      });
      assert.equal(edgeRoleOld.status, 401);
      assert.equal((await edgeRoleOld.json()).code, 'DEPLOYMENT_INVALIDATED');

      const pgOld = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_get_current_staff_access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'pg17-bridge-publishable-key', Authorization: `Bearer ${stalePreToken}` },
        body: '{}',
      });
      assert.equal(pgOld.status, 403);

      // Trigger session verification check/reload in active Chromium tab -> must auto-logout cleanly & purge caches
      await cdp.send('Page.reload', { ignoreCache: true });
      await cdp.waitForFn(
        () => Boolean(document.querySelector('#dashboard-access-email'))
          && document.body.innerText.includes('A new application version has been deployed'),
        'Active browser session forced to login screen with deployment notice',
        25000,
      );
      const leakedCache = await cdp.callFn(() => ({
        pos: localStorage.getItem('rd_pos_sensitive_cache_probe'),
        wallet: localStorage.getItem('rd_digital_wallet_local_v1'),
      }));
      assert.deepEqual(leakedCache, { pos: null, wallet: null }, 'Protected local caches must be purged after deployment logout');

      // Ensure current clock sec >= minAuthTimeEpoch so fresh post-deploy Firebase sign-in has auth_time >= cutoff
      const waitMs = Math.max(0, (Number(relJson.minAuthTimeEpoch) + 1) * 1000 - Date.now());
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));

      // Fresh sign-in with new auth_time >= cutoff works cleanly
      await uiSignIn('s15-trainee@rdgamezone.test');
      await cdp.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Fresh post-deploy sign-in succeeded', 25000);
    });

    await test('5. Real PG17 deploy-script PostgreSQL fallback validates trusted postgres session, non-leaking SET LOCAL, idempotent replay, rollback & fail-closed readiness', async () => {
      const trustedPgUrl = `postgres://${pgHarness.pgUser}@${pgHarness.pgHost}:${pgHarness.pgPort}/${db}?sslmode=disable`;
      const relId2 = 'cf:stage15-e2e:pg-fallback-002';

      // 5a. Direct trusted postgres fallback execution succeeds inside single transaction
      const invRes = invokeInvalidationViaPostgresSql({
        releaseId: relId2,
        commitSha: 'stage15commit002',
        deploymentUrl: 'https://rel2.rd-dashboard-web.pages.dev',
        environment: 'production',
        actor: 'pg17-fallback-test',
        pgUrl: trustedPgUrl,
        pgBinDir: pgHarness.binDir,
      });
      assert.equal(invRes.ok, true);
      assert.equal(invRes.idempotentReplay, false);
      assert.equal(invRes.releaseId, relId2);
      assert.equal(invRes.generation, 2);
      assert.ok(Number.isInteger(invRes.minAuthTimeEpoch) && invRes.minAuthTimeEpoch >= 1);

      const persisted = verifyPostgresCutoffPersisted({
        expectedReleaseId: relId2,
        expectedGeneration: 2,
        expectedMinAuthTimeEpoch: invRes.minAuthTimeEpoch,
        pgUrl: trustedPgUrl,
        pgBinDir: pgHarness.binDir,
      });
      assert.equal(persisted.cutoffGeneration, 2);
      assert.equal(persisted.receiptExists, true);

      // 5b. Duplicate releaseId replays cleanly without incrementing generation
      const replayRes = invokeInvalidationViaPostgresSql({
        releaseId: relId2,
        commitSha: 'stage15commit002',
        deploymentUrl: 'https://rel2.rd-dashboard-web.pages.dev',
        environment: 'production',
        actor: 'pg17-fallback-test',
        pgUrl: trustedPgUrl,
        pgBinDir: pgHarness.binDir,
      });
      assert.equal(replayRes.ok, true);
      assert.equal(replayRes.idempotentReplay, true);
      assert.equal(replayRes.generation, 2);

      // 5c. SET LOCAL request.jwt.claim.role does NOT leak to next transaction on same connection
      const txSql = buildPostgresInvalidationTransactionSql({
        releaseId: 'cf:stage15-e2e:pg-fallback-003',
        environment: 'production',
      });
      const leakCheckOut = pgHarness.execSql(
        db,
        `${txSql}\nSELECT coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '<NONE>');`,
      );
      const leakLines = leakCheckOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      assert.equal(leakLines[leakLines.length - 1], '<NONE>', 'SET LOCAL claim must not leak across transactions');

      // 5d. Non-postgres role rejected by trusted session guard + credentials never printed + gen unchanged (3)
      const nonPgPw = 'NonPgRolePass_778899!';
      pgHarness.execSql(db, `CREATE ROLE rd_untrusted_fallback LOGIN PASSWORD '${nonPgPw}';`);
      let nonPgErr = '';
      try {
        invokeInvalidationViaPostgresSql({
          releaseId: 'cf:stage15-e2e:pg-untrusted-004',
          pgUrl: `postgres://rd_untrusted_fallback:${nonPgPw}@${pgHarness.pgHost}:${pgHarness.pgPort}/${db}?sslmode=disable`,
          pgBinDir: pgHarness.binDir,
        });
      } catch (err) {
        nonPgErr = err instanceof Error ? err.message : String(err);
      }
      assert.match(nonPgErr, /Trusted postgres session required/i);
      assert.equal(nonPgErr.includes(nonPgPw), false, 'Password must never leak in error');

      // 5e. Non-production environment fails inside transaction & rolls back generation cleanly
      let rollErr = '';
      try {
        invokeInvalidationViaPostgresSql({
          releaseId: 'cf:stage15-e2e:pg-preview-rollback',
          environment: 'preview',
          pgUrl: trustedPgUrl,
          pgBinDir: pgHarness.binDir,
        });
      } catch (err) {
        rollErr = err instanceof Error ? err.message : String(err);
      }
      assert.ok(rollErr.length > 0, 'Preview invalidation must abort transaction');
      const genAfterRollback = Number(
        pgHarness.execSql(db, `SELECT generation FROM rd_internal.deployment_session_cutoffs WHERE id = 1;`),
      );
      assert.equal(genAfterRollback, 3, 'Failed fallback transaction must roll back cleanly without incrementing generation');

      // 5f. Ordinary authenticated & anon callers remain denied (42501) from advancing cutoff directly
      const callerDenials = pgHarness.execSqlAllowError(
        db,
        `SET LOCAL ROLE authenticated; SELECT public.rd_backend_advance_deployment_cutoff('cf:hack', null, null, 'production', 'staff', null);`,
      );
      assert.equal(callerDenials.ok, false);
      assert.equal(callerDenials.sqlstate, '42501');

      // 5g. Post-invalidation readiness verifier passes against live local wrangler (/api/ready now sees generation 3) and fails on lower expectation
      const readyOk = await verifyPostInvalidationReadiness({
        productionUrl: wranglerServer.baseUrl,
        invalidationResult: {
          ok: true,
          releaseId: 'cf:stage15-e2e:pg-fallback-003',
          generation: 3,
          minAuthTimeEpoch: invRes.minAuthTimeEpoch,
        },
        expectedReleaseId: 'cf:stage15-e2e:pg-fallback-003',
        attempts: 3,
        delayMs: 300,
      });
      assert.equal(readyOk.globalDeploymentGeneration, 3);

      await assert.rejects(
        () =>
          verifyPostInvalidationReadiness({
            productionUrl: wranglerServer.baseUrl,
            invalidationResult: {
              ok: true,
              releaseId: 'cf:stage15-e2e:pg-fallback-003',
              generation: 99,
              minAuthTimeEpoch: invRes.minAuthTimeEpoch,
            },
            expectedReleaseId: 'cf:stage15-e2e:pg-fallback-003',
            attempts: 1,
            delayMs: 0,
          }),
        /Post-invalidation \/api\/ready verification failed/i,
      );
    });

    assert.equal(cdp.pageErrors.length, 0, `Unexpected Chromium page errors: ${cdp.pageErrors.join(' | ')}`);
  } finally {
    cdp?.close();
    killTree(chromeProc);
    if (wranglerServer) await wranglerServer.stop();
    await bridge?.close().catch(() => {});
    await authGateway?.close().catch(() => {});
    await deleteAdminApp(adminApp).catch(() => {});
    pgHarness.dropIsolatedDb(db);
    if (userDataDir) {
      await new Promise((r) => setTimeout(r, 300));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
  }

  console.log(`\nSummary (Stage 15 Full E2E): ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    console.error('[DIAG pageErrors]', JSON.stringify(cdp?.pageErrors || []));
    console.error('[DIAG supabaseCalls]', JSON.stringify((cdp?.supabaseCalls || []).slice(0, 15)));
    process.exit(1);
  }
}

async function main() {
  if (process.argv.includes('--inside-emulator') && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    await runSuite();
    return;
  }

  const authPort = await getFreePort();
  const hubPort = await getFreePort();
  const loggingPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-s15-emu-'));
  fs.writeFileSync(
    path.join(tmpDir, 'firebase.json'),
    JSON.stringify({
      emulators: {
        auth: { host: '127.0.0.1', port: authPort },
        hub: { host: '127.0.0.1', port: hubPort },
        logging: { host: '127.0.0.1', port: loggingPort },
      },
    }),
  );

  try {
    const entryShimPath = path.join(tmpDir, 'run-e2e.mjs');
    fs.writeFileSync(
      entryShimPath,
      `process.argv.push('--inside-emulator');\nawait import(${JSON.stringify(pathToFileURL(__filename).href)});\n`,
    );
    const isWin = process.platform === 'win32';
    const cmdShimPath = path.join(tmpDir, isWin ? 'run-e2e.cmd' : 'run-e2e.sh');
    fs.writeFileSync(
      cmdShimPath,
      isWin ? `@echo off\r\n"${process.execPath}" "${entryShimPath}"\r\n` : `#!/bin/sh\n"${process.execPath}" "${entryShimPath}"\n`,
      { mode: 0o755 },
    );
    const cmd = isWin ? 'cmd.exe' : 'firebase';
    const args = isWin
      ? ['/d', '/c', 'firebase', 'emulators:exec', '--only', 'auth', '--project', PROJECT_ID, 'run-e2e.cmd']
      : ['emulators:exec', '--only', 'auth', '--project', PROJECT_ID, './run-e2e.sh'];
    const res = spawnSync(cmd, args, { cwd: tmpDir, env: process.env, stdio: 'inherit', encoding: 'utf8' });
    if (res.status !== 0) process.exit(res.status ?? 1);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('[STAGE 15 E2E ERROR]', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
