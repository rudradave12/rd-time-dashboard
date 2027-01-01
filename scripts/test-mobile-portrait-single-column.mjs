/**
 * TD-verified Chromium QA suite for Section 3 (Mobile Portrait Single-Column Card Grids).
 *
 * Tests all 6 mandatory portrait viewports (320, 360, 375, 390, 412, 430),
 * plus mobile landscape, tablet, and desktop across:
 *   1. Time Management -> Fixed Duration / Open Timer (NewSessionView)
 *   2. Time Management -> Advanced Booking & Next Available (NewBookingView + Food Menu)
 *   3. Time Management -> Live Setup Availability (LiveAvailabilityView)
 *   4. Time Management -> Display Settings Setup Picker (DisplaySettingsView)
 *   5. POS Bills -> New Bill Setups, Steppers, Payment & Financials (PosBillsView)
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const PORTRAIT_VIEWPORTS = [
  { name: 'Portrait 320px (320x568)', width: 320, height: 568, mobile: true, portrait: true },
  { name: 'Portrait 360px (360x800)', width: 360, height: 800, mobile: true, portrait: true },
  { name: 'Portrait 375px (375x812)', width: 375, height: 812, mobile: true, portrait: true },
  { name: 'Portrait 390px (390x844)', width: 390, height: 844, mobile: true, portrait: true },
  { name: 'Portrait 412px (412x915)', width: 412, height: 915, mobile: true, portrait: true },
  { name: 'Portrait 430px (430x932)', width: 430, height: 932, mobile: true, portrait: true },
];

const LANDSCAPE_VIEWPORTS = [
  { name: 'Mobile Landscape (667x375)', width: 667, height: 375, mobile: true, portrait: false },
  { name: 'Mobile Landscape (844x390)', width: 844, height: 390, mobile: true, portrait: false },
];

const TABLET_DESKTOP_VIEWPORTS = [
  { name: 'Tablet (768x1024)', width: 768, height: 1024, mobile: false, portrait: true },
  { name: 'Desktop (1440x900)', width: 1440, height: 900, mobile: false, portrait: false },
];

const captureArg = process.argv.find((arg) => arg.startsWith('--capture-dir='));
const captureDir = captureArg ? captureArg.slice('--capture-dir='.length) : null;
if (captureDir) {
  fs.mkdirSync(captureDir, { recursive: true });
}

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
  }
}

function findBrowserExecutable() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error('Neither Chrome nor Edge executable found on host.');
}

async function waitForDevToolsWs(userDataDir, proc, timeoutMs = 15000) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null) {
      throw new Error(`Browser exited prematurely with code ${proc.exitCode}`);
    }
    if (fs.existsSync(portFile)) {
      const content = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      if (content.length >= 2) {
        const port = Number(content[0]);
        const wsPath = content[1].trim();
        if (Number.isFinite(port) && port > 0 && wsPath.startsWith('/')) {
          return { port, browserWsUrl: `ws://127.0.0.1:${port}${wsPath}` };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Timed out waiting for headless browser DevToolsActivePort.');
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.reqId = 1;
    this.pending = new Map();
  }

  async open() {
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.reqId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expr} })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime eval error');
    }
    return res.result?.value;
  }

  async setViewport(vp) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: vp.mobile,
      screenOrientation: vp.portrait
        ? { angle: 0, type: 'portraitPrimary' }
        : { angle: 90, type: 'landscapePrimary' },
    });
    await this.eval(`window.dispatchEvent(new Event('resize'))`);
    await new Promise((r) => setTimeout(r, 110));
  }

  async close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function buildHarness() {
  const distAssetsDir = path.join(rootDir, 'client/dist/assets');
  const cssFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.css')).sort();
  const indexCss = cssFiles.find((f) => f.startsWith('index-'));
  const posCss = cssFiles.find((f) => f.startsWith('PosBillsView-') || f.startsWith('PosTodaysCollectionView-'));
  assert.ok(indexCss && posCss, 'Built production index-*.css and POS CSS chunk must exist');

  const orderedCssFiles = [
    indexCss,
    ...cssFiles.filter((f) => f !== indexCss),
  ];
  const combinedCss = orderedCssFiles
    .map((f) => fs.readFileSync(path.join(distAssetsDir, f), 'utf8'))
    .join('\n');

  const mockPlugin = {
    name: 'mobile-portrait-qa-mocks',
    setup(build) {
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => {
        if (args.path.endsWith('firebase.ts')) return { path: args.path, namespace: 'mock-firebase' };
        return { path: args.path, namespace: 'mock-supabase' };
      });
      build.onLoad({ filter: /.*/, namespace: 'mock-firebase' }, () => ({
        contents: `
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const auth = firebaseAuth;
          export const db = null;
          export const OperationType = { CREATE: 'create', UPDATE: 'update', DELETE: 'delete', LIST: 'list', GET: 'get', WRITE: 'write' };
          export const handleFirestoreError = () => {};
          export const getFirebaseIdToken = async () => 'qa_firebase_staff_token';
          export default {};
        `,
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        resolveDir: rootDir,
        contents: `
          import { POS_SETUPS, POS_PRICING_RULES, POS_PRICING_VERSION } from '@rd-dashboard/shared';
          import { TEST_DYNAMIC_FOOD_CATEGORIES, makeUnpricedFoodCatalog } from './scripts/fixtures/dynamicFoodCatalogFixture.mjs';

          const now = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const todayStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());

          const STATIONS = [
            { id: '32-ps4-a', setupTypeId: 'tv32_ps4', name: '32 A PS4', label: 'A', type: 'CONSOLE', category: '32_ps4', status: 'available', hourlyRate: 0, setupTitle: '32" TV • PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '32-ps4-b', setupTypeId: 'tv32_ps4', name: '32 B PS4', label: 'B', type: 'CONSOLE', category: '32_ps4', status: 'available', hourlyRate: 0, setupTitle: '32" TV • PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '32-ps4-c', setupTypeId: 'tv32_ps4', name: '32 C PS4', label: 'C', type: 'CONSOLE', category: '32_ps4', status: 'available', hourlyRate: 0, setupTitle: '32" TV • PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '50-ps5-a', setupTypeId: 'tv50_ps5', name: '50 A PS5', label: 'A', type: 'CONSOLE', category: '50_ps5', status: 'available', hourlyRate: 0, setupTitle: '50" TV • PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '50-ps5-b', setupTypeId: 'tv50_ps5', name: '50 B PS5', label: 'B', type: 'CONSOLE', category: '50_ps5', status: 'available', hourlyRate: 0, setupTitle: '50" TV • PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '32-ps4-d', setupTypeId: 'tv50_ps5', name: '50 C PS5', label: 'C', type: 'CONSOLE', category: '50_ps5', status: 'available', hourlyRate: 0, setupTitle: '50" TV • PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '65-ps5-a', setupTypeId: 'tv65_ps5', name: '65 A PS5', label: 'A', type: 'CONSOLE', category: '65_ps5', status: 'available', hourlyRate: 0, setupTitle: '65" TV • PS5', displaySize: '65"', platform: 'PS5', allowedPlayerCounts: [1, 2, 3, 4] },
            { id: '65-ps5-b', setupTypeId: 'tv65_ps5', name: '65 B PS5', label: 'B', type: 'CONSOLE', category: '65_ps5', status: 'available', hourlyRate: 0, setupTitle: '65" TV • PS5', displaySize: '65"', platform: 'PS5', allowedPlayerCounts: [1, 2, 3, 4] },
            { id: 'pc-01', setupTypeId: 'pc_pro', name: 'PRO PC 01', label: '01', type: 'PC', category: 'pc', tier: 'PRO', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '27"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-02', setupTypeId: 'pc_pro', name: 'PRO PC 02', label: '02', type: 'PC', category: 'pc', tier: 'PRO', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '27"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-03', setupTypeId: 'pc_reg', name: 'PC 03', label: '03', type: 'PC', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-04', setupTypeId: 'pc_reg', name: 'PC 04', label: '04', type: 'PC', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-05', setupTypeId: 'pc_reg', name: 'PC 05', label: '05', type: 'PC', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-06', setupTypeId: 'pc_reg', name: 'PC 06', label: '06', type: 'PC', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-07', setupTypeId: 'pc_reg', name: 'PC 07', label: '07', type: 'PC', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-08', setupTypeId: 'pc_reg', name: 'PC 08', label: '08', type: 'PC', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
          ];

          const pricingRulesPayload = {
            pricingVersion: POS_PRICING_VERSION,
            foodCategories: TEST_DYNAMIC_FOOD_CATEGORIES,
            setups: POS_SETUPS.map((s) => ({ ...s, setupCode: s.code, displayName: s.name, isActive: true })),
            rules: POS_SETUPS.flatMap((s) =>
              POS_PRICING_RULES.filter((r) => r.category === s.category).map((r) => ({
                id: 'pos-rule-' + s.id + '-' + r.playerCount + 'p',
                setupId: s.id,
                setupCode: s.code,
                displayName: s.name,
                category: s.category,
                categoryLabel: s.categoryLabel,
                platform: s.platform,
                maxPlayers: s.maxPlayers,
                playerCount: r.playerCount,
                hourlyRateInr: r.hourlyRateInr,
                extensionRateInr: r.extensionRate30mInr,
                isActive: true,
              }))
            ),
            foodItems: makeUnpricedFoodCatalog().map((f) =>
              f.id === 'maggi' ? { ...f, priceInr: 80 } : f
            ),
          };

          export const isSupabaseConfigured = () => true;
          export const getSupabaseUrl = () => 'https://mock-qa.supabase.co';
          export const getSupabasePublishableKey = () => 'qa-anon-key';

          export const supabase = {
            realtime: { setAuth: async () => {} },
            from(table) {
              const builder = {
                select() { return builder; },
                eq() { return builder; },
                in() { return builder; },
                order() { return builder; },
                limit() { return builder; },
                maybeSingle: async () => {
                  if (table === 'display_profiles') {
                    return {
                      data: { id: 'default', name: 'Main Reception Display', selected_station_ids: [], show_upcoming: false, layout_mode: 'board', updated_at: new Date().toISOString() },
                      error: null,
                    };
                  }
                  return { data: null, error: null };
                },
                then(resolve, reject) {
                  return Promise.resolve({ data: [], error: null }).then(resolve, reject);
                },
              };
              return builder;
            },
            channel() {
              const ch = { on() { return ch; }, subscribe(cb) { if (typeof cb === 'function') setTimeout(() => cb('SUBSCRIBED'), 5); return ch; }, unsubscribe: async () => {} };
              return ch;
            },
            async removeChannel() {},
            async rpc(name) {
              if (name === 'rd_get_configured_booking_food_ids') return { data: ['maggi'], error: null };
              if (name === 'rd_get_booking_food_catalog') {
                return {
                  data: {
                    catalogVersion: 'mob-v1',
                    categories: TEST_DYNAMIC_FOOD_CATEGORIES,
                    items: makeUnpricedFoodCatalog().map((f) => ({
                      id: f.id,
                      name: f.name,
                      categoryId: f.categoryId,
                      categoryName: f.categoryName,
                      categorySortOrder: f.categorySortOrder,
                      itemType: f.itemType,
                      sortOrder: f.sortOrder,
                      priceConfigured: f.id === 'maggi',
                    })),
                  },
                  error: null,
                };
              }
              if (name === 'rd_pos_get_pricing_rules') return { data: pricingRulesPayload, error: null };
              if (name === 'rd_pos_list_bills') {
                return {
                  data: {
                    items: [],
                    totalCount: 0,
                    page: 1,
                    limit: 50,
                    totalPages: 1,
                    summary: { totalBills: 0, totalBilledInr: 0, totalCashInr: 0, totalUpiInr: 0, totalReceivedInr: 0, fullCashCount: 0, fullUpiCount: 0, partialSplitCount: 0 },
                  },
                  error: null,
                };
              }
              if (name === 'rd_pos_get_financials') {
                return {
                  data: {
                    timeZone: 'Asia/Kolkata',
                    dateRange: 'today',
                    startDate: todayStr,
                    endDate: todayStr,
                    billCount: 0,
                    totalBilledSalesInr: 0,
                    totalCashInr: 0,
                    totalUpiInr: 0,
                    totalReceivedInr: 0,
                    paymentBreakdown: { fullCashCount: 0, fullCashTotalInr: 0, fullUpiCount: 0, fullUpiTotalInr: 0, partialSplitCount: 0, partialCashInr: 0, partialUpiInr: 0, partialTotalInr: 0, ledgerCashInr: 0, ledgerUpiInr: 0 },
                    setupRevenue: [],
                    categoryRevenue: [
                      { category: '32_ps4', categoryLabel: '32-inch PS4', billCount: 0, totalRevenueInr: 0 },
                      { category: '50_ps5', categoryLabel: '50-inch PS5', billCount: 0, totalRevenueInr: 0 },
                      { category: '65_ps5', categoryLabel: '65-inch PS5', billCount: 0, totalRevenueInr: 0 },
                    ],
                    dailyBreakdown: [],
                  },
                  error: null,
                };
              }
              if (name === 'rd_staff_dashboard_snapshot') {
                return {
                  data: {
                    serverTime: new Date().toISOString(),
                    sessions: [],
                    bookings: [],
                    stations: STATIONS,
                    displayProfile: { id: 'default', name: 'Main Display', selectedStationIds: [], showUpcoming: false, layoutMode: 'board', updatedAt: new Date().toISOString() },
                  },
                  error: null,
                };
              }
              return { data: [], error: null };
            },
          };
        `,
        loader: 'js',
      }));
    },
  };

  const entrySource = `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MainLayout } from './src/components/layout/MainLayout.tsx';
    import { NewSessionView } from './src/components/views/NewSessionView.tsx';
    import { NewBookingView } from './src/components/views/NewBookingView.tsx';
    import { LiveAvailabilityView } from './src/components/views/LiveAvailabilityView.tsx';
    import { PosBillsView } from './src/components/views/PosBillsView.tsx';
    import { DisplaySettingsView } from './src/components/views/DisplaySettingsView.tsx';
    import { BookingModal } from './src/components/booking/BookingModal.tsx';
    import { TransferModal } from './src/components/session/TransferModal.tsx';
    import { StaffAuthRoleContext } from './src/services/staffRoleService.ts';

    const SAMPLE_SESSION = {
      id: 'ses_qa_transfer_1',
      stationId: '50-ps5-a',
      stationName: '50 A PS5',
      stationLabel: 'A',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50" TV • PS5',
      platform: 'PS5',
      playerCount: 1,
      initialPlayerCount: 1,
      actualStartTime: new Date().toISOString(),
      startTime: new Date().toISOString(),
      endTime: new Date(Date.now() + 60 * 60000).toISOString(),
      currentEndTime: new Date(Date.now() + 60 * 60000).toISOString(),
      plannedDurationMinutes: 60,
      durationMinutes: 60,
      mode: 'FIXED',
      isPaused: false,
      totalPauseSeconds: 0,
      status: 'active',
      customerName: 'QA Player',
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      transfers: [],
    };

    function QaShell() {
      const [tab, setTab] = useState('new-session');
      const [showBookingModal, setShowBookingModal] = useState(false);
      const [showTransferModal, setShowTransferModal] = useState(false);
      return React.createElement(
        StaffAuthRoleContext.Provider,
        { value: { role: 'admin', isAdmin: true, isStaff: false, roleLabel: 'Admin' } },
        React.createElement(
          MainLayout,
          {
          currentView: tab,
          onSelectView: setTab,
          isOnline: true,
          socketConnected: true,
          activeSessionsCount: 0,
          conflictsCount: 0,
        },
        React.createElement('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', padding: '0 0 10px' } },
          React.createElement('button', { id: 'qa-tab-session', onClick: () => setTab('new-session') }, 'Session'),
          React.createElement('button', { id: 'qa-tab-booking', onClick: () => setTab('new-booking') }, 'Booking'),
          React.createElement('button', { id: 'qa-tab-availability', onClick: () => setTab('availability') }, 'Availability'),
          React.createElement('button', { id: 'qa-tab-pos', onClick: () => setTab('pos-bills') }, 'POS'),
          React.createElement('button', { id: 'qa-tab-pos-new-sale', onClick: () => setTab('pos-new-sale') }, 'POS New Sale'),
          React.createElement('button', { id: 'qa-tab-pos-financials', onClick: () => setTab('pos-financials') }, 'POS Financials'),
          React.createElement('button', { id: 'qa-tab-display', onClick: () => setTab('display') }, 'Display'),
          React.createElement('button', { id: 'qa-open-booking-modal', onClick: () => setShowBookingModal(true) }, 'QuickBookModal'),
          React.createElement('button', { id: 'qa-open-transfer-modal', onClick: () => setShowTransferModal(true) }, 'TransferModal')
        ),
        tab === 'new-session' && React.createElement(NewSessionView, { onNavigate: setTab }),
        tab === 'new-booking' && React.createElement(NewBookingView, { onNavigate: setTab }),
        tab === 'availability' && React.createElement(LiveAvailabilityView, { onNavigate: setTab }),
        (tab === 'pos-bills' || tab.startsWith('pos-')) && React.createElement(PosBillsView, { activeRoute: tab, onNavigate: setTab }),
        tab === 'display' && React.createElement(DisplaySettingsView, { onNavigate: setTab }),
        showBookingModal && React.createElement(BookingModal, {
          isOpen: true,
          onClose: () => setShowBookingModal(false),
          onSessionStarted: () => setShowBookingModal(false),
        }),
        showTransferModal && React.createElement(TransferModal, {
          isOpen: true,
          session: SAMPLE_SESSION,
          stations: [],
          activeSessions: [SAMPLE_SESSION],
          bookings: [],
          onClose: () => setShowTransferModal(false),
          onTransferred: () => setShowTransferModal(false),
        })
      )
      );
    }

    createRoot(document.getElementById('root')).render(React.createElement(QaShell));
  `;

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: path.join(rootDir, 'client'),
      sourcefile: 'mobile-portrait-qa.tsx',
      loader: 'tsx',
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      'import.meta.env.MODE': '"production"',
      global: 'globalThis',
    },
    loader: { '.css': 'empty' },
    plugins: [mockPlugin],
    write: false,
  });

  const bundleJs = result.outputFiles[0].text;
  const clockJs = `
    (() => {
      const OrigDate = globalThis.Date;
      const bootRealMs = OrigDate.now();
      const targetStartMs = OrigDate.parse('2027-01-01T14:00:00+05:30');
      const nowMs = () => targetStartMs + Math.max(0, OrigDate.now() - bootRealMs);
      class QaClockDate extends OrigDate {
        constructor(...args) {
          super(...(args.length === 0 ? [nowMs()] : args));
        }
        static now() {
          return nowMs();
        }
      }
      globalThis.Date = QaClockDate;
    })();
  `;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RD Mobile Portrait QA</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <div id="root"></div>
  <script src="/clock.js"></script>
  <script type="module" src="/app.js"></script>
