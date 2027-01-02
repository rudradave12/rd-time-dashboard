#!/usr/bin/env node
/**
 * REAL PRODUCTION-BUNDLE (`client/dist`) + `wrangler pages dev`
 * + ISOLATED PG17 + FIREBASE AUTH EMULATOR RBAC & UI GATING E2E SUITE
 *
 * Covers full end-to-end role-based access control:
 *   1. Admin flow: login, full nav/settings/management visibility, display save, admin RPCs
 *   2. Staff flow: login, hidden admin nav/settings/analytics strip, zero disallowed API calls
 *   3. Synchronous zero-flash route gating on direct URL, full-page reload, pushState & browser Back
 *      redirecting to `/` with `"You don't have permission to access this page."`
 *   4. DB/RPC fail-closed 403/42501 enforcement across all admin-only operations (incl. save_display_profile)
 *   5. Legitimate staff operational persistence (Wallet, Advance Booking, POS Split Bill) & Admin visibility
 *   6. Auth negative controls (unlisted, inactive, anonymous provider, unauthenticated) & public `/display`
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
const STAFF1_UID = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';
const INACTIVE_UID = 'e2eRbacInactiveUid000003';
const UNLISTED_UID = 'e2eRbacUnlistedUid000004';
const PASS_FIXTURE = 'E2eRbacPass!2027';

const ADMIN_ROUTES = [
  '/analytics',
  '/history',
  '/pos/bills',
  '/pos/collection',
  '/pos/financials',
  '/pos/financials/food-revenue',
  '/pos/financials/setup-revenue',
  '/pos/financials/exports',
  '/food-menu',
  '/settings/food-menu',
  '/conflicts',
  '/tv-display',
  '/settings/setups',
  '/settings/digital-wallet',
  '/settings/payments',
  '/settings/staff-access',
];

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

async function startAuthEmulatorRs256Gateway(emuHostPort) {
  const rsaKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'jwk' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const kid = 'e2e-rbac-rs256-kid-1';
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

  const ALLOWED_EMU_ROUTES = new Map([
    ['/v1/accounts:lookup', `${allowedOrigin}/identitytoolkit.googleapis.com/v1/accounts:lookup?key=fake`],
    ['/v1/accounts:signInWithPassword', `${allowedOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`],
    ['/v1/token', `${allowedOrigin}/securetoken.googleapis.com/v1/token?key=fake`],
  ]);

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

    const fixedTargetUrl = ALLOWED_EMU_ROUTES.get(reqUrl.pathname);
    if (!fixedTargetUrl) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unsupported emulator route' }));
      return;
    }

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const bodyBuf = Buffer.concat(chunks);
      const fwdHeaders = {};
      if (req.headers['content-type']) fwdHeaders['content-type'] = req.headers['content-type'];
      const up = await fetch(fixedTargetUrl, {
        method: req.method,
        headers: fwdHeaders,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
      });
      const text = await up.text();
      let outBody = text;
      const ct = up.headers.get('content-type') || 'application/json';
      if (up.ok && ct.includes('json')) {
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed.idToken === 'string') parsed.idToken = resignEmulatorJwt(parsed.idToken);
          if (typeof parsed.id_token === 'string') parsed.id_token = resignEmulatorJwt(parsed.id_token);
          if (typeof parsed.access_token === 'string') parsed.access_token = resignEmulatorJwt(parsed.access_token);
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

class RbacCdpClient {
  constructor(wsUrl, { authGatewayUrl, bridgeUrl }) {
    this.wsUrl = wsUrl;
    this.authGatewayUrl = authGatewayUrl;
    this.bridgeUrl = bridgeUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.supabaseCalls = [];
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
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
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
        this.supabaseCalls.push({
          method: request.method,
          path: reqUrl.pathname,
          status: upstream.status,
        });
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
    const snippet = await this.callFn(() => document.body?.innerText?.slice(0, 500)).catch(() => '');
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
  assert.ok(fs.existsSync(path.join(repoRoot, 'client', 'dist', 'index.html')), 'client/dist must exist');

  const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));
  const { initializeApp: initAdminApp, deleteApp: deleteAdminApp } = serverRequire('firebase-admin/app');
  const { getAuth: getAdminAuth } = serverRequire('firebase-admin/auth');

  const pgHarness = await import(pathToFileURL(path.join(__dirname, 'lib', 'pg17-harness.mjs')).href);
  const { startPg17PostgrestBridge } = await import(pathToFileURL(path.join(__dirname, 'lib', 'pg17-postgrest-bridge.mjs')).href);

  const db = pgHarness.createIsolatedProdCloneDb('rd_rbac_e2e');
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
    '20270102130000_rd_staff_access_rbac_and_deployment_cutoffs.sql',
  ];

  const adminApp = initAdminApp({ projectId: PROJECT_ID }, 'e2e-rbac-admin');
  const adminAuth = getAdminAuth(adminApp);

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
      console.error(`  [FAIL] ${name} -> ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  try {
    pgHarness.execSql(
      db,
      `
      INSERT INTO rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes) VALUES
        ('${ADMIN1_UID}', 'admin', true, 'RBAC E2E Admin'),
        ('${STAFF1_UID}', 'staff', true, 'RBAC E2E Staff'),
        ('${INACTIVE_UID}', 'staff', false, 'RBAC E2E Inactive')
      ON CONFLICT (firebase_uid) DO UPDATE SET account_role = excluded.account_role, active = excluded.active;
      `,
    );

    for (const file of MIGRATION_STACK) {
      pgHarness.execSqlFile(db, path.join(pgHarness.migrationsDir, file));
    }

    const accounts = [
      { uid: ADMIN1_UID, email: 'rbac-admin@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: STAFF1_UID, email: 'rbac-staff@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: INACTIVE_UID, email: 'rbac-inactive@rdgamezone.test', claims: { role: 'authenticated' } },
      { uid: UNLISTED_UID, email: 'rbac-unlisted@rdgamezone.test', claims: { role: 'authenticated' } },
    ];
    for (const acc of accounts) {
      await adminAuth.createUser({ uid: acc.uid, email: acc.email, password: PASS_FIXTURE, emailVerified: true });
      await adminAuth.setCustomUserClaims(acc.uid, acc.claims);
    }

    authGateway = await startAuthEmulatorRs256Gateway(emuHostPort);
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
      FIREBASE_ADMIN_REVOCATION_ENABLED: 'false',
      RD_FIREBASE_JWKS_URL: authGateway.jwksUrl,
    });

    const cdpPort = await getFreePort();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-rbac-e2e-chrome-'));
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

    cdp = new RbacCdpClient(target.webSocketDebuggerUrl, {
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
        'login/welcome view',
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
        'returned to Sign In',
        20000,
      );
      await new Promise((r) => setTimeout(r, 400));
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

    console.log('\n=== REAL BROWSER + WRANGLER + PG17 ADMIN/STAFF RBAC E2E ===');

    await test('1. Public /display loads unauthenticated and contains zero PII', async () => {
      await cdp.send('Page.navigate', { url: `${wranglerServer.baseUrl}/display` });
      await cdp.waitForFn(() => Boolean(document.body.innerText && document.body.innerText.length > 10), '/display rendered', 15000);
      const bodyText = await cdp.callFn(() => document.body.innerText);
      assert.doesNotMatch(bodyText, /Sign In|rdgamezone\.test/i);
      await cdp.send('Page.navigate', { url: wranglerServer.baseUrl });
    });

    await test('2. Admin login renders full nav, management routes, Analytics, Food Menu, Setup Rates, Display Settings & saves display profile', async () => {
      cdp.supabaseCalls.length = 0;
      await uiSignIn('rbac-admin@rdgamezone.test');
      await cdp.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin Dashboard open', 25000);

      for (const navId of ['#nav-dashboard', '#nav-sessions', '#nav-availability', '#nav-bookings', '#nav-analytics', '#nav-pos-bills', '#nav-food-menu', '#nav-settings-hardware', '#nav-history', '#nav-settings', '#nav-display']) {
        const exists = await cdp.callFn((id) => Boolean(document.querySelector(id)), navId);
        assert.equal(exists, true, `Admin must see sidebar item ${navId}`);
      }

      await cdp.click('#nav-settings');
      await cdp.waitForFn(
        () => Boolean(
          document.querySelector('#settings-row-setups')
          && document.querySelector('#settings-row-analytics')
          && document.querySelector('#settings-row-pos-financials')
          && document.querySelector('#btn-open-tv-settings')
          && document.querySelector('#btn-open-food-menu-manager')
        ),
        'Admin settings rows visible',
      );

      // Navigate to Display Settings and verify Admin can open/save display profile
      await cdp.click('#nav-display');
      await cdp.waitForFn(() => document.body.innerText.includes('TV Display'), 'Display Settings rendered');
      const token = await getAuthIdToken('rbac-admin@rdgamezone.test');
      const dispSave = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_apply_mutation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: 'pg17-bridge-publishable-key',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          p_operation: 'save_display_profile',
          p_payload: { id: 'default', name: 'Admin Reception TV', selectedStationIds: [], showUpcoming: true, layoutMode: 'board' },
          p_mutation_id: 'rbac-e2e-adm-disp-1',
        }),
      });
      assert.equal(dispSave.status, 200, 'Admin save_display_profile must return 200');

      await uiSignOut();
    });

    await test('3. Staff login hides Admin UI/nav/history/wallet/analytics/setups/food-menu and avoids forbidden API calls', async () => {
      cdp.supabaseCalls.length = 0;
      await uiSignIn('rbac-staff@rdgamezone.test');
      await cdp.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Staff Dashboard open', 25000);

      for (const hiddenNav of ['#nav-analytics', '#nav-food-menu', '#nav-display', '#nav-history']) {
        const exists = await cdp.callFn((id) => Boolean(document.querySelector(id)), hiddenNav);
        assert.equal(exists, false, `Staff must NOT see ${hiddenNav}`);
      }
      for (const allowedNav of ['#nav-dashboard', '#nav-sessions', '#nav-availability', '#nav-bookings', '#nav-pos-bills', '#nav-settings-hardware', '#nav-settings']) {
        const exists = await cdp.callFn((id) => Boolean(document.querySelector(id)), allowedNav);
        assert.equal(exists, true, `Staff must see ${allowedNav}`);
      }

      // Open POS Bills as Staff: shows No Permission on Today's Collection & Today's Bills, fires zero rd_pos_get_financials / rd_pos_list_bills calls
      await cdp.click('#nav-pos-bills');
      await cdp.waitForFn(
        () => Boolean(document.querySelector('[data-testid="pos-home-collection-no-permission"]'))
          && Boolean(document.querySelector('[data-testid="pos-todays-bills-no-permission"]')),
        'POS Home opened for Staff with No Permission collection/bills cards',
      );
      await new Promise((r) => setTimeout(r, 300));
      const financialsCalls = cdp.supabaseCalls.filter(
        (c) => c.path.includes('rd_pos_get_financials') || c.path.includes('rd_pos_list_bills'),
      );
      assert.equal(financialsCalls.length, 0, 'Staff session must never fire rd_pos_get_financials or rd_pos_list_bills');

      // Check Settings hides Analytics, POS Financials, TV Display, Food Menu, Setup/Rates, Digital Wallet, Payment Methods & Staff Access rows,
      // while Hardware Settings remains visible for permitted Staff
      await cdp.click('#nav-settings');
      await cdp.waitForFn(() => Boolean(document.querySelector('#settings-row-signout')), 'Staff settings loaded');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#settings-row-analytics'))), false, '#settings-row-analytics hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#settings-row-pos-financials'))), false, '#settings-row-pos-financials hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#settings-row-setups'))), false, '#settings-row-setups hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#settings-row-digital-wallet'))), false, '#settings-row-digital-wallet hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#settings-row-payments'))), false, '#settings-row-payments hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#settings-row-staff-access'))), false, '#settings-row-staff-access hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#btn-open-tv-settings'))), false, '#btn-open-tv-settings hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#btn-open-food-menu-manager'))), false, '#btn-open-food-menu-manager hidden for Staff');
      assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#btn-open-hardware-settings'))), true, '#btn-open-hardware-settings visible for Staff');

      await cdp.click('#nav-dashboard');
      await cdp.waitForFn(() => Boolean(document.querySelector('.rd-home-page, #nav-dashboard')), 'Returned to Home Dashboard');
    });

    await test('4. Staff direct URL, refresh, pushState & browser Back on all Admin routes block synchronously with zero flash and No Permission view + toast', async () => {
      // Install MutationObserver checking zero Admin screen flash while hitting all Admin routes
      await cdp.callFn(() => {
        window.__rdFlashSeen = [];
        const forbiddenMarkers = ['Setup Pricing', 'Financials & Exports', 'Revenue Analytics', 'Food Menu Manager', 'Staff Access & Permissions'];
        const obs = new MutationObserver(() => {
          const txt = document.body?.innerText || '';
          for (const m of forbiddenMarkers) {
            if (txt.includes(m)) window.__rdFlashSeen.push(m);
          }
        });
        obs.observe(document.body, { childList: true, subtree: true });
      });

      const deniedToastMsg = "You don't have permission to access this page.";
      for (const route of ADMIN_ROUTES) {
        await cdp.callFn(() => {
          const existing = document.querySelector('[data-testid="permission-denied-toast"]');
          if (existing) existing.click();
        }).catch(() => {});
        await cdp.callFn((targetRoute) => {
          window.history.pushState({}, '', targetRoute);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }, route);
        await cdp.waitForFn(
          (msg) => Boolean(document.querySelector('[data-testid="no-permission-view"]'))
            && Boolean(document.querySelector('[data-testid="permission-denied-toast"]')?.textContent?.includes(msg)),
          `Blocked popstate on ${route}`,
          8000,
          deniedToastMsg,
        );
      }

      const flashesAfterPopstate = await cdp.callFn(() => window.__rdFlashSeen);
      assert.deepEqual(flashesAfterPopstate, [], `Zero admin flash expected on popstate, saw: ${JSON.stringify(flashesAfterPopstate)}`);

      // Hard reload / direct URL on representative Admin routes
      for (const directRoute of ['/analytics', '/history', '/pos/financials/exports', '/settings/food-menu', '/tv-display', '/settings/digital-wallet', '/settings/staff-access']) {
        await cdp.send('Page.navigate', { url: `${wranglerServer.baseUrl}${directRoute}` });
        await cdp.waitForFn(
          (msg) => Boolean(document.querySelector('[data-testid="no-permission-view"]'))
            && Boolean(document.querySelector('[data-testid="permission-denied-toast"]')?.textContent?.includes(msg)),
          `Hard reload blocked on ${directRoute}`,
          35000,
          deniedToastMsg,
        );
      }

      // Return cleanly from No Permission view & check browser history Back block
      await cdp.callFn(() => {
        const backBtn = document.querySelector('[data-testid="no-permission-back-btn"]');
        if (backBtn) backBtn.click();
      });
      await cdp.waitForFn(() => window.location.pathname === '/' && !document.querySelector('[data-testid="no-permission-view"]'), 'Returned cleanly to Home');
      await cdp.callFn(() => {
        const existing = document.querySelector('[data-testid="permission-denied-toast"]');
        if (existing) existing.click();
        window.history.replaceState({}, '', '/analytics');
        window.history.pushState({}, '', '/');
        window.history.back();
      });
      await cdp.waitForFn(
        (msg) => Boolean(document.querySelector('[data-testid="no-permission-view"]'))
          && Boolean(document.querySelector('[data-testid="permission-denied-toast"]')?.textContent?.includes(msg)),
        'History back to /analytics blocked with No Permission view',
        8000,
        deniedToastMsg,
      );
    });

    await test('5. Staff permitted Cash POS & Booking writes persist to PG17, forbidden Admin/Wallet/History/StaffAccess RPCs return 403/42501, and Admin sees all staff records', async () => {
      const staffToken = await getAuthIdToken('rbac-staff@rdgamezone.test');
      const staffHeaders = {
        'Content-Type': 'application/json',
        apikey: 'pg17-bridge-publishable-key',
        Authorization: `Bearer ${staffToken}`,
      };

      // Staff cannot call admin/restricted RPCs directly (including Wallet, History, POS All Bills/Financials, Staff Access Management, Conflicts resolve)
      const forbiddenRpcs = [
        ['rd_apply_mutation', { p_operation: 'save_display_profile', p_payload: { id: 'default', name: 'Staff Tamper', selectedStationIds: [], showUpcoming: false, layoutMode: 'board' }, p_mutation_id: 'e2e-stf-disp' }],
        ['rd_pos_get_financials', { p_payload: {} }],
        ['rd_pos_get_financial_reconciliation', { p_start_date: '2027-01-01', p_end_date: '2027-01-01' }],
        ['rd_pos_list_bills', { p_filter: {} }],
        ['rd_get_history_data', { p_params: {} }],
        ['rd_list_wallet_members', { p_search: null, p_status: null, p_limit: 20, p_offset: 0 }],
        ['rd_register_wallet_member', { p_payload: { fullName: 'Staff Tamper Member', mobileNumber: '9666000999', membershipDurationMonths: 1, openingBalanceInr: 100, openingPaymentMethod: 'CASH' }, p_idempotency_key: 'e2e-stf-wal-reg' }],
        ['rd_admin_list_staff_access', {}],
        ['rd_pos_update_pricing_rule', { p_category: '50_ps5', p_player_count: 1, p_hourly_rate_inr: 999, p_extension_rate_inr: 500 }],
        ['rd_pos_upsert_pricing_tier', { p_category: '50_ps5', p_setup_id: null, p_previous_player_count: 1, p_player_count: 1, p_duration_options: [], p_is_active: true }],
        ['rd_pos_delete_pricing_tier', { p_category: '50_ps5', p_setup_id: null, p_player_count: 1 }],
        ['rd_food_menu_save_category', { p_payload: { name: 'Hack Cat', sortOrder: 1 } }],
        ['rd_food_menu_save_item', { p_payload: { name: 'Hack Item', categoryId: 'noodles', itemType: 'FOOD', priceInr: 10, sortOrder: 1, isActive: true } }],
        ['rd_food_menu_archive_category', { p_payload: { id: 'noodles' } }],
        ['rd_delete_unbilled_session', { p_session_id: 'nonexistent', p_reason: 'hack', p_expected_version: null, p_idempotency_key: 'e2e-stf-del-ses' }],
      ];
      for (const [fn, body] of forbiddenRpcs) {
        const res = await fetch(`${bridge.baseUrl}/rest/v1/rpc/${fn}`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 403, `Expected 403/42501 for Staff on ${fn}, got ${res.status}`);
      }

      // Permitted Staff walk-in Cash POS Bill (no wallet / no due) & Advance Booking
      const cashPosRes = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_pos_create_bill_with_wallet`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          p_business_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
          p_customer_name: 'Staff Walkin Cash',
          p_customer_phone: '9666000123',
          p_initial_subtotal_inr: 200,
          p_extension_subtotal_inr: 0,
          p_cash_amount_inr: 200,
          p_upi_amount_inr: 0,
          p_wallet_amount_inr: 0,
          p_wallet_member_uuid: null,
          p_payment_mode: 'FULL_CASH',
          p_mutation_id: 'rbac-e2e-pos-cash-1',
          p_allow_partial_due: false,
          p_note: 'RBAC E2E cash bill',
          p_food_subtotal_inr: 0,
        }),
      });
      assert.equal(cashPosRes.status, 200, 'Staff walk-in Cash rd_pos_create_bill_with_wallet must return 200');
      const posJson = await cashPosRes.json();
      assert.ok(posJson.billNumber, 'Expected created billNumber');

      // Advance booking on today's IST date when before 22:00 IST (so it renders directly in Today's Reservations),
      // else fallback to tomorrow 14:00 IST if run late at night
      const istNow = new Date(Date.now() + 330 * 60_000);
      const istHour = istNow.getUTCHours();
      const targetIst = istHour < 22 ? istNow : new Date(istNow.getTime() + 86400_000);
      const slotHour = istHour < 22 ? '22:00:00' : '14:00:00';
      const yyyy = targetIst.getUTCFullYear();
      const mm = String(targetIst.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(targetIst.getUTCDate()).padStart(2, '0');
      const bookingRes = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_apply_mutation`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          p_operation: 'create_booking',
          p_payload: {
            stationId: '65-ps5-a',
            customerName: 'Staff Booking Guest',
            customerPhone: '9666000124',
            playerCount: 1,
            scheduledStartTime: `${yyyy}-${mm}-${dd}T${slotHour}+05:30`,
            durationMinutes: 60,
            paymentStatus: 'UNPAID',
          },
          p_mutation_id: 'rbac-e2e-bkg-1',
        }),
      });
      assert.equal(bookingRes.status, 200, 'Staff create_booking must return 200');
      const bookingJson = await bookingRes.json();
      assert.equal(bookingJson.ok, true);

      // Sign out Staff -> sign back in as Admin -> verify Admin retains full Wallet/POS/Booking access
      await uiSignOut();
      try {
        await uiSignIn('rbac-admin@rdgamezone.test');
        await cdp.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin re-authenticated', 25000);

        const admToken = await getAuthIdToken('rbac-admin@rdgamezone.test');
        const admHeaders = {
          'Content-Type': 'application/json',
          apikey: 'pg17-bridge-publishable-key',
          Authorization: `Bearer ${admToken}`,
        };

        // Admin Digital Wallet operations still succeed
        const regRes = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_register_wallet_member`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({
            p_payload: { fullName: 'Admin Saved Gamer', mobileNumber: '9666000789', membershipDurationMonths: 1, openingBalanceInr: 500, openingPaymentMethod: 'CASH' },
            p_idempotency_key: 'rbac-e2e-adm-reg-1',
          }),
        });
        assert.equal(regRes.status, 200);
        const regJson = await regRes.json();
        const memberUuid = regJson.member.memberUuid;

        const topupRes = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_wallet_record_topup`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({
            p_member_uuid: memberUuid,
            p_amount_inr: 50,
            p_payment_method: 'UPI',
            p_payment_reference: 'UTR-ADM-1',
            p_idempotency_key: 'rbac-e2e-adm-topup-1',
            p_notes: 'Admin topup',
          }),
        });
        assert.equal(topupRes.status, 200);

        await cdp.click('#nav-pos-bills');
        await cdp.waitForFn(
          (bn) => document.body.innerText.includes(bn) || document.body.innerText.includes('Staff Walkin Cash'),
          'Admin POS view shows staff bill',
          15000,
          posJson.billNumber,
        );

        if (istHour < 22) {
          await cdp.click('#nav-bookings');
          await cdp.waitForFn(
            () => document.body.innerText.includes('Staff Booking Guest'),
            'Admin Bookings view shows staff booking',
            15000,
          );
        }

        await cdp.click('#nav-settings');
        await cdp.waitForFn(() => Boolean(document.querySelector('#settings-row-digital-wallet')), 'Admin settings loaded');
        await cdp.click('#settings-row-digital-wallet');
        await cdp.waitForFn(
          () => document.body.innerText.includes('Admin Saved Gamer') && document.body.innerText.includes('550'),
          'Admin Digital Wallet shows Admin Saved Gamer with ₹550 balance',
          15000,
        );

        // Verify Staff still rejected on POS bill void/delete while Admin can check financials
        const staffVoidDeny = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_pos_delete_bill`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({ p_payload: { billId: posJson.billId, acknowledged: true, deletionReason: 'Staff void' }, p_mutation_id: 'rbac-stf-void-1' }),
        });
        assert.equal(staffVoidDeny.status, 403);

        const admFin = await fetch(`${bridge.baseUrl}/rest/v1/rpc/rd_pos_get_financials`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ p_payload: { dateRange: 'all' } }),
        });
        assert.equal(admFin.status, 200);
      } finally {
        await uiSignOut().catch(() => {});
      }
    });

    await test('6. Unlisted and inactive accounts fail closed without dashboard access', async () => {
      for (const blockedEmail of ['rbac-unlisted@rdgamezone.test', 'rbac-inactive@rdgamezone.test']) {
        await uiSignIn(blockedEmail);
        await cdp.waitForFn(() => Boolean(document.querySelector('.apple-error-banner')), `Error banner for ${blockedEmail}`);
        assert.equal(await cdp.callFn(() => Boolean(document.querySelector('#nav-dashboard'))), false, `${blockedEmail} must never open dashboard`);
      }
    });

    assert.equal(cdp.pageErrors.length, 0, `Unexpected browser pageErrors: ${cdp.pageErrors.join(' | ')}`);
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

    console.log(`\nSummary (Staff vs Admin RBAC E2E): ${passed} passed, ${failed} failed\n`);
    if (failed > 0) {
      console.error('[DIAG consoleErrors]', JSON.stringify(cdp?.consoleErrors || []));
      console.error('[DIAG pageErrors]', JSON.stringify(cdp?.pageErrors || []));
      console.error('[DIAG supabaseCalls]', JSON.stringify((cdp?.supabaseCalls || []).slice(0, 10)));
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-rbac-e2e-emu-'));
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
  console.error('[RBAC E2E ERROR]', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
