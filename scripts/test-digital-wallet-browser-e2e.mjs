import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Could not find Chrome or Edge executable for Digital Wallet browser E2E tests.');
}

function findCssAssetFiles(distAssetsDir) {
  const files = fs.readdirSync(distAssetsDir);
  const indexCss = files.find((name) => /^index-.*\.css$/i.test(name));
  const walletCss = files.find((name) => /^digital-wallet-home-.*\.css$/i.test(name));
  if (!indexCss || !walletCss) {
    throw new Error(`Missing built CSS assets in ${distAssetsDir}. Run "npm run build" first.`);
  }
  return [path.join(distAssetsDir, indexCss), path.join(distAssetsDir, walletCss)];
}

async function buildHarnessBundle() {
  const distAssetsDir = path.join(repoRoot, 'client', 'dist', 'assets');
  const cssFiles = findCssAssetFiles(distAssetsDir);
  const cssText = cssFiles.map((filePath) => fs.readFileSync(filePath, 'utf8')).join('\n');

  const stubPlugin = {
    name: 'digital-wallet-e2e-stubs',
    setup(build) {
      build.onResolve({ filter: /\.css$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-css',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
        contents: '',
        loader: 'js',
      }));

      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => ({
        path: args.path.endsWith('firebase.ts') ? 'firebase-stub' : 'supabase-stub',
        namespace: 'e2e-mock',
      }));

      build.onResolve({ filter: /[\\/]printerService\.ts$/ }, () => ({
        path: 'printer-stub',
        namespace: 'e2e-mock',
      }));

      build.onLoad({ filter: /^supabase-stub$/, namespace: 'e2e-mock' }, () => ({
        loader: 'js',
        contents: `
          export function normalizeSupabaseUrl(v) { return String(v || '').trim().replace(/\\/rest\\/v1\\/?$/i, '').replace(/\\/+$/, ''); }
          export function isSupabaseConfigured() { return true; }
          export function getSupabaseUrl() { return 'https://qa-mock.supabase.co'; }
          export function getSupabasePublishableKey() { return 'qa-mock-anon-key'; }
          export const supabase = {
            rpc: (fnName, params) => {
              if (!window.__qaMockSupabase || typeof window.__qaMockSupabase.rpc !== 'function') {
                return Promise.resolve({ data: null, error: { message: 'QA Supabase mock not initialized' } });
              }
              return window.__qaMockSupabase.rpc(fnName, params);
            },
            from: () => ({
              select: () => ({
                eq: () => ({
                  limit: () => Promise.resolve({ data: [], error: null }),
                  maybeSingle: () => Promise.resolve({ data: null, error: null }),
                }),
              }),
            }),
            channel: () => ({
              on() { return this; },
              subscribe() { return this; },
              unsubscribe: () => Promise.resolve('ok'),
            }),
            removeChannel: () => Promise.resolve('ok'),
            storage: {
              from: () => ({
                createSignedUrl: async (path) => ({ data: { signedUrl: 'https://qa-mock.local/' + path }, error: null }),
              }),
            },
          };
        `,
      }));

      build.onLoad({ filter: /^firebase-stub$/, namespace: 'e2e-mock' }, () => ({
        loader: 'js',
        contents: `
          const mockUser = { uid: 'qa_staff_uid', email: 'staff@rdgamezone.test', displayName: 'QA Staff' };
          export const missingFirebaseConfigKeys = [];
          export const isFirebaseConfigured = true;
          export const firebaseAuth = {
            currentUser: mockUser,
            onAuthStateChanged: (cb) => { cb(mockUser); return () => {}; },
          };
          export const auth = firebaseAuth;
          export const db = null;
          export const firebaseAuthPersistenceReady = Promise.resolve();
          export const OperationType = { CREATE: 'create', UPDATE: 'update', DELETE: 'delete', LIST: 'list', GET: 'get', WRITE: 'write' };
          export function handleFirestoreError() {}
          export async function signInWithFirebaseEmailPassword() { return mockUser; }
          export async function getFirebaseIdToken() { return 'qa-mock-firebase-token'; }
          export async function getFirebaseIdTokenResult() { return { token: 'qa-mock-firebase-token', claims: { role: 'staff' } }; }
          export async function signOutFromFirebase() {}
        `,
      }));

      build.onLoad({ filter: /^printer-stub$/, namespace: 'e2e-mock' }, () => ({
        loader: 'js',
        contents: `
          export function toPrinterText(text) { return String(text || ''); }
          export function row(left, right) { return String(left || '') + ' ' + String(right || ''); }
          export function groupSessionLines() { return []; }
          export function advanceBookingLines() { return []; }
          export function bookingLines() { return []; }
          export const printerService = {
            getState: () => ({ mode: 'BROWSER', connected: true, label: 'QA Thermal Spy' }),
            subscribe: () => () => {},
            printHtml58mm: async (title, html) => {
              if (!Array.isArray(window.__qaPrintCalls)) window.__qaPrintCalls = [];
              window.__qaPrintCalls.push({ title, html, printedAt: Date.now() });
              return { ok: true, mode: 'BROWSER', message: 'Printed cleanly (QA Spy)' };
            },
          };
        `,
      }));
    },
  };

  const entrySource = `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { DigitalWalletHomeView } from './client/src/components/views/DigitalWalletHomeView.tsx';

    window.__qaPrintCalls = [];
    window.__qaWindowPrintCount = 0;
    window.print = () => { window.__qaWindowPrintCount += 1; };

    function AppHarness() {
      const [navCount] = useState(0);
      return React.createElement(DigitalWalletHomeView, {
        key: navCount,
        onNavigate: () => {},
        staffUid: 'qa_staff_uid',
      });
    }

    const rootEl = document.getElementById('root');
    if (rootEl) {
      createRoot(rootEl).render(React.createElement(AppHarness));
    }
  `;

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: repoRoot,
      sourcefile: 'dw-e2e-entry.jsx',
      loader: 'jsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    jsx: 'automatic',
    plugins: [stubPlugin],
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': JSON.stringify({
        MODE: 'production',
        VITE_ENABLE_DEV_AUTH_BYPASS: 'false',
        VITE_SUPABASE_URL: 'https://qa-mock.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'qa-mock-anon-key',
      }),
    },
  });

  const jsText = result.outputFiles[0].text;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Digital Wallet Browser E2E Harness</title>
  <style>${cssText}</style>
</head>
<body class="rd-theme-dark">
  <div id="root"></div>
  <script>${createMockSupabaseScript()}</script>
  <script>${jsText}</script>
