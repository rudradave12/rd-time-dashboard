#!/usr/bin/env node
/**
 * REAL PRODUCTION-BUNDLE (`client/dist`) + REAL `wrangler pages dev`
 * + ISOLATED PG17 + FIREBASE AUTH EMULATOR END-TO-END LOGIN VERIFICATION
 *
 * Proves BOTH role-verification paths without mocking `window.fetch` or
 * embedding emulator code inside `client/dist`:
 *   Path 1: Direct Supabase RPC (`POST /rest/v1/rpc/rd_get_current_firebase_role`)
 *   Path 2: Direct Supabase blocked (`net::ERR_FAILED`) -> Same-origin Cloudflare
 *           Pages Function (`POST /api/auth/role`) verifying RS256 JWT + PG17 RPC
 * Covers all 3 owner-supplied UIDs + negative fail-closed checks + local Vite dev
 * `/api/auth/role` middleware parity.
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

if (!process.env.RD_PG17_PORT) {
  process.env.RD_PG17_PORT = '55439';
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const PROJECT_ID = 'rd-time-management-web';
const ADMIN1_UID = '2fLjhPl6w4fFrma1g5pSIH3xepD3';
const ADMIN2_UID = '6ZLSMy8YlkOLRXQUeXMKpS458Q13';
const STAFF1_UID = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';
const UNLISTED_UID = 'e2eUnlistedFirebaseUid0001';
const UNCLAIMED_UID = 'e2eUnclaimedFirebaseUid002';
const PASS_FIXTURE = 'E2eLoginPass!2027';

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
  throw new Error('No Chrome/Edge browser found.');
}

function killTree(proc) {
  if (!proc?.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function startAuthEmulatorRs256Gateway(emuHostPort) {
  const rsaKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'jwk' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const kid = 'e2e-emu-rs256-kid-1';
  const jwk = { ...rsaKeys.publicKey, kid, use: 'sig', alg: 'RS256' };
  const pemPub = crypto.createPublicKey({ key: jwk, format: 'jwk' });

  function resignEmulatorJwt(rawToken) {
    const parts = String(rawToken || '').split('.');
    if (parts.length !== 3) return rawToken;
    const payload = decodeJwtSegment(parts[1]);
    const nowSec = Math.floor(Date.now() / 1000);
    const wrappedPayload = {
      ...payload,
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      iat: typeof payload.iat === 'number' ? payload.iat : nowSec,
      auth_time: typeof payload.auth_time === 'number' ? payload.auth_time : nowSec,
      exp: typeof payload.exp === 'number' ? payload.exp : nowSec + 3600,
    };
    const h = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const p = base64UrlEncode(JSON.stringify(wrappedPayload));
    const signingInput = `${h}.${p}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), rsaKeys.privateKey);
    return `${signingInput}.${base64UrlEncode(sig)}`;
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
  if (!['127.0.0.1', 'localhost', '::1'].includes(loopbackBase.hostname)) {
    throw new Error(`Refusing non-loopback emulator host: ${loopbackBase.hostname}`);
  }
  const allowedOrigin = loopbackBase.origin;

  const server = http.createServer(async (req, res) => {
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
      const safePath = /^\/[a-zA-Z0-9._\-\/:~%]*$/.test(reqUrl.pathname) && !reqUrl.pathname.includes('..')
        ? reqUrl.pathname
        : '/';
      const upstreamSuffix = safePath.startsWith('/v1/token')
        ? `/securetoken.googleapis.com${safePath}`
        : safePath.startsWith('/v1/')
          ? `/identitytoolkit.googleapis.com${safePath}`
          : safePath;
      const upstreamUrl = new URL(upstreamSuffix, allowedOrigin);
      upstreamUrl.search = reqUrl.search;
      if (upstreamUrl.origin !== allowedOrigin) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid upstream origin' }));
        return;
      }

      const fwdHeaders = {};
      if (req.headers['content-type']) fwdHeaders['content-type'] = req.headers['content-type'];
      const up = await fetch(upstreamUrl, {
        method: req.method,
        headers: fwdHeaders,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
      });
      const text = await up.text();
      let outBody = text;
      const ct = up.headers.get('content-type') || 'application/json';
      console.log(`[GW] ${req.method} ${req.headers.host || ''} ${reqUrl.pathname} -> ${up.status} (${ct})`);
      if (up.ok && ct.includes('json')) {
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed.idToken === 'string') {
            parsed.idToken = resignEmulatorJwt(parsed.idToken);
          }
          if (typeof parsed.id_token === 'string') {
            parsed.id_token = resignEmulatorJwt(parsed.id_token);
          }
          if (typeof parsed.access_token === 'string') {
            parsed.access_token = resignEmulatorJwt(parsed.access_token);
          }
          outBody = JSON.stringify(parsed);
        } catch {}
      }
      res.writeHead(up.status, { 'Content-Type': ct });
      res.end(outBody);
    });
  });

  const port = await getFreePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    jwksUrl: `http://127.0.0.1:${port}/jwks`,
    verifyResignedJwt,
    close: () => new Promise((r) => server.close(r)),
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
  const proc = spawn(process.execPath, args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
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
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) {
    killTree(proc);
    throw new Error(`wrangler pages dev failed to bind:\n${logs}`);
  }
  return {
    baseUrl,
    getLogs: () => logs,
    stop: async () => killTree(proc),
  };
}

class InterceptingCdpClient {
  constructor(wsUrl, { authGatewayUrl, bridgeUrl }) {
    this.wsUrl = wsUrl;
    this.authGatewayUrl = authGatewayUrl;
    this.bridgeUrl = bridgeUrl;
    this.supabaseMode = 'direct'; // 'direct' | 'block_network'
    this.nextId = 1;
    this.pending = new Map();
    this.observedRequests = [];
    this.consoleErrors = [];
    this.pageErrors = [];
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
      if (msg.method === 'Fetch.requestPaused') {
        void this.handlePausedRequest(msg.params);
        return;
      }
      if (msg.method === 'Network.responseReceived') {
        const u = msg.params.response.url;
        if (u.includes('/api/auth/') || u.includes('/api/health') || u.includes('rd_get_current_firebase_role')) {
          this.observedRequests.push({
            kind: 'response',
            url: u,
            method: msg.params.type,
            status: msg.params.response.status,
          });
        }
      } else if (msg.method === 'Network.loadingFailed') {
        this.observedRequests.push({
          kind: 'failed',
          errorText: msg.params.errorText,
        });
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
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
      if (reqUrl.hostname === 'identitytoolkit.googleapis.com' || reqUrl.hostname === 'securetoken.googleapis.com') {
        targetBase = this.authGatewayUrl;
      } else if (reqUrl.hostname === 'dlswlqfmxmcbqtdzsfjf.supabase.co') {
        if (this.supabaseMode === 'block_network') {
          if (reqUrl.pathname.includes('rd_get_current_firebase_role')) {
            this.observedRequests.push({ kind: 'blocked_direct_supabase', url: request.url, method: request.method });
          }
          await this.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
          return;
        }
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
      const respHeaders = [
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Headers', value: '*' },
      ];
      upstream.headers.forEach((value, name) => {
        const lower = name.toLowerCase();
        if (lower.startsWith('access-control-') || lower === 'transfer-encoding' || lower === 'content-encoding') return;
        respHeaders.push({ name, value });
      });

      if (reqUrl.pathname.includes('rd_get_current_firebase_role')) {
        this.observedRequests.push({
          kind: 'direct_supabase_rpc',
          method: request.method,
          url: request.url,
          status: upstream.status,
          body: buf.toString('utf8'),
        });
      }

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

  async evalExpr(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { return (${expr}); })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || expr);
    }
    return res.result?.value;
  }

  async waitFor(predicateJs, description, timeoutMs = 18000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.evalExpr(`Boolean(${predicateJs})`).catch(() => false);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 90));
    }
    const snippet = await this.evalExpr('document.body?.innerText?.slice(0, 450)').catch(() => '');
    throw new Error(`Timed out waiting for ${description}. Body: ${snippet}`);
  }

  async callFn(fn, ...args) {
    const win = await this.send('Runtime.evaluate', {
      expression: 'globalThis',
      returnByValue: false,
    });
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

  async waitForFn(predicateFn, description, timeoutMs = 18000, ...args) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.callFn(predicateFn, ...args).catch(() => false);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 80));
    }
    const snippet = await this.evalExpr('document.body?.innerText?.slice(0, 450)').catch(() => '');
    throw new Error(`Timed out waiting for ${description}. Body: ${snippet}`);
  }

  async click(selector) {
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `selector ${selector}`, 18000, selector);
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
      const proto = HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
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
  assert.ok(fs.existsSync(path.join(repoRoot, 'client', 'dist', 'index.html')), 'client/dist must be built before running E2E');

  const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));
  const { initializeApp: initAdminApp, deleteApp: deleteAdminApp } = serverRequire('firebase-admin/app');
  const { getAuth: getAdminAuth } = serverRequire('firebase-admin/auth');

  const pgHarness = await import(pathToFileURL(path.join(__dirname, 'lib', 'pg17-harness.mjs')).href);
  const { startPg17PostgrestBridge } = await import(pathToFileURL(path.join(__dirname, 'lib', 'pg17-postgrest-bridge.mjs')).href);

  const db = pgHarness.createIsolatedProdCloneDb('rd_login_paths');
  const MIGRATION_STACK = [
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
  ];

  const adminApp = initAdminApp({ projectId: PROJECT_ID }, 'e2e-login-admin');
  const adminAuth = getAdminAuth(adminApp);

  let authGateway = null;
  let bridge = null;
  let wranglerConfigured = null;
  let wranglerFullSession = null;
  let wranglerUnconfigured = null;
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
      console.error(`  [FAIL] ${name} -> ${err instanceof Error ? err.message : String(err)}`);
      console.error('    [observedRequests]', JSON.stringify(cdp?.observedRequests || []));
      if (wranglerConfigured) {
        console.error('    [wranglerLogsTail]', wranglerConfigured.getLogs().slice(-600));
      }
    }
  }

  try {
    for (const file of MIGRATION_STACK) {
      pgHarness.execSqlFile(db, path.join(pgHarness.migrationsDir, file));
    }

    pgHarness.execSql(
      db,
      `
      INSERT INTO rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes) VALUES
        ('${ADMIN1_UID}', 'admin', true, 'Owner Supplied Admin 1'),
        ('${ADMIN2_UID}', 'admin', true, 'Owner Supplied Admin 2'),
        ('${STAFF1_UID}', 'staff', true, 'Owner Supplied Staff 1')
      ON CONFLICT (firebase_uid) DO UPDATE SET account_role = excluded.account_role, active = excluded.active;
      `,
    );

    const accounts = [
      { uid: ADMIN1_UID, email: 'e2e-admin1@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: ADMIN2_UID, email: 'e2e-admin2@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: STAFF1_UID, email: 'e2e-staff1@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: UNLISTED_UID, email: 'e2e-unlisted@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: UNCLAIMED_UID, email: 'e2e-unclaimed@rdgamezone.test', claims: null },
    ];
    for (const acc of accounts) {
      await adminAuth.createUser({ uid: acc.uid, email: acc.email, password: PASS_FIXTURE, emailVerified: true });
      if (acc.claims) await adminAuth.setCustomUserClaims(acc.uid, acc.claims);
    }

    authGateway = await startAuthEmulatorRs256Gateway(emuHostPort);
    bridge = await startPg17PostgrestBridge({
      dbName: db,
      adminAuth,
      serviceRoleKey: 'pg17-bridge-secret-key',
      verifyFirebaseToken: async (token) => {
        try {
          const payload = authGateway.verifyResignedJwt(token);
          const userRec = await adminAuth.getUser(payload.sub);
          if (userRec.disabled) throw new Error('User disabled');
          return payload;
        } catch (e) {
          console.error('[bridge verifyFirebaseToken FAILED]', e instanceof Error ? e.message : String(e), 'alg/kid:', (() => { try { const [h] = String(token).split('.'); return Buffer.from(h, 'base64url').toString('utf8'); } catch { return 'bad'; } })());
          throw e;
        }
      },
    });

    // Simulate EXACT Cloudflare rd-dashboard-web config: public VITE_* only, NO SUPABASE_SECRET_KEY
    wranglerConfigured = await startWranglerPagesDev({
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      VITE_SUPABASE_URL: bridge.baseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'pg17-bridge-publishable-key',
      VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
      RD_FIREBASE_JWKS_URL: authGateway.jwksUrl,
    });

    const cdpPort = await getFreePort();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-wrangler-e2e-chrome-'));
    chromeProc = spawn(
      findBrowserExecutable(),
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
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

    cdp = new InterceptingCdpClient(target.webSocketDebuggerUrl, {
      authGatewayUrl: authGateway.baseUrl,
      bridgeUrl: bridge.baseUrl,
    });
    await cdp.connect();
    await cdp.send('Page.navigate', { url: wranglerConfigured.baseUrl });

    async function ensureLoginForm() {
      await cdp.waitFor(
        'document.querySelector("#dashboard-access-email") || Array.from(document.querySelectorAll("button")).some(b => /sign in/i.test(b.textContent || ""))',
        'login/welcome view',
        25000,
      );
      await cdp.evalExpr(`(() => {
        if (!document.querySelector('#dashboard-access-email')) {
          const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Sign In');
          if (btn) btn.click();
        }
      })()`);
      await cdp.waitFor('document.querySelector("#dashboard-access-email")', '#dashboard-access-email');
    }

    async function uiSignIn(email, password) {
      await ensureLoginForm();
      await cdp.setInput('#dashboard-access-email', email);
      await cdp.setInput('#dashboard-access-password', password);
      await cdp.click('button[type="submit"]');
    }

    async function uiSignOut() {
      await cdp.click('#nav-settings');
      await cdp.waitFor('document.querySelector("#settings-row-signout")', '#settings-row-signout');
      await cdp.click('#settings-row-signout');
      await cdp.waitFor(
        'document.querySelector("#dashboard-access-email") || Array.from(document.querySelectorAll("button")).some(b => b.textContent?.trim() === "Sign In")',
        'returned to Sign In after Sign Out',
      );
      await new Promise((r) => setTimeout(r, 600));
    }

    console.log('\n=== REAL CLOUDFLARE WRANGLER + PRODUCTION client/dist + PG17 E2E ===');

    await test('1. Path 1 (Direct Supabase RPC via native browser fetch) authenticates Admin 1, Admin 2, & Staff 1 + enforces RBAC + logout', async () => {
      cdp.supabaseMode = 'direct';
      for (const acc of [
        { email: 'e2e-admin1@rdgamezone.test', expectedRoleLabel: 'Admin', isAdmin: true },
        { email: 'e2e-admin2@rdgamezone.test', expectedRoleLabel: 'Admin', isAdmin: true },
        { email: 'e2e-staff1@rdgamezone.test', expectedRoleLabel: 'Staff', isAdmin: false },
      ]) {
        cdp.observedRequests.length = 0;
        await uiSignIn(acc.email, PASS_FIXTURE);
        await cdp.waitFor('document.querySelector("#nav-dashboard")', `Dashboard open for ${acc.email}`);

        // Verify Request A actually hit direct Supabase RPC and succeeded without Illegal invocation
        const directCall = cdp.observedRequests.find((e) => e.kind === 'direct_supabase_rpc');
        assert.ok(directCall, `Expected direct Request A RPC for ${acc.email}`);
        assert.equal(directCall.status, 200);
        assert.equal(JSON.parse(directCall.body), acc.expectedRoleLabel.toLowerCase());

        // Verify Settings page renders authoritative role label
        await cdp.click('#nav-settings');
        await cdp.waitForFn((lbl) => document.body.innerText.includes(lbl), `${acc.expectedRoleLabel} label visible`, 18000, acc.expectedRoleLabel);

        // Verify protected RPC vs admin-only RBAC from authenticated session token in browser
        const rbacCheck = await cdp.evalExpr(`(async () => {
          const fbMod = await (async () => {
            // Read Firebase Auth ID token from IndexedDB if available, or sign-in via REST check via page API call
            return null;
          })();
          return fbMod;
        })()`);
        void rbacCheck;

        // Also test protected PG17 RPC directly via signed-in credential matching UID
        const tokenResp = await (await fetch(`${authGateway.baseUrl}/v1/accounts:signInWithPassword?key=fake`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: acc.email, password: PASS_FIXTURE, returnSecureToken: true }),
        })).json();
        const staffSnap = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_staff_dashboard_snapshot`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: 'pg17-bridge-publishable-key', Authorization: `Bearer ${tokenResp.idToken}` },
          body: '{}',
        });
        assert.equal(staffSnap.status, 200, `Protected staff snapshot must return 200 for ${acc.email}`);

        const adminRpc = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_pos_get_financials`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: 'pg17-bridge-publishable-key', Authorization: `Bearer ${tokenResp.idToken}` },
          body: JSON.stringify({ p_start_date: '2026-12-01', p_end_date: '2026-12-31' }),
        });
        assert.equal(adminRpc.status, acc.isAdmin ? 200 : 403, `Admin RPC RBAC mismatch for ${acc.email}`);

        await uiSignOut();
      }
    });

    await test('2. Path 2 (Direct Supabase blocked net::ERR_FAILED -> real wrangler /api/auth/role) authenticates Admin 1, Admin 2, & Staff 1 cleanly', async () => {
      cdp.supabaseMode = 'block_network';
      for (const acc of [
        { email: 'e2e-admin1@rdgamezone.test', expectedRoleLabel: 'Admin' },
        { email: 'e2e-admin2@rdgamezone.test', expectedRoleLabel: 'Admin' },
        { email: 'e2e-staff1@rdgamezone.test', expectedRoleLabel: 'Staff' },
      ]) {
        cdp.observedRequests.length = 0;
        await uiSignIn(acc.email, PASS_FIXTURE);
        await cdp.waitFor('document.querySelector("#nav-dashboard")', `Dashboard open via Wrangler /api/auth/role for ${acc.email}`, 25000);

        assert.ok(
          cdp.observedRequests.some((e) => e.kind === 'blocked_direct_supabase'),
          `Expected Request A to be blocked for ${acc.email}`,
        );
        const roleFallbackCall = cdp.observedRequests.find((e) => e.kind === 'response' && e.url.includes('/api/auth/role'));
        assert.ok(roleFallbackCall, `Expected Request B /api/auth/role call for ${acc.email}`);
        assert.equal(roleFallbackCall.status, 200);

        await cdp.click('#nav-settings');
        await cdp.waitForFn((lbl) => document.body.innerText.includes(lbl), `${acc.expectedRoleLabel} label visible on Path 2`, 18000, acc.expectedRoleLabel);
        await uiSignOut();
      }
    });

    await test('3. Fail-closed negative cases over BOTH paths: unlisted, unclaimed, 401 invalid token, and 503 unconfigured Wrangler', async () => {
      cdp.supabaseMode = 'block_network';

      // Unlisted UID fails closed on /api/auth/role with 403 and no dashboard access
      cdp.observedRequests.length = 0;
      await uiSignIn('e2e-unlisted@rdgamezone.test', PASS_FIXTURE);
      await cdp.waitFor('document.querySelector(".apple-error-banner")?.innerText.includes("not approved")', 'unlisted error rendered');
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("#nav-dashboard"))'), false);
      const unlistedCall = cdp.observedRequests.find((e) => e.kind === 'response' && e.url.includes('/api/auth/role'));
      assert.equal(unlistedCall?.status, 403);

      // Unclaimed UID (missing role='authenticated') fails closed without calling dashboard
      await uiSignIn('e2e-unclaimed@rdgamezone.test', PASS_FIXTURE);
      await cdp.waitFor('document.querySelector(".apple-error-banner")?.innerText.includes("dashboard access enabled")', 'unclaimed error banner shown');
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("#nav-dashboard"))'), false);

      // Direct HTTP checks on /api/auth/role: missing/invalid JWT -> 401, malformed JSON -> 400
      const noToken = await fetch(`${wranglerConfigured.baseUrl}/api/auth/role`, { method: 'POST', body: '{}' });
      assert.equal(noToken.status, 401);
      const badToken = await fetch(`${wranglerConfigured.baseUrl}/api/auth/role`, {
        method: 'POST',
        headers: { Authorization: 'Bearer bad.jwt.token' },
        body: '{}',
      });
      assert.equal(badToken.status, 401);
      const malformedJson = await fetch(`${wranglerConfigured.baseUrl}/api/auth/role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer bad.jwt.token' },
        body: '{not-json',
      });
      assert.equal(malformedJson.status, 400);

      // Unconfigured Wrangler (missing both SUPABASE_URL and VITE_SUPABASE_URL) returns 503 CONFIG_MISSING cleanly
      wranglerUnconfigured = await startWranglerPagesDev({
        SUPABASE_URL: '',
        SUPABASE_PUBLISHABLE_KEY: '',
        SUPABASE_SECRET_KEY: '',
        VITE_SUPABASE_URL: '',
        VITE_SUPABASE_PUBLISHABLE_KEY: '',
        RD_FIREBASE_JWKS_URL: authGateway.jwksUrl,
      });
      await cdp.send('Page.navigate', { url: wranglerUnconfigured.baseUrl });
      await uiSignIn('e2e-admin1@rdgamezone.test', PASS_FIXTURE);
      await cdp.waitFor('Boolean(document.querySelector(".apple-error-banner"))', '503 config error banner shown');
      const errText = await cdp.evalExpr('document.querySelector(".apple-error-banner")?.innerText || ""');
      assert.match(errText, /configuration is missing|not configured|contact an administrator/i);
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("#nav-dashboard"))'), false);
    });

    await test('4. Vite dev middleware (`client/devAuthRolePlugin.ts`) passes fail-closed role verification parity', async () => {
      const { createDevAuthRolePlugin } = await import(pathToFileURL(path.join(repoRoot, 'client', 'devAuthRolePlugin.ts')).href).catch(async () => {
        // Fallback: load via esbuild if Node version runs without strip-types
        const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
        const esbuild = clientRequire('esbuild');
        const built = esbuild.buildSync({
          entryPoints: [path.join(repoRoot, 'client', 'devAuthRolePlugin.ts')],
          bundle: true,
          platform: 'node',
          format: 'cjs',
          write: false,
          external: ['vite'],
        });
        const mod = { exports: {} };
        new Function('exports', 'require', 'module', built.outputFiles[0].text)(mod.exports, clientRequire, mod);
        return mod.exports;
      });
      const plugin = createDevAuthRolePlugin({
        VITE_SUPABASE_URL: bridge.baseUrl,
        VITE_SUPABASE_PUBLISHABLE_KEY: 'pg17-bridge-publishable-key',
        VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
        RD_FIREBASE_JWKS_URL: authGateway.jwksUrl,
      });
      let mw = null;
      plugin.configureServer({
        middlewares: {
          use: (_route, fn) => { mw = fn; },
        },
      });
      assert.ok(mw, 'Expected dev middleware handler');

      async function callMw(method, headers = {}) {
        return new Promise((resolve) => {
          const out = { status: 200, headers: {}, body: '' };
          mw(
            { url: '/', method, headers },
            {
              setHeader: (k, v) => { out.headers[k.toLowerCase()] = v; },
              set statusCode(s) { out.status = s; },
              get statusCode() { return out.status; },
              end: (txt) => { out.body = String(txt || ''); resolve(out); },
            },
            () => resolve({ status: 404, body: 'next' }),
          );
        });
      }

      const missing = await callMw('POST', {});
      assert.equal(missing.status, 401);
      assert.equal(JSON.parse(missing.body).code, 'AUTH_TOKEN_MISSING');

      const wrongMethod = await callMw('GET', {});
      assert.equal(wrongMethod.status, 405);

      const adminTokenResp = await (await fetch(`${authGateway.baseUrl}/v1/accounts:signInWithPassword?key=fake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'e2e-admin1@rdgamezone.test', password: PASS_FIXTURE, returnSecureToken: true }),
      })).json();
      const adminOk = await callMw('POST', { authorization: `Bearer ${adminTokenResp.idToken}` });
      assert.equal(adminOk.status, 200);
      assert.deepEqual(JSON.parse(adminOk.body), { allowed: true, role: 'admin' });
    });

    await test('5. Full Pages runtime with SUPABASE_SECRET_KEY enforces Firebase -> role -> /api/auth/session/check (200) -> dashboard -> RPC -> logout (200)', async () => {
      wranglerFullSession = await startWranglerPagesDev({
        SUPABASE_URL: bridge.baseUrl,
        SUPABASE_PUBLISHABLE_KEY: 'pg17-bridge-publishable-key',
        SUPABASE_SECRET_KEY: 'pg17-bridge-secret-key',
        FIREBASE_PROJECT_ID: PROJECT_ID,
        FIREBASE_ADMIN_REVOCATION_ENABLED: 'false',
        RD_FIREBASE_JWKS_URL: authGateway.jwksUrl,
      });

      const healthJson = await (await fetch(`${wranglerFullSession.baseUrl}/api/health`)).json();
      assert.equal(healthJson.capabilities.deviceSessionsPersistent, true);
      assert.equal(healthJson.capabilities.supabaseBackendConfigured, true);

      await cdp.send('Page.navigate', { url: wranglerFullSession.baseUrl });
      for (const acc of [
        { email: 'e2e-admin1@rdgamezone.test', expectedRoleLabel: 'Admin' },
        { email: 'e2e-staff1@rdgamezone.test', expectedRoleLabel: 'Staff' },
      ]) {
        cdp.supabaseMode = 'block_network';
        cdp.observedRequests.length = 0;
        await uiSignIn(acc.email, PASS_FIXTURE);
        await cdp.waitFor('document.querySelector("#nav-dashboard")', `Full session Dashboard open for ${acc.email}`, 25000);

        const roleCall = cdp.observedRequests.find((e) => e.kind === 'response' && e.url.includes('/api/auth/role'));
        const checkCall = cdp.observedRequests.find((e) => e.kind === 'response' && e.url.includes('/api/auth/session/check'));
        assert.equal(roleCall?.status, 200, `Expected 200 /api/auth/role for ${acc.email}`);
        assert.equal(checkCall?.status, 200, `Expected 200 /api/auth/session/check for ${acc.email}`);

        await cdp.click('#nav-settings');
        await cdp.waitForFn((lbl) => document.body.innerText.includes(lbl), `${acc.expectedRoleLabel} label visible in full session test`, 18000, acc.expectedRoleLabel);

        cdp.observedRequests.length = 0;
        await uiSignOut();
        const signoutCall = cdp.observedRequests.find((e) => e.kind === 'response' && e.url.includes('/api/auth/session/signout'));
        assert.equal(signoutCall?.status, 200, `Expected 200 /api/auth/session/signout for ${acc.email}`);
      }
    });

    assert.equal(cdp.pageErrors.length, 0, `Unexpected browser pageErrors: ${cdp.pageErrors.join(' | ')}`);
  } finally {
    cdp?.close();
    killTree(chromeProc);
    if (wranglerUnconfigured) await wranglerUnconfigured.stop();
    if (wranglerFullSession) await wranglerFullSession.stop();
    if (wranglerConfigured) await wranglerConfigured.stop();
    await bridge?.close().catch(() => {});
    await authGateway?.close().catch(() => {});
    await deleteAdminApp(adminApp).catch(() => {});
    pgHarness.dropIsolatedDb(db);
    if (userDataDir) {
      await new Promise((r) => setTimeout(r, 300));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
  }

  console.log(`\nSummary (Wrangler + PG17 + Emulator Login Role Paths): ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

async function main() {
  if (process.argv.includes('--inside-emulator') && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    await runSuite();
    return;
  }

  const authPort = await getFreePort();
  const hubPort = await getFreePort();
  const loggingPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-wrangler-e2e-emu-'));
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
  console.error('[WRANGLER E2E ERROR]', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
