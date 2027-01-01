#!/usr/bin/env node
/**
 * REAL DATABASE-BACKED (POSTGRESQL 17.10) + REAL FIREBASE AUTH EMULATOR
 * + REAL @supabase/supabase-js + REAL REACT MULTI-TAB CHROMIUM SUITE
 *
 * Covers:
 *   - Part C & E: Real Browser Login/Logout, Emulator Isolation, 3 Supplied UIDs,
 *                 Role Enforcement, Transient Network Retry & Edge /api/auth/role Fallback.
 *   - Part H: All 35 Scenarios (S01 - S35) executed via real PostgreSQL 17.10 PostgREST-wire
 *             bridge & real React components across 2 independent Chromium tabs + Page.reload().
 *   - Part I: Independent SQL Reconciliation + Concurrent Race & Rollback Integrity (I01 - I07).
 *   - Strict Production Safety: Never touches production DB, member RD-000001, or production Auth.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (!process.env.RD_PG17_PORT) {
  process.env.RD_PG17_PORT = '55439';
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const ADMIN1_UID = '2fLjhPl6w4fFrma1g5pSIH3xepD3';
const ADMIN2_UID = '6ZLSMy8YlkOLRXQUeXMKpS458Q13';
const STAFF1_UID = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';
const UNLISTED_UID = 'emuUnlistedFirebaseUid0001';
const DISABLED_UID = 'emuDisabledFirebaseUid002';
const UNCLAIMED_UID = 'emuUnclaimedFirebaseUid03';

const PROJECT_ID = 'rd-time-management-web';
const PASS_FIXTURE = 'EmulatorPass!2027';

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

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium/Edge/Chrome executable found.');
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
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
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        // Expected 400/401/403 Chromium network error messages during negative auth checks are checked selectively
        this.consoleErrors.push(text);
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description
          || msg.params?.exceptionDetails?.text
          || 'Uncaught exception';
        this.pageErrors.push(desc);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    await this.send('Runtime.addBinding', { name: '__e2ePrintHook' }).catch(() => {});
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

  async waitForFn(predicateFn, description, timeoutMs = 15000, ...args) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const ok = await this.callFn(predicateFn, ...args);
        if (ok) return true;
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 90));
    }
    const snippet = await this.callFn(() => document.body?.innerText?.slice(0, 500) || '').catch(() => '');
    throw new Error(
      `Timed out waiting for ${description} (${timeoutMs}ms). Body: ${snippet}`
      + `${lastErr ? ` | Err: ${lastErr.message}` : ''}`
      + `${this.pageErrors.length ? ` | PageErrors: ${this.pageErrors.join(' || ')}` : ''}`
      + `${this.consoleErrors.length ? ` | ConsoleErrors: ${this.consoleErrors.join(' || ')}` : ''}`,
    );
  }

  async setViewport(width, height, isMobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: isMobile ? 2 : 1,
      mobile: isMobile,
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

  async waitForFn(predicateFn, description, timeoutMs = 15000, ...args) {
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
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `selector ${selector}`, 15000, selector);
    await this.callFn((sel) => {
      const el = document.querySelector(sel);
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
    }, selector);
  }

  async setInput(selector, value) {
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `input ${selector}`, 15000, selector);
    await this.callFn((sel, val) => {
      const el = document.querySelector(sel);
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }

  async navigateSpa(pathName) {
    await this.callFn((targetPath) => {
      window.history.pushState({}, '', targetPath);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, pathName);
  }

  async reload(timeoutMs = 15000) {
    await this.send('Page.reload', { ignoreCache: true });
    await this.waitForFn(
      () => Boolean(document.getElementById('root') && document.getElementById('root').innerHTML.length > 0),
      'root after reload',
      timeoutMs,
    );
  }

  async close() {
    try { this.ws.close(); } catch {}
  }
}

async function buildRealReactBundle({ supabaseUrl, authEmulatorHostPort }) {
  const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
  const esbuild = clientRequire('esbuild');
  const entrySource = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import App from './client/src/App.tsx';
    import './client/src/index.css';
    import './client/src/styles/rd-theme.css';

    const origPrint = window.print ? window.print.bind(window) : () => {};
    window.__E2E_PRINT_CALLS__ = 0;
    window.print = () => { window.__E2E_PRINT_CALLS__ += 1; if (window.__e2ePrintHook) window.__e2ePrintHook('print'); return undefined; };

    createRoot(document.getElementById('root')!).render(React.createElement(App));
  `;

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: repoRoot,
      sourcefile: 'real-pg17-app-entry.tsx',
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'esm',
    outdir: 'real-e2e-mem-out',
    jsx: 'automatic',
    loader: {
      '.png': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
      '.webp': 'dataurl',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
    },
    define: {
      'import.meta.env.DEV': 'true',
      'import.meta.env.PROD': 'false',
      'import.meta.env.MODE': '"development"',
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(supabaseUrl),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"pg17-bridge-publishable-key"',
      'import.meta.env.VITE_FIREBASE_API_KEY': '"fake-emulator-api-key"',
      'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': `"${PROJECT_ID}.firebaseapp.com"`,
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify(PROJECT_ID),
      'import.meta.env.VITE_FIREBASE_STORAGE_BUCKET': `"${PROJECT_ID}.firebasestorage.app"`,
      'import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID': '"158103083115"',
      'import.meta.env.VITE_FIREBASE_APP_ID': '"1:158103083115:web:6c3d11245833952654392e"',
      'import.meta.env.VITE_FIREBASE_MEASUREMENT_ID': '"G-2Q25Y4WSQD"',
      'import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID': '""',
      'import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST': JSON.stringify(authEmulatorHostPort),
      'import.meta.env.VITE_REQUIRE_PERSISTENT_DEVICE_SESSIONS': '"true"',
      'import.meta.env.VITE_ENABLE_PROTOTYPE_WALLET_SPLIT': '"true"',
    },
  });

  const jsFile = result.outputFiles.find((f) => f.path.endsWith('.js'));
  const cssFile = result.outputFiles.find((f) => f.path.endsWith('.css'));
  assert.ok(jsFile, 'Expected bundled JS from real App.tsx');

  return {
    jsText: jsFile.text,
    html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RD Real PG17 + Firebase Emulator App</title>
  <style>${cssFile ? cssFile.text : ''}</style>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/__app_bundle.js"></script>
</body>
</html>`,
  };
}

async function runSuiteInsideEmulator() {
  const emuHostPort = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.ok(emuHostPort, 'FIREBASE_AUTH_EMULATOR_HOST is required');
  const emuOrigin = `http://${emuHostPort}`;

  const pgHarness = await import('./lib/pg17-harness.mjs');
  const { startPg17PostgrestBridge } = await import('./lib/pg17-postgrest-bridge.mjs');

  const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
  const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));
  const rootRequire = createRequire(path.join(repoRoot, 'package.json'));

  const { createClient } = rootRequire('@supabase/supabase-js');
  const { initializeApp: initClientApp, deleteApp: deleteClientApp } = clientRequire('firebase/app');
  const {
    getAuth: getClientAuth,
    connectAuthEmulator,
    signInWithEmailAndPassword,
    signOut,
  } = clientRequire('firebase/auth');
  const { initializeApp: initAdminApp, deleteApp: deleteAdminApp } = serverRequire('firebase-admin/app');
  const { getAuth: getAdminAuth } = serverRequire('firebase-admin/auth');

  const db = pgHarness.createIsolatedProdCloneDb('rd_m35');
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

  const adminApp = initAdminApp({ projectId: PROJECT_ID }, 'm35-admin');
  const adminAuth = getAdminAuth(adminApp);

  let passed = 0;
  let failed = 0;
  const results = [];

  async function check(id, name, fn) {
    try {
      await fn();
      passed += 1;
      results.push({ id, name, status: 'PASS' });
      console.log(`  [PASS] ${id}: ${name}`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, status: 'FAIL', error: msg });
      console.error(`  [FAIL] ${id}: ${name} -> ${msg}`);
    }
  }

  let bridge = null;
  let chromeProc = null;
  let browserUserDir = null;
  const cdpClients = [];
  const fbClientApps = [];

  try {
    for (const file of MIGRATION_STACK) {
      pgHarness.execSqlFile(db, path.join(pgHarness.migrationsDir, file));
    }

    // Seed protected baseline RD-000001 + exact 3 owner-supplied staff/admin UIDs in PG17 allowlist
    const preLiveUuid = '4f12a5da-46b1-483b-8d41-e164fac7b92e';
    const preWalletUuid = '4f12a5da-46b1-483b-8d41-000000000001';
    pgHarness.execSql(
      db,
      `
      INSERT INTO rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes) VALUES
        ('${ADMIN1_UID}', 'admin', true, 'Supplied Admin 1'),
        ('${ADMIN2_UID}', 'admin', true, 'Supplied Admin 2'),
        ('${STAFF1_UID}', 'staff', true, 'Supplied Staff 1')
      ON CONFLICT (firebase_uid) DO UPDATE SET account_role = excluded.account_role, active = excluded.active;

      INSERT INTO public.wallet_members (
        id, member_id, full_name, mobile_number, membership_duration_months,
        membership_start_at, expires_at, membership_status, card_theme,
        registration_idempotency_key, registration_payload_hash, created_by, updated_by
      ) VALUES (
        '${preLiveUuid}'::uuid, 'RD-000001', 'Live Baseline Member', '9800000001', 12,
        '2026-12-25T15:53:05+00', '2027-12-25T15:53:05.363227+00', 'ACTIVE', 'lavender',
        'm35-seed-rd-000001', 'm35-seed-hash', '${STAFF1_UID}', '${STAFF1_UID}'
      );
      INSERT INTO public.member_wallets (
        id, member_uuid, currency_code, balance_inr, wallet_status, created_by, updated_by
      ) VALUES (
        '${preWalletUuid}'::uuid, '${preLiveUuid}'::uuid, 'INR', 1000, 'ACTIVE', '${STAFF1_UID}', '${STAFF1_UID}'
      );
      INSERT INTO public.wallet_transactions (
        wallet_id, member_uuid, transaction_type, direction, amount_inr,
        previous_balance_inr, resulting_balance_inr, source_type, payment_method,
        idempotency_key, actor_uid, notes
      ) VALUES (
        '${preWalletUuid}'::uuid, '${preLiveUuid}'::uuid, 'TOP_UP', 'CREDIT', 1000, 0, 1000, 'MANUAL_TOP_UP', 'UPI', 'm35-seed-topup', '${STAFF1_UID}', 'Protected baseline'
      );
      SELECT setval('public.rd_wallet_member_id_seq', 770000, true);
      `,
    );

    // Register isolated Firebase Auth Emulator accounts matching the 3 owner-supplied UIDs + negative test identities
    await adminAuth.createUser({ uid: ADMIN1_UID, email: 'emu-admin1@rdgamezone.test', password: PASS_FIXTURE, displayName: 'Admin One', emailVerified: true });
    await adminAuth.setCustomUserClaims(ADMIN1_UID, { role: 'authenticated' });
    await adminAuth.createUser({ uid: ADMIN2_UID, email: 'emu-admin2@rdgamezone.test', password: PASS_FIXTURE, displayName: 'Admin Two', emailVerified: true });
    await adminAuth.setCustomUserClaims(ADMIN2_UID, { role: 'authenticated' });
    await adminAuth.createUser({ uid: STAFF1_UID, email: 'emu-staff1@rdgamezone.test', password: PASS_FIXTURE, displayName: 'Staff One', emailVerified: true });
    await adminAuth.setCustomUserClaims(STAFF1_UID, { role: 'authenticated' });
    await adminAuth.createUser({ uid: UNLISTED_UID, email: 'emu-unlisted@rdgamezone.test', password: PASS_FIXTURE, displayName: 'Unlisted User', emailVerified: true });
    await adminAuth.setCustomUserClaims(UNLISTED_UID, { role: 'authenticated' });
    await adminAuth.createUser({ uid: DISABLED_UID, email: 'emu-disabled@rdgamezone.test', password: PASS_FIXTURE, displayName: 'Disabled User', disabled: true, emailVerified: true });
    await adminAuth.setCustomUserClaims(DISABLED_UID, { role: 'authenticated' });
    await adminAuth.createUser({ uid: UNCLAIMED_UID, email: 'emu-unclaimed@rdgamezone.test', password: PASS_FIXTURE, displayName: 'Unclaimed User', emailVerified: true });

    let spaBundle = null;
    bridge = await startPg17PostgrestBridge({
      dbName: db,
      adminAuth,
      verifyFirebaseToken: async (token) => {
        const decoded = await adminAuth.verifyIdToken(token, true);
        return decoded;
      },
      spaHtmlHandler: (_req, res, reqUrl) => {
        if (reqUrl.pathname === '/__app_bundle.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
          res.end(spaBundle.jsText);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(spaBundle.html);
      },
    });

    spaBundle = await buildRealReactBundle({
      supabaseUrl: bridge.baseUrl,
      authEmulatorHostPort: emuHostPort,
    });

    // Launch real Chromium via CDP
    const cdpPort = await getFreePort();
    browserUserDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-real-pg17-chrome-'));
    const chromeExe = findBrowserExecutable();
    chromeProc = spawn(
      chromeExe,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${browserUserDir}`,
        `${bridge.baseUrl}/pos/bills`,
      ],
      { stdio: 'ignore' },
    );

    let targets = null;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        const json = await r.json();
        const page = json.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) {
          targets = page;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(targets, 'Failed to attach CDP target');
    const cdp1 = new CdpClient(targets.webSocketDebuggerUrl);
    await cdp1.connect();
    cdpClients.push(cdp1);
    await cdp1.setViewport(1440, 900, false);

    async function ensureLoginForm(cdp) {
      await cdp.waitForFn(
        () => Boolean(document.querySelector('#dashboard-access-email'))
          || Array.from(document.querySelectorAll('button')).some((b) => /sign in/i.test(b.textContent || '')),
        'Sign In gate or Welcome carousel',
        30000,
      );
      await cdp.callFn(() => {
        if (!document.querySelector('#dashboard-access-email')) {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign In');
          if (btn) btn.click();
        }
      });
      await cdp.waitForFn(() => Boolean(document.querySelector('#dashboard-access-email')), 'login email input');
    }

    async function signInViaUi(cdp, email, secret) {
      await ensureLoginForm(cdp);
      await cdp.setInput('#dashboard-access-email', email);
      await cdp.setInput('#dashboard-access-password', secret);
      await cdp.click('button[type="submit"]');
    }

    async function signOutViaUi(cdp) {
      await cdp.click('#nav-settings');
      await cdp.waitForFn(() => Boolean(document.querySelector('#settings-row-signout')), 'Settings Sign Out button');
      await cdp.click('#settings-row-signout');
      await cdp.waitForFn(
        () => Boolean(document.querySelector('#dashboard-access-email'))
          || Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Sign In'),
        'returned to Login/Welcome after Sign Out',
      );
      await new Promise((r) => setTimeout(r, 1150));
    }

    console.log('\n--- SECTION A: REAL BROWSER + FIREBASE EMULATOR AUTH & 3-UID RBAC TESTS ---');

    await check('E01', 'Unauthenticated protected route (/pos/bills & /settings/digital-wallet) blocks dashboard and renders editable Sign In form', async () => {
      await ensureLoginForm(cdp1);
      const state = await cdp1.callFn(() => {
        const el = document.querySelector('#dashboard-access-email');
        return {
          val: el.value,
          ro: el.readOnly,
          dis: el.disabled,
          hasSidebar: Boolean(document.querySelector('#nav-dashboard')),
        };
      });
      assert.equal(state.val, '');
      assert.equal(state.ro, false);
      assert.equal(state.dis, false);
      assert.equal(state.hasSidebar, false);

      await cdp1.navigateSpa('/settings/digital-wallet');
      await ensureLoginForm(cdp1);
    });

    await check('E02', 'Wrong password & disabled user surface accurate Firebase Auth messages cleanly', async () => {
      await signInViaUi(cdp1, 'emu-admin1@rdgamezone.test', 'WrongPass!999');
      await cdp1.waitForFn(() => document.body.innerText.includes('Incorrect email or password.'), 'wrong password error');

      await signInViaUi(cdp1, 'emu-disabled@rdgamezone.test', PASS_FIXTURE);
      await cdp1.waitForFn(() => document.body.innerText.toLowerCase().includes('inactive'), 'disabled user error');
    });

    await check('E03', 'Unclaimed & unlisted Firebase accounts are rejected fail-closed and signed back out', async () => {
      await signInViaUi(cdp1, 'emu-unclaimed@rdgamezone.test', PASS_FIXTURE);
      await cdp1.waitForFn(
        () => {
          const low = document.body.innerText.toLowerCase();
          return low.includes('dashboard access enabled') || low.includes('authenticated') || low.includes('not approved');
        },
        'unclaimed rejection',
      );

      await signInViaUi(cdp1, 'emu-unlisted@rdgamezone.test', PASS_FIXTURE);
      await cdp1.waitForFn(() => document.body.innerText.includes('not approved'), 'unlisted allowlist rejection');
      assert.equal(await cdp1.callFn(() => Boolean(document.querySelector('#nav-dashboard'))), false);
    });

    await check('E04', 'Transient direct Supabase role network error auto-retries without failing login', async () => {
      bridge.setTransientRoleFailCount(2);
      await signInViaUi(cdp1, 'emu-admin1@rdgamezone.test', PASS_FIXTURE);
      await cdp1.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin 1 signed in after transient retry');
      await signOutViaUi(cdp1);
    });

    await check('E05', 'Persistent direct Supabase 503 outage falls back to same-origin /api/auth/role backed by PG17', async () => {
      bridge.setDirectSupabaseOutage(true);
      try {
        await signInViaUi(cdp1, 'emu-admin1@rdgamezone.test', PASS_FIXTURE);
        await cdp1.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin 1 signed in via /api/auth/role fallback');
        await signOutViaUi(cdp1);
      } finally {
        bridge.setDirectSupabaseOutage(false);
      }
    });

    await check('E06', 'Admin 2 (6ZLSMy8YlkOLRXQUeXMKpS458Q13) & Staff 1 (WzebEkJzcSWHjTqi1nk48Q7uPN02) sign in with distinct verified roles and clean logout', async () => {
      await signInViaUi(cdp1, 'emu-admin2@rdgamezone.test', PASS_FIXTURE);
      await cdp1.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin 2 signed in');
      await cdp1.click('#nav-settings');
      await cdp1.waitForFn(() => document.body.innerText.includes('Admin'), 'Admin 2 role label visible');
      await signOutViaUi(cdp1);

      await signInViaUi(cdp1, 'emu-staff1@rdgamezone.test', PASS_FIXTURE);
      await cdp1.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Staff 1 signed in');
      await cdp1.click('#nav-settings');
      await cdp1.waitForFn(() => document.body.innerText.includes('Staff'), 'Staff 1 role label visible');
      await signOutViaUi(cdp1);
    });

    // Helper for real `@supabase/supabase-js` clients authenticated via real Firebase Auth Emulator + PG17 device session
    async function createRealSupabaseClientFor(email) {
      const appName = `node-cli-${email}-${crypto.randomUUID().slice(0, 8)}`;
      const fbApp = initClientApp(
        { apiKey: 'fake-emu-key', authDomain: `${PROJECT_ID}.firebaseapp.com`, projectId: PROJECT_ID },
        appName,
      );
      fbClientApps.push(fbApp);
      const auth = getClientAuth(fbApp);
      connectAuthEmulator(auth, emuOrigin, { disableWarnings: true });
      let cred = await signInWithEmailAndPassword(auth, email, PASS_FIXTURE);
      const sessionId = `node_sess_${crypto.randomUUID().replace(/-/g, '')}`;
      const claimSession = async () => {
        const tok = await cred.user.getIdToken(true);
        const chk = await fetch(`${bridge.baseUrl}/api/auth/session/check`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tok}`,
          },
          body: JSON.stringify({ sessionId, deviceLabel: `Node ${email}` }),
        });
        const chkJson = await chk.json().catch(() => ({}));
        if (!chk.ok || (chkJson.status !== 'CLAIMED' && chkJson.status !== 'ACTIVE_SAME_DEVICE')) {
          throw new Error(`Node session claim failed for ${email}: HTTP ${chk.status} ${JSON.stringify(chkJson)}`);
        }
        await cred.user.getIdToken(true);
      };
      const releaseSession = async () => {
        const tok = await cred.user.getIdToken(false).catch(() => null);
        if (!tok) return;
        await fetch(`${bridge.baseUrl}/api/auth/session/signout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tok}`,
          },
          body: JSON.stringify({ sessionId }),
        });
        await auth.signOut().catch(() => {});
      };
      const reSignInAndClaim = async () => {
        cred = await signInWithEmailAndPassword(auth, email, PASS_FIXTURE);
        await claimSession();
      };
      await claimSession();
      const client = createClient(bridge.baseUrl, 'pg17-bridge-publishable-key', {
        auth: { persistSession: false, autoRefreshToken: false },
        accessToken: async () => cred.user.getIdToken(false),
      });
      return { auth, cred, client, claimSession, releaseSession, reSignInAndClaim };
    }

    const nodeAdmin1 = await createRealSupabaseClientFor('emu-admin1@rdgamezone.test');
    const nodeAdmin2 = await createRealSupabaseClientFor('emu-admin2@rdgamezone.test');
    const nodeStaff1 = await createRealSupabaseClientFor('emu-staff1@rdgamezone.test');
    const nodeAnon = createClient(bridge.baseUrl, 'pg17-bridge-publishable-key', {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Anchor timestamps relative to PG17 now() in Asia/Kolkata
    const tCfg = JSON.parse(
      pgHarness.execSql(
        db,
        `WITH b AS (
           SELECT
             now() AS n,
             (now() AT TIME ZONE 'Asia/Kolkata')::date AS biz,
             ((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS biz_start
         )
         SELECT jsonb_build_object(
           'bizDate', b.biz::text,
           'pastBizDate', (b.biz - 1)::text,
           'futStart', ((b.biz + 1)::timestamp + time '16:00') AT TIME ZONE 'Asia/Kolkata',
           'futEnd', ((b.biz + 1)::timestamp + time '17:00') AT TIME ZONE 'Asia/Kolkata',
           'nightStart', ((b.biz - 1)::timestamp + time '22:00') AT TIME ZONE 'Asia/Kolkata',
           's03Start', b.biz_start + interval '10 hours',
           's03End', b.biz_start + interval '10 hours 35 minutes',
           's03PauseS', b.biz_start + interval '10 hours 10 minutes',
           's03PauseE', b.biz_start + interval '10 hours 20 minutes',
           'ov1Start', b.biz_start + interval '11 hours',
           'ov1End', b.biz_start + interval '11 hours 45 minutes',
           'ov2Start', b.biz_start + interval '11 hours 25 minutes',
           'ov2End', b.biz_start + interval '12 hours 00 minutes',
           'splitStart', b.biz_start + interval '11 hours 35 minutes',
           'splitEnd', b.biz_start + interval '11 hours 45 minutes',
           'unbilledStart', b.n - interval '15 minutes',
           'unbilledEnd', b.n + interval '45 minutes'
         ) FROM b;`,
      ),
    );

    // Ensure bizDate fits today IST even late at night by capping s03/ov within yesterday or past elapsed safely:
    // Actually `b.biz_start + 10 hours` could be in future if clock is morning -> use strictly past completed timestamps within today IST if hour >= 12, OR relative to now() bounded within today!
    const tSafe = JSON.parse(
      pgHarness.execSql(
        db,
        `WITH b AS (
           SELECT
             now() AS n,
             (now() AT TIME ZONE 'Asia/Kolkata')::date AS biz,
             ((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS today0,
             greatest(((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata'), now() - interval '95 minutes') AS w0
         )
         SELECT jsonb_build_object(
           'bizDate', b.biz::text,
           'pastBizDate', (b.biz - 1)::text,
           'futStart', ((b.biz + 1)::timestamp + time '16:00') AT TIME ZONE 'Asia/Kolkata',
           'futEnd', ((b.biz + 1)::timestamp + time '17:00') AT TIME ZONE 'Asia/Kolkata',
           'nightStart', ((b.biz - 1)::timestamp + time '22:00') AT TIME ZONE 'Asia/Kolkata',
           'nightEnd', ((b.biz - 1)::timestamp + time '23:55') AT TIME ZONE 'Asia/Kolkata',
           's1Start', b.w0::text,
           's1End', (b.w0 + interval '35 minutes')::text,
           's1PStart', (b.w0 + interval '10 minutes')::text,
           's1PEnd', (b.w0 + interval '20 minutes')::text,
           's2Start', (b.w0 + interval '40 minutes')::text,
           's2End', (b.w0 + interval '85 minutes')::text,
           's3Start', (b.w0 + interval '65 minutes')::text,
           's3End', (b.w0 + interval '100 minutes')::text,
           'splitSegStart', (b.w0 + interval '75 minutes')::text,
           'splitSegEnd', (b.w0 + interval '85 minutes')::text
         ) FROM b;`,
      ),
    );
    // Use yesterday IST for strictly non-future test slots if today0 < 2h elapsed (e.g. midnight - 2AM IST), EXCEPT S15 today IST test!
    // Even cleaner: seed today's IST timestamps using `b.today0 + 5 minutes .. + 30 minutes` ONLY if `now() >= b.today0 + 95 minutes`, which at ~11:00 IST is ALWAYS true!
    const tIst = JSON.parse(
      pgHarness.execSql(
        db,
        `WITH b AS (
           SELECT
             now() AS n,
             (now() AT TIME ZONE 'Asia/Kolkata')::date AS biz,
             ((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS today0
         ),
         a AS (
           SELECT
             b.n,
             b.biz,
             b.today0,
             CASE
               WHEN ((b.n - interval '120 minutes') AT TIME ZONE 'Asia/Kolkata')::date = b.biz THEN (b.n - interval '120 minutes')
               ELSE (b.today0 + interval '180 minutes')
             END AS span0,
             greatest(b.today0, b.n - interval '25 minutes') AS act25,
             greatest(b.today0, b.n - interval '20 minutes') AS act20,
             greatest(b.today0, b.n - interval '15 minutes') AS act15,
             greatest(b.today0, b.n - interval '12 minutes') AS act12,
             greatest(b.today0, b.n - interval '5 minutes') AS act5
           FROM b
         )
         SELECT jsonb_build_object(
           'bizDate', a.biz::text,
           'pastBizDate', (a.biz - 1)::text,
           'futStart', (((a.biz + 1)::timestamp + time '16:00') AT TIME ZONE 'Asia/Kolkata')::text,
           'futEnd', (((a.biz + 1)::timestamp + time '17:00') AT TIME ZONE 'Asia/Kolkata')::text,
           'nightStart', (((a.biz - 1)::timestamp + time '22:00') AT TIME ZONE 'Asia/Kolkata')::text,
           's1Start', a.span0::text,
           's1End', (a.span0 + interval '35 minutes')::text,
           's1PStart', (a.span0 + interval '10 minutes')::text,
           's1PEnd', (a.span0 + interval '20 minutes')::text,
           'ovAStart', (a.span0 + interval '40 minutes')::text,
           'ovAEnd', (a.span0 + interval '85 minutes')::text,
           'ovBStart', (a.span0 + interval '60 minutes')::text,
           'ovBEnd', (a.span0 + interval '100 minutes')::text,
           'splitChildEnd', (a.span0 + interval '95 minutes')::text,
           'splitSegStart', (a.span0 + interval '85 minutes')::text,
           'act25Start', a.act25::text,
           'act25End', (a.act25 + interval '60 minutes')::text,
           'act20Start', a.act20::text,
           'act20End', (a.act20 + interval '60 minutes')::text,
           'act20Seg', greatest(a.act20, a.n - interval '10 minutes')::text,
           'act15Start', a.act15::text,
           'act15End', (a.act15 + interval '60 minutes')::text,
           'act15MinSec', greatest(0, floor(extract(epoch from (a.n - a.act15)))::int - 5),
           'act12Start', a.act12::text,
           'act12End', (a.act12 + interval '60 minutes')::text,
           'act5Start', a.act5::text,
           'act5End', (a.act5 + interval '60 minutes')::text,
           'todayOnlySpanSec', CASE WHEN (a.span0 AT TIME ZONE 'Asia/Kolkata')::date = a.biz AND ((a.span0 + interval '100 minutes') AT TIME ZONE 'Asia/Kolkata')::date = a.biz THEN true ELSE false END
         ) FROM a;`,
      ),
    );
    assert.ok(tIst.todayOnlySpanSec, 'Expected test clock window inside single IST day');

    console.log('\n--- SECTION B: 35-SCENARIO DATABASE-BACKED MATRIX (PART H) ---');

    // Register synthetic members RD-770001 (Arjun Mehta), RD-770002 (Empty), RD-770003 (Other)
    const { data: reg7701, error: err7701 } = await nodeStaff1.client.rpc('rd_register_wallet_member', {
      p_payload: {
        fullName: 'Arjun Mehta',
        mobileNumber: '9877001122',
        gamerTag: 'ArjunPro',
        membershipDurationMonths: 6,
        openingBalanceInr: 2000,
        openingPaymentMethod: 'CASH',
      },
      p_idempotency_key: 'm35-reg-770001',
    });
    assert.equal(err7701, null, err7701?.message);
    const m7701Uuid = reg7701.member.memberUuid;
    const m7701Code = reg7701.member.memberId;
    assert.equal(m7701Code, 'RD-770001');

    const { data: reg7702, error: err7702 } = await nodeStaff1.client.rpc('rd_register_wallet_member', {
      p_payload: {
        fullName: 'Zero Activity Member',
        mobileNumber: '9877002200',
        gamerTag: 'ZeroM',
        membershipDurationMonths: 3,
        openingBalanceInr: 500,
        openingPaymentMethod: 'UPI',
      },
      p_idempotency_key: 'm35-reg-770002',
    });
    assert.equal(err7702, null, err7702?.message);
    const m7702Uuid = reg7702.member.memberUuid;
    const m7702Code = reg7702.member.memberId;

    const { data: reg7703, error: err7703 } = await nodeStaff1.client.rpc('rd_register_wallet_member', {
      p_payload: {
        fullName: 'Isolation Member Three',
        mobileNumber: '9877003300',
        gamerTag: 'IsoThree',
        membershipDurationMonths: 3,
        openingBalanceInr: 1000,
        openingPaymentMethod: 'CASH',
      },
      p_idempotency_key: 'm35-reg-770003',
    });
    assert.equal(err7703, null, err7703?.message);
    const m7703Uuid = reg7703.member.memberUuid;
    const m7703Code = reg7703.member.memberId;

    await check('S01', 'Member with no linked activity returns zero sessions, bookings, POS bills, and play time via PostgREST RPC', async () => {
      const { data: p, error } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7702Code });
      assert.equal(error, null, error?.message);
      assert.equal(p.linkedActivity.sessionsCount, 0);
      assert.equal(p.linkedActivity.bookingsCount, 0);
      assert.equal(p.linkedActivity.posBillsCount, 0);
      assert.equal(p.linkedActivity.sessionBillsCount, 0);
      assert.equal(p.linkedActivity.actualPlaySecondsTotal, 0);
      assert.equal(p.linkedActivity.totalBilledRevenueInr, 0);
    });

    await check('S02', 'Member with one standalone booking reflects booking count & food without fake gaming time', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.bookings (
           id, station_id, setup_type_id, setup_title, platform, player_count,
           customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time,
           duration_minutes, status, business_date, token_number, token_display,
           food_items, payment_status, paid_amount_inr, wallet_member_uuid
         ) VALUES (
           'bk-m35-s02', '32-ps4-a', 'tv32_ps4', '32 A PS4', 'PS4', 1,
           'Zero Activity Member', '9877002200', 'FIXED', '${tIst.bizDate}'::date,
           '${tIst.futStart}'::timestamptz, '${tIst.futEnd}'::timestamptz,
           60, 'SCHEDULED', '${tIst.bizDate}'::date, 701, '#701',
           '[{"itemId":"maggi","name":"Maggi","quantity":1}]'::jsonb, 'PAID', 100, '${m7702Uuid}'::uuid
         );`,
      );
      const { data: p, error } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7702Code });
      assert.equal(error, null, error?.message);
      assert.equal(p.linkedActivity.bookingsCount, 1);
      assert.equal(p.linkedActivity.sessionsCount, 0);
      assert.equal(p.linkedActivity.actualPlaySecondsTotal, 0);
      assert.equal(p.linkedActivity.pendingFoodAmountInr, 80);
    });

    await check('S03', 'Member with one linked session shows exact actual play time and history record', async () => {
      // Seed linked session on RD-770001: FIXED 60m planned, span 35m [s1Start..s1End), pause 10m -> actual 25m = 1500s
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           final_end_time, completed_at, is_paused, total_pause_seconds, status, customer_name, customer_phone,
           start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-s03', '32-ps4-a', 'tv32_ps4', '32 A PS4', 'PS4', 1, 1,
           'FIXED', 60, '${tIst.s1Start}'::timestamptz, '${tIst.s1End}'::timestamptz,
           '${tIst.s1Start}'::timestamptz, '${tIst.s1End}'::timestamptz,
           '${tIst.s1End}'::timestamptz, '${tIst.s1End}'::timestamptz,
           false, 600, 'completed', 'Arjun Mehta', '9877001122',
           'MANUAL', '${tIst.bizDate}'::date, 702, '#702', '${m7701Uuid}'::uuid
         );
         INSERT INTO public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds)
         VALUES ('pause-m35-s03', 'ses-m35-s03', '${tIst.s1PStart}'::timestamptz, '${tIst.s1PEnd}'::timestamptz, 600);`,
      );
      const { data: p, error } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      assert.equal(error, null, error?.message);
      assert.equal(p.linkedActivity.sessionsCount, 1);
      assert.equal(p.linkedActivity.actualPlaySecondsTotal, 1500);
    });

    await check('S04', 'Booking converted into session appears ONCE without duplicate history rows', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.bookings (
           id, station_id, setup_type_id, setup_title, platform, player_count,
           customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time,
           duration_minutes, status, business_date, token_number, token_display,
           food_items, payment_status, paid_amount_inr, wallet_member_uuid
         ) VALUES (
           'bk-m35-s04', '32-ps4-d', 'tv50_ps4', '50 C PS4', 'PS4', 2,
           'Arjun Mehta', '9877001122', 'FIXED', '${tIst.bizDate}'::date,
           '${tIst.futStart}'::timestamptz, '${tIst.futEnd}'::timestamptz,
           60, 'READY', '${tIst.bizDate}'::date, 703, '#703',
           '[{"itemId":"maggi","name":"Maggi","quantity":2}]'::jsonb, 'PAID', 200, '${m7701Uuid}'::uuid
         );
         INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           final_end_time, completed_at, is_paused, total_pause_seconds, status, customer_name, customer_phone,
           booking_id, start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-s04', '32-ps4-d', 'tv50_ps4', '50 C PS4', 'PS4', 2, 2,
           'FIXED', 60, '${tIst.ovAStart}'::timestamptz, '${tIst.ovAEnd}'::timestamptz,
           '${tIst.ovAStart}'::timestamptz, '${tIst.ovAEnd}'::timestamptz,
           '${tIst.ovAEnd}'::timestamptz, '${tIst.ovAEnd}'::timestamptz,
           false, 0, 'completed', 'Arjun Mehta', '9877001122',
           'bk-m35-s04', 'MANUAL', '${tIst.bizDate}'::date, 703, '#703', '${m7701Uuid}'::uuid
         );
         UPDATE public.bookings SET status = 'ACTIVE', session_id = 'ses-m35-s04' WHERE id = 'bk-m35-s04';`,
      );
      const { data: h, error } = await nodeStaff1.client.rpc('rd_get_wallet_member_history', {
        p_member_id: m7701Code, p_limit: 50, p_offset: 0, p_type: 'ALL', p_date_range: 'all',
      });
      assert.equal(error, null, error?.message);
      const matches = h.items.filter((x) => x.bookingId === 'bk-m35-s04' || x.sessionId === 'ses-m35-s04');
      assert.equal(matches.length, 1, `Converted booking+session must appear ONCE, got ${matches.length}`);
    });

    await check('S05', 'Unlinked session and another member session are excluded from RD-770001 history', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           final_end_time, completed_at, is_paused, total_pause_seconds, status, customer_name,
           start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-other', '32-ps4-b', 'tv32_ps4', '32 B PS4', 'PS4', 1, 1,
           'FIXED', 60, '${tIst.s1Start}'::timestamptz, '${tIst.s1End}'::timestamptz,
           '${tIst.s1Start}'::timestamptz, '${tIst.s1End}'::timestamptz,
           '${tIst.s1End}'::timestamptz, '${tIst.s1End}'::timestamptz,
           false, 0, 'completed', 'Iso Three', 'MANUAL', '${tIst.bizDate}'::date, 704, '#704', '${m7703Uuid}'::uuid
         );`,
      );
      const { data: h, error } = await nodeStaff1.client.rpc('rd_get_wallet_member_history', {
        p_member_id: m7701Code, p_limit: 50, p_offset: 0, p_type: 'ALL', p_date_range: 'all',
      });
      assert.equal(error, null, error?.message);
      assert.equal(h.items.some((x) => x.sessionId === 'ses-m35-other'), false);
    });

    await check('S06', 'Multiple sessions displayed in descending chronological order', async () => {
      const { data: h } = await nodeStaff1.client.rpc('rd_get_wallet_member_history', {
        p_member_id: m7701Code, p_limit: 50, p_offset: 0, p_type: 'SESSION', p_date_range: 'all',
      });
      assert.equal(h.items.length, 2);
      assert.equal(h.items[0].sessionId, 'ses-m35-s04');
      assert.equal(h.items[1].sessionId, 'ses-m35-s03');
    });

    await check('S07', 'Historical member associations remain intact (RD-000001 untouched + linked records preserved)', async () => {
      const { data: baseP } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: 'RD-000001' });
      assert.equal(baseP.member.walletBalanceInr, 1000);
      assert.equal(baseP.linkedActivity.sessionsCount, 0);
    });

    await check('S08', 'Member-link conflict rejected across cluster with 409/23505', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name,
           start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-cl-p', '32-ps4-c', 'tv32_ps4', '32 C PS4', 'PS4', 1, 1,
           'FIXED', 60, '${tIst.act20Start}'::timestamptz, '${tIst.act20End}'::timestamptz, '${tIst.act20Start}'::timestamptz, '${tIst.act20End}'::timestamptz,
           false, 0, 'active', 'Arjun Mehta', 'MANUAL', '${tIst.bizDate}'::date, 705, '#705', '${m7701Uuid}'::uuid
         );
         INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name,
           start_method, business_date, token_number, token_display,
           origin_session_id, parent_session_id, segment_start_time
         ) VALUES (
           'ses-m35-cl-c', '50-ps5-b', 'tv50_ps5', '50 B PS5', 'PS5', 1, 1,
           'FIXED', 60, '${tIst.act20Start}'::timestamptz, '${tIst.act20End}'::timestamptz, '${tIst.act20Start}'::timestamptz, '${tIst.act20End}'::timestamptz,
           false, 0, 'active', 'Arjun Mehta', 'MANUAL', '${tIst.bizDate}'::date, 705, '#705',
           'ses-m35-cl-p', 'ses-m35-cl-p', '${tIst.act20Seg}'::timestamptz
         );`,
      );
      const { error } = await nodeStaff1.client.rpc('rd_link_record_wallet_member', {
        p_record_type: 'SESSION', p_record_id: 'ses-m35-cl-c', p_member_id: m7703Code,
      });
      assert.ok(error, 'Cross-member cluster link must be rejected');
      assert.equal(error.code, '23505');
    });

    await check('S09', 'Staff denied link conflict resolution (42501); Admin resolves & appends LINK_CONFLICT_RESOLVED audit', async () => {
      const { error: staffErr } = await nodeStaff1.client.rpc('rd_resolve_member_link_conflict', {
        p_record_type: 'SESSION', p_record_id: 'ses-m35-cl-p', p_target_member_id: m7703Code, p_reason: 'Staff attempt',
      });
      assert.ok(staffErr);
      assert.equal(staffErr.code, '42501');

      const { data: resOk, error: adminErr } = await nodeAdmin1.client.rpc('rd_resolve_member_link_conflict', {
        p_record_type: 'SESSION', p_record_id: 'ses-m35-cl-p', p_target_member_id: m7703Code, p_reason: 'Corrected desk member selection',
      });
      assert.equal(adminErr, null, adminErr?.message);
      assert.equal(resOk.ok, true);
      const audCnt = Number(pgHarness.execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE event_type = 'LINK_CONFLICT_RESOLVED' AND actor_uid = '${ADMIN1_UID}';`));
      assert.equal(audCnt, 1);

      // Reassign cluster back to RD-770001 cleanly or remove test cluster so active session timing in S10-S16 stays deterministic
      pgHarness.execSql(db, `BEGIN; SET LOCAL session_replication_role = 'replica'; DELETE FROM public.sessions WHERE id IN ('ses-m35-cl-c', 'ses-m35-cl-p'); COMMIT;`);
    });

    await check('S10', 'Actual gaming duration (25m = 1500s) differs cleanly from planned booking duration (60m)', async () => {
      const { data: p } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      // ses-m35-s03 (1500s) + ses-m35-s04 (45m = 2700s) = 4200s vs planned 120m (7200s)
      assert.equal(p.linkedActivity.actualPlaySecondsTotal, 4200);
      assert.equal(p.linkedActivity.plannedGameMinutesTotal, 120);
      assert.notEqual(p.linkedActivity.actualPlaySecondsTotal, 7200);
    });

    await check('S11', 'Overlapping sessions are coalesced via PG17 tstzmultirange and counted once', async () => {
      // Seed ses-m35-ovB overlapping ses-m35-s04 [ovAStart..ovAEnd) by 10m ([ovBStart..ovBEnd) => union adds only 15m = 900s!)
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           final_end_time, completed_at, is_paused, total_pause_seconds, status, customer_name,
           start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-ovB', '50-ps5-a', 'tv50_ps5', '50 A PS5', 'PS5', 1, 1,
           'FIXED', 40, '${tIst.ovBStart}'::timestamptz, '${tIst.ovBEnd}'::timestamptz,
           '${tIst.ovBStart}'::timestamptz, '${tIst.ovBEnd}'::timestamptz,
           '${tIst.ovBEnd}'::timestamptz, '${tIst.ovBEnd}'::timestamptz,
           false, 0, 'completed', 'Arjun Mehta', 'MANUAL', '${tIst.bizDate}'::date, 706, '#706', '${m7701Uuid}'::uuid
         );`,
      );
      const { data: p } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      // Naive sum would be 1500 + 2700 + 2400 = 6600s; merged = 1500 + (ovBEnd - ovAStart = 60m = 3600s) = 5100s!
      assert.equal(p.linkedActivity.actualPlaySecondsTotal, 5100);
    });

    await check('S12 & S13', 'Split parent/child & transferred child session count only valid segment_start_time interval', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           final_end_time, completed_at, is_paused, total_pause_seconds, status, customer_name,
           start_method, business_date, token_number, token_display, wallet_member_uuid,
           origin_session_id, parent_session_id, segment_start_time
         ) VALUES (
           'ses-m35-split', '65-ps5-a', 'tv65_ps5', '65 A PS5', 'PS5', 1, 1,
           'FIXED', 60, '${tIst.ovAStart}'::timestamptz, '${tIst.splitChildEnd}'::timestamptz,
           '${tIst.ovAStart}'::timestamptz, '${tIst.splitChildEnd}'::timestamptz,
           '${tIst.splitChildEnd}'::timestamptz, '${tIst.splitChildEnd}'::timestamptz,
           false, 0, 'completed', 'Arjun Mehta', 'MANUAL', '${tIst.bizDate}'::date, 707, '#707', '${m7701Uuid}'::uuid,
           'ses-m35-ovB', 'ses-m35-ovB', '${tIst.splitSegStart}'::timestamptz
         );`,
      );
      const { data: h } = await nodeStaff1.client.rpc('rd_get_wallet_member_history', {
        p_member_id: m7701Code, p_limit: 50, p_offset: 0, p_type: 'SESSION', p_date_range: 'all',
      });
      const splitRow = h.items.find((x) => x.sessionId === 'ses-m35-split');
      assert.equal(splitRow.activityKind, 'SPLIT_TRANSFER_SEGMENT');
      assert.equal(splitRow.segmentPlayedSeconds, 600);
    });

    await check('S14 & S15', 'Midnight operating cap (23:30 IST = 5400s) & Asia/Kolkata today filter isolate prior day play seconds', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-midnight', '65-ps5-a', 'tv65_ps5', '65 A PS5', 'PS5', 1, 1,
           'OPEN_TIMER', 0, '${tIst.nightStart}'::timestamptz, null, '${tIst.nightStart}'::timestamptz, null,
           false, 0, 'active', 'Iso Three', 'MANUAL', '${tIst.pastBizDate}'::date, 708, '#708', '${m7703Uuid}'::uuid
         );`,
      );
      const { data: p3 } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7703Code });
      // ses-m35-other (35m=2100s today IST) + ses-m35-midnight (22:00..23:30 yesterday IST = 5400s capped)
      assert.equal(p3.linkedActivity.actualPlaySecondsTotal, 2100 + 5400);
      assert.equal(p3.linkedActivity.todayActualPlaySeconds, 2100);
    });

    await check('S16', 'Deleted or cancelled unbilled session is excluded from active member time totals', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-deltime', '32-ps4-b', 'tv32_ps4', '32 B PS4', 'PS4', 1, 1,
           'FIXED', 60, '${tIst.act15Start}'::timestamptz, '${tIst.act15End}'::timestamptz, '${tIst.act15Start}'::timestamptz, '${tIst.act15End}'::timestamptz,
           false, 0, 'active', 'Iso Three', 'MANUAL', '${tIst.bizDate}'::date, 709, '#709', '${m7703Uuid}'::uuid
         );`,
      );
      const { data: beforeDel } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7703Code });
      assert.ok(beforeDel.linkedActivity.actualPlaySecondsTotal >= 2100 + 5400 + tIst.act15MinSec);

      const { error: delErr } = await nodeAdmin1.client.rpc('rd_delete_unbilled_session', {
        p_session_id: 'ses-m35-deltime', p_reason: 'Remove bogus time interval',
      });
      assert.equal(delErr, null, delErr?.message);

      const { data: afterDel } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7703Code });
      assert.equal(afterDel.linkedActivity.actualPlaySecondsTotal, 2100 + 5400);
    });

    await check('S17 & S18', 'Booking food shown before conversion and transferred into active session exactly once (zero 2x billing)', async () => {
      // Seed standalone SCHEDULED booking with Maggi x2 -> check pendingFood = ₹160 on RD-770001
      pgHarness.execSql(
        db,
        `INSERT INTO public.bookings (
           id, station_id, setup_type_id, setup_title, platform, player_count,
           customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time,
           duration_minutes, status, business_date, token_number, token_display,
           food_items, payment_status, paid_amount_inr, wallet_member_uuid
         ) VALUES (
           'bk-m35-s18', '50-ps5-a', 'tv50_ps5', '50 A PS5', 'PS5', 2,
           'Arjun Mehta', '9877001122', 'FIXED', '${tIst.bizDate}'::date,
           '${tIst.futStart}'::timestamptz, '${tIst.futEnd}'::timestamptz,
           60, 'SCHEDULED', '${tIst.bizDate}'::date, 712, '#712',
           '[{"itemId":"maggi","name":"Maggi","quantity":2}]'::jsonb, 'PAID', 200, '${m7701Uuid}'::uuid
         );`,
      );
      const { data: pBeforeConv } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      // Wait: bk-m35-s04 was ALREADY converted to completed unbilled ses-m35-s04 (`maggi x2 = 160` pending!), PLUS bk-m35-s18 (`maggi x2 = 160` pending!) = 320!
      assert.equal(pBeforeConv.linkedActivity.pendingFoodAmountInr, 320);

      // Finalize ses-m35-s04 first OR convert bk-m35-s18 to active session ses-m35-s18
      // Let's keep tests isolated: finalize ses-m35-s04 (₹160 food -> billed) OR better yet check standalone S17 on RD-770002 (₹80 before cancel) AND convert bk-m35-s18 -> ses-m35-s18!
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name, customer_phone,
           booking_id, start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-s18', '50-ps5-a', 'tv50_ps5', '50 A PS5', 'PS5', 2, 2,
           'FIXED', 60, '${tIst.act25Start}'::timestamptz, '${tIst.act25End}'::timestamptz, '${tIst.act25Start}'::timestamptz, '${tIst.act25End}'::timestamptz,
           false, 0, 'active', 'Arjun Mehta', '9877001122',
           'bk-m35-s18', 'MANUAL', '${tIst.bizDate}'::date, 712, '#712', '${m7701Uuid}'::uuid
         );
         UPDATE public.bookings SET status = 'ACTIVE', session_id = 'ses-m35-s18' WHERE id = 'bk-m35-s18';`,
      );
      const { data: pAfterConv } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      // After conversion, bk-m35-s18 STILL contributes ₹160 ONCE (320 total pending across ses-m35-s04 + ses-m35-s18, NOT 480!)
      assert.equal(pAfterConv.linkedActivity.pendingFoodAmountInr, 320);
      assert.equal(pAfterConv.linkedActivity.pendingFoodUnitsTotal, 4);
    });

    await check('S19 & S22', 'Session food stays pending until finalized and foodOrderEvents (CREATED/ADDED) remain audit-only without duplicate charges', async () => {
      const { error: f1Err } = await nodeStaff1.client.rpc('rd_save_session_food_orders', {
        p_payload: { sessionId: 'ses-m35-s18', mode: 'SET', items: [{ foodItemId: 'butter', quantity: 1 }] },
        p_mutation_id: 'm35-sfo-1',
      });
      assert.equal(f1Err, null, f1Err?.message);
      const { error: f2Err } = await nodeStaff1.client.rpc('rd_save_session_food_orders', {
        p_payload: { sessionId: 'ses-m35-s18', mode: 'ADD', items: [{ foodItemId: 'maggi', quantity: 1 }] },
        p_mutation_id: 'm35-sfo-2',
      });
      assert.equal(f2Err, null, f2Err?.message);

      const { data: p } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      // ses-m35-s04 pending (160) + ses-m35-s18 pending (Maggi 2+1=3 * 80=240 + Butter 30 = 270) => 430 total pending, 0 billed!
      assert.equal(p.linkedActivity.pendingFoodAmountInr, 430);
      assert.equal(p.linkedActivity.pendingFoodUnitsTotal, 6);
      assert.equal(p.linkedActivity.billedFoodAmountInr, 0);
      assert.equal(p.foodOrderEvents.length, 2);
    });

    let finalizedSbId = null;
    let finalizedSbNum = null;
    await check('S20 & S21', 'Finalized food moves out of pending into billed snapshots & preserves price when catalog price mutates', async () => {
      const { data: sb, error: sbErr } = await nodeStaff1.client.rpc('rd_finalize_session_bill', {
        p_payload: { sessionId: 'ses-m35-s18', gameplayAmountInr: 250 },
        p_mutation_id: 'm35-sb-final-1',
      });
      assert.equal(sbErr, null, sbErr?.message);
      assert.equal(sb.ok, true);
      finalizedSbId = sb.bill.id;
      finalizedSbNum = sb.bill.billNumber;

      const { data: pBeforeMut } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      assert.equal(pBeforeMut.linkedActivity.billedFoodAmountInr, 270);
      assert.equal(pBeforeMut.linkedActivity.pendingFoodAmountInr, 160);
      assert.equal(pBeforeMut.linkedActivity.sessionBilledRevenueInr, 520);

      // Mutate live maggi catalog price temporarily -> finalized bill snapshot MUST stay ₹270!
      pgHarness.execSql(db, `BEGIN; SET LOCAL request.jwt.claims = '{"role":"service_role"}'; UPDATE public.pos_food_items SET price_inr = 999 WHERE id = 'maggi'; COMMIT;`);
      try {
        const { data: p } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
        assert.equal(p.linkedActivity.billedFoodAmountInr, 270);
        assert.equal(p.linkedActivity.sessionBilledRevenueInr, 520);
      } finally {
        pgHarness.execSql(db, `BEGIN; SET LOCAL request.jwt.claims = '{"role":"service_role"}'; UPDATE public.pos_food_items SET price_inr = 80 WHERE id = 'maggi'; COMMIT;`);
      }
    });

    await check('S23', 'Cancelled booking food is excluded from active pending food totals & advance refund recorded', async () => {
      const { error: cancelErr } = await nodeStaff1.client.rpc('rd_apply_mutation', {
        p_operation: 'cancel_booking',
        p_payload: {
          bookingId: 'bk-m35-s02',
          cancellationReason: 'Customer cancelled plan',
          advanceRefundStatus: 'REFUNDED_CASH',
          refundedCashInr: 100,
        },
        p_mutation_id: 'm35-cancel-s02',
      });
      assert.equal(cancelErr, null, cancelErr?.message);

      const { data: p2 } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7702Code });
      assert.equal(p2.linkedActivity.pendingFoodAmountInr, 0);
      assert.equal(p2.linkedActivity.pendingFoodUnitsTotal, 0);
    });

    // S24-S28: Cash, UPI, Full Wallet, Split Cash+UPI+Wallet, Manual Debit + Balance Reconciliation
    await check('S24, S25, S26, S27, S28', 'Cash, UPI, Wallet, Split POS bills & Manual Wallet Debit reconcile across tables and ledger', async () => {
      // S24: Full Cash POS bill via rd_pos_create_bill_with_wallet (Cash ₹150) linked to RD-770001
      const { data: bCash, error: eCash } = await nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
        p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
        p_initial_subtotal_inr: 150, p_extension_subtotal_inr: 0, p_cash_amount_inr: 150, p_upi_amount_inr: 0,
        p_wallet_amount_inr: 0, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'FULL_CASH',
        p_mutation_id: 'm35-pos-cash-1', p_allow_partial_due: false, p_note: 'S24 Cash', p_food_subtotal_inr: 0,
      });
      assert.equal(eCash, null, eCash?.message);

      // S25: Full UPI POS bill (UPI ₹120) linked to RD-770001
      const { data: bUpi, error: eUpi } = await nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
        p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
        p_initial_subtotal_inr: 120, p_extension_subtotal_inr: 0, p_cash_amount_inr: 0, p_upi_amount_inr: 120,
        p_wallet_amount_inr: 0, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'FULL_UPI',
        p_mutation_id: 'm35-pos-upi-1', p_allow_partial_due: false, p_note: 'S25 UPI', p_food_subtotal_inr: 0,
      });
      assert.equal(eUpi, null, eUpi?.message);

      // S26: Full Wallet POS bill (Wallet ₹100) linked to RD-770001 (2000 -> 1900)
      const { data: bWal, error: eWal } = await nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
        p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
        p_initial_subtotal_inr: 100, p_extension_subtotal_inr: 0, p_cash_amount_inr: 0, p_upi_amount_inr: 0,
        p_wallet_amount_inr: 100, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'FULL_WALLET',
        p_mutation_id: 'm35-pos-wal-1', p_allow_partial_due: false, p_note: 'S26 Full Wallet', p_food_subtotal_inr: 0,
      });
      assert.equal(eWal, null, eWal?.message);

      // Topup ₹600 UPI (1900 -> 2500) + Manual Debit ₹50 (2500 -> 2450)
      await nodeStaff1.client.rpc('rd_wallet_record_topup', {
        p_member_uuid: m7701Uuid, p_amount_inr: 600, p_payment_method: 'UPI',
        p_payment_reference: 'M35-TOP-600', p_idempotency_key: 'm35-topup-600', p_notes: 'S28 topup',
      });
      const { data: debRes, error: debErr } = await nodeStaff1.client.rpc('rd_wallet_manual_debit', {
        p_member_id: m7701Code, p_amount_inr: 50, p_reason: 'Controller damage adjustment', p_idempotency_key: 'm35-mdeb-50',
      });
      assert.equal(debErr, null, debErr?.message);
      assert.equal(debRes.member.walletBalanceInr, 2450);

      // S27: Split Wallet + Cash + UPI POS bill with priced food: 200 setup + 190 food = 390 -> Wallet 250, Cash 100, UPI 40 (2450 -> 2200)
      const { data: bSplit, error: eSplit } = await nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
        p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
        p_initial_subtotal_inr: 200, p_extension_subtotal_inr: 0, p_cash_amount_inr: 100, p_upi_amount_inr: 40,
        p_wallet_amount_inr: 250, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'PARTIAL_WALLET',
        p_mutation_id: 'm35-pos-split-target', p_allow_partial_due: false, p_note: 'S27 Split Cash+UPI+Wallet', p_food_subtotal_inr: 190,
      });
      assert.equal(eSplit, null, eSplit?.message);
      pgHarness.execSql(
        db,
        `INSERT INTO public.pos_bill_items (
           bill_id, setup_id, setup_code_snapshot, setup_name_snapshot, category_snapshot, category_label_snapshot,
           platform_snapshot, player_count, initial_hours, initial_duration_minutes, extension_count, extended_minutes,
           total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr, base_amount_inr, extension_amount_inr, line_total_inr, sort_order
         ) VALUES (
           '${bSplit.billId}'::uuid, '32-A', '32-A', '32 A', '32_ps4', '32 PS4',
           'PS4', 1, 2, 120, 0, 0, 120, 100, 50, 200, 0, 200, 0
         );
         INSERT INTO public.pos_bill_food_items (
           bill_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
           category_id_snapshot, item_type_snapshot, unit_price_snapshot_inr, quantity, line_total_inr, sort_order
         ) VALUES
           ('${bSplit.billId}'::uuid, 'maggi', 'Maggi', 'noodles', 'Noodles', 'noodles', 'FOOD', 80, 1, 80, 0),
           ('${bSplit.billId}'::uuid, 'chinese_bhel', 'Chinese Bhel', 'snacks_chaat', 'Snacks & Chaat', 'snacks_chaat', 'FOOD', 110, 1, 110, 1);`,
      );

      const { data: p } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      assert.equal(p.member.walletBalanceInr, 2200);
      assert.equal(p.linkedActivity.totalCashPaidInr, 250);
      assert.equal(p.linkedActivity.totalUpiPaidInr, 160);
      assert.equal(p.linkedActivity.totalWalletPaidOnBillsInr, 350);
      assert.equal(p.linkedActivity.posBilledRevenueInr, 150 + 120 + 100 + 390);
      assert.ok(bCash.billNumber && bUpi.billNumber && bWal.billNumber && bSplit.billNumber);

      // Seed an unbilled active session BEFORE Admin 1 signs in so live snapshot loads it cleanly for S32
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name, customer_phone,
           start_method, business_date, token_number, token_display, wallet_member_uuid
         ) VALUES (
           'ses-m35-unbilled', '32-ps4-c', 'tv32_ps4', '32 C PS4', 'PS4', 1, 1,
           'FIXED', 60, '${tIst.act12Start}'::timestamptz, '${tIst.act12End}'::timestamptz, '${tIst.act12Start}'::timestamptz, '${tIst.act12End}'::timestamptz,
           false, 0, 'active', 'Arjun Mehta', '9877001122',
           'MANUAL', '${tIst.bizDate}'::date, 710, '#710', '${m7701Uuid}'::uuid
         );`,
      );
      globalThis.__M35_SPLIT_BILL__ = bSplit;
      globalThis.__M35_CASH_BILL__ = bCash;
      globalThis.__M35_UPI_BILL__ = bUpi;
      globalThis.__M35_WAL_BILL__ = bWal;
    });

    const splitBill = globalThis.__M35_SPLIT_BILL__;

    // Now test S29, S30, S31, S32, S33, S34, S35 INSIDE REAL MULTI-TAB CHROMIUM + PG17!!
    // Release Node Admin 1 session cleanly so single-device enforcement lets Chromium UI claim Admin 1 without conflict
    await nodeAdmin1.releaseSession();
    await new Promise((r) => setTimeout(r, 1100));
    await signInViaUi(cdp1, 'emu-admin1@rdgamezone.test', PASS_FIXTURE);
    await cdp1.waitForFn(() => Boolean(document.querySelector('#nav-dashboard')), 'Admin 1 logged into real dashboard');

    await check('S29 & S30 & S34 (POS)', 'POS Void & Reverse in UI credits Wallet +₹250 in PG17, preserves void snapshot, and idempotent/dup retry creates zero duplicate reversal', async () => {
      await cdp1.click('#nav-pos-bills');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="pos-home-view"]')), 'POS Home loaded from PG17');
      // Navigate to POS All Bills
      await cdp1.navigateSpa(`/pos/bills/${splitBill.billId}`);
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="pos-bill-detail-page"]')), 'POS Bill Detail loaded from PG17');

      // Click Void/Delete button
      await cdp1.callFn(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => /delete permanently|void & reverse|void bill/i.test(b.textContent || ''));
        if (!btn) throw new Error('Void/Delete CTA not found on POS Bill Detail');
        btn.click();
      });
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="pos-bill-delete-modal"]')), 'POS void modal');
      await cdp1.click('[data-testid="pos-delete-confirm-checkbox"]');
      await cdp1.click('[data-testid="pos-delete-confirm-btn"]');
      await cdp1.waitForFn(() => !document.querySelector('[data-testid="pos-bill-delete-modal"]'), 'POS void completed');

      // Wallet balance in PG17 MUST now be 2200 + 250 = 2450!
      const postVoidBal = Number(pgHarness.execSql(db, `SELECT balance_inr FROM public.member_wallets WHERE member_uuid = '${m7701Uuid}'::uuid;`));
      assert.equal(postVoidBal, 2450, `Expected 2450 after POS void reversal, got ${postVoidBal}`);

      // S30: Replay void with the EXACT UI p_payload & stored mutationId must be strictly idempotent; different payload OR new mutationId must fail 23505 with ZERO extra credit!
      const voidMut = pgHarness.execSql(
        db,
        `SELECT void_mutation_id FROM public.pos_bills WHERE id = '${splitBill.billId}'::uuid;`,
      );
      const { data: idemReplay, error: idemErr } = await nodeAdmin2.client.rpc('rd_pos_delete_bill', {
        p_payload: { billId: splitBill.billId, expectedVersion: 1, acknowledged: true },
        p_mutation_id: voidMut,
      });
      assert.equal(idemErr, null, idemErr?.message);
      assert.equal(idemReplay.ok, true);
      const { error: mismatchPayloadErr } = await nodeAdmin2.client.rpc('rd_pos_delete_bill', {
        p_payload: { billId: splitBill.billId, acknowledged: true, deletionReason: 'Different replay payload' },
        p_mutation_id: voidMut,
      });
      assert.ok(mismatchPayloadErr);
      assert.equal(mismatchPayloadErr.code, '23505');
      const { error: dupVoidErr } = await nodeAdmin2.client.rpc('rd_pos_delete_bill', {
        p_payload: { billId: splitBill.billId, acknowledged: true, deletionReason: 'Second void attempt' },
        p_mutation_id: 'm35-pos-dup-void',
      });
      assert.ok(dupVoidErr);
      assert.equal(dupVoidErr.code, '23505');
      assert.equal(
        Number(pgHarness.execSql(db, `SELECT count(*) FROM public.wallet_transactions WHERE pos_bill_id = '${splitBill.billId}'::uuid AND transaction_type = 'REVERSAL';`)),
        1,
      );
    });

    await check('S31 & S34 (Session Bill)', 'Admin voids finalized Session Bill SB-* via History UI against PG17', async () => {
      await cdp1.navigateSpa('/history/sessions/ses-m35-s18');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="hist-void-session-bill-btn"]')), 'History Void Session Bill CTA');
      await cdp1.click('[data-testid="hist-void-session-bill-btn"]');
      await cdp1.setInput('[data-testid="hist-void-session-bill-reason"]', 'Wrong table settled at counter');
      await cdp1.click('[data-testid="hist-void-session-bill-confirm"]');
      await cdp1.waitForFn(() => document.body.innerText.includes('Voided'), 'Session Bill Voided reflected in UI');

      const voidState = pgHarness.execSql(db, `SELECT is_voided FROM public.session_bills WHERE id = '${finalizedSbId}'::uuid;`);
      assert.equal(voidState, 't');
      // Booking food claim released cleanly (`bool || '|' || bool` renders `false|true`)
      const wasClaimed = pgHarness.execSql(db, `SELECT booking_food_claimed::text || '|' || was_booking_food_claimed::text FROM public.session_bills WHERE id = '${finalizedSbId}'::uuid;`);
      assert.equal(wasClaimed, 'false|true');
    });

    await check('S32', 'Admin deletes active unbilled session #710 via Session Detail UI and removes from PG17 active views', async () => {
      await cdp1.navigateSpa('/sessions/ses-m35-unbilled');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="session-detail-delete-unbilled-btn"]')), 'Delete Unbilled Session CTA');
      await cdp1.click('[data-testid="session-detail-delete-unbilled-btn"]');
      await cdp1.setInput('[data-testid="session-detail-delete-reason"]', 'Mistaken test setup start');
      await cdp1.click('[data-testid="session-detail-delete-confirm"]');
      await cdp1.waitForFn(() => !window.location.pathname.includes('ses-m35-unbilled'), 'navigated back after unbilled session delete');

      assert.equal(pgHarness.execSql(db, `SELECT count(*) FROM public.sessions WHERE id = 'ses-m35-unbilled';`), '0');
      assert.equal(pgHarness.execSql(db, `SELECT count(*) FROM public.session_deletion_audit WHERE session_id = 'ses-m35-unbilled';`), '1');
    });

    await check('S33', 'Page reload AND second independent Chromium tab show identical PG17-backed reconciled Member Details + mobile responsive', async () => {
      await cdp1.navigateSpa('/settings/digital-wallet');
      await cdp1.waitForFn(() => document.body.innerText.includes('Arjun Mehta'), 'Digital Members home loaded from PG17');
      await cdp1.callFn(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
        if (!row) throw new Error('RD-770001 member card missing');
        row.click();
      });
      await cdp1.waitForFn(
        () => Boolean(document.querySelector('[data-testid="dw-profile-balance"]')?.textContent?.includes('2,450')),
        'Member Profile ₹2,450 loaded from PG17',
      );
      await cdp1.click('[data-testid="dw-profile-view-bills-btn"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-member-bills-view"]')), 'Member Activity & Bills Ledger loaded');
      await cdp1.click('[data-testid="dw-ledger-tab-bookings_void"]');
      await cdp1.waitForFn(
        (posNum, sbNum) => {
          const txt = document.querySelector('[data-testid="dw-member-voided-audit-list"]')?.innerText || '';
          return txt.includes(posNum) && txt.includes(sbNum);
        },
        'Voided audit shows both POS & Session voided bills',
        15000,
        splitBill.billNumber,
        finalizedSbNum,
      );

      // Hard reload Tab 1 directly on /settings/digital-wallet
      await cdp1.reload();
      await cdp1.waitForFn(() => document.body.innerText.includes('Arjun Mehta'), 'Tab 1 reloaded cleanly');

      // Mobile viewport check
      await cdp1.setViewport(390, 844, true);
      await new Promise((r) => setTimeout(r, 150));
      const mobOverflow = await cdp1.callFn(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(mobOverflow <= 1, `Expected <=1px overflow on 390px mobile, got ${mobOverflow}px`);

      // Open Tab 2 cleanly against SAME PG17 backend & shared browser session
      const newTabRes = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(`${bridge.baseUrl}/settings/digital-wallet`)}`, { method: 'PUT' });
      const newTabJson = await newTabRes.json();
      const cdp2 = new CdpClient(newTabJson.webSocketDebuggerUrl);
      await cdp2.connect();
      cdpClients.push(cdp2);
      await cdp2.setViewport(1440, 900, false);
      await cdp2.waitForFn(() => document.body.innerText.includes('Arjun Mehta'), 'Tab 2 loaded RD-770001 from PG17');
      await cdp2.callFn(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
        row.click();
      });
      await cdp2.waitForFn(
        () => Boolean(document.querySelector('[data-testid="dw-profile-balance"]')?.textContent?.includes('2,450')),
        'Tab 2 verified ₹2,450',
      );
      const tab2Text = await cdp2.callFn(() => document.querySelector('[data-testid="dw-member-profile-view"]').innerText);
      assert.ok(!tab2Text.includes('#710'), 'Tab 2 must not render deleted unbilled session #710');
      assert.equal(cdp1.pageErrors.length, 0, `Tab 1 page errors: ${cdp1.pageErrors.join('; ')}`);
      assert.equal(cdp2.pageErrors.length, 0, `Tab 2 page errors: ${cdp2.pageErrors.join('; ')}`);
    });

    await check('S35', 'Unauthorized callers (anon & Staff 1) denied admin-only delete, void, refund & financials in PG17 (42501)', async () => {
      const checks = [
        nodeAnon.rpc('rd_delete_unbilled_session', { p_session_id: 'ses-m35-s03', p_reason: 'anon' }),
        nodeStaff1.client.rpc('rd_delete_unbilled_session', { p_session_id: 'ses-m35-s03', p_reason: 'staff' }),
        nodeStaff1.client.rpc('rd_void_session_bill', { p_bill_id: finalizedSbId, p_reason: 'staff' }),
        nodeStaff1.client.rpc('rd_pos_delete_bill', { p_payload: { billId: globalThis.__M35_CASH_BILL__.billId, acknowledged: true, deletionReason: 'staff' }, p_mutation_id: 'm35-staff-del' }),
        nodeStaff1.client.rpc('rd_pos_get_financials', { p_filter: { dateRange: 'all' } }),
      ];
      const outs = await Promise.all(checks);
      for (const r of outs) {
        assert.ok(r.error, 'Admin-only RPC must reject anon/staff');
        assert.equal(r.error.code, '42501');
      }
    });

    console.log('\n--- SECTION C: PART I INDEPENDENT SQL RECONCILIATION & CONCURRENCY INTEGRITY ---');

    // Release Chromium Admin 1 UI session and freshly authenticate nodeAdmin1 for concurrent dual-admin race checks
    await signOutViaUi(cdp1);
    await nodeAdmin1.reSignInAndClaim();

    await check('I01', 'Independent SQL reconciliation matches rd_get_wallet_member_profile across all 16 metrics for RD-770001', async () => {
      // Refresh Admin 2 token for clean SQL-vs-RPC comparison
      const { data: appProf, error: profErr } = await nodeAdmin2.client.rpc('rd_get_wallet_member_profile', { p_member_id: m7701Code });
      assert.equal(profErr, null, profErr?.message);

      const sqlRecon = JSON.parse(
        pgHarness.execSql(
          db,
          `WITH m AS (SELECT id FROM public.wallet_members WHERE member_id = '${m7701Code}'),
                w AS (SELECT balance_inr FROM public.member_wallets WHERE member_uuid = (SELECT id FROM m))
           SELECT jsonb_build_object(
             'sessionsCount', (SELECT count(*) FROM public.sessions WHERE wallet_member_uuid = (SELECT id FROM m)),
             'bookingsCount', (SELECT count(*) FROM public.bookings WHERE wallet_member_uuid = (SELECT id FROM m)),
             'activePosCount', (SELECT count(*) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = false),
             'voidedPosCount', (SELECT count(*) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = true),
             'activeSbCount', (SELECT count(*) FROM public.session_bills sb JOIN public.sessions s ON s.id = sb.session_id WHERE s.wallet_member_uuid = (SELECT id FROM m) AND sb.is_voided = false),
             'voidedSbCount', (SELECT count(*) FROM public.session_bills sb JOIN public.sessions s ON s.id = sb.session_id WHERE s.wallet_member_uuid = (SELECT id FROM m) AND sb.is_voided = true),
             'activePosTotalInr', (SELECT coalesce(sum(total_amount_inr), 0) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = false),
             'voidedPosTotalInr', (SELECT coalesce(sum(total_amount_inr), 0) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = true),
             'activeSbTotalInr', (SELECT coalesce(sum(sb.final_total_inr), 0) FROM public.session_bills sb JOIN public.sessions s ON s.id = sb.session_id WHERE s.wallet_member_uuid = (SELECT id FROM m) AND sb.is_voided = false),
             'voidedSbTotalInr', (SELECT coalesce(sum(sb.final_total_inr), 0) FROM public.session_bills sb JOIN public.sessions s ON s.id = sb.session_id WHERE s.wallet_member_uuid = (SELECT id FROM m) AND sb.is_voided = true),
             'cashPaidActivePosInr', (SELECT coalesce(sum(cash_paid_total_inr), 0) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = false),
             'upiPaidActivePosInr', (SELECT coalesce(sum(upi_paid_total_inr), 0) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = false),
             'walletPaidActivePosInr', (SELECT coalesce(sum(wallet_paid_total_inr), 0) FROM public.pos_bills WHERE wallet_member_uuid = (SELECT id FROM m) AND is_voided = false),
             'pendingFoodAmountInr', (SELECT coalesce(sum((public.rd_internal_session_food_snapshot(s)->>'foodAmountInr')::int), 0) FROM public.sessions s WHERE s.wallet_member_uuid = (SELECT id FROM m) AND s.status <> 'cancelled' AND NOT EXISTS (SELECT 1 FROM public.session_bills sb WHERE sb.session_id = s.id AND sb.is_voided = false)),
             'billedFoodAmountInr', (SELECT coalesce(sum(f.line_total_inr), 0) FROM public.pos_bill_food_items f JOIN public.pos_bills b ON b.id = f.bill_id WHERE b.wallet_member_uuid = (SELECT id FROM m) AND b.is_voided = false) + (SELECT coalesce(sum(sbi.line_total_inr), 0) FROM public.session_bill_items sbi JOIN public.session_bills sb ON sb.id = sbi.bill_id JOIN public.sessions s ON s.id = sb.session_id WHERE s.wallet_member_uuid = (SELECT id FROM m) AND sb.is_voided = false),
             'actualPlaySeconds', public.rd_internal_member_merged_play_seconds((SELECT id FROM m), null, now()),
             'todayActualPlaySeconds', public.rd_internal_member_merged_play_seconds((SELECT id FROM m), (now() AT TIME ZONE 'Asia/Kolkata')::date, now()),
             'walletClosingInr', (SELECT balance_inr FROM w),
             'walletLedgerNetInr', (SELECT coalesce(sum(CASE WHEN direction='CREDIT' THEN amount_inr ELSE -amount_inr END), 0) FROM public.wallet_transactions WHERE member_uuid = (SELECT id FROM m)),
             'walletCreditsInr', (SELECT coalesce(sum(amount_inr), 0) FROM public.wallet_transactions WHERE member_uuid = (SELECT id FROM m) AND transaction_type IN ('OPENING_CREDIT', 'TOP_UP') AND direction='CREDIT'),
             'walletDebitsInr', (SELECT coalesce(sum(amount_inr), 0) FROM public.wallet_transactions WHERE member_uuid = (SELECT id FROM m) AND transaction_type IN ('BILL_DEBIT', 'MANUAL_ADJUSTMENT') AND direction='DEBIT'),
             'walletReversalsInr', (SELECT coalesce(sum(amount_inr), 0) FROM public.wallet_transactions WHERE member_uuid = (SELECT id FROM m) AND transaction_type IN ('REVERSAL', 'REFUND') AND direction='CREDIT')
           )::text;`,
        ),
      );

      assert.equal(appProf.linkedActivity.sessionsCount, sqlRecon.sessionsCount);
      assert.equal(appProf.linkedActivity.bookingsCount, sqlRecon.bookingsCount);
      assert.equal(appProf.linkedActivity.posBillsCount, sqlRecon.activePosCount);
      assert.equal(appProf.linkedActivity.voidedPosBillsCount, sqlRecon.voidedPosCount);
      assert.equal(appProf.linkedActivity.sessionBillsCount, sqlRecon.activeSbCount);
      assert.equal(appProf.linkedActivity.voidedSessionBillsCount, sqlRecon.voidedSbCount);
      assert.equal(appProf.linkedActivity.totalBilledRevenueInr, sqlRecon.activePosTotalInr + sqlRecon.activeSbTotalInr);
      assert.equal(appProf.linkedActivity.totalCashPaidInr, sqlRecon.cashPaidActivePosInr);
      assert.equal(appProf.linkedActivity.totalUpiPaidInr, sqlRecon.upiPaidActivePosInr);
      assert.equal(appProf.linkedActivity.totalWalletPaidOnBillsInr, sqlRecon.walletPaidActivePosInr);
      assert.equal(appProf.linkedActivity.pendingFoodAmountInr, sqlRecon.pendingFoodAmountInr);
      assert.equal(appProf.linkedActivity.billedFoodAmountInr, sqlRecon.billedFoodAmountInr);
      assert.equal(appProf.linkedActivity.actualPlaySecondsTotal, sqlRecon.actualPlaySeconds);
      assert.equal(appProf.linkedActivity.todayActualPlaySeconds, sqlRecon.todayActualPlaySeconds);
      assert.equal(appProf.member.walletBalanceInr, sqlRecon.walletClosingInr);
      assert.equal(sqlRecon.walletClosingInr, sqlRecon.walletLedgerNetInr);
      assert.equal(sqlRecon.walletCreditsInr - sqlRecon.walletDebitsInr + sqlRecon.walletReversalsInr, sqlRecon.walletClosingInr);
      console.log('  [RECON] Independent SQL totals:', JSON.stringify(sqlRecon));
    });

    await check('I02', 'Parallel duplicate mutationId POS bill + wallet topup creates exactly one row & one balance change', async () => {
      const [r1, r2] = await Promise.all([
        nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
          p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
          p_initial_subtotal_inr: 100, p_extension_subtotal_inr: 0, p_cash_amount_inr: 0, p_upi_amount_inr: 0,
          p_wallet_amount_inr: 100, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'FULL_WALLET',
          p_mutation_id: 'm35-conc-dup-1', p_allow_partial_due: false, p_note: 'Conc dup', p_food_subtotal_inr: 0,
        }),
        nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
          p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
          p_initial_subtotal_inr: 100, p_extension_subtotal_inr: 0, p_cash_amount_inr: 0, p_upi_amount_inr: 0,
          p_wallet_amount_inr: 100, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'FULL_WALLET',
          p_mutation_id: 'm35-conc-dup-1', p_allow_partial_due: false, p_note: 'Conc dup', p_food_subtotal_inr: 0,
        }),
      ]);
      // Notice at DB level with same idempotency/mutation_id: either both return same billId or 2nd hits conflict — ZERO double bill!
      const cnt = Number(pgHarness.execSql(db, `SELECT count(*) FROM public.pos_bills WHERE mutation_id = 'm35-conc-dup-1';`));
      assert.equal(cnt, 1, `Expected 1 POS bill for concurrent duplicate mutation_id, got ${cnt}`);
      const balAfter = Number(pgHarness.execSql(db, `SELECT balance_inr FROM public.member_wallets WHERE member_uuid = '${m7701Uuid}'::uuid;`));
      assert.equal(balAfter, 2350);
      globalThis.__M35_CONC_BILL__ = r1.data?.billId || r2.data?.billId || pgHarness.execSql(db, `SELECT id::text FROM public.pos_bills WHERE mutation_id = 'm35-conc-dup-1';`);
    });

    await check('I03', 'Parallel concurrent void/wallet-reversal attempts issue strictly ONE reversal credit (23505 on loser)', async () => {
      const targetBillId = globalThis.__M35_CONC_BILL__;
      const [v1, v2] = await Promise.all([
        nodeAdmin1.client.rpc('rd_pos_delete_bill', { p_payload: { billId: targetBillId, acknowledged: true, deletionReason: 'Race 1' }, p_mutation_id: 'm35-race-v1' }),
        nodeAdmin2.client.rpc('rd_pos_delete_bill', { p_payload: { billId: targetBillId, acknowledged: true, deletionReason: 'Race 2' }, p_mutation_id: 'm35-race-v2' }),
      ]);
      const successes = [v1, v2].filter((r) => !r.error && r.data?.ok);
      assert.equal(successes.length, 1, 'Exactly one concurrent void must win');
      const revCnt = Number(pgHarness.execSql(db, `SELECT count(*) FROM public.wallet_transactions WHERE pos_bill_id = '${targetBillId}'::uuid AND transaction_type = 'REVERSAL';`));
      assert.equal(revCnt, 1);
      const balAfter = Number(pgHarness.execSql(db, `SELECT balance_inr FROM public.member_wallets WHERE member_uuid = '${m7701Uuid}'::uuid;`));
      assert.equal(balAfter, 2450);
    });

    await check('I04', 'Parallel concurrent member linking emits strictly ONE RECORD_LINKED audit & consistent link', async () => {
      pgHarness.execSql(
        db,
        `INSERT INTO public.sessions (
           id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
           mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
           is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display
         ) VALUES (
           'ses-m35-conclink', '32-ps4-a', 'tv32_ps4', '32 A PS4', 'PS4', 1, 1,
           'FIXED', 60, '${tIst.act5Start}'::timestamptz, '${tIst.act5End}'::timestamptz, '${tIst.act5Start}'::timestamptz, '${tIst.act5End}'::timestamptz,
           false, 0, 'active', 'Concurrent Link', 'MANUAL', '${tIst.bizDate}'::date, 711, '#711'
         );`,
      );
      const beforeAud = Number(pgHarness.execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${m7702Uuid}'::uuid AND event_type = 'RECORD_LINKED';`));
      const [lk1, lk2] = await Promise.all([
        nodeStaff1.client.rpc('rd_link_record_wallet_member', { p_record_type: 'SESSION', p_record_id: 'ses-m35-conclink', p_member_id: m7702Code }),
        nodeStaff1.client.rpc('rd_link_record_wallet_member', { p_record_type: 'SESSION', p_record_id: 'ses-m35-conclink', p_member_id: m7702Code }),
      ]);
      assert.ok(lk1.data?.ok || lk2.data?.ok);
      const afterAud = Number(pgHarness.execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${m7702Uuid}'::uuid AND event_type = 'RECORD_LINKED';`));
      assert.equal(afterAud, beforeAud + 1, 'Concurrent link must write strictly ONE audit row');
    });

    await check('I05 & I06 & I07', 'Partial failure/rollback leaves 0 dirty rows, append-only audits are immutable (42501), and RD-000001 stayed untouched', async () => {
      // Partial payment mismatch rolls back completely
      const { error: badSplitErr } = await nodeStaff1.client.rpc('rd_pos_create_bill_with_wallet', {
        p_business_date: tIst.bizDate, p_customer_name: 'Arjun Mehta', p_customer_phone: '9877001122',
        p_initial_subtotal_inr: 500, p_extension_subtotal_inr: 0, p_cash_amount_inr: 100, p_upi_amount_inr: 0,
        p_wallet_amount_inr: 50, p_wallet_member_uuid: m7701Uuid, p_payment_mode: 'PARTIAL_WALLET',
        p_mutation_id: 'm35-rollback-test', p_allow_partial_due: false, p_note: 'Bad sum', p_food_subtotal_inr: 0,
      });
      assert.ok(badSplitErr, 'Underpaid bill with allow_partial_due=false must roll back');
      assert.equal(pgHarness.execSql(db, `SELECT count(*) FROM public.pos_bills WHERE mutation_id = 'm35-rollback-test';`), '0');

      // Append-only audit immutability check
      const mutAudit = pgHarness.execSqlAllowError(db, `DELETE FROM public.session_deletion_audit;`);
      assert.equal(mutAudit.ok, false);
      assert.ok(mutAudit.sqlstate === '42501' || mutAudit.sqlstate === 'P0001');
      const mutPosDelAudit = pgHarness.execSqlAllowError(db, `DELETE FROM public.pos_bill_deletion_audit;`);
      assert.equal(mutPosDelAudit.ok, false);
      assert.ok(mutPosDelAudit.sqlstate === '42501' || mutPosDelAudit.sqlstate === 'P0001');

      // Protected RD-000001 verification
      const { data: baseAfter } = await nodeStaff1.client.rpc('rd_get_wallet_member_profile', { p_member_id: 'RD-000001' });
      assert.equal(baseAfter.member.walletBalanceInr, 1000);
      assert.equal(baseAfter.member.membershipStatus, 'ACTIVE');
    });

    console.log(`\nSummary (REAL PG17 + EMULATOR 35-SCENARIO & RECONCILIATION SUITE): ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    for (const c of cdpClients) await c.close();
    if (chromeProc) {
      try { chromeProc.kill('SIGKILL'); } catch {}
    }
    if (bridge) await bridge.close();
    for (const a of fbClientApps) await deleteClientApp(a).catch(() => {});
    await deleteAdminApp(adminApp).catch(() => {});
    if (browserUserDir) {
      await new Promise((r) => setTimeout(r, 300));
      try { fs.rmSync(browserUserDir, { recursive: true, force: true }); } catch {}
    }
    pgHarness.dropIsolatedDb(db);
  }
}

async function main() {
  if (process.argv.includes('--inside-emulator') && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    await runSuiteInsideEmulator();
    return;
  }

  const authPort = await getFreePort();
  const hubPort = await getFreePort();
  const loggingPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-m35-emu-'));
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
    const entryShimPath = path.join(tmpDir, 'run-emu.mjs');
    fs.writeFileSync(
      entryShimPath,
      `process.argv.push('--inside-emulator');\nawait import(${JSON.stringify(pathToFileURL(__filename).href)});\n`,
    );
    const isWin = process.platform === 'win32';
    const cmdShimPath = path.join(tmpDir, isWin ? 'run-emu.cmd' : 'run-emu.sh');
    fs.writeFileSync(
      cmdShimPath,
      isWin ? `@echo off\r\n"${process.execPath}" "${entryShimPath}"\r\n` : `#!/bin/sh\n"${process.execPath}" "${entryShimPath}"\n`,
      { mode: 0o755 },
    );
    const cmd = isWin ? 'cmd.exe' : 'firebase';
    const args = isWin
      ? ['/d', '/c', 'firebase', 'emulators:exec', '--only', 'auth', '--project', PROJECT_ID, 'run-emu.cmd']
      : ['emulators:exec', '--only', 'auth', '--project', PROJECT_ID, './run-emu.sh'];

    const res = spawnSync(cmd, args, {
      cwd: tmpDir,
      env: process.env,
      stdio: 'inherit',
      encoding: 'utf8',
    });
    process.exitCode = res.status ?? 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(() => {
  console.error('[REAL PG17 SUITE FATAL] Suite runner aborted with an error.');
  process.exit(1);
});