</body>
</html>`;
}

function createMockSupabaseScript() {
  return `
  (function() {
    var now = Date.now();
    var DAY = 24 * 60 * 60 * 1000;
    var members = [
      {
        id: '11111111-1111-4111-8111-111111111001',
        memberCode: 'RD-900001',
        fullName: 'Arjun Patel',
        gamerTag: 'ArjunPS5',
        mobileNumber: '9876500001',
        email: 'arjun@rd.test',
        avatarSource: 'LIBRARY',
        avatarLibraryKey: 'neon-samurai',
        cardTheme: 'lavender',
        status: 'ACTIVE',
        balanceInr: 1200,
        expiresAtIso: new Date(now + 45 * DAY).toISOString(),
        createdAtIso: new Date(now - 30 * DAY).toISOString(),
        updatedAtIso: new Date(now - 2 * DAY).toISOString(),
        expiredAtIso: null,
        expiredLockedAmountInr: 0,
        validityMonths: 3
      },
      {
        id: '11111111-1111-4111-8111-111111111002',
        memberCode: 'RD-900002',
        fullName: 'Devika Nair',
        gamerTag: 'DevikaV',
        mobileNumber: '9876500002',
        email: 'devika@rd.test',
        avatarSource: 'LIBRARY',
        avatarLibraryKey: 'cyber-lynx',
        cardTheme: 'sage',
        status: 'BLOCKED',
        balanceInr: 800,
        expiresAtIso: new Date(now + 30 * DAY).toISOString(),
        createdAtIso: new Date(now - 20 * DAY).toISOString(),
        updatedAtIso: new Date(now - 1 * DAY).toISOString(),
        expiredAtIso: null,
        expiredLockedAmountInr: 0,
        validityMonths: 3
      },
      {
        id: '11111111-1111-4111-8111-111111111003',
        memberCode: 'RD-900003',
        fullName: 'Kabir Shah',
        gamerTag: 'KabirGG',
        mobileNumber: '9876500003',
        email: 'kabir@rd.test',
        avatarSource: 'LIBRARY',
        avatarLibraryKey: 'pixel-knight',
        cardTheme: 'soft_rose',
        status: 'EXPIRED',
        balanceInr: 0,
        expiresAtIso: new Date(now - 5 * DAY).toISOString(),
        createdAtIso: new Date(now - 100 * DAY).toISOString(),
        updatedAtIso: new Date(now - 5 * DAY).toISOString(),
        expiredAtIso: new Date(now - 5 * DAY).toISOString(),
        expiredLockedAmountInr: 450,
        validityMonths: 3
      },
      {
        id: '11111111-1111-4111-8111-111111111004',
        memberCode: 'RD-900004',
        fullName: 'Meera Iyer',
        gamerTag: 'MeeraPro',
        mobileNumber: '9876500004',
        email: 'meera@rd.test',
        avatarSource: 'LIBRARY',
        avatarLibraryKey: 'astro-wolf',
        cardTheme: 'powder_blue',
        status: 'BLOCKED',
        balanceInr: 0,
        expiresAtIso: new Date(now - 12 * DAY).toISOString(),
        createdAtIso: new Date(now - 110 * DAY).toISOString(),
        updatedAtIso: new Date(now - 12 * DAY).toISOString(),
        expiredAtIso: new Date(now - 12 * DAY).toISOString(),
        expiredLockedAmountInr: 300,
        validityMonths: 3
      }
    ];

    var transactions = [
      {
        id: 'tx-900001-1',
        memberUuid: '11111111-1111-4111-8111-111111111001',
        transactionType: 'OPENING_CREDIT',
        direction: 'CREDIT',
        sourceType: 'REGISTRATION',
        sourceId: '11111111-1111-4111-8111-111111111001',
        amountInr: 1200,
        previousBalanceInr: 0,
        resultingBalanceInr: 1200,
        paymentMethod: 'CASH',
        paymentReference: null,
        notes: 'Initial opening credit',
        createdAtIso: new Date(now - 30 * DAY).toISOString()
      },
      {
        id: 'tx-900003-exp',
        memberUuid: '11111111-1111-4111-8111-111111111003',
        transactionType: 'EXPIRY_FORFEITURE',
        direction: 'DEBIT',
        sourceType: 'EXPIRY_SWEEP',
        sourceId: '11111111-1111-4111-8111-111111111003',
        amountInr: 450,
        previousBalanceInr: 450,
        resultingBalanceInr: 0,
        paymentMethod: null,
        paymentReference: null,
        notes: 'Balance permanently locked upon membership expiry',
        createdAtIso: new Date(now - 5 * DAY).toISOString()
      }
    ];

    var audits = [
      {
        id: 'aud-exp-900003',
        memberUuid: '11111111-1111-4111-8111-111111111003',
        eventType: 'BALANCE_EXPIRED_LOCKED',
        actionType: 'BALANCE_EXPIRED_LOCKED',
        newStatus: 'EXPIRED',
        reason: 'Validity expired on 21 Dec 2026',
        createdAtIso: new Date(now - 5 * DAY).toISOString()
      }
    ];
    var renewedSet = {};
    var posBills = [
      {
        id: 'bill-900001-1',
        billNumber: 'RD-BILL-9001',
        businessDate: new Date(now - 3 * DAY).toISOString().slice(0, 10),
        customerName: 'Arjun Patel',
        customerPhone: '9876500001',
        memberId: '11111111-1111-4111-8111-111111111001',
        memberCode: 'RD-900001',
        initialSubtotalInr: 300,
        extensionSubtotalInr: 0,
        setupSubtotalInr: 300,
        foodSubtotalInr: 120,
        totalAmountInr: 420,
        paymentMode: 'WALLET',
        paymentStatus: 'PAID',
        cashAmountInr: 0,
        upiAmountInr: 0,
        walletAmountInr: 420,
        totalReceivedInr: 420,
        correctionCount: 0,
        currency: 'INR',
        pricingSnapshotAtIso: new Date(now - 3 * DAY).toISOString(),
        pricingVersion: 1,
        version: 1,
        createdBy: 'qa_staff_uid',
        createdAtIso: new Date(now - 3 * DAY).toISOString(),
        updatedBy: 'qa_staff_uid',
        updatedAtIso: new Date(now - 3 * DAY).toISOString(),
        items: [{ id: 'li-1', setupName: '65" TV • PS5', hours: 1, players: 2, lineTotalInr: 300 }],
        foodItems: [{ id: 'fi-1', itemName: 'Maggi', quantity: 2, unitPriceInr: 60, lineTotalInr: 120 }]
      }
    ];
    var historyItems = [
      {
        recordType: 'SESSION',
        recordId: 'sess-900001-1',
        referenceCode: 'TKN-12',
        billNumber: 'SB-9001',
        bookingId: null,
        sessionId: 'sess-900001-1',
        sessionBillId: 'sb-9001',
        businessDate: new Date(now - 2 * DAY).toISOString().slice(0, 10),
        tokenDisplay: '#12',
        stationLabel: '65 A PS5',
        setupTitle: '65" TV • PS5',
        customerName: 'Arjun Patel',
        gameplayAmountInr: 300,
        foodSubtotalInr: 60,
        totalAmountInr: 360,
        foodItemsCount: 1,
        plannedDurationMinutes: 60,
        actualPlayedSeconds: 3600,
        paymentMode: 'CASH',
        paymentStatus: 'BILLED',
        status: 'COMPLETED',
        occurredAtIso: new Date(now - 2 * DAY).toISOString()
      },
      {
        recordType: 'BOOKING',
        recordId: 'book-900001-1',
        referenceCode: 'BOK-21',
        billNumber: null,
        bookingId: 'book-900001-1',
        sessionId: null,
        sessionBillId: null,
        businessDate: new Date(now - 1 * DAY).toISOString().slice(0, 10),
        tokenDisplay: '#21',
        stationLabel: 'PRO PC 01',
        setupTitle: 'Pro PC 01',
        customerName: 'Arjun Patel',
        gameplayAmountInr: 0,
        foodSubtotalInr: 0,
        totalAmountInr: 200,
        foodItemsCount: 0,
        plannedDurationMinutes: 120,
        actualPlayedSeconds: null,
        paymentMode: null,
        paymentStatus: 'PAID',
        status: 'CONFIRMED',
        occurredAtIso: new Date(now - 1 * DAY).toISOString()
      }
    ];

    var nextSeq = 5;
    var txSeq = 100;
    var idempCache = {};
    window.__qaRpcCalls = [];
    window.__qaForceNextRpcError = null;

    function getEffStatus(m, expiringDays) {
      var days = expiringDays || 7;
      if (m.status === 'BLOCKED' || m.status === 'ARCHIVED') return m.status;
      var expMs = Date.parse(m.expiresAtIso);
      if (m.status === 'EXPIRED' || expMs <= Date.now()) return 'EXPIRED';
      if (expMs <= Date.now() + days * DAY) return 'EXPIRING_SOON';
      return 'ACTIVE';
    }

    function memberToJson(m) {
      var expired = m.status === 'EXPIRED' || Date.parse(m.expiresAtIso) <= Date.now();
      return {
        id: m.id,
        memberUuid: m.id,
        memberId: m.memberCode,
        fullName: m.fullName,
        gamerTag: m.gamerTag,
        mobileNumber: m.mobileNumber,
        email: m.email,
        avatarSource: m.avatarSource || 'LIBRARY',
        avatarPath: null,
        avatarLibraryKey: m.avatarLibraryKey || 'neon-samurai',
        cardTheme: m.cardTheme || 'lavender',
        membershipStatus: getEffStatus(m, 7),
        storedStatus: m.status,
        walletBalanceInr: (m.status === 'EXPIRED' || m.status === 'ARCHIVED' || expired) ? 0 : m.balanceInr,
        expiredLockedAmountInr: (m.expiredLockedAmountInr || 0) + (expired && m.balanceInr > 0 ? m.balanceInr : 0),
        expiredAt: m.expiredAtIso,
        expiredLockedAt: m.expiredAtIso,
        walletStatus: m.status === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE',
        membershipStartAt: m.createdAtIso,
        expiresAt: m.expiresAtIso,
        createdAt: m.createdAtIso,
        updatedAt: m.updatedAtIso
      };
    }

    function txToJson(tx) {
      var m = findMember(tx.memberUuid) || {};
      var txType = 'POS_BILL_DEBIT';
      var txLabel = 'Wallet Entry';
      if (tx.transactionType === 'OPENING_CREDIT' || tx.transactionType === 'TOP_UP') {
        txType = tx.paymentMethod === 'UPI' ? 'TOPUP_UPI' : 'TOPUP_CASH';
        txLabel = tx.transactionType === 'OPENING_CREDIT' ? 'Opening Balance' : 'Wallet Top-up';
      } else if (tx.transactionType === 'BILL_DEBIT') {
        txType = (tx.sourceType === 'SESSION' || tx.sourceType === 'FOOD_ORDER') ? 'SESSION_OPEN_DEBIT' : 'POS_BILL_DEBIT';
        txLabel = tx.sourceType === 'SESSION' ? 'Session Bill Payment' : 'POS Bill Payment';
      } else if (tx.transactionType === 'EXPIRY_FORFEITURE') {
        txType = 'EXPIRY_FORFEITURE';
        txLabel = 'Expired Balance Locked';
      } else if (tx.transactionType === 'MANUAL_ADJUSTMENT') {
        txType = tx.direction === 'CREDIT' ? 'ADJUSTMENT_CREDIT' : 'ADJUSTMENT_DEBIT';
        txLabel = 'Manual Adjustment';
      }
      return {
        id: tx.id,
        memberUuid: tx.memberUuid,
        memberId: m.memberCode || '',
        memberCode: m.memberCode || '',
        memberName: m.fullName || '',
        avatarSource: m.avatarSource || 'LIBRARY',
        avatarPath: null,
        avatarLibraryKey: m.avatarLibraryKey || 'neon-samurai',
        direction: tx.direction,
        transactionType: tx.transactionType,
        txType: txType,
        txLabel: txLabel,
        status: 'COMPLETED',
        amountInr: tx.amountInr,
        previousBalanceInr: tx.previousBalanceInr,
        resultingBalanceInr: tx.resultingBalanceInr,
        balanceAfterInr: tx.resultingBalanceInr,
        sourceType: tx.sourceType,
        sourceId: tx.sourceId,
        paymentMethod: tx.paymentMethod,
        paymentReference: tx.paymentReference,
        notes: tx.notes,
        createdAt: tx.createdAtIso
      };
    }

    function countsSummary() {
      var res = { all: members.length, active: 0, expiringSoon: 0, expired: 0, blocked: 0, archived: 0, walletPoolInr: 0 };
      members.forEach(function(m) {
        var eff = getEffStatus(m, 7);
        if (eff === 'ACTIVE' || eff === 'EXPIRING_SOON') res.active++;
        if (eff === 'EXPIRING_SOON') res.expiringSoon++;
        if (eff === 'EXPIRED') res.expired++;
        if (eff === 'BLOCKED') res.blocked++;
        if (eff === 'ARCHIVED') res.archived++;
        if (m.status === 'ACTIVE' && Date.parse(m.expiresAtIso) > Date.now()) {
          res.walletPoolInr += Number(m.balanceInr || 0);
        }
      });
      return res;
    }

    function ok(data) { return Promise.resolve({ data: data, error: null }); }
    function fail(msg) { return Promise.resolve({ data: null, error: { message: msg, code: 'P0001' } }); }
    function findMember(ref) { return members.find(function(m) { return m.id === ref || m.memberCode === ref; }) || null; }

    function filterMembers(searchRaw, statusRaw) {
      var search = String(searchRaw || '').trim().replace(/^@+/, '').toLowerCase();
      var digits = String(searchRaw || '').replace(/\\D/g, '');
      var statusFilter = String(statusRaw || 'ALL').trim().toUpperCase();
      return members.filter(function(m) {
        var eff = getEffStatus(m, 7);
        if (statusFilter && statusFilter !== 'ALL') {
          if (statusFilter === 'ACTIVE') {
            if (eff !== 'ACTIVE' && eff !== 'EXPIRING_SOON') return false;
          } else if (eff !== statusFilter) {
            return false;
          }
        }
        if (!search && !digits) return true;
        return (
          m.fullName.toLowerCase().indexOf(search) !== -1 ||
          (m.gamerTag || '').toLowerCase().indexOf(search) !== -1 ||
          m.memberCode.toLowerCase().indexOf(search) !== -1 ||
          (digits && m.mobileNumber.indexOf(digits) !== -1)
        );
      });
    }

    window.__qaMockSupabase = {
      rpc: function(fnName, params) {
        params = params || {};
        window.__qaRpcCalls.push({ fnName: fnName, params: JSON.parse(JSON.stringify(params)) });

        if (window.__qaForceNextRpcError && window.__qaForceNextRpcError.fn === fnName) {
          var errMsg = window.__qaForceNextRpcError.message || 'Simulated server error';
          window.__qaForceNextRpcError = null;
          return fail(errMsg);
        }

        if (fnName === 'rd_get_wallet_home_overview') {
          var c = countsSummary();
          var mLimit = Number(params.p_member_limit || 8);
          var tLimit = Number(params.p_transaction_limit || 8);
          return ok({
            ok: true,
            summary: {
              walletPoolInr: c.walletPoolInr,
              registeredCount: c.all,
              activeCount: c.active,
              expiringSoonCount: c.expiringSoon,
              expiredCount: c.expired,
              archivedCount: c.archived,
              blockedCount: c.blocked
            },
            members: members.slice(0, mLimit).map(memberToJson),
            transactions: transactions.slice(0, tLimit).map(txToJson),
            generatedAt: new Date().toISOString()
          });
        }

        if (fnName === 'rd_list_wallet_members' || fnName === 'rd_search_wallet_members') {
          var filtered = filterMembers(params.p_search || params.p_query, params.p_status || 'ALL');
          var lim = Number(params.p_limit || 24);
          var off = Number(params.p_offset || 0);
          return ok({
            members: filtered.slice(off, off + lim).map(memberToJson),
            totalCount: filtered.length,
            counts: countsSummary()
          });
        }

        if (fnName === 'rd_lookup_wallet_phone_matches') {
          var phone = String(params.p_phone || '').replace(/\\D/g, '');
          var cards = members.filter(function(m) { return m.mobileNumber === phone; }).map(memberToJson);
          return ok({
            phone: phone,
            matchingCardsCount: cards.length,
            customers: cards.length > 0 ? [{ customerId: cards[0].id, fullName: cards[0].fullName, phone: phone, cardCount: cards.length }] : [],
            cards: cards
          });
        }

        if (fnName === 'rd_get_wallet_expiry_queue') {
          var expItems = members.filter(function(m) {
            var e = getEffStatus(m, 7);
            return e === 'EXPIRED' || e === 'EXPIRING_SOON';
          }).map(memberToJson);
          var renewedList = members.filter(function(m) { return Boolean(renewedSet[m.id]); }).map(memberToJson);
          var archivedList = members.filter(function(m) { return m.status === 'ARCHIVED'; }).map(memberToJson);
          var cs = countsSummary();
          return ok({
            items: expItems,
            renewedItems: renewedList,
            archivedItems: archivedList,
            totalCount: expItems.length,
            expiringSoonCount: cs.expiringSoon,
            expiredCount: cs.expired,
            todayCount: 0,
            next7dCount: cs.expiringSoon,
            blockedCount: cs.blocked,
            archivedCount: archivedList.length,
            renewedCount: renewedList.length
          });
        }

        if (fnName === 'rd_get_wallet_member_profile') {
          var m = findMember(params.p_member_id);
          if (!m) return fail('Member card not found.');
          var memTx = transactions.filter(function(t) { return t.memberUuid === m.id; }).map(txToJson);
          var memBills = posBills.filter(function(b) { return b.memberId === m.id; });
          var memHistory = m.id === '11111111-1111-4111-8111-111111111001' ? historyItems : [];
          return ok({
            member: Object.assign({}, memberToJson(m), { sharedPhoneCardCount: 1 }),
            transactions: memTx,
            audits: audits.filter(function(a) { return a.memberUuid === m.id; }),
            bills: memBills,
            historyItems: memHistory,
            linkedActivity: {
              posBillsCount: memBills.length,
              sessionsCount: memHistory.filter(function(h) { return h.recordType === 'SESSION'; }).length,
              bookingsCount: memHistory.filter(function(h) { return h.recordType === 'BOOKING'; }).length,
              sessionBillsCount: memHistory.filter(function(h) { return Boolean(h.sessionBillId); }).length,
              gameMinutesTotal: 180,
              todayGameMinutes: 0,
              lastStationLabel: '65 A PS5',
              sessionGameplayInr: 300,
              foodOrdersCount: 2,
              foodSpentInr: 180
            }
          });
        }

        if (fnName === 'rd_get_wallet_member_history') {
          var hm = findMember(params.p_member_id);
          if (!hm) return fail('Member not found.');
          var hList = hm.id === '11111111-1111-4111-8111-111111111001' ? historyItems : [];
          return ok({ items: hList, totalCount: hList.length });
        }

        if (fnName === 'rd_register_wallet_member') {
          var payload = params.p_payload || {};
          var idem = params.p_idempotency_key || '';
          if (idem && idempCache['reg:' + idem]) {
            return ok(Object.assign({}, idempCache['reg:' + idem], { replayed: true }));
          }
          var openAmt = Number(payload.openingBalanceInr || 0);
          var payMethod = payload.openingPaymentMethod || null;
          if (openAmt > 0 && !payMethod) return fail('Payment method required for positive opening balance.');
          var code = 'RD-' + String(900000 + nextSeq);
          var uuid = '11111111-1111-4111-8111-111111111' + String(100 + nextSeq);
          nextSeq += 1;
          var nowIso = new Date().toISOString();
          var newM = {
            id: uuid,
            memberCode: code,
            fullName: payload.fullName,
            gamerTag: payload.gamerTag || '',
            mobileNumber: payload.mobileNumber,
            email: payload.email || null,
            avatarSource: payload.avatarSource || 'LIBRARY',
            avatarLibraryKey: payload.avatarLibraryKey || 'neon-samurai',
            cardTheme: 'lavender',
            status: 'ACTIVE',
            balanceInr: openAmt,
            expiresAtIso: new Date(Date.now() + Number(payload.membershipDurationMonths || 3) * 30 * DAY).toISOString(),
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            expiredAtIso: null,
            expiredLockedAmountInr: 0,
            validityMonths: Number(payload.membershipDurationMonths || 3)
          };
          members.unshift(newM);
          if (openAmt > 0) {
            txSeq += 1;
            transactions.unshift({
              id: 'tx-reg-' + txSeq,
              memberUuid: uuid,
              transactionType: 'OPENING_CREDIT',
              direction: 'CREDIT',
              sourceType: 'REGISTRATION',
              sourceId: uuid,
              amountInr: openAmt,
              previousBalanceInr: 0,
              resultingBalanceInr: openAmt,
              paymentMethod: payMethod,
              paymentReference: null,
              notes: 'Opening credit',
              createdAtIso: nowIso
            });
          }
          var regResp = { ok: true, replayed: false, member: memberToJson(newM), walletId: uuid };
          if (idem) idempCache['reg:' + idem] = regResp;
          return ok(regResp);
        }

        if (fnName === 'rd_wallet_record_topup') {
          var tm = findMember(params.p_member_uuid);
          if (!tm) return fail('Member not found.');
          if (tm.status !== 'ACTIVE' || Date.parse(tm.expiresAtIso) <= Date.now()) {
            return fail('Top-up blocked: pass is not active.');
          }
          var ref = params.p_payment_reference ? String(params.p_payment_reference).trim() : null;
          if (ref && ref.length < 4) return fail('Payment reference must be between 4 and 100 characters.');
          var amt = Number(params.p_amount_inr || 0);
          var prev = tm.balanceInr;
          tm.balanceInr = prev + amt;
          tm.updatedAtIso = new Date().toISOString();
          txSeq += 1;
          var topTxId = 'tx-top-' + txSeq;
          var createdIso = new Date().toISOString();
          transactions.unshift({
            id: topTxId,
            memberUuid: tm.id,
            transactionType: 'TOP_UP',
            direction: 'CREDIT',
            sourceType: 'MANUAL_TOP_UP',
            sourceId: topTxId,
            amountInr: amt,
            previousBalanceInr: prev,
            resultingBalanceInr: tm.balanceInr,
            paymentMethod: params.p_payment_method,
            paymentReference: ref,
            notes: params.p_notes || null,
            createdAtIso: createdIso
          });
          return ok({
            ok: true,
            replayed: false,
            transactionId: topTxId,
            memberUuid: tm.id,
            transactionType: 'TOP_UP',
            sourceType: 'MANUAL_TOP_UP',
            amountInr: amt,
            previousBalanceInr: prev,
            resultingBalanceInr: tm.balanceInr,
            balanceInr: tm.balanceInr,
            paymentMethod: params.p_payment_method,
            paymentReference: ref,
            createdAt: createdIso
          });
        }

        if (fnName === 'rd_wallet_manual_debit') {
          var md = findMember(params.p_member_id);
          if (!md) return fail('Member not found.');
          var mdStatus = String(md.status || '').toUpperCase();
          if (mdStatus === 'EXPIRED' || Date.parse(md.expiresAtIso) <= Date.now()) {
            return fail('Wallet is expired and permanently locked at ₹0.');
          }
          if (mdStatus === 'BLOCKED' || mdStatus === 'ARCHIVED' || mdStatus === 'FROZEN' || mdStatus === 'CLOSED') {
            return fail('Wallet cannot be debited while in ' + mdStatus + ' status.');
          }
          var mdAmt = Number(params.p_amount_inr || 0);
          if (!Number.isFinite(mdAmt) || mdAmt < 1) {
            return fail('Debit amount must be at least ₹1.');
          }
          if (mdAmt > md.balanceInr) return fail('Insufficient wallet balance.');
          var mdReason = String(params.p_reason || '').trim();
          if (mdReason.length < 3) {
            return fail('Manual adjustment reason is required (at least 3 characters).');
          }
          var mdPrevBal = md.balanceInr;
          md.balanceInr = mdPrevBal - mdAmt;
          md.updatedAtIso = new Date().toISOString();
          txSeq += 1;
          var mdTx = {
            id: 'tx-mded-' + txSeq,
            memberUuid: md.id,
            transactionType: 'MANUAL_ADJUSTMENT',
            direction: 'DEBIT',
            sourceType: 'MANUAL_ADJUSTMENT',
            sourceId: null,
            amountInr: mdAmt,
            previousBalanceInr: mdPrevBal,
            resultingBalanceInr: md.balanceInr,
            paymentMethod: 'ADJUSTMENT',
            paymentReference: null,
            notes: params.p_notes || mdReason,
            createdAtIso: new Date().toISOString()
          };
          transactions.unshift(mdTx);
          audits.unshift({
            id: 'aud-md-' + Date.now(),
            memberUuid: md.id,
            eventType: 'WALLET_DEDUCTION',
            actionType: 'MANUAL_ADJUSTMENT',
            reason: mdReason,
            createdAtIso: new Date().toISOString()
          });
          return ok({ ok: true, replayed: false, member: memberToJson(md), transaction: txToJson(mdTx) });
        }

        if (fnName === 'rd_deduct_wallet_member') {
          var dm = findMember(params.p_member_id);
          if (!dm) return fail('Member not found.');
          if (dm.status === 'EXPIRED' || Date.parse(dm.expiresAtIso) <= Date.now()) {
            return fail('Wallet is expired and permanently locked at ₹0.');
          }
          if (dm.status === 'BLOCKED') return fail('Wallet is blocked until restored.');
          var deductAmt = Number(params.p_amount_inr || 0);
          if (deductAmt > dm.balanceInr) return fail('Insufficient wallet balance.');
          var prevBal = dm.balanceInr;
          dm.balanceInr = prevBal - deductAmt;
          dm.updatedAtIso = new Date().toISOString();
          txSeq += 1;
          var deductTx = {
            id: 'tx-ded-' + txSeq,
            memberUuid: dm.id,
            transactionType: 'BILL_DEBIT',
            direction: 'DEBIT',
            sourceType: params.p_reason || 'POS_BILL',
            sourceId: 'src-' + txSeq,
            amountInr: deductAmt,
            previousBalanceInr: prevBal,
            resultingBalanceInr: dm.balanceInr,
            paymentMethod: 'WALLET',
            paymentReference: null,
            notes: params.p_notes || null,
            createdAtIso: new Date().toISOString()
          };
          transactions.unshift(deductTx);
          return ok({ ok: true, replayed: false, member: memberToJson(dm), transaction: txToJson(deductTx) });
        }

        if (fnName === 'rd_update_wallet_member_status') {
          var sm = findMember(params.p_member_id);
          if (!sm) return fail('Member not found.');
          var act = String(params.p_action || '').toUpperCase();
          var prevSt = sm.status;
          if (act === 'BLOCK') {
            sm.status = 'BLOCKED';
          } else if (act === 'RESTORE') {
            if (Date.parse(sm.expiresAtIso) <= Date.now()) {
              sm.expiredLockedAmountInr = (sm.expiredLockedAmountInr || 0) + sm.balanceInr;
              sm.balanceInr = 0;
              sm.status = 'EXPIRED';
              sm.expiredAtIso = new Date().toISOString();
            } else {
              sm.status = 'ACTIVE';
            }
          } else if (act === 'DEACTIVATE' || act === 'EXPIRE') {
            var lockAmt = sm.balanceInr || 0;
            if (lockAmt > 0) {
              txSeq += 1;
              transactions.unshift({
                id: 'tx-exp-' + txSeq,
                memberUuid: sm.id,
                transactionType: 'EXPIRY_FORFEITURE',
                direction: 'DEBIT',
                sourceType: 'EXPIRY_SWEEP',
                sourceId: sm.id,
                amountInr: lockAmt,
                previousBalanceInr: lockAmt,
                resultingBalanceInr: 0,
                paymentMethod: 'ADJUSTMENT',
                paymentReference: null,
                notes: params.p_reason || 'Membership expired; balance permanently locked.',
                createdAtIso: new Date().toISOString()
              });
            }
            sm.expiredLockedAmountInr = (sm.expiredLockedAmountInr || 0) + lockAmt;
            sm.balanceInr = 0;
            sm.status = 'EXPIRED';
            sm.expiredAtIso = new Date().toISOString();
          } else if (act === 'ARCHIVE') {
            sm.expiredLockedAmountInr = (sm.expiredLockedAmountInr || 0) + (sm.balanceInr || 0);
            sm.status = 'ARCHIVED';
            sm.balanceInr = 0;
          } else if (act === 'REPLACE_CARD') {
            var themes = ['lavender', 'sage', 'soft_rose', 'powder_blue', 'warm_pearl', 'muted_apricot', 'deep_plum', 'soft_mint'];
            var curIdx = themes.indexOf(sm.cardTheme || 'lavender');
            sm.cardTheme = themes[(curIdx + 1) % themes.length];
          } else {
            return fail('Invalid membership status action.');
          }
          sm.updatedAtIso = new Date().toISOString();
          audits.unshift({
            id: 'aud-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
            memberUuid: sm.id,
            eventType: act === 'REPLACE_CARD' ? 'CARD_REPLACED' : (act === 'DEACTIVATE' || act === 'EXPIRE') ? 'BALANCE_EXPIRED_LOCKED' : 'MEMBER_STATUS_CHANGED',
            actionType: act === 'REPLACE_CARD' ? 'CARD_REPLACED' : (act === 'DEACTIVATE' || act === 'EXPIRE') ? 'BALANCE_EXPIRED_LOCKED' : 'MEMBER_STATUS_CHANGED',
            previousStatus: prevSt,
            newStatus: sm.status,
            reason: params.p_reason || (act === 'REPLACE_CARD' ? 'Card theme replaced' : ''),
            createdAtIso: new Date().toISOString()
          });
          return ok({ ok: true, replayed: false, member: memberToJson(sm) });
        }

        if (fnName === 'rd_reactivate_wallet_member') {
          var rm = findMember(params.p_member_id);
          if (!rm) return fail('Member not found.');
          if (rm.status === 'BLOCKED') return fail('Blocked passes must be restored before renewal.');
          var months = Number(params.p_validity_months || 3);
          rm.status = 'ACTIVE';
          rm.balanceInr = 0;
          rm.expiresAtIso = new Date(Date.now() + months * 30 * DAY).toISOString();
          rm.validityMonths = months;
          rm.updatedAtIso = new Date().toISOString();
          renewedSet[rm.id] = true;
          audits.unshift({
            id: 'aud-' + Date.now(),
            memberUuid: rm.id,
            eventType: 'MEMBER_REACTIVATED',
            actionType: 'MEMBER_REACTIVATED',
            validityMonths: months,
            newExpiresAtIso: rm.expiresAtIso,
            reason: params.p_reason || '',
            createdAtIso: new Date().toISOString()
          });
          return ok({ ok: true, replayed: false, member: memberToJson(rm) });
        }

        if (fnName === 'rd_update_wallet_member_profile') {
          var um = findMember(params.p_member_id);
          if (!um) return fail('Member not found.');
          if (params.p_full_name) um.fullName = params.p_full_name;
          if (params.p_mobile_number) um.mobileNumber = params.p_mobile_number;
          if (params.p_gamer_tag !== undefined) um.gamerTag = params.p_gamer_tag;
          if (params.p_email !== undefined) um.email = params.p_email;
          um.updatedAtIso = new Date().toISOString();
          return ok({ ok: true, member: memberToJson(um) });
        }

        return fail('Unmocked RPC: ' + fnName);
      }
    };
  })();
  `;
}

async function startHarnessServer(html) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function launchBrowserAndConnect() {
  const executable = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-dw-e2e-'));
  const port = 9400 + Math.floor(Math.random() * 400);

  const proc = spawn(
    executable,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-dev-shm-usage',
      '--window-size=1280,800',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  let pageTarget = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await resp.json();
      pageTarget = targets.find((t) => t.type === 'page') || targets[0];
      if (pageTarget?.webSocketDebuggerUrl) break;
    } catch {
      // Wait for CDP endpoint
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill();
    throw new Error('Failed to launch headless Chrome DevTools target.');
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params?.exceptionDetails?.text || 'Page exception');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const args = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(args);
    }
  });

  const cdp = {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    async evalExpr(expression) {
      const res = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(`Browser eval threw: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
      }
      return res.result?.value;
    },
    async setViewport(width, height, isMobile = false) {
      await this.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: isMobile,
      });
    },
    async waitFor(predicateJs, label, timeoutMs = 6000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const ok = await this.evalExpr(`Boolean(${predicateJs})`);
        if (ok) return true;
        await new Promise((r) => setTimeout(r, 80));
      }
      throw new Error(`Timeout waiting for: ${label}`);
    },
    async click(selector, label) {
      await this.waitFor(`document.querySelector(${JSON.stringify(selector)})`, label || selector);
      const clicked = await this.evalExpr(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { ok: false, reason: 'missing' };
        el.scrollIntoView({ block: 'center', inline: 'center' });
        if (el.disabled) return { ok: false, reason: 'disabled' };
        el.click();
        return { ok: true };
      })()`);
      if (!clicked?.ok) {
        throw new Error(`Click failed (${selector}): ${clicked?.reason || 'unknown'}`);
      }
    },
    async setInput(selector, value) {
      await this.waitFor(`document.querySelector(${JSON.stringify(selector)})`, selector);
      await this.evalExpr(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({ block: 'center' });
        el.focus();
        const proto = Object.getPrototypeOf(el);
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        const nextVal = ${JSON.stringify(value)};
        if (desc && desc.set) desc.set.call(el, nextVal);
        else el.value = nextVal;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    },
    async getBox(selector) {
      await this.waitFor(`document.querySelector(${JSON.stringify(selector)})`, selector);
      return this.evalExpr(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
      })()`);
    },
    async dragMouse(startX, startY, endX, endY, steps = 10) {
      await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', clickCount: 1 });
      for (let i = 1; i <= steps; i += 1) {
        const x = startX + ((endX - startX) * i) / steps;
        const y = startY + ((endY - startY) * i) / steps;
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
        await new Promise((r) => setTimeout(r, 12));
      }
      await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', clickCount: 1 });
    },
    async pressEscape() {
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    },
    async saveScreenshot(filename) {
      const screenshotDir = path.join('C:', 'Users', 'RUDRA DAVE', '.gemini', 'antigravity', 'brain', '850427c2-40b0-4cc8-9f1d-505250aaa7da', 'scratch', 'dw-screenshots', 'phase9');
      fs.mkdirSync(screenshotDir, { recursive: true });
      const res = await this.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshotDir, filename), Buffer.from(res.data, 'base64'));
    },
    consoleErrors,
    pageErrors,
    close() {
      try {
        ws.close();
      } catch {}
      try {
        proc.kill();
      } catch {}
      try {
        if (process.platform === 'win32' && proc.pid) {
          execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        }
      } catch {}
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {}
    },
  };

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');
  return cdp;
}