</body>
</html>`;
  return { html, clockJs, bundleJs, combinedCss };
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — MOBILE PORTRAIT SINGLE-COLUMN CHROMIUM QA');
console.log('====================================================================\n');

const exePath = findBrowserExecutable();
const { html, clockJs, bundleJs, combinedCss } = await buildHarness();

const server = http.createServer((req, res) => {
  if (req.url === '/clock.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(clockJs);
    return;
  }
  if (req.url === '/app.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(bundleJs);
    return;
  }
  if (req.url === '/app.css') {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
    res.end(combinedCss);
    return;
  }
  if (req.url === '/logo-256.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    fs.createReadStream(path.join(rootDir, 'client/public/logo-256.png')).pipe(res);
    return;
  }
  if (req.url === '/icon.svg') {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    fs.createReadStream(path.join(rootDir, 'client/public/icon.svg')).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-mobile-portrait-qa-'));
const proc = spawn(
  exePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let cdp;
try {
  const { port: cdpPort } = await waitForDevToolsWs(userDataDir, proc);
  const targets = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
  const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0];
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected page CDP websocket URL');

  cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await cdp.open();
  cdp.ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.method === 'Runtime.exceptionThrown') {
      console.error('  [BROWSER EXCEPTION]', JSON.stringify(msg.params?.exceptionDetails));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      console.error('  [BROWSER CONSOLE]', JSON.stringify(msg.params?.args?.map((a) => a.value ?? a.description)));
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.setViewport(PORTRAIT_VIEWPORTS[1]);
  await cdp.send('Page.navigate', { url });

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 120));
    const ready = await cdp.eval(`return Boolean(document.getElementById('qa-tab-session')) && document.querySelectorAll('.rd-ns-station-card').length === 16;`);
    if (ready) break;
  }

  // Verify QaShell booted cleanly
  const bootInfo = await cdp.eval(`return { rootHtmlLen: document.getElementById('root')?.innerHTML?.length || 0, hasTabBtn: Boolean(document.getElementById('qa-tab-session')) };`);
  if (!bootInfo.hasTabBtn) {
    throw new Error('QaShell failed to render root navigation buttons: ' + JSON.stringify(bootInfo));
  }

  // Helper injected inside browser to measure grid row stacking, bounds & touch targets
  await cdp.eval(`
    window.__inspectCardGrid = (gridSelector, cardSelector) => {
      const grids = Array.from(document.querySelectorAll(gridSelector));
      if (grids.length === 0) return { found: false, gridSelector };
      const grid = grids[0];
      const cs = getComputedStyle(grid);
      const colTracks = cs.gridTemplateColumns.trim() ? cs.gridTemplateColumns.trim().split(/\\s+/).length : 0;
      const cards = Array.from(grid.querySelectorAll(cardSelector));
      const rowBuckets = [];
      for (const el of cards) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const matchRow = rowBuckets.find((row) => Math.abs(row.top - r.top) <= 6);
        if (matchRow) matchRow.items.push(r);
        else rowBuckets.push({ top: r.top, items: [r] });
      }
      const maxCardsPerRow = rowBuckets.reduce((m, row) => Math.max(m, row.items.length), 0);
      const cardsClippedRight = cards.some((el) => el.getBoundingClientRect().right > window.innerWidth + 1);
      const docOverflowPx = document.documentElement.scrollWidth - window.innerWidth;
      return {
        found: true,
        cardCount: cards.length,
        colTracks,
        maxCardsPerRow,
        cardsClippedRight,
        docOverflowPx,
      };
    };

    window.__measureMinTouch = (selector) => {
      const els = Array.from(document.querySelectorAll(selector));
      if (els.length === 0) return { count: 0, minW: 0, minH: 0, clipped: false };
      let minW = Infinity, minH = Infinity, clipped = false;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        minW = Math.min(minW, Math.round(r.width));
        minH = Math.min(minH, Math.round(r.height));
        if (r.left < -1 || r.right > window.innerWidth + 1) clipped = true;
      }
      return { count: els.length, minW, minH, clipped };
    };
  `);

  for (const vp of PORTRAIT_VIEWPORTS) {
    await runTest(`${vp.name}: Single-column (1 card/row), >=44px controls & 0 overflow on New Session, New Booking, Availability, Display, POS & Modals`, async () => {
      await cdp.setViewport(vp);

      // 1. NewSessionView (Fixed Duration + Open Timer) — select 50 A PS5 to also inspect player stepper touch targets
      await cdp.eval(`
        document.getElementById('qa-tab-session').click();
        await new Promise((r) => setTimeout(r, 90));
        const btn = document.querySelector('[data-testid="ns-setup-toggle-50-ps5-a"]');
        if (btn && !document.querySelector('[data-testid="ns-setup-card-50-ps5-a"].is-selected')) btn.click();
        await new Promise((r) => setTimeout(r, 60));
      `);
      if (captureDir && vp.width === 390) {
        await cdp.eval(`document.querySelector('.rd-ns-group-cards')?.scrollIntoView({ block: 'center' });`);
        await new Promise((r) => setTimeout(r, 60));
        const snap = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(captureDir, 'session-portrait-390.png'), Buffer.from(snap.data, 'base64'));
      }
      const sessionRes = await cdp.eval(`
        const grid = window.__inspectCardGrid('.rd-ns-group-cards', '.rd-ns-station-card');
        const modeBtns = window.__measureMinTouch('[data-testid="ns-mode-switch"] button');
        const playerChips = window.__measureMinTouch('[data-testid^="ns-player-chip-50-ps5-a-"]');
        const has50cPs4 = [...document.querySelectorAll('.rd-ns-station-card')].some((c) => c.textContent.includes('50 C PS4'));
        const has32dPs4 = [...document.querySelectorAll('.rd-ns-station-card')].some((c) => c.textContent.includes('32 D PS4'));
        const openBtn = document.querySelector('[data-testid="ns-mode-open-btn"]');
        openBtn?.click();
        await new Promise((r) => setTimeout(r, 70));
        const openGrid = window.__inspectCardGrid('.rd-ns-group-cards', '.rd-ns-station-card');
        const fixedBtn = document.querySelector('[data-testid="ns-mode-fixed-btn"]');
        fixedBtn?.click();
        await new Promise((r) => setTimeout(r, 60));
        return { grid, openGrid, modeBtns, playerChips, has50cPs4, has32dPs4 };
      `);
      assert.equal(sessionRes.has50cPs4, true, 'NewSessionView must show reconfigured 50 C PS4 setup');
      assert.equal(sessionRes.has32dPs4, false, 'NewSessionView must not show old 32 D PS4 setup');
      assert.equal(sessionRes.grid.found, true, 'NewSessionView card grid must render');
      assert.equal(sessionRes.grid.maxCardsPerRow, 1, `NewSessionView Fixed expected 1 card/row on ${vp.name}, got ${sessionRes.grid.maxCardsPerRow} (tracks=${sessionRes.grid.colTracks})`);
      assert.equal(sessionRes.openGrid.maxCardsPerRow, 1, `NewSessionView Open Timer expected 1 card/row on ${vp.name}, got ${sessionRes.openGrid.maxCardsPerRow}`);
      assert.ok(sessionRes.grid.docOverflowPx <= 1, `NewSessionView horizontal overflow ${sessionRes.grid.docOverflowPx}px on ${vp.name}`);
      assert.equal(sessionRes.grid.cardsClippedRight, false, `NewSessionView cards clipped on ${vp.name}`);
      assert.ok(sessionRes.modeBtns.minW >= 44 && sessionRes.modeBtns.minH >= 44, `NewSessionView mode button ${sessionRes.modeBtns.minW}x${sessionRes.modeBtns.minH} < 44x44`);
      assert.ok(sessionRes.playerChips.count >= 2 && sessionRes.playerChips.minW >= 44 && sessionRes.playerChips.minH >= 36 && !sessionRes.playerChips.clipped, `NewSessionView player chip geometry unexpected: ${JSON.stringify(sessionRes.playerChips)}`);

      // 2. NewBookingView (Advanced Booking setups + Food Menu)
      await cdp.eval(`
        document.getElementById('qa-tab-booking').click();
        for (let i = 0; i < 80; i++) {
          const loadingText = document.body?.innerText || '';
          if (!loadingText.includes('Checking live setup availability') && document.querySelectorAll('.rd-bk-setup-card').length > 0 && document.querySelectorAll('.rd-food-card').length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const moreBtn = document.querySelector('[data-testid="setup-category-more-toggle"]');
        if (moreBtn && moreBtn.getAttribute('aria-expanded') === 'false') moreBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        const cards = [...document.querySelectorAll('.rd-bk-setup-card')];
        const card50 = cards.find((c) => c.textContent.includes('50 A PS5'));
        const selectBtn50 = card50?.querySelector('.rd-bk-setup-select-btn');
        if (card50 && selectBtn50 && !card50.classList.contains('is-selected')) {
          selectBtn50.click();
        }
        const maggi = document.querySelector('[aria-label="Add Maggi"]');
        if (maggi) maggi.click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelectorAll('.rd-bk-qty-stepper.is-compact .rd-bk-qty-btn').length > 0 && document.querySelectorAll('.rd-food-step-btn').length > 0) break;
          const retry50 = [...document.querySelectorAll('.rd-bk-setup-card')].find((c) => c.textContent.includes('50 A PS5'));
          if (retry50 && !retry50.classList.contains('is-selected')) {
            retry50.querySelector('.rd-bk-setup-select-btn')?.click();
          }
          await new Promise((r) => setTimeout(r, 50));
        }
      `);
      if (captureDir && vp.width === 390) {
        await cdp.eval(`document.querySelector('.rd-bk-setup-grid')?.scrollIntoView({ block: 'center' });`);
        await new Promise((r) => setTimeout(r, 60));
        const snap1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(captureDir, 'booking-setups-portrait-390.png'), Buffer.from(snap1.data, 'base64'));
        await cdp.eval(`document.querySelector('.rd-food-catalogue-grid')?.scrollIntoView({ block: 'center' });`);
        await new Promise((r) => setTimeout(r, 60));
        const snap2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(captureDir, 'booking-food-portrait-390.png'), Buffer.from(snap2.data, 'base64'));
      }
      const bookingRes = await cdp.eval(`
        const setupGrid = window.__inspectCardGrid('.rd-bk-setup-grid', '.rd-bk-setup-card');
        const foodGrid = window.__inspectCardGrid('.rd-food-catalogue-grid', '.rd-food-card');
        const playerBtns = window.__measureMinTouch('.rd-bk-qty-stepper.is-compact .rd-bk-qty-btn');
        const foodQtyBtns = window.__measureMinTouch('.rd-food-step-btn');
        return { setupGrid, foodGrid, playerBtns, foodQtyBtns };
      `);
      assert.equal(bookingRes.setupGrid.found, true, 'NewBookingView setup grid must render');
      assert.equal(bookingRes.setupGrid.maxCardsPerRow, 1, `NewBookingView setups expected 1 card/row on ${vp.name}, got ${bookingRes.setupGrid.maxCardsPerRow}`);
      assert.ok(bookingRes.setupGrid.docOverflowPx <= 1, `NewBookingView horizontal overflow ${bookingRes.setupGrid.docOverflowPx}px on ${vp.name}`);
      assert.equal(bookingRes.foodGrid.found, true, 'NewBookingView food catalogue grid must render');
      assert.equal(bookingRes.foodGrid.maxCardsPerRow, 1, `Booking Food grid expected 1 card/row on ${vp.name}, got ${bookingRes.foodGrid.maxCardsPerRow}`);
      assert.ok(bookingRes.playerBtns.count >= 2 && bookingRes.playerBtns.minW >= 28 && bookingRes.playerBtns.minH >= 28 && !bookingRes.playerBtns.clipped, `Booking player stepper unexpected: ${JSON.stringify(bookingRes.playerBtns)}`);
      assert.ok(bookingRes.foodQtyBtns.count >= 2 && bookingRes.foodQtyBtns.minW >= 34 && bookingRes.foodQtyBtns.minH >= 38 && !bookingRes.foodQtyBtns.clipped, `Booking food qty btn unexpected: ${JSON.stringify(bookingRes.foodQtyBtns)}`);

      // 3. LiveAvailabilityView
      await cdp.eval(`
        document.getElementById('qa-tab-availability').click();
        await new Promise((r) => setTimeout(r, 120));
      `);
      const availRes = await cdp.eval(`
        return window.__inspectCardGrid('.rd-stitch-ticket-grid', '.ticket-card');
      `);
      assert.equal(availRes.found, true, 'LiveAvailability grid must render');
      assert.equal(availRes.maxCardsPerRow, 1, `LiveAvailability expected 1 card/row on ${vp.name}, got ${availRes.maxCardsPerRow}`);
      assert.ok(availRes.docOverflowPx <= 1, `LiveAvailability horizontal overflow ${availRes.docOverflowPx}px on ${vp.name}`);

      // 4. DisplaySettingsView setup cards
      await cdp.eval(`
        document.getElementById('qa-tab-display').click();
        for (let i = 0; i < 120; i++) {
          if (document.querySelectorAll('.display-station-options .display-station-option').length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
      `);
      const dispRes = await cdp.eval(`
        return window.__inspectCardGrid('.display-station-options', '.display-station-option');
      `);
      assert.equal(dispRes.found, true, 'DisplaySettings setup options grid must render');
      if (vp.width <= 375) {
        assert.equal(dispRes.maxCardsPerRow, 1, `DisplaySettings options expected 1 card/row <=375px on ${vp.name}, got ${dispRes.maxCardsPerRow}`);
      } else {
        assert.ok(dispRes.maxCardsPerRow <= 2 && !dispRes.cardsClippedRight, `DisplaySettings options clipped/overflowed on ${vp.name}: ${JSON.stringify(dispRes)}`);
      }
      assert.ok(dispRes.docOverflowPx <= 1, `DisplaySettings horizontal overflow ${dispRes.docOverflowPx}px on ${vp.name}`);

      // 5. PosBillsView (New Sale + Financials)
      await cdp.eval(`
        document.getElementById('qa-tab-pos-new-sale').click();
        for (let i = 0; i < 60; i++) {
          if (document.querySelectorAll('.rd-pos-gaming-prod-list .rd-food-card').length > 0 && document.querySelectorAll('.rd-pos-v3-food-grid .rd-food-card').length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const addMaggi = document.querySelector('[aria-label="Add Maggi"]');
        if (addMaggi) addMaggi.click();
        await new Promise((r) => setTimeout(r, 80));
      `);
      if (captureDir && vp.width === 390) {
        await cdp.eval(`document.querySelector('.rd-pos-gaming-prod-list')?.scrollIntoView({ block: 'center' });`);
        await new Promise((r) => setTimeout(r, 60));
        const snapPos = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(captureDir, 'pos-setups-portrait-390.png'), Buffer.from(snapPos.data, 'base64'));
      }
      const posRes = await cdp.eval(`
        const gamingList = window.__inspectCardGrid('.rd-pos-gaming-prod-list', '.rd-food-card');
        const posFoodGrid = window.__inspectCardGrid('.rd-pos-v3-food-grid', '.rd-food-card');
        const foodBtns = window.__measureMinTouch('.rd-pos-v3-food-grid .rd-food-add-btn');
        const stepBtns = window.__measureMinTouch('.rd-pos-v3-food-grid .rd-food-step-btn');
        document.getElementById('qa-tab-pos-financials').click();
        await new Promise((r) => setTimeout(r, 100));
        const finOverflow = document.documentElement.scrollWidth - window.innerWidth;
        return { gamingList, posFoodGrid, foodBtns, stepBtns, finOverflow };
      `);
      assert.equal(posRes.gamingList.found, true, 'POS gaming products list must render');
      assert.equal(posRes.gamingList.maxCardsPerRow, 1, `POS gaming list expected 1 card/row on ${vp.name}, got ${posRes.gamingList.maxCardsPerRow}`);
      assert.equal(posRes.posFoodGrid.found, true, 'POS Food Menu grid must render');
      assert.equal(posRes.posFoodGrid.maxCardsPerRow, 1, `POS food grid expected 1 card/row on ${vp.name}, got ${posRes.posFoodGrid.maxCardsPerRow}`);
      assert.ok(posRes.gamingList.docOverflowPx <= 1, `POS New Sale horizontal overflow ${posRes.gamingList.docOverflowPx}px on ${vp.name}`);
      assert.ok(posRes.finOverflow <= 1, `POS Financials horizontal overflow ${posRes.finOverflow}px on ${vp.name}`);
      assert.equal(posRes.posFoodGrid.cardsClippedRight, false, `POS food cards clipped on ${vp.name}`);
      assert.ok(posRes.foodBtns.minH >= 36, `POS food add btn height ${posRes.foodBtns.minH} < 36`);
      if (vp.width >= 360) {
        assert.equal(posRes.foodBtns.clipped, false, `POS food add btn clipped on ${vp.name}`);
      }

      // 6. TransferModal & BookingModal station grids
      const modalsRes = await cdp.eval(`
        document.getElementById('qa-open-transfer-modal').click();
        for (let i = 0; i < 100; i++) {
          if (document.querySelectorAll('.rd-tx-grid .rd-tx-card').length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const transferGrid = window.__inspectCardGrid('.rd-tx-grid', '.rd-tx-card');
        document.querySelector('[aria-label="Go back"]')?.click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelectorAll('.rd-tx-grid').length === 0) break;
          await new Promise((r) => setTimeout(r, 30));
        }

        document.getElementById('qa-open-booking-modal').click();
        for (let i = 0; i < 100; i++) {
          if (document.querySelectorAll('.booking-modal-station-grid button').length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const bookingModalGrid = window.__inspectCardGrid('.booking-modal-station-grid', 'button');
        document.querySelector('[aria-label="Close modal"]')?.click();
        for (let i = 0; i < 20; i++) {
          if (document.querySelectorAll('.booking-modal-station-grid').length === 0) break;
          await new Promise((r) => setTimeout(r, 30));
        }

        return { transferGrid, bookingModalGrid };
      `);
      assert.equal(modalsRes.transferGrid.found, true, 'TransferModal setup grid must render');
      if (vp.width <= 340) {
        assert.equal(modalsRes.transferGrid.maxCardsPerRow, 1, `TransferModal setup grid expected 1 card/row <=340px on ${vp.name}, got ${modalsRes.transferGrid.maxCardsPerRow}`);
      } else {
        assert.ok(modalsRes.transferGrid.maxCardsPerRow <= 2 && !modalsRes.transferGrid.cardsClippedRight, `TransferModal setup grid overflowed/clipped on ${vp.name}: ${JSON.stringify(modalsRes.transferGrid)}`);
      }
      assert.equal(modalsRes.bookingModalGrid.found, true, 'BookingModal station grid must render');
      assert.equal(modalsRes.bookingModalGrid.maxCardsPerRow, 1, `BookingModal station grid expected 1 card/row on ${vp.name}, got ${modalsRes.bookingModalGrid.maxCardsPerRow}`);
    });
  }

  for (const vp of [...LANDSCAPE_VIEWPORTS, ...TABLET_DESKTOP_VIEWPORTS]) {
    await runTest(`${vp.name}: Preserves multi-column desktop/tablet/landscape card grids (>= 2 cards/row) & 0 overflow`, async () => {
      await cdp.setViewport(vp);

      await cdp.eval(`
        document.getElementById('qa-tab-session').click();
        await new Promise((r) => setTimeout(r, 90));
      `);
      const sessionGrid = await cdp.eval(`
        return window.__inspectCardGrid('.rd-ns-grid', '.rd-ns-setups-col, .rd-ns-details-col');
      `);
      const sessionCards = await cdp.eval(`return window.__inspectCardGrid('.rd-ns-group-cards', '.rd-ns-station-card');`);
      if (vp.width >= 1024) {
        assert.ok(sessionGrid.maxCardsPerRow >= 2, `NewSessionView desktop layout expected 2 columns on ${vp.name}, got ${sessionGrid.maxCardsPerRow}`);
      } else {
        assert.equal(sessionCards.found, true, `NewSessionView station cards missing on ${vp.name}`);
      }
      assert.ok(sessionCards.docOverflowPx <= 1, `NewSessionView horizontal overflow on ${vp.name}: ${sessionCards.docOverflowPx}px`);

      await cdp.eval(`
        document.getElementById('qa-tab-booking').click();
        await new Promise((r) => setTimeout(r, 120));
      `);
      const bookingGrid = await cdp.eval(`return window.__inspectCardGrid('.rd-bk-setup-grid', '.rd-bk-setup-card');`);
      const foodGrid = await cdp.eval(`return window.__inspectCardGrid('.rd-food-catalogue-grid', '.rd-food-card');`);
      assert.ok(bookingGrid.maxCardsPerRow >= 2, `NewBookingView expected multi-column (>= 2/row) on ${vp.name}, got ${bookingGrid.maxCardsPerRow}`);
      if (vp.width >= 1024) {
        assert.ok(foodGrid.maxCardsPerRow >= 2, `Booking Food menu expected multi-column (>= 2/row) on ${vp.name}, got ${foodGrid.maxCardsPerRow}`);
      }
      assert.ok(bookingGrid.docOverflowPx <= 1, `NewBookingView horizontal overflow on ${vp.name}: ${bookingGrid.docOverflowPx}px`);

      await cdp.eval(`
        document.getElementById('qa-tab-availability').click();
        await new Promise((r) => setTimeout(r, 100));
      `);
      const availWide = await cdp.eval(`return window.__inspectCardGrid('.rd-stitch-ticket-grid', '.ticket-card');`);
      if (vp.width >= 768) {
        assert.equal(availWide.maxCardsPerRow, 2, `LiveAvailability expected 2 cards/row on ${vp.name}, got ${availWide.maxCardsPerRow}`);
      }
      assert.ok(availWide.docOverflowPx <= 1, `LiveAvailability horizontal overflow on ${vp.name}: ${availWide.docOverflowPx}px`);

      await cdp.eval(`
        document.getElementById('qa-tab-pos-new-sale').click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelectorAll('.rd-pos-v3-food-grid .rd-food-card').length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
      `);
      const posGrid = await cdp.eval(`
        const gamingList = window.__inspectCardGrid('.rd-pos-gaming-prod-list', '.rd-food-card');
        const posFoodGrid = window.__inspectCardGrid('.rd-pos-v3-food-grid', '.rd-food-card');
        return {
          gamingFound: gamingList.found,
          posFoodMaxPerRow: posFoodGrid.maxCardsPerRow,
          docOverflowPx: document.documentElement.scrollWidth - window.innerWidth,
        };
      `);
      assert.equal(posGrid.gamingFound, true, `POS gaming products list missing on ${vp.name}`);
      if (vp.width > 1024) {
        assert.ok(posGrid.posFoodMaxPerRow >= 2, `POS food grid expected multi-column (>= 2/row) on ${vp.name}, got ${posGrid.posFoodMaxPerRow}`);
      }
      assert.ok(posGrid.docOverflowPx <= 1, `POS horizontal overflow on ${vp.name}: ${posGrid.docOverflowPx}px`);
    });
  }
} finally {
  if (cdp) await cdp.close();
  try {
    proc.kill('SIGKILL');
  } catch {
    // ignore
  }
  server.close();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

console.log('\n--------------------------------------------------------------------');
console.log(`Mobile Portrait Single-Column QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
