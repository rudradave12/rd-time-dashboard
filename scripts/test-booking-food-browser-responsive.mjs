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

const VIEWPORTS = [
  { name: 'Desktop 1920x1080', width: 1920, height: 1080 },
  { name: 'Laptop 1366x768', width: 1366, height: 768 },
  { name: 'Tablet 768x1024', width: 768, height: 1024 },
  { name: 'Mobile Portrait 390x844', width: 390, height: 844 },
  { name: 'Mobile Compact 360x800', width: 360, height: 800 },
  { name: 'Mobile Landscape 844x390', width: 844, height: 390 },
];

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
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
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

  async close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function buildBookingHarness() {
  const distAssetsDir = path.join(rootDir, 'client/dist/assets');
  const cssFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.css'));
  const indexCss = cssFiles.find((f) => f.startsWith('index-'));
  assert.ok(indexCss, 'Built production index-*.css must exist in client/dist/assets');
  const indexCssText = fs.readFileSync(path.join(distAssetsDir, indexCss), 'utf8');

  const mockPlugin = {
    name: 'booking-qa-mocks',
    setup(build) {
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => {
        if (args.path.endsWith('firebase.ts')) return { path: args.path, namespace: 'mock-firebase' };
        return { path: args.path, namespace: 'mock-supabase' };
      });

      build.onLoad({ filter: /.*/, namespace: 'mock-firebase' }, () => ({
        contents: `
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const getFirebaseIdToken = async () => 'qa_firebase_staff_token';
          export default {};
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        resolveDir: rootDir,
        contents: `
          import { validateBookingFoodSelections, parseAndValidateBookingAmountInput } from './client/src/utils/bookingEnhancements.ts';
          import { TEST_DYNAMIC_FOOD_CATEGORIES, TEST_BOOKING_FOOD_CATALOG } from './scripts/fixtures/dynamicFoodCatalogFixture.mjs';

          const nowDate = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const todayStr = nowDate.getFullYear() + '-' + pad(nowDate.getMonth() + 1) + '-' + pad(nowDate.getDate());
          const legacyStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 11, 0, 0, 0);
          const legacyEnd = new Date(legacyStart.getTime() + 60 * 60000);

          const STATIONS = [
            { id: '32-ps4-a', setupTypeId: '32_ps4', name: '32 A PS4', label: '32" PS4 A', type: 'CONSOLE', category: '32_ps4', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: '32" PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '32-ps4-b', setupTypeId: '32_ps4', name: '32 B PS4', label: '32" PS4 B', type: 'CONSOLE', category: '32_ps4', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: '32" PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '32-ps4-c', setupTypeId: '32_ps4', name: '32 C PS4', label: '32" PS4 C', type: 'CONSOLE', category: '32_ps4', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: '32" PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '50-ps5-a', setupTypeId: '50_ps5', name: '50 A PS5', label: '50" PS5 A', type: 'CONSOLE', category: '50_ps5', tier: 'premium', status: 'available', hourlyRate: 0, setupTitle: '50" PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '50-ps5-b', setupTypeId: '50_ps5', name: '50 B PS5', label: '50" PS5 B', type: 'CONSOLE', category: '50_ps5', tier: 'premium', status: 'available', hourlyRate: 0, setupTitle: '50" PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '32-ps4-d', setupTypeId: '50_ps5', name: '50 C PS5', label: '50" PS5 C', type: 'CONSOLE', category: '50_ps5', tier: 'premium', status: 'available', hourlyRate: 0, setupTitle: '50" PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '65-ps5-a', setupTypeId: '65_ps5', name: '65 A PS5', label: '65" PS5 A', type: 'CONSOLE', category: '65_ps5', tier: 'vip', status: 'available', hourlyRate: 0, setupTitle: '65" PS5', displaySize: '65"', platform: 'PS5', allowedPlayerCounts: [1, 2, 3, 4] },
            { id: '65-ps5-b', setupTypeId: '65_ps5', name: '65 B PS5', label: '65" PS5 B', type: 'CONSOLE', category: '65_ps5', tier: 'vip', status: 'available', hourlyRate: 0, setupTitle: '65" PS5', displaySize: '65"', platform: 'PS5', allowedPlayerCounts: [1, 2, 3, 4] },
            { id: 'pc-01', setupTypeId: 'pc_pro', name: 'PRO PC 01', label: 'PRO PC 01', type: 'PC', category: 'pc', tier: 'pro', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '27"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-02', setupTypeId: 'pc_pro', name: 'PRO PC 02', label: 'PRO PC 02', type: 'PC', category: 'pc', tier: 'pro', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '27"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-03', setupTypeId: 'pc_std', name: 'PC 03', label: 'PC 03', type: 'PC', category: 'pc', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-04', setupTypeId: 'pc_std', name: 'PC 04', label: 'PC 04', type: 'PC', category: 'pc', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-05', setupTypeId: 'pc_std', name: 'PC 05', label: 'PC 05', type: 'PC', category: 'pc', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-06', setupTypeId: 'pc_std', name: 'PC 06', label: 'PC 06', type: 'PC', category: 'pc', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-07', setupTypeId: 'pc_std', name: 'PC 07', label: 'PC 07', type: 'PC', category: 'pc', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
            { id: 'pc-08', setupTypeId: 'pc_std', name: 'PC 08', label: 'PC 08', type: 'PC', category: 'pc', tier: 'standard', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
          ];

          let tokenSeq = 1;
          const bookings = new Map();
          window.__qaSeedMixedGroup = () => {
            tokenSeq += 1;
            const grpStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 16, 0, 0, 0);
            const grpEnd = new Date(grpStart.getTime() + 60 * 60000);
            const initFood = [{ itemId: 'maggi', name: 'Maggi', quantity: 1 }];
            bookings.set('bok_mixed_a', {
              id: 'bok_mixed_a',
              groupId: 'grp_mixed_qa',
              groupName: 'Mixed Group',
              stationId: '32-ps4-a',
              stationName: '32 A PS4',
              stationLabel: 'A',
              setupTypeId: 'tv32_ps4',
              setupTitle: '32" TV • PS4',
              platform: 'PS4',
              playerCount: 1,
              customerName: 'Mixed Group Lead',
              customerPhone: '9000000001',
              scheduledDate: todayStr,
              scheduledStartTime: grpStart.toISOString(),
              scheduledEndTime: grpEnd.toISOString(),
              durationMinutes: 60,
              mode: 'FIXED',
              status: 'ACTIVE',
              tokenNumber: tokenSeq,
              tokenDisplay: 'TOKEN #' + String(tokenSeq).padStart(3, '0'),
              businessDate: todayStr,
              foodItems: initFood,
              paymentStatus: 'UNPAID',
              paidAmountInr: 100,
              createdAt: grpStart.toISOString(),
              updatedAt: grpStart.toISOString(),
            });
            bookings.set('bok_mixed_b', {
              id: 'bok_mixed_b',
              groupId: 'grp_mixed_qa',
              groupName: 'Mixed Group',
              stationId: '32-ps4-b',
              stationName: '32 B PS4',
              stationLabel: 'B',
              setupTypeId: 'tv32_ps4',
              setupTitle: '32" TV • PS4',
              platform: 'PS4',
              playerCount: 1,
              customerName: 'Mixed Group Lead',
              customerPhone: '9000000001',
              scheduledDate: todayStr,
              scheduledStartTime: grpStart.toISOString(),
              scheduledEndTime: grpEnd.toISOString(),
              durationMinutes: 60,
              mode: 'FIXED',
              status: 'SCHEDULED',
              tokenNumber: tokenSeq,
              tokenDisplay: 'TOKEN #' + String(tokenSeq).padStart(3, '0'),
              businessDate: todayStr,
              foodItems: initFood,
              paymentStatus: 'UNPAID',
              paidAmountInr: 100,
              createdAt: grpStart.toISOString(),
              updatedAt: grpStart.toISOString(),
            });
          };
          bookings.set('bok_legacy_001', {
            id: 'bok_legacy_001',
            groupId: null,
            groupName: null,
            stationId: 'pc-08',
            stationName: 'PC 08',
            stationLabel: 'PC 08',
            setupTypeId: 'pc_std',
            setupTitle: 'PC Gaming',
            platform: 'PC',
            playerCount: 1,
            customerName: 'Legacy Guest',
            customerPhone: null,
            scheduledDate: todayStr,
            scheduledStartTime: legacyStart.toISOString(),
            scheduledEndTime: legacyEnd.toISOString(),
            durationMinutes: 60,
            mode: 'FIXED',
            status: 'SCHEDULED',
            tokenNumber: 1,
            tokenDisplay: 'TOKEN #001',
            businessDate: todayStr,
            // Intentionally omitted foodItems / paymentStatus / paidAmountInr to verify backward-compat rendering
            createdAt: legacyStart.toISOString(),
            updatedAt: legacyStart.toISOString(),
          });

          let configuredBookingFoodIds = [];
          window.__qaSetConfiguredBookingFoodIds = (ids) => {
            configuredBookingFoodIds = Array.isArray(ids) ? [...ids] : [];
          };

          export const supabase = {
            realtime: { setAuth: async () => {} },
            channel() {
              const ch = { on() { return ch; }, subscribe(cb) { if (typeof cb === 'function') setTimeout(() => cb('SUBSCRIBED'), 5); return ch; }, unsubscribe: async () => {} };
              return ch;
            },
            async removeChannel() {},
            async rpc(name, params = {}) {
              if (name.startsWith('rd_pos_')) {
                throw new Error('POS RPC forbidden during Advanced Booking QA: ' + name);
              }
              window.__bookingRpcLog = window.__bookingRpcLog || [];
              window.__bookingRpcLog.push(name);

              if (name === 'rd_staff_dashboard_snapshot') {
                return {
                  data: {
                    serverTime: new Date().toISOString(),
                    sessions: [],
                    bookings: Array.from(bookings.values()),
                    stations: STATIONS,
                    displayProfile: { id: 'default', name: 'Main Display', selectedStationIds: [], showUpcoming: false, layoutMode: 'board', updatedAt: new Date().toISOString() },
                  },
                  error: null,
                };
              }

              if (name === 'rd_get_configured_booking_food_ids') {
                return { data: [...configuredBookingFoodIds], error: null };
              }

              if (name === 'rd_get_booking_food_catalog') {
                return {
                  data: {
                    catalogVersion: 'qa-booking-v1',
                    categories: TEST_DYNAMIC_FOOD_CATEGORIES,
                    items: TEST_BOOKING_FOOD_CATALOG.map((item) => ({
                      ...item,
                      priceConfigured: configuredBookingFoodIds.includes(item.id),
                    })),
                  },
                  error: null,
                };
              }

              if (name === 'rd_booking_json') {
                return { data: bookings.get(params.p_booking_id) || null, error: null };
              }

              if (name === 'rd_apply_mutation') {
                const op = params.p_operation;
                const payload = params.p_payload || {};
                if (op === 'create_booking') {
                  const station = STATIONS.find((s) => s.id === payload.stationId);
                  if (!station) return { data: null, error: { message: 'Station not found' } };
                  const fVal = validateBookingFoodSelections(payload.foodItems);
                  if (!fVal.valid) return { data: null, error: { message: fVal.error } };
                  const aVal = parseAndValidateBookingAmountInput(payload.paidAmountInr);
                  if (!aVal.valid) return { data: null, error: { message: aVal.error } };
                  const pStatus = payload.paymentStatus !== undefined ? String(payload.paymentStatus).toUpperCase() : 'UNPAID';
                  if (pStatus !== 'PAID' && pStatus !== 'UNPAID') return { data: null, error: { message: 'Invalid payment status' } };

                  tokenSeq += 1;
                  const id = 'bok_' + tokenSeq + '_' + station.id;
                  const start = new Date(payload.scheduledStartTime);
                  const end = new Date(start.getTime() + Number(payload.durationMinutes) * 60000);
                  const rec = {
                    id,
                    groupId: payload.groupId || null,
                    groupName: payload.groupName || null,
                    stationId: station.id,
                    stationName: station.name,
                    stationLabel: station.label,
                    setupTypeId: station.setupTypeId,
                    setupTitle: station.setupTitle,
                    platform: station.platform,
                    playerCount: Number(payload.playerCount || 1),
                    customerName: payload.customerName || 'Customer',
                    customerPhone: payload.customerPhone || null,
                    scheduledDate: todayStr,
                    scheduledStartTime: start.toISOString(),
                    scheduledEndTime: end.toISOString(),
                    durationMinutes: Number(payload.durationMinutes),
                    mode: 'FIXED',
                    status: 'SCHEDULED',
                    tokenNumber: tokenSeq,
                    tokenDisplay: 'TOKEN #' + String(tokenSeq).padStart(3, '0'),
                    businessDate: todayStr,
                    foodItems: fVal.items,
                    paymentStatus: pStatus,
                    paidAmountInr: aVal.amountInr,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                  };
                  bookings.set(id, rec);
                  return { data: { ok: true, booking: rec }, error: null };
                }

                if (op === 'update_booking') {
                  const cur = bookings.get(payload.bookingId);
                  if (!cur) return { data: null, error: { message: 'Booking not found' } };
                  const station = STATIONS.find((s) => s.id === (payload.stationId || cur.stationId)) || STATIONS[0];
                  const fVal = 'foodItems' in payload ? validateBookingFoodSelections(payload.foodItems) : { valid: true, items: cur.foodItems || [] };
                  if (!fVal.valid) return { data: null, error: { message: fVal.error } };
                  const aVal = 'paidAmountInr' in payload ? parseAndValidateBookingAmountInput(payload.paidAmountInr) : { valid: true, amountInr: cur.paidAmountInr ?? null };
                  if (!aVal.valid) return { data: null, error: { message: aVal.error } };
                  const pStatus = 'paymentStatus' in payload ? String(payload.paymentStatus).toUpperCase() : (cur.paymentStatus || 'UNPAID');
                  if (pStatus !== 'PAID' && pStatus !== 'UNPAID') return { data: null, error: { message: 'Invalid payment status' } };

                  const start = payload.scheduledStartTime ? new Date(payload.scheduledStartTime) : new Date(cur.scheduledStartTime);
                  const dur = payload.durationMinutes ? Number(payload.durationMinutes) : cur.durationMinutes;
                  const next = {
                    ...cur,
                    stationId: station.id,
                    stationName: station.name,
                    stationLabel: station.label,
                    playerCount: payload.playerCount ? Number(payload.playerCount) : cur.playerCount,
                    customerName: payload.customerName ? payload.customerName : cur.customerName,
                    customerPhone: 'customerPhone' in payload ? (payload.customerPhone || null) : cur.customerPhone,
                    scheduledStartTime: start.toISOString(),
                    scheduledEndTime: new Date(start.getTime() + dur * 60000).toISOString(),
                    durationMinutes: dur,
                    foodItems: fVal.items,
                    paymentStatus: pStatus,
                    paidAmountInr: aVal.amountInr,
                    updatedAt: new Date().toISOString(),
                  };
                  bookings.set(cur.id, next);
                  return { data: { ok: true, booking: next }, error: null };
                }
              }
              return { data: null, error: null };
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
    import { NewBookingView } from './client/src/components/views/NewBookingView.tsx';
    import { BookingsView } from './client/src/components/views/BookingsView.tsx';
    import { BookingDetailModal } from './client/src/components/dashboard/BookingDetailModal.tsx';
    import { printerService } from './client/src/services/printerService.ts';
    import { fetchAllBookings } from './client/src/services/api.ts';

    window.__printedTickets = [];
    const origPrintTicket = printerService.printTicket.bind(printerService);
    printerService.printTicket = async (title, html, lines) => {
      window.__printedTickets.push({ title, html, lines });
      return true;
    };

    const now = new Date();
    const openSlot = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 0, 0, 0).toISOString();

    function App() {
      const [screen, setScreen] = useState('new-booking');
      const [detailBooking, setDetailBooking] = useState(null);

      const openDetailByCustomer = async (name) => {
        const list = await fetchAllBookings();
        const found = list.find((b) => b.customerName === name);
        setDetailBooking(found || null);
      };

      return (
        <div className="layout-root">
          <main className="layout-main" style={{ marginLeft: 0, width: '100%', padding: '0.75rem' }}>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
              <button id="qa-nav-new-booking" type="button" className="btn btn-secondary" onClick={() => setScreen('new-booking')}>
                QA: New Booking
              </button>
              <button id="qa-nav-bookings" type="button" className="btn btn-secondary" onClick={() => setScreen('bookings')}>
                QA: Advance Bookings List
              </button>
              <button id="qa-open-detail-rohan" type="button" className="btn btn-secondary" onClick={() => openDetailByCustomer('Rohan')}>
                QA: Detail Modal (Rohan)
              </button>
              <button id="qa-open-detail-legacy" type="button" className="btn btn-secondary" onClick={() => openDetailByCustomer('Legacy Guest')}>
                QA: Detail Modal (Legacy)
              </button>
            </div>

            {screen === 'new-booking' ? (
              <NewBookingView
                initialStartIso={openSlot}
                onNavigate={(view) => {
                  if (view === 'bookings') setScreen('bookings');
                }}
              />
            ) : (
              <BookingsView
                onNavigate={(view) => {
                  if (view === 'new-booking') setScreen('new-booking');
                }}
              />
            )}

            <BookingDetailModal
              booking={detailBooking}
              onClose={() => setDetailBooking(null)}
              onNavigateToBookings={() => {
                setDetailBooking(null);
                setScreen('bookings');
              }}
            />
          </main>
        </div>
      );
    }

    window.__qaBootErrors = [];
    window.addEventListener('error', (e) => window.__qaBootErrors.push(e.message || String(e.error)));
    window.addEventListener('unhandledrejection', (e) => window.__qaBootErrors.push(e.reason?.message || String(e.reason)));
    createRoot(document.getElementById('root')).render(<App />);
  `;

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: rootDir,
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://qa-mock.supabase.co'),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('qa_anon_key'),
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    plugins: [mockPlugin],
  });

  const jsBundle = result.outputFiles[0].text;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RD Time Dashboard — Advanced Booking QA</title>
  <link rel="stylesheet" href="/styles.css" />
  <script>
    window.__qaBootErrors = [];
    window.addEventListener('error', (e) => window.__qaBootErrors.push(e.message || String(e.error)));
    window.addEventListener('unhandledrejection', (e) => window.__qaBootErrors.push((e.reason && e.reason.message) || String(e.reason)));
  </script>
</head>
<body>
  <div id="root"></div>
  <script src="/bundle.js"></script>
</body>
</html>`;

  return { html, jsBundle, css: indexCssText };
}

async function main() {
  console.log('\n====================================================================');
  console.log('  RD TIME DASHBOARD — ADVANCED BOOKING CHROMIUM & RESPONSIVE QA');
  console.log('====================================================================\n');

  const { html, jsBundle, css } = await buildBookingHarness();
  const server = http.createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(jsBundle);
      return;
    }
    if (req.url === '/styles.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(css);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-booking-qa-'));
  const chromeExe = findBrowserExecutable();
  const proc = spawn(chromeExe, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp;
  try {
    const { port: cdpPort } = await waitForDevToolsWs(userDataDir, proc);
    const targets = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Page WebSocket debugger target required');

    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.open();
    cdp.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.method === 'Runtime.exceptionThrown') {
        console.error('  [BROWSER EXCEPTION]', JSON.stringify(msg.params?.exceptionDetails));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        console.error('  [BROWSER CONSOLE]', msg.params?.type, JSON.stringify(msg.params?.args?.map((a) => a.value ?? a.description)));
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1366,
      height: 768,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url });
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const ready = await cdp.eval(`
        return Boolean(document.getElementById('qa-nav-new-booking'))
          && document.querySelectorAll('.booking-setup-card').length > 0;
      `);
      if (ready) break;
    }
    const bootState = await cdp.eval(`
      return {
        href: location.href,
        rootLen: document.getElementById('root')?.innerHTML?.length || 0,
        errors: window.__qaBootErrors || [],
        hasNav: Boolean(document.getElementById('qa-nav-new-booking')),
        setupsCount: document.querySelectorAll('.booking-setup-card').length,
      };
    `);
    console.log('  [BROWSER BOOT]', bootState);

    await runTest('NewBookingView disables unconfigured booking food cleanly before prices are set, then enables all configured food cleanly', async () => {
      const unpricedState = await cdp.eval(`
        const cards = Array.from(document.querySelectorAll('[data-food-item-id]'));
        const allDisabled = cards.length === 19 && cards.every((c) => c.querySelector('.booking-food-item-toggle')?.disabled === true);
        const sectionText = document.querySelector('.booking-food-section')?.textContent || '';
        const showsUnavailableNotice = sectionText.includes('Unavailable') && sectionText.includes('Food items without approved prices cannot be added yet');
        window.__qaSetConfiguredBookingFoodIds([
          'strawberry_shake', 'chocolate_shake', 'oreo_shake', 'cold_coffee', 'hot_coffee', 'kulhad_tea',
          'cheese_toast', 'jam_cheese_toast', 'chocolate_cheese_toast', 'chilli_cheese_toast',
          'maggi', 'vegetable_maggi', 'masala_khichiya', 'chinese_bhel', 'tandoori_sweet_corn', 'sweet_corn',
          'butter', 'crush_cheese', 'melted_cheese'
        ]);
        document.getElementById('qa-nav-bookings').click();
        await new Promise((r) => setTimeout(r, 100));
        document.getElementById('qa-nav-new-booking').click();
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 50));
          const m = document.querySelector('[data-food-item-id="maggi"] .booking-food-item-toggle');
          if (m && !m.disabled) break;
        }
        const enabledAfter = document.querySelector('[data-food-item-id="maggi"] .booking-food-item-toggle')?.disabled === false;
        return { allDisabled, showsUnavailableNotice, enabledAfter };
      `);
      assert.equal(unpricedState.allDisabled, true, 'All 19 items must be disabled when unconfigured');
      assert.equal(unpricedState.showsUnavailableNotice, true, 'Unconfigured items must show Unavailable notice');
      assert.equal(unpricedState.enabledAfter, true, 'Configured items must become interactive once priced');
    });

    await runTest('NewBookingView ADVANCED mode enforces explicit payment status, validates negative amount, selects multiple food items (qty-only), and prints confirmation ticket', async () => {
      const outcome = await cdp.eval(`
        const setReactInput = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };

        // Ensure zero prices appear inside Food Selection section
        const foodText = document.querySelector('.booking-food-section')?.textContent || '';
        const hasCurrencyInFood = /₹|Rs\\./i.test(foodText);

        // Select customer name Rohan + setup 65 A PS5
        const nameInput = document.querySelector('input[placeholder="Enter customer name"]');
        setReactInput(nameInput, 'Rohan');
        const setupCard = Array.from(document.querySelectorAll('.booking-setup-card'))
          .find((el) => el.textContent?.includes('65 A PS5'));
        setupCard.click();
        await new Promise((r) => setTimeout(r, 60));

        // Select Maggi (increase to 2), Cold Coffee (qty 1), Sweet Corn (add then remove to 0)
        const toggleFood = async (id) => {
          const card = document.querySelector('[data-food-item-id="' + id + '"]');
          card.querySelector('.booking-food-item-toggle').click();
          await new Promise((r) => setTimeout(r, 35));
        };
        await toggleFood('maggi');
        await toggleFood('cold_coffee');
        await toggleFood('sweet_corn');

        const maggiPlus = document.querySelector('[data-food-item-id="maggi"] button[aria-label*="Increase"]');
        maggiPlus.click();
        await new Promise((r) => setTimeout(r, 35));
        const sweetCornRemove = document.querySelector('[data-food-item-id="sweet_corn"] button[aria-label*="Remove"]');
        sweetCornRemove.click();
        await new Promise((r) => setTimeout(r, 40));

        // 1. Submit without selecting Paid/Unpaid -> blocked
        document.querySelector('.booking-confirm-button').click();
        await new Promise((r) => setTimeout(r, 60));
        const missingStatusError = document.body.textContent.includes('Please select payment status');

        // 2. Select Unpaid + manual amount 200 -> verify Unpaid status NOT auto-flipped to Paid
        document.getElementById('new-booking-status-unpaid').click();
        const amtInput = document.getElementById('new-booking-manual-amount-input');
        setReactInput(amtInput, '200');
        await new Promise((r) => setTimeout(r, 40));
        const unpaidKeptWithAmount = document.getElementById('new-booking-status-unpaid').getAttribute('aria-pressed') === 'true'
          && amtInput.value === '200';

        // 3. Enter negative amount -> shows inline error & blocks submission
        setReactInput(amtInput, '-50');
        await new Promise((r) => setTimeout(r, 40));
        const hasNegError = document.querySelector('.booking-payment-error')?.textContent?.includes('negative');
        document.querySelector('.booking-confirm-button').click();
        await new Promise((r) => setTimeout(r, 60));
        const blockedModalStillClosed = !document.body.textContent.includes('Booking Confirmed!');

        // 4. Switch to Paid + enter 450 -> confirm booking
        document.getElementById('new-booking-status-paid').click();
        setReactInput(amtInput, '450');
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 40));
          if (!document.querySelector('.booking-payment-error')) break;
        }
        document.querySelector('.booking-confirm-button').click();
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 60));
          if (document.querySelector('.booking-confirmation-dialog')) break;
        }

        const confirmedModalText = document.querySelector('.booking-confirmation-dialog')?.textContent || '';
        const foodSummaryText = document.querySelector('.booking-food-summary')?.textContent || '';
        // Print Receipt from confirmation modal
        const printBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Print Receipt'));
        if (!printBtn) {
          throw new Error('Print Receipt missing. Body snippet: ' + confirmedModalText.slice(0, 600));
        }
        printBtn.click();
        await new Promise((r) => setTimeout(r, 80));

        const printed = window.__printedTickets[window.__printedTickets.length - 1] || null;

        // Close modal via View Bookings
        const viewBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('View Bookings'));
        if (!viewBtn) {
          throw new Error('View Bookings missing.');
        }
        viewBtn.click();
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 60));
          if (document.querySelectorAll('.bookings-board-row').length > 0) break;
        }

        return {
          hasCurrencyInFood,
          missingStatusError,
          unpaidKeptWithAmount,
          hasNegError,
          blockedModalStillClosed,
          hasConfirmedModal: confirmedModalText.includes('Booking Confirmed!'),
          summaryHasMaggi2: confirmedModalText.includes('Maggi') && confirmedModalText.includes('2') && foodSummaryText.includes('Maggi'),
          summaryNoSweetCorn: !confirmedModalText.includes('Sweet Corn') && !foodSummaryText.includes('Sweet Corn'),
          summaryHasPaid450: confirmedModalText.includes('Paid') && confirmedModalText.includes('₹450'),
          printedHtml: printed?.html || '',
          printedLines: (printed?.lines || []).map((l) => l.text).join('\\n'),
        };
      `);

      assert.equal(outcome.hasCurrencyInFood, false);
      assert.equal(outcome.missingStatusError, true);
      assert.equal(outcome.unpaidKeptWithAmount, true);
      assert.equal(outcome.hasNegError, true);
      assert.equal(outcome.blockedModalStillClosed, true);
      assert.equal(outcome.hasConfirmedModal, true);
      assert.equal(outcome.summaryHasMaggi2, true);
      assert.equal(outcome.summaryNoSweetCorn, true);
      assert.equal(outcome.summaryHasPaid450, true);
      assert.ok(outcome.printedHtml.includes('Maggi'));
      assert.ok(outcome.printedHtml.includes('Cold Coffee'));
      assert.ok(outcome.printedHtml.includes('Paid'));
      assert.ok(outcome.printedHtml.includes('₹450'));
      assert.ok(outcome.printedLines.includes('Rs. 450'));
      assert.equal(outcome.printedLines.includes('Sweet Corn'), false);
    });

    await runTest('AVAILABILITY mode (2. AVAILABILITY BOOKING) excludes Food Selection & Manual Payment controls', async () => {
      const availCheck = await cdp.eval(`
        document.getElementById('qa-nav-new-booking').click();
        await new Promise((r) => setTimeout(r, 120));
        const availBtn = document.querySelector('.booking-mode-card--availability');
        availBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        const hasFood = Boolean(document.querySelector('.booking-food-section'));
        const hasPay = Boolean(document.querySelector('.booking-payment-section'));
        document.querySelector('.booking-mode-card--advanced').click();
        await new Promise((r) => setTimeout(r, 80));
        return { hasFood, hasPay };
      `);
      assert.equal(availCheck.hasFood, false);
      assert.equal(availCheck.hasPay, false);
    });

    await runTest('BookingsView displays saved food & payment, EditBookingModal updates food/payment cleanly without overwriting, and BookingDetailModal renders both new & legacy bookings', async () => {
      const editOutcome = await cdp.eval(`
        const setReactInput = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };

        document.getElementById('qa-nav-bookings').click();
        for (let i = 0; i < 100; i++) {
          await new Promise((r) => setTimeout(r, 80));
          const rows = Array.from(document.querySelectorAll('.bookings-board-row'));
          if (rows.some((r) => r.textContent?.includes('Rohan'))) break;
        }

        // Expand Rohan row
        const rohanRow = Array.from(document.querySelectorAll('.bookings-board-row'))
          .find((r) => r.textContent?.includes('Rohan'));
        if (!rohanRow) {
          throw new Error('Rohan row not found. Page text: ' + (document.querySelector('.bookings-page')?.textContent || document.body.textContent).slice(0, 500));
        }
        rohanRow.click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelector('.bookings-expanded-panel')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const expandedPanel = document.querySelector('.bookings-expanded-panel')?.textContent || '';
        const showsInitialDetails = expandedPanel.includes('Paid')
          && expandedPanel.includes('₹450')
          && expandedPanel.includes('Maggi')
          && expandedPanel.includes('Cold Coffee');

        // Click EDIT
        const editBtn = Array.from(document.querySelectorAll('.bookings-expanded-panel button'))
          .find((b) => b.textContent?.includes('EDIT'));
        editBtn.click();
        await new Promise((r) => setTimeout(r, 120));

        const editSheet = document.querySelector('.booking-edit-sheet');
        const initialAmountValue = document.getElementById('edit-booking-manual-amount-input').value;

        // Edit food: Maggi -> 3, remove Cold Coffee, add Butter add-on (1)
        editSheet.querySelector('[data-food-item-id="maggi"] button[aria-label*="Increase"]').click();
        await new Promise((r) => setTimeout(r, 35));
        editSheet.querySelector('[data-food-item-id="cold_coffee"] button[aria-label*="Remove"]').click();
        await new Promise((r) => setTimeout(r, 35));
        editSheet.querySelector('[data-food-item-id="butter"] .booking-food-item-toggle').click();
        await new Promise((r) => setTimeout(r, 35));

        // Switch status to Unpaid + change manual amount to 200 (must stay Unpaid with 200!)
        document.getElementById('edit-booking-status-unpaid').click();
        setReactInput(document.getElementById('edit-booking-manual-amount-input'), '200');
        await new Promise((r) => setTimeout(r, 60));

        document.getElementById('btn-save-edit-booking').click();
        await new Promise((r) => setTimeout(r, 180));

        // Open BookingDetailModal for Rohan
        document.getElementById('qa-open-detail-rohan').click();
        await new Promise((r) => setTimeout(r, 120));
        const rohanDetailText = document.querySelector('.booking-detail-card')?.textContent || '';
        document.querySelector('.booking-detail-card .modal-close-btn').click();
        await new Promise((r) => setTimeout(r, 80));

        // Open BookingDetailModal for Legacy Guest
        document.getElementById('qa-open-detail-legacy').click();
        await new Promise((r) => setTimeout(r, 120));
        const legacyDetailText = document.querySelector('.booking-detail-card')?.textContent || '';
        document.querySelector('.booking-detail-card .modal-close-btn').click();

        return {
          showsInitialDetails,
          initialAmountValue,
          detailUpdatedFood: rohanDetailText.includes('Maggi') && rohanDetailText.includes('3') && rohanDetailText.includes('Butter') && !rohanDetailText.includes('Cold Coffee'),
          detailUpdatedPayment: rohanDetailText.includes('Unpaid') && rohanDetailText.includes('₹200'),
          legacyLoadsSafely: legacyDetailText.includes('Legacy Guest') && legacyDetailText.includes('Not entered') && legacyDetailText.includes('No food items selected'),
          rpcCalls: window.__bookingRpcLog || [],
        };
      `);

      assert.equal(editOutcome.showsInitialDetails, true);
      assert.equal(editOutcome.initialAmountValue, '450');
      assert.equal(editOutcome.detailUpdatedFood, true);
      assert.equal(editOutcome.detailUpdatedPayment, true);
      assert.equal(editOutcome.legacyLoadsSafely, true);
      assert.equal(editOutcome.rpcCalls.some((r) => r.startsWith('rd_pos_')), false);
    });

    for (const vp of VIEWPORTS) {
      await runTest(`Responsive layout ${vp.name} (${vp.width}x${vp.height}): zero horizontal overflow and usable touch controls on NewBookingView & EditBookingModal`, async () => {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: vp.width <= 768,
        });

        const metrics = await cdp.eval(`
          document.getElementById('qa-nav-new-booking').click();
          await new Promise((r) => setTimeout(r, 150));

          const maggiCard = document.querySelector('[data-food-item-id="maggi"]');
          if (maggiCard && !maggiCard.classList.contains('is-selected')) {
            maggiCard.querySelector('.booking-food-item-toggle').click();
            await new Promise((r) => setTimeout(r, 50));
          }

          const docEl = document.documentElement;
          const plusBtn = document.querySelector('[data-food-item-id="maggi"] button[aria-label*="Increase"]')?.getBoundingClientRect();
          const paidBtn = document.getElementById('new-booking-status-paid')?.getBoundingClientRect();

          // Switch to BookingsView and check EditBookingModal viewport bounds
          document.getElementById('qa-nav-bookings').click();
          for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 60));
            const hasRohan = Array.from(document.querySelectorAll('.bookings-board-row')).some((r) => r.textContent?.includes('Rohan'));
            if (hasRohan) break;
          }
          const row = Array.from(document.querySelectorAll('.bookings-board-row')).find((r) => r.textContent?.includes('Rohan'))
            || document.querySelector('.bookings-board-row');
          if (row) {
            row.scrollIntoView({ block: 'center' });
          }
          if (!document.querySelector('.bookings-expanded-panel button') && row) {
            row.click();
            for (let j = 0; j < 35; j++) {
              await new Promise((r) => setTimeout(r, 60));
              if (Array.from(document.querySelectorAll('.bookings-expanded-panel button')).some((b) => b.textContent?.includes('EDIT'))) break;
            }
          }
          const editBtn = Array.from(document.querySelectorAll('.bookings-expanded-panel button')).find((b) => b.textContent?.includes('EDIT'));
          if (!editBtn) {
            throw new Error('EDIT button not found on BookingsView for viewport.');
          }
          editBtn.click();
          await new Promise((r) => setTimeout(r, 120));

          const modalRect = document.querySelector('.booking-edit-sheet')?.getBoundingClientRect();
          const modalOverflow = (document.documentElement.scrollWidth > document.documentElement.clientWidth);
          document.querySelector('.booking-edit-sheet .apple-close-btn').click();
          await new Promise((r) => setTimeout(r, 60));

          return {
            newBookingOverflow: docEl.scrollWidth > docEl.clientWidth,
            scrollWidth: docEl.scrollWidth,
            clientWidth: docEl.clientWidth,
            plusBtnRect: plusBtn ? { left: plusBtn.left, right: plusBtn.right, height: plusBtn.height } : null,
            paidBtnRect: paidBtn ? { left: paidBtn.left, right: paidBtn.right, height: paidBtn.height } : null,
            modalFitsViewport: modalRect ? (modalRect.left >= 0 && modalRect.right <= vpWidthSafe(window.innerWidth) && modalRect.height <= window.innerHeight) : false,
            modalOverflow,
          };

          function vpWidthSafe(w) { return w + 1; }
        `);

        assert.equal(metrics.newBookingOverflow, false, `NewBookingView horizontal overflow (${metrics.scrollWidth} > ${metrics.clientWidth})`);
        assert.ok(metrics.plusBtnRect && metrics.plusBtnRect.left >= 0 && metrics.plusBtnRect.right <= vp.width + 1, 'Food + button must stay inside viewport');
        assert.ok(metrics.plusBtnRect && metrics.plusBtnRect.height >= 40, 'Food + button must have usable touch height');
        assert.ok(metrics.paidBtnRect && metrics.paidBtnRect.left >= 0 && metrics.paidBtnRect.right <= vp.width + 1, 'Paid button must stay inside viewport');
        assert.ok(metrics.paidBtnRect && metrics.paidBtnRect.height >= 44, 'Paid button must have usable touch height');
        assert.equal(metrics.modalFitsViewport, true, 'EditBookingModal must fit cleanly inside viewport bounds');
        assert.equal(metrics.modalOverflow, false, 'EditBookingModal must not cause document horizontal overflow');
      });
    }

    await runTest('AUD-04 Browser: Mixed-status group (ACTIVE + SCHEDULED) reflects edited food & payment on card and 58mm print', async () => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1920,
        height: 1080,
        deviceScaleFactor: 1,
        mobile: false,
      });

      const mixedOutcome = await cdp.eval(`
        window.__qaSeedMixedGroup();
        window.__printedTickets = [];
        document.getElementById('qa-nav-new-booking').click();
        await new Promise((r) => setTimeout(r, 80));
        document.getElementById('qa-nav-bookings').click();
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 60));
          if ([...document.querySelectorAll('.bookings-board-row')].some((r) => r.textContent?.includes('Mixed Group'))) break;
        }
        const mixRow = [...document.querySelectorAll('.bookings-board-row')].find((r) => r.textContent?.includes('Mixed Group'));
        mixRow.click();
        await new Promise((r) => setTimeout(r, 140));

        const editBtn = [...document.querySelectorAll('.bookings-expanded-panel button')].find((b) => b.textContent?.includes('Edit Details'));
        editBtn.click();
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 40));
          const bBtn = document.querySelector('.booking-edit-sheet [data-food-item-id="butter"] .booking-food-item-toggle');
          if (bBtn && !bBtn.disabled) break;
        }

        const editSheet = document.querySelector('.booking-edit-sheet');
        editSheet.querySelector('[data-food-item-id="maggi"] button[aria-label*="Remove"]')?.click();
        await new Promise((r) => setTimeout(r, 40));
        editSheet.querySelector('[data-food-item-id="butter"] .booking-food-item-toggle')?.click();
        await new Promise((r) => setTimeout(r, 40));
        editSheet.querySelector('[data-food-item-id="butter"] button[aria-label*="Increase"]')?.click();
        await new Promise((r) => setTimeout(r, 40));

        document.getElementById('edit-booking-status-paid').click();
        const amountEl = document.getElementById('edit-booking-manual-amount-input');
        const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        valueSetter.call(amountEl, '350');
        amountEl.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 50));

        document.getElementById('btn-save-edit-booking').click();
        for (let i = 0; i < 50; i++) {
          await new Promise((r) => setTimeout(r, 50));
          if (!document.querySelector('.booking-edit-sheet')) break;
        }
        for (let i = 0; i < 30; i++) {
          const panel = document.querySelector('.bookings-expanded-panel')?.textContent || '';
          if (panel.includes('Butter') && panel.includes('Paid')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const expandedText = document.querySelector('.bookings-expanded-panel')?.textContent || '';
        const printBtn = [...document.querySelectorAll('.bookings-expanded-panel button')].find((b) => b.textContent?.includes('Print'));
        printBtn.click();
        await new Promise((r) => setTimeout(r, 100));

        const ticket = window.__printedTickets[window.__printedTickets.length - 1];
        const ticketText = ticket ? ticket.lines.map((l) => l.text).join('\\n') : '';
        return { expandedText, ticketText, html: ticket?.html || '' };
      `);

      assert.match(mixedOutcome.expandedText, /Paid/);
      assert.match(mixedOutcome.expandedText, /₹350/);
      assert.match(mixedOutcome.expandedText, /Butter/);
      assert.doesNotMatch(mixedOutcome.expandedText, /Maggi/);
      assert.match(mixedOutcome.ticketText, /Butter(?:\s*\[Add-on\])?\s+x2/);
      assert.match(mixedOutcome.ticketText, /Paid/);
      assert.match(mixedOutcome.ticketText, /Rs\. 350/);
    });
  } finally {
    if (cdp) await cdp.close();
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    server.close();
  }

  console.log('\n--------------------------------------------------------------------');
  console.log(`Advanced Booking Chromium & Responsive QA: ${passed} passed, ${failed} failed`);
  console.log('--------------------------------------------------------------------\n');
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