const results = [];
async function runStep(cdp, name, fn) {
  try {
    await fn();
    results.push({ name, status: 'PASS' });
    console.log(`PASS  ${name}`);
  } catch (err) {
    try {
      const diag = await cdp.evalExpr(`({
        rpcCalls: (window.__qaRpcCalls || []).slice(-6),
        regError: document.querySelector('[data-testid="dw-reg-error"]')?.textContent || null,
        modalError: document.querySelector('[data-testid="dw-status-confirm-error"]')?.textContent || null,
        confirmError: document.querySelector('[data-testid="dw-numpad-confirm-error"]')?.textContent || null,
        bodySnippet: document.body.innerText.slice(0, 600),
        printCalls: (window.__qaPrintCalls || []).length
      })`);
      console.error('STEP FAIL DIAG:', JSON.stringify(diag, null, 2));
    } catch {}
    results.push({ name, status: 'FAIL', error: err instanceof Error ? err.stack || err.message : String(err) });
    console.error(`FAIL  ${name}\n${err instanceof Error ? err.stack || err.message : err}`);
    throw err;
  }
}

async function runSuite() {
  const html = await buildHarnessBundle();
  const { server, url } = await startHarnessServer(html);
  const cdp = await launchBrowserAndConnect();

  try {
    await cdp.setViewport(1280, 800, false);
    await cdp.send('Page.navigate', { url });
    await cdp.waitFor('document.querySelector("[data-testid=\\"digital-wallet-home-view\\"]")', 'DigitalWalletHomeView render');

    await runStep(cdp, '1. Desktop home loads seeded members cleanly with zero horizontal overflow', async () => {
      try {
        await cdp.waitFor('document.body.innerText.includes("Arjun Patel")', 'seeded members rendered');
      } catch (err) {
        const diag = await cdp.evalExpr(`({
          rpcCalls: window.__qaRpcCalls,
          bodyText: document.body.innerText,
          htmlSnippet: document.getElementById('root')?.innerHTML?.slice(0, 1500),
          printCalls: window.__qaPrintCalls
        })`);
        console.error('DIAG:', JSON.stringify({ diag, consoleErrors: cdp.consoleErrors, pageErrors: cdp.pageErrors }, null, 2));
        throw err;
      }
      const overflow = await cdp.evalExpr('document.documentElement.scrollWidth - window.innerWidth');
      assert.ok(overflow <= 1, `Expected zero desktop overflow, got ${overflow}px`);
    });

    await runStep(cdp, '2. Registration numpad ₹1,500 UPI retains form fields, executes single atomic RPC without duplicate top-up or auto-print', async () => {
      await cdp.click('#dw-nav-registration');
      await cdp.waitFor('document.querySelector("#dw-reg-fullname")', 'registration form');
      await cdp.setInput('#dw-reg-fullname', 'Rohan Kulkarni');
      await cdp.setInput('#dw-reg-username', 'RohanX');
      await cdp.setInput('#dw-reg-phone', '9876543210');
      await cdp.setInput('#dw-reg-email', 'rohan@rd.test');

      await cdp.click('[data-testid="dw-reg-open-numpad-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-initial\\"]")', 'initial numpad screen');

      // Explicit Cancel returns cleanly without mutating or losing form inputs
      await cdp.click('[data-testid="dw-numpad-cancel-btn"]');
      await cdp.waitFor('document.querySelector("#dw-reg-fullname")', 'cancel returned to registration');
      assert.equal(await cdp.evalExpr('document.querySelector("#dw-reg-fullname")?.value'), 'Rohan Kulkarni');

      await cdp.click('[data-testid="dw-reg-open-numpad-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-initial\\"]")', 'initial numpad screen reopened');

      const cashDisabledZero = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-numpad-pay-cash\\"]")?.disabled');
      const upiDisabledZero = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-numpad-pay-upi\\"]")?.disabled');
      assert.equal(cashDisabledZero, true, 'CASH method should be disabled when opening amount is ₹0');
      assert.equal(upiDisabledZero, true, 'UPI method should be disabled when opening amount is ₹0');
      await cdp.saveScreenshot('02-reg-custom-numpad.png');

      for (const k of ['1', '5', '0', '0']) {
        await cdp.click(`[data-testid="dw-numpad-key-${k}"]`);
      }
      await cdp.click('[data-testid="dw-numpad-pay-upi"]');
      await cdp.saveScreenshot('03-numpad-done-cancel.png');

      // Partial swipe (< threshold) must stay on the numpad screen without applying
      const thumbBox = await cdp.getBox('[data-testid="dw-numpad-swipe-thumb"]');
      const trackBox = await cdp.getBox('[data-testid="dw-numpad-swipe-track"]');
      await cdp.dragMouse(thumbBox.left + thumbBox.width / 2, thumbBox.top + thumbBox.height / 2, thumbBox.left + trackBox.width * 0.28, thumbBox.top + thumbBox.height / 2, 6);
      const stillOnInitialNumpad = await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-numpad-screen-initial\\"]"))');
      assert.equal(stillOnInitialNumpad, true, 'Partial swipe must not trigger opening balance apply');

      // Explicit Continue/Done button OR full swipe works cleanly
      await cdp.click('[data-testid="dw-numpad-continue-btn"]');

      await cdp.waitFor('document.querySelector("#dw-reg-fullname") && document.querySelector("[data-testid=\\"dw-reg-opening-amount-display\\"]")?.textContent?.includes("1,500")', 'returned to registration with ₹1,500');
      await cdp.saveScreenshot('01-reg-opening-amount.png');
      const retainedName = await cdp.evalExpr('document.querySelector("#dw-reg-fullname")?.value');
      const retainedPhone = await cdp.evalExpr('document.querySelector("#dw-reg-phone")?.value');
      assert.equal(retainedName, 'Rohan Kulkarni');
      assert.equal(retainedPhone, '9876543210');

      const callsBefore = await cdp.evalExpr('window.__qaRpcCalls.length');
      await cdp.click('#dw-reg-submit-btn');
      await cdp.waitFor(
        'document.querySelector("[data-testid=\\"dw-member-profile-view\\"]") && document.querySelector("[data-testid=\\"dw-profile-member-code\\"]")?.textContent?.trim() === "RD-900005"',
        'registration redirected to RD-900005 profile',
      );

      const feedback = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-feedback\\"]")?.textContent || ""');
      assert.ok(feedback.includes('Rohan Kulkarni') && feedback.includes('1,500'), `Unexpected feedback: ${feedback}`);
      const balText = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent || ""');
      assert.ok(balText.includes('1,500'), `Expected ₹1,500 balance, got ${balText}`);

      const rpcSlice = await cdp.evalExpr(`window.__qaRpcCalls.slice(${callsBefore})`);
      const regCalls = rpcSlice.filter((c) => c.fnName === 'rd_register_wallet_member');
      const topupCalls = rpcSlice.filter((c) => c.fnName === 'rd_wallet_record_topup');
      assert.equal(regCalls.length, 1, 'Expected single rd_register_wallet_member call');
      assert.equal(regCalls[0].params.p_payload.openingBalanceInr, 1500);
      assert.equal(regCalls[0].params.p_payload.openingPaymentMethod, 'UPI');
      assert.equal(topupCalls.length, 0, 'Must NOT invoke duplicate rd_wallet_record_topup after registration');

      const printCount = await cdp.evalExpr('window.__qaPrintCalls.length + window.__qaWindowPrintCount');
      assert.equal(printCount, 0, 'Zero auto-print allowed after registration');
    });

    await runStep(cdp, '3. Registration allows ₹0 zero-balance pass without Cash/UPI payment method', async () => {
      await cdp.click('#dw-nav-registration');
      await cdp.waitFor('document.querySelector("#dw-reg-fullname")', 'registration form reopened');
      await cdp.setInput('#dw-reg-fullname', 'Kiran Joshi');
      await cdp.setInput('#dw-reg-phone', '9876543211');
      const before = await cdp.evalExpr('window.__qaRpcCalls.length');
      await cdp.click('#dw-reg-submit-btn');
      await cdp.waitFor(
        'document.querySelector("[data-testid=\\"dw-member-profile-view\\"]") && document.querySelector("[data-testid=\\"dw-profile-member-code\\"]")?.textContent?.trim() === "RD-900006"',
        '₹0 registration redirected to RD-900006 profile',
      );
      const rpcSlice = await cdp.evalExpr(`window.__qaRpcCalls.slice(${before})`);
      const regCall = rpcSlice.find((c) => c.fnName === 'rd_register_wallet_member');
      assert.equal(regCall?.params?.p_payload?.openingBalanceInr ?? 0, 0);
      assert.equal(regCall?.params?.p_payload?.openingPaymentMethod ?? null, null);

      // Verify positive CASH opening balance registration is also single atomic RPC
      await cdp.click('#dw-nav-registration');
      await cdp.waitFor('document.querySelector("#dw-reg-fullname")', 'registration form reopened for CASH');
      await cdp.setInput('#dw-reg-fullname', 'Meera Nair');
      await cdp.setInput('#dw-reg-phone', '9876543212');
      await cdp.click('[data-testid="dw-reg-open-numpad-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-initial\\"]")', 'initial numpad cash');
      for (const k of ['5', '0', '0']) {
        await cdp.click(`[data-testid="dw-numpad-key-${k}"]`);
      }
      await cdp.click('[data-testid="dw-numpad-pay-cash"]');
      await cdp.click('[data-testid="dw-numpad-continue-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-reg-opening-amount-display\\"]")?.textContent?.includes("500")', 'returned with ₹500 cash');
      const beforeCash = await cdp.evalExpr('window.__qaRpcCalls.length');
      await cdp.click('#dw-reg-submit-btn');
      await cdp.waitFor(
        'document.querySelector("[data-testid=\\"dw-member-profile-view\\"]") && document.querySelector("[data-testid=\\"dw-profile-member-code\\"]")?.textContent?.trim() === "RD-900007"',
        'CASH ₹500 registration redirected to RD-900007 profile',
      );
      const cashSlice = await cdp.evalExpr(`window.__qaRpcCalls.slice(${beforeCash})`);
      assert.equal(cashSlice.filter((c) => c.fnName === 'rd_register_wallet_member').length, 1);
      assert.equal(cashSlice.find((c) => c.fnName === 'rd_register_wallet_member')?.params?.p_payload?.openingPaymentMethod, 'CASH');
      assert.equal(cashSlice.filter((c) => c.fnName === 'rd_wallet_record_topup').length, 0);
    });

    await runStep(cdp, '4. Numpad swipe rejects click, short drag, & vertical scroll; commits only full horizontal drag', async () => {
      await cdp.click('#dw-nav-members');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-directory-member-RD-900001\\"] button")', 'RD-900001 card button');
      await cdp.click('[data-testid="dw-directory-member-RD-900001"] button');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-member-profile-view\\"]")', 'profile view');

      await cdp.click('[data-testid="dw-profile-add-amount-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-add\\"]")', 'add numpad');
      await cdp.click('[data-testid="dw-numpad-key-clear"]');
      for (const k of ['5', '0', '0']) {
        await cdp.click(`[data-testid="dw-numpad-key-${k}"]`);
      }
      await cdp.click('[data-testid="dw-numpad-pay-upi"]');

      const thumb = await cdp.getBox('[data-testid="dw-numpad-swipe-thumb"]');
      const track = await cdp.getBox('[data-testid="dw-numpad-swipe-track"]');
      const sx = thumb.left + thumb.width / 2;
      const sy = thumb.top + thumb.height / 2;

      // 4a. Simple click on thumb must NOT commit
      await cdp.dragMouse(sx, sy, sx, sy, 1);
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-numpad-confirm\\"]"))'), false, 'Click must not commit swipe');

      // 4b. Short jitter move (+25px) must NOT commit
      await cdp.dragMouse(sx, sy, sx + 25, sy, 4);
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-numpad-confirm\\"]"))'), false, 'Short drag must not commit swipe');

      // 4c. Vertical scroll move (+5px X, +45px Y) must NOT commit
      await cdp.dragMouse(sx, sy, sx + 5, sy + 45, 5);
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-numpad-confirm\\"]"))'), false, 'Vertical drag must not commit swipe');

      // 4d. Deliberate full horizontal drag commits to single confirmation screen
      await cdp.dragMouse(sx, sy, track.right - 10, sy, 12);
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-confirm\\"]")', 'confirm step opened');
    });

    await runStep(cdp, '5. Confirm screen validates 1-3 char UPI ref, allows blank optional UPI ref, updates ₹1,200->₹1,900 with zero Money Added modal & zero auto-print', async () => {
      const titleColor = await cdp.evalExpr('getComputedStyle(document.querySelector("[data-testid=\\"dw-numpad-confirm-title\\"]")).color');
      assert.notEqual(titleColor, 'rgb(0, 0, 0)', 'Confirm title must not render dark invisible text');

      // Invalid short UPI ref (< 4 chars) must block locally
      await cdp.setInput('#dw-numpad-upi-ref', 'ab');
      await cdp.click('[data-testid="dw-numpad-confirm-submit-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-confirm-error\\"]")', 'short UPI ref validation error');

      // Blank UPI ref succeeds
      await cdp.setInput('#dw-numpad-upi-ref', '');
      await cdp.click('[data-testid="dw-numpad-confirm-submit-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-member-profile-view\\"]") && document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.includes("1,700")', 'returned to profile at ₹1,700');

      const moneyAddedModal = await cdp.evalExpr('document.body.innerText.includes("Money Added")');
      assert.equal(moneyAddedModal, false, 'Removed Money Added intermediate popup must not appear');

      // Cash +200 top-up -> 1,900
      await cdp.click('[data-testid="dw-profile-add-amount-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-add\\"]")', 'add numpad 2');
      await cdp.click('[data-testid="dw-numpad-key-clear"]');
      for (const k of ['2', '0', '0']) {
        await cdp.click(`[data-testid="dw-numpad-key-${k}"]`);
      }
      await cdp.click('[data-testid="dw-numpad-pay-cash"]');
      await cdp.saveScreenshot('04-add-amount-numpad.png');
      const t2 = await cdp.getBox('[data-testid="dw-numpad-swipe-thumb"]');
      const tr2 = await cdp.getBox('[data-testid="dw-numpad-swipe-track"]');
      await cdp.dragMouse(t2.left + t2.width / 2, t2.top + t2.height / 2, tr2.right - 10, t2.top + t2.height / 2, 12);
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-confirm-submit-btn\\"]")', 'cash confirm submit');
      await cdp.saveScreenshot('05-add-amount-confirm.png');
      await cdp.click('[data-testid="dw-numpad-confirm-submit-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.includes("1,900")', 'updated to ₹1,900');

      const prints = await cdp.evalExpr('window.__qaPrintCalls.length + window.__qaWindowPrintCount');
      assert.equal(prints, 0, 'Zero auto-print after UPI/Cash top-ups');
    });

    await runStep(cdp, '6. Balance eye mask renders exact "₹ ••••" without stray dot and toggles cleanly', async () => {
      assert.equal(await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.getAttribute("data-hidden")'), 'false');
      await cdp.saveScreenshot('06-updated-member-profile.png');
      await cdp.click('[data-testid="dw-profile-balance-eye-btn"]');
      const masked = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.trim()');
      assert.equal(masked, '₹ ••••');
      assert.equal(await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.getAttribute("data-hidden")'), 'true');
      await cdp.click('[data-testid="dw-profile-balance-eye-btn"]');
      const shown = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.trim()');
      assert.ok(shown?.includes('1,900'), `Expected ₹1,900 balance when unmasked, got ${shown}`);
    });

    await runStep(cdp, '7. Deduct numpad executes independent rd_wallet_manual_debit with preset/custom reason and zero auto-print or POS bills', async () => {
      await cdp.click('[data-testid="dw-profile-deduct-amount-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-deduct\\"]")', 'deduct screen');
      for (const k of ['2', '5', '0', '0']) {
        await cdp.click(`[data-testid="dw-numpad-key-${k}"]`);
      }
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-split-due-notice\\"]")', 'split due notice visible');
      await cdp.click('[data-testid="dw-numpad-key-clear"]');
      for (const k of ['3', '0', '0']) {
        await cdp.click(`[data-testid="dw-numpad-key-${k}"]`);
      }
      await cdp.click('[data-testid="dw-numpad-reason-preset-damage_fee"]');
      const t = await cdp.getBox('[data-testid="dw-numpad-swipe-thumb"]');
      const tr = await cdp.getBox('[data-testid="dw-numpad-swipe-track"]');
      await cdp.dragMouse(t.left + t.width / 2, t.top + t.height / 2, tr.right - 10, t.top + t.height / 2, 12);
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-confirm-submit-btn\\"]")', 'deduct confirm');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-debit-reason\\"]")', 'manual debit reason input');
      const presetVal = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-numpad-debit-reason\\"]")?.value');
      assert.equal(presetVal, 'Damage / Loss Fee');
      await cdp.setInput('[data-testid="dw-numpad-debit-reason"]', 'Counter Damage Fee');
      assert.equal(await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-numpad-topup-note\\"]")?.maxLength'), 200);
      await cdp.setInput('[data-testid="dw-numpad-topup-note"]', 'Desk verified damage charge');
      await cdp.saveScreenshot('07-deduct-mandatory-reason.png');
      const callsBeforeDeduct = await cdp.evalExpr('window.__qaRpcCalls.length');
      await cdp.click('[data-testid="dw-numpad-confirm-submit-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.includes("1,600")', 'deducted to ₹1,600');
      const deductCalls = await cdp.evalExpr(`window.__qaRpcCalls.slice(${callsBeforeDeduct})`);
      assert.ok(deductCalls.some((c) => c.fnName === 'rd_wallet_manual_debit' && c.params.p_reason === 'Counter Damage Fee' && c.params.p_amount_inr === 300), 'Expected rd_wallet_manual_debit call');
      assert.ok(!deductCalls.some((c) => c.fnName === 'rd_deduct_wallet_member'), 'Manual adjustment must NOT call session/POS rd_deduct_wallet_member');
      const prints = await cdp.evalExpr('window.__qaPrintCalls.length + window.__qaWindowPrintCount');
      assert.equal(prints, 0, 'Zero auto-print after deduction');
    });

    await runStep(cdp, '8. Explicit manual 58mm print icon & detail modal print work reliably (with z-index >= 1400 & crisp contrast)', async () => {
      const firstPrintSelector = '[data-testid^="dw-profile-tx-print-"]';
      const firstRowOpenSelector = '[data-testid^="dw-profile-tx-open-"]';
      await cdp.click(firstPrintSelector);
      await cdp.waitFor('window.__qaPrintCalls.length === 1', 'first explicit 58mm print');
      const print1 = await cdp.evalExpr('window.__qaPrintCalls[0]');
      assert.ok(print1.html.includes('Arjun Patel') && print1.html.includes('RD-900001'));

      await cdp.click(firstRowOpenSelector);
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-tx-detail-modal\\"]")', 'tx detail modal');
      const modalZ = await cdp.evalExpr('Number(getComputedStyle(document.querySelector("[data-testid=\\"dw-profile-tx-detail-modal\\"]").closest(".rd-dw-modal-backdrop")).zIndex)');
      assert.ok(modalZ >= 1400, `Expected modal zIndex >= 1400, got ${modalZ}`);
      await cdp.click('[data-testid="dw-profile-tx-modal-print-btn"]');
      await cdp.waitFor('window.__qaPrintCalls.length === 2', 'modal manual 58mm print');
      await cdp.pressEscape();
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-profile-tx-detail-modal\\"]")', 'Escape closes modal');
    });

    await runStep(cdp, '9. All 6 Settings lifecycle actions (BLOCK, RESTORE, REPLACE_CARD, DEACTIVATE, EXPIRE, ARCHIVE) work cleanly with Cancel & inline errors', async () => {
      // 9a. BLOCK: Cancel must not mutate; error stays inline; Confirm blocks
      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-block"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal-title\\"]")?.textContent?.includes("Confirm Membership Block")', 'block modal title');
      const zIndex = await cdp.evalExpr('Number(getComputedStyle(document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]").closest(".rd-dw-modal-backdrop")).zIndex)');
      assert.ok(zIndex >= 1400, `Expected status modal backdrop zIndex >= 1400, got ${zIndex}`);

      const callsBeforeCancel = await cdp.evalExpr('window.__qaRpcCalls.length');
      await cdp.evalExpr('Array.from(document.querySelectorAll("[data-testid=\\"dw-status-confirm-modal\\"] button")).find(b => b.textContent?.trim() === "Cancel")?.click()');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]")', 'cancel closed modal');
      assert.equal(await cdp.evalExpr(`window.__qaRpcCalls.slice(${callsBeforeCancel}).filter(c => c.fnName === "rd_update_wallet_member_status").length`), 0, 'Cancel must not call status RPC');

      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-block"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]")', 'reopen block confirm');
      await cdp.evalExpr('window.__qaForceNextRpcError = { fn: "rd_update_wallet_member_status", message: "Simulated server lock error" };');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-error\\"]")?.textContent?.includes("Simulated server lock error")', 'inline modal error shown');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]") && document.querySelector("[data-testid=\\"dw-profile-restore-btn\\"]")', 'blocked and restore CTA shown');

      // 9b. RESTORE via Settings menu keeps ₹1,600 intact
      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-restore"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal-title\\"]")?.textContent?.includes("Confirm Membership Restore")', 'restore modal title');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]") && !document.querySelector("[data-testid=\\"dw-profile-restore-btn\\"]")', 'restored to ACTIVE');
      const restoredBal = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.trim()');
      assert.ok(restoredBal?.includes('1,600'), `Expected restored balance ₹1,600, got ${restoredBal}`);

      // 9c. REPLACE_CARD preserves ₹1,600 & memberCode
      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-replace_card"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal-title\\"]")?.textContent?.includes("Confirm Card Replacement")', 'replace card modal title');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]") && document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.includes("1,600")', 'card replaced keeping ₹1,600');

      // 9d-f. Verify DEACTIVATE, EXPIRE & ARCHIVE using isolated pass RD-900007 (Meera Nair)
      await cdp.click('#dw-nav-members');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-directory-member-RD-900007\\"] button")', 'RD-900007 card');
      await cdp.click('[data-testid="dw-directory-member-RD-900007"] button');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-settings-btn\\"]")', 'RD-900007 profile');
      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-deactivate"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal-title\\"]")?.textContent?.includes("Confirm Pass Deactivation")', 'deactivate modal title');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]") && document.querySelector("[data-testid=\\"dw-profile-expired-notice\\"]")', 'deactivated -> expired notice');

      // Renew RD-900007 -> test EXPIRE -> test ARCHIVE
      await cdp.click('[data-testid="dw-profile-renew-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-profile-expired-notice\\"]")', 'RD-900007 renewed active');
      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-expire"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal-title\\"]")?.textContent?.includes("Confirm Membership Expiration")', 'expire modal title');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]") && document.querySelector("[data-testid=\\"dw-profile-expired-notice\\"]")', 'expired via Settings');

      await cdp.click('[data-testid="dw-profile-settings-btn"]');
      await cdp.click('[data-testid="dw-settings-action-archive"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-status-confirm-modal-title\\"]")?.textContent?.includes("Confirm Membership Archive")', 'archive modal title');
      await cdp.click('[data-testid="dw-status-confirm-submit-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-status-confirm-modal\\"]") && document.querySelector("[data-testid=\\"dw-profile-wallet-status-frozen\\"]")?.textContent?.includes("Closed")', 'archived shows Wallet status: Closed');
    });

    await runStep(cdp, '10. Expired pass permanently locks ₹0 spendable (Frozen), eye toggle hides only ₹0, and renewal keeps locked ₹450 unavailable', async () => {
      await cdp.click('#dw-nav-members');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-directory-member-RD-900003\\"] button")', 'expired member card button');
      await cdp.click('[data-testid="dw-directory-member-RD-900003"] button');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-expired-notice\\"]")', 'expired lock notice');
      await cdp.saveScreenshot('09-expired-member-panel.png');
      assert.equal(
        await cdp.evalExpr('document.body.innerText.includes("Manual debit of ₹300 recorded")'),
        false,
        'Stale profile flash banner from prior member must clear on navigation',
      );
      const frozenText = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-wallet-status-frozen\\"]")?.textContent || ""');
      assert.ok(/Wallet status:\s*Frozen/i.test(frozenText), `Expected Wallet status: Frozen, got: ${frozenText}`);
      const lockedText = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-locked-balance\\"]")?.textContent || ""');
      assert.ok(lockedText.includes('450'), `Expected locked expired balance ₹450 displayed, got: ${lockedText}`);
      assert.ok(await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-profile-expired-date\\"]"))'), 'Expected expiry date visible');
      assert.ok(await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-profile-expired-reason\\"]"))'), 'Expected expiry reason visible');
      assert.equal(await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-deduct-amount-btn\\"]")?.disabled'), true);
      assert.equal(await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-add-amount-btn\\"]")?.disabled'), true);

      // Eye toggle on expired pass toggles ₹0.00 <-> ₹ •••• and NEVER reveals locked ₹450
      await cdp.click('[data-testid="dw-profile-balance-eye-btn"]');
      assert.equal(await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.trim()'), '₹ ••••');
      await cdp.click('[data-testid="dw-profile-balance-eye-btn"]');
      assert.ok((await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.trim()'))?.startsWith('₹0'));

      await cdp.click('[data-testid="dw-profile-renew-btn"]');
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-profile-expired-notice\\"]")', 'renewed to active');
      const renewedBal = await cdp.evalExpr('document.querySelector("[data-testid=\\"dw-profile-balance\\"]")?.textContent?.trim()');
      assert.ok(renewedBal?.startsWith('₹0'), `Expected ₹0 balance after renewing expired pass, got ${renewedBal}`);
      await cdp.saveScreenshot('10-renewal-profile.png');
    });

    await runStep(cdp, '11. Linked Bills/Sessions/Bookings history, full Transactions print (open/topup/manual debit), Search/Expiry, & Mobile 390x844', async () => {
      await cdp.click('#dw-nav-members');
      await cdp.click('[data-testid="dw-directory-member-RD-900001"] button');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-view-bills-btn\\"]")', 'profile bills link');
      await cdp.click('[data-testid="dw-profile-view-bills-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-member-bills-list\\"]") && document.querySelector("[data-testid=\\"dw-member-linked-sessions-list\\"]")', 'linked POS bills and Session/Booking activity rendered');

      // Full Member Transactions sub-screen: explicit print icon prints 58mm without opening modal; row opens modal
      await cdp.click('#dw-back-btn');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-view-tx-btn\\"]")', 'profile tx link');
      await cdp.click('[data-testid="dw-profile-view-tx-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid^=\\"dw-tx-print-\\"]")', 'tx screen print button');
      await cdp.saveScreenshot('08-updated-tx-history.png');
      const printBeforeTxTab = await cdp.evalExpr('window.__qaPrintCalls.length');
      // Print top/latest manual debit AND opening balance entry via direct print icons
      const txPrintIds = await cdp.evalExpr('Array.from(document.querySelectorAll("[data-testid^=\\"dw-tx-print-\\"]")).map(el => el.getAttribute("data-testid"))');
      assert.ok(txPrintIds.length >= 3, 'Expected at least 3 transaction entries (opening + topups + manual debit)');
      await cdp.click(`[data-testid="${txPrintIds[0]}"]`);
      await cdp.click(`[data-testid="${txPrintIds[txPrintIds.length - 1]}"]`);
      await cdp.waitFor(`window.__qaPrintCalls.length === ${printBeforeTxTab + 2}`, 'direct 58mm print for manual debit & opening credit');
      assert.equal(await cdp.evalExpr('Boolean(document.querySelector("[data-testid=\\"dw-tx-detail-modal\\"]"))'), false, 'Print icon must not open tx detail modal');
      await cdp.click('[data-testid^="dw-tx-open-"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-tx-detail-modal\\"]")', 'tx row opens detail modal');
      await cdp.saveScreenshot('11-manual-tx-print-modal.png');
      const modalPrintBefore = await cdp.evalExpr('window.__qaPrintCalls.length');
      await cdp.click('[data-testid="dw-tx-modal-print-btn"]');
      await cdp.waitFor(`window.__qaPrintCalls.length === ${modalPrintBefore + 1}`, 'modal Print Receipt button triggers 58mm print');
      await cdp.pressEscape();
      await cdp.waitFor('!document.querySelector("[data-testid=\\"dw-tx-detail-modal\\"]")', 'Escape closes tx modal');

      await cdp.click('#dw-nav-search');
      await cdp.setInput('#dw-dedicated-search-input', '9876500001');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-search-result-RD-900001\\"]")', 'phone search match');

      await cdp.click('#dw-nav-expiry');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-expiry-tab\\"]") && document.body.innerText.includes("blocked account(s)")', 'expiry tab and blocked exclusion summary');
      await cdp.click('[data-testid="dw-expiry-filter-renewed"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-expiry-renewed-section\\"]") && document.querySelector("[data-testid=\\"dw-expiry-card-RD-900003\\"]")', 'renewed queue shows RD-900003');

      // Mobile 390x844 responsive check
      await cdp.setViewport(390, 844, true);
      await cdp.click('#dw-nav-members');
      await cdp.click('[data-testid="dw-directory-member-RD-900001"] button');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-profile-add-amount-btn\\"]")', 'mobile profile view');
      await cdp.saveScreenshot('12-mobile-profile.png');
      assert.ok(await cdp.evalExpr('document.documentElement.scrollWidth - window.innerWidth') <= 1, 'Mobile profile overflowed');

      await cdp.click('[data-testid="dw-profile-add-amount-btn"]');
      await cdp.waitFor('document.querySelector("[data-testid=\\"dw-numpad-screen-add\\"]")', 'mobile numpad');
      await cdp.saveScreenshot('13-mobile-numpad.png');
      assert.ok(await cdp.evalExpr('document.documentElement.scrollWidth - window.innerWidth') <= 1, 'Mobile numpad overflowed');
    });

    assert.equal(cdp.pageErrors.length, 0, `Unexpected browser page errors: ${cdp.pageErrors.join('; ')}`);
    assert.equal(cdp.consoleErrors.length, 0, `Unexpected console errors: ${cdp.consoleErrors.join('; ')}`);

    console.log(`\nALL ${results.filter((r) => r.status === 'PASS').length}/${results.length} DIGITAL WALLET CHROMIUM E2E SCENARIOS PASSED.`);
  } finally {
    cdp.close();
    server.close();
  }
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
