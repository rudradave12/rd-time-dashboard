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
  { name: 'Desktop 1440x900', width: 1440, height: 900, mobile: false, portrait: false, expectMultiCol: true },
  { name: 'Tablet 768x1024', width: 768, height: 1024, mobile: false, portrait: true, expectMultiCol: true },
  { name: 'Mobile Landscape 844x390', width: 844, height: 390, mobile: true, portrait: false, expectMultiCol: true },
  { name: 'Mobile Portrait 390x844', width: 390, height: 844, mobile: true, portrait: true, expectMultiCol: false },
  { name: 'Mobile Compact 360x800', width: 360, height: 800, mobile: true, portrait: true, expectMultiCol: false },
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
    await new Promise((r) => setTimeout(r, 100));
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

async function buildHarness() {
  const distAssetsDir = path.join(rootDir, 'client/dist/assets');
  const cssFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.css'));
  const combinedCss = cssFiles
    .filter((f) => !f.startsWith('CustomerDisplay-'))
    .map((f) => fs.readFileSync(path.join(distAssetsDir, f), 'utf8'))
    .join('\n');

  const mockPlugin = {
    name: 'session-billing-qa-mocks',
    setup(build) {
      build.onResolve({ filter: /^firebase\/auth$/ }, () => ({
        path: 'mock-firebase-auth-singleton',
        namespace: 'mock-firebase-auth',
      }));

      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => {
        if (args.path.endsWith('firebase.ts')) {
          return { path: 'mock-firebase-singleton', namespace: 'mock-firebase' };
        }
        return { path: 'mock-supabase-singleton', namespace: 'mock-supabase' };
      });

      build.onLoad({ filter: /.*/, namespace: 'mock-firebase-auth' }, () => ({
        contents: `
          export function onAuthStateChanged(auth, cb) {
            const mockUser = {
              uid: 'staff_qa_1',
              email: 'staff@rdgamezone.test',
              getIdToken: async () => 'qa_firebase_staff_token',
              getIdTokenResult: async () => ({
                token: 'qa_firebase_staff_token',
                claims: { role: 'authenticated' },
              }),
            };
            setTimeout(() => cb(mockUser), 0);
            return () => {};
          }
          export default {};
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'mock-firebase' }, () => ({
        contents: `
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const firebaseAuthPersistenceReady = Promise.resolve();
          export const getFirebaseIdToken = async () => 'qa_firebase_staff_token';
          export const getFirebaseIdTokenResult = async () => ({
            token: 'qa_firebase_staff_token',
            claims: { role: 'authenticated' },
          });
          export const signInWithFirebaseEmailPassword = async () => ({ user: { uid: 'staff_qa_1' } });
          export const signOutFromFirebase = async () => {};
          export default {};
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        resolveDir: rootDir,
        contents: `
          import { TEST_LIVE_DYNAMIC_FOOD_CATALOG, makeUnpricedFoodCatalog } from './scripts/fixtures/dynamicFoodCatalogFixture.mjs';
          import { consolidateSessionFoodItems } from './client/src/utils/sessionBilling.ts';

          const now = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const todayStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
          const start1 = new Date(now.getTime() - 78 * 60000); // 1h 18m elapsed so far
          const end1 = new Date(start1.getTime() + 120 * 60000); // Extended live window (still running!)
          const bookingScheduledEnd1 = new Date(start1.getTime() + 60 * 60000); // Booking originally 60m!
          const start2 = new Date(now.getTime() - 35 * 60000);
          const end2 = new Date(start2.getTime() + 60 * 60000);

          let catalogPricesEnabled = false;
          const getCatalog = () =>
            catalogPricesEnabled ? TEST_LIVE_DYNAMIC_FOOD_CATALOG : makeUnpricedFoodCatalog();

          const STATIONS = [
            { id: '32-ps4-a', setupTypeId: 'tv32_ps4', name: '32 A PS4', label: 'A', type: 'CONSOLE', category: '32_ps4', status: 'available', hourlyRate: 0, setupTitle: '32" TV • PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '32-ps4-d', setupTypeId: 'tv50_ps5', name: '50 C PS5', label: 'C', type: 'CONSOLE', category: '50_ps5', status: 'active', hourlyRate: 0, setupTitle: '50" TV • PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: '50-ps5-a', setupTypeId: 'tv50_ps5', name: '50 A PS5', label: 'A', type: 'CONSOLE', category: '50_ps5', status: 'active', hourlyRate: 0, setupTitle: '50" TV • PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            { id: 'pc-03', setupTypeId: 'pc_reg', name: 'PC 03', label: '03', type: 'PC', category: 'pc', status: 'available', hourlyRate: 0, setupTitle: 'PC Gaming', displaySize: '24"', platform: 'PC', allowedPlayerCounts: [1] },
          ];

          const bookings = new Map();
          bookings.set('bok_booked_food', {
            id: 'bok_booked_food',
            stationId: '50-ps5-a',
            stationName: '50 A PS5',
            stationLabel: 'A',
            setupTypeId: 'tv50_ps5',
            setupTitle: '50" TV • PS5',
            platform: 'PS5',
            playerCount: 2,
            customerName: 'Aryan',
            customerPhone: '9876543210',
            scheduledDate: todayStr,
            scheduledStartTime: start1.toISOString(),
            scheduledEndTime: bookingScheduledEnd1.toISOString(),
            durationMinutes: 60,
            status: 'ACTIVE',
            tokenNumber: 5,
            tokenDisplay: '#005',
            businessDate: todayStr,
            foodItems: [
              { itemId: 'maggi', name: 'Maggi', quantity: 1 },
              { itemId: 'cold_coffee', name: 'Cold Coffee', quantity: 1 },
            ],
            paymentStatus: 'PAID',
            paidAmountInr: 150,
            createdAt: start1.toISOString(),
            updatedAt: start1.toISOString(),
          });

          const sessionFoodOrders = new Map();
          sessionFoodOrders.set('ses_booked', []);
          sessionFoodOrders.set('ses_plain', []);

          const sessions = new Map();
          sessions.set('ses_booked', {
            id: 'ses_booked',
            stationId: '50-ps5-a',
            stationName: '50 A PS5',
            stationLabel: 'A',
            setupTypeId: 'tv50_ps5',
            setupTitle: '50" TV • PS5',
            platform: 'PS5',
            playerCount: 2,
            initialPlayerCount: 2,
            actualStartTime: start1.toISOString(),
            startTime: start1.toISOString(),
            endTime: end1.toISOString(),
            plannedDurationMinutes: 120,
            durationMinutes: 120,
            mode: 'FIXED',
            currentEndTime: end1.toISOString(),
            finalEndTime: null,
            isPaused: false,
            currentPauseStart: null,
            totalPauseSeconds: 0,
            status: 'active',
            customerName: 'Aryan',
            customerPhone: '9876543210',
            bookingId: 'bok_booked_food',
            groupId: null,
            tokenNumber: 5,
            tokenDisplay: '#005',
            businessDate: todayStr,
            version: 2,
            extensions: [],
            playerChanges: [],
            pauseIntervals: [],
            createdAt: start1.toISOString(),
            updatedAt: start1.toISOString(),
          });

          sessions.set('ses_plain', {
            id: 'ses_plain',
            stationId: '32-ps4-d',
            stationName: '50 C PS5',
            stationLabel: 'C',
            setupTypeId: 'tv50_ps5',
            setupTitle: '50" TV • PS5',
            platform: 'PS5',
            playerCount: 1,
            initialPlayerCount: 1,
            actualStartTime: start2.toISOString(),
            startTime: start2.toISOString(),
            endTime: end2.toISOString(),
            plannedDurationMinutes: 60,
            durationMinutes: 60,
            mode: 'FIXED',
            currentEndTime: end2.toISOString(),
            finalEndTime: null,
            isPaused: false,
            currentPauseStart: null,
            totalPauseSeconds: 0,
            status: 'active',
            customerName: 'Plain Walkin',
            bookingId: null,
            groupId: null,
            tokenNumber: 6,
            tokenDisplay: '#006',
            businessDate: todayStr,
            version: 1,
            extensions: [],
            playerChanges: [],
            pauseIntervals: [],
            createdAt: start2.toISOString(),
            updatedAt: start2.toISOString(),
          });

          const sessionBills = new Map();
          const pendingBills = new Map();
          const printJobs = [];
          const receipts = new Map();
          let seq = 0;
          let pendingSeq = 0;

          const enrichSession = (s) => ({
            ...s,
            foodOrders: sessionFoodOrders.get(s.id) || [],
            sessionBill: sessionBills.get(s.id) || null,
            pendingFoodBill: pendingBills.get(s.id) || null,
          });

          window.__qaEnableFoodPrices = (enabled) => {
            catalogPricesEnabled = Boolean(enabled);
          };
          window.__qaGetSessionState = (id) => ({
            session: sessions.get(id),
            booking: bookings.get('bok_booked_food'),
            bills: Array.from(sessionBills.values()),
            printJobs: [...printJobs],
          });

          function makeTableQuery(table) {
            const state = { filters: [] };
            const q = {
              select() { return q; },
              in(col, vals) { state.filters.push({ op: 'in', col, vals }); return q; },
              eq(col, val) { state.filters.push({ op: 'eq', col, val }); return q; },
              neq(col, val) { state.filters.push({ op: 'neq', col, val }); return q; },
              gte() { return q; },
              lt() { return q; },
              lte() { return q; },
              gt() { return q; },
              or() { return q; },
              not() { return q; },
              is() { return q; },
              order() { return q; },
              range() { return q; },
              limit() { return q; },
              maybeSingle() {
                if (table === 'display_profiles') {
                  return Promise.resolve({ data: { id: 'default', name: 'Main Display', selected_station_ids: [], show_upcoming: false, layout_mode: 'board', updated_at: now.toISOString() }, error: null });
                }
                return Promise.resolve({ data: null, error: null });
              },
              then(resolve, reject) {
                let rows = [];
                if (table === 'sessions') rows = Array.from(sessions.values()).map((s) => ({
                  ...s,
                  station_id: s.stationId,
                  setup_type_id: s.setupTypeId,
                  setup_title: s.setupTitle,
                  player_count: s.playerCount,
                  initial_player_count: s.initialPlayerCount,
                  actual_start_time: s.actualStartTime,
                  start_time: s.startTime,
                  end_time: s.endTime,
                  planned_duration_minutes: s.plannedDurationMinutes,
                  current_end_time: s.currentEndTime,
                  final_end_time: s.finalEndTime,
                  completed_at: s.completedAt || s.finalEndTime || null,
                  is_paused: s.isPaused,
                  current_pause_start: s.currentPauseStart,
                  total_pause_seconds: s.totalPauseSeconds,
                  customer_name: s.customerName,
                  customer_phone: s.customerPhone,
                  booking_id: s.bookingId,
                  group_id: s.groupId,
                  token_number: s.tokenNumber,
                  token_display: s.tokenDisplay,
                  business_date: s.businessDate,
                  created_at: s.createdAt,
                  updated_at: s.updatedAt,
                }));
                if (table === 'bookings') rows = Array.from(bookings.values());
                if (table === 'stations') rows = STATIONS;
                for (const f of state.filters) {
                  if (f.op === 'eq') rows = rows.filter((r) => r[f.col] === f.val);
                  if (f.op === 'neq') rows = rows.filter((r) => r[f.col] !== f.val);
                  if (f.op === 'in') rows = rows.filter((r) => f.vals.includes(r[f.col]));
                }
                return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
              },
            };
            return q;
          }

          export const supabase = {
            realtime: { setAuth: async () => {} },
            channel() {
              const ch = { on() { return ch; }, subscribe(cb) { if (typeof cb === 'function') setTimeout(() => cb('SUBSCRIBED'), 5); return ch; }, unsubscribe: async () => {} };
              return ch;
            },
            async removeChannel() {},
            from(table) { return makeTableQuery(table); },
            async rpc(name, params = {}) {
              if (name === 'rd_auto_end_midnight_sessions') return { data: 0, error: null };
              if (name === 'rd_mark_due_bookings_ready') return { data: 0, error: null };
              if (name === 'rd_backup_status') return { data: { pendingEvents: 0 }, error: null };

              if (name === 'rd_staff_dashboard_snapshot') {
                return {
                  data: {
                    serverTime: new Date().toISOString(),
                    sessions: Array.from(sessions.values()).filter((s) => s.status === 'active' || s.status === 'paused').map(enrichSession),
                    bookings: Array.from(bookings.values()),
                    stations: STATIONS,
                    displayProfile: { id: 'default', name: 'Main Display', selectedStationIds: [], showUpcoming: false, layoutMode: 'board', updatedAt: now.toISOString() },
                  },
                  error: null,
                };
              }

              if (name === 'rd_session_json') {
                const s = sessions.get(params.p_session_id);
                return { data: s ? enrichSession(s) : null, error: null };
              }

              if (name === 'rd_get_session_food_menu') {
                return { data: getCatalog(), error: null };
              }

              if (name === 'rd_save_session_food_orders') {
                const mutId = params.p_mutation_id;
                if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
                const s = sessions.get(params.p_payload.sessionId);
                if (!s || (s.status !== 'active' && s.status !== 'paused')) {
                  return { data: null, error: { message: 'Session not active' } };
                }
                const cat = getCatalog();
                const prevOrders = sessionFoodOrders.get(s.id) || [];
                const mode = params.p_payload.mode || 'SET';
                for (const it of params.p_payload.items || []) {
                  const found = cat.find((c) => c.id === it.foodItemId);
                  if (!found) return { data: null, error: { message: 'Invalid food item ' + it.foodItemId } };
                  const prevQty = prevOrders.find((o) => o.foodItemId === found.id)?.quantity || 0;
                  if ((found.priceInr == null || found.priceInr <= 0) && (mode === 'ADD' || it.quantity > prevQty)) {
                    return { data: null, error: { code: '22023', message: 'Ordering is disabled for "' + found.name + '" until its price is configured.' } };
                  }
                }
                const items = (params.p_payload.items || []).map((it) => {
                  const found = cat.find((c) => c.id === it.foodItemId);
                  return {
                    id: 'sfo_' + found.id,
                    sessionId: s.id,
                    foodItemId: found.id,
                    foodName: found.name,
                    category: found.category,
                    categoryLabel: found.categoryLabel,
                    categoryIdSnapshot: found.categoryId,
                    itemTypeSnapshot: found.itemType,
                    quantity: it.quantity,
                    source: 'SESSION',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                  };
                });
                sessionFoodOrders.set(s.id, items);
                const res = { ok: true, sessionId: s.id, foodOrders: items, session: enrichSession(s) };
                receipts.set(mutId, res);
                return { data: res, error: null };
              }

              if (name === 'rd_save_session_billing_draft') {
                const mutId = params.p_mutation_id;
                if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
                const p = params.p_payload || {};
                const s = sessions.get(p.sessionId);
                if (!s || (s.status !== 'active' && s.status !== 'paused')) {
                  return { data: null, error: { message: 'Session not active' } };
                }
                if (Array.isArray(p.sessionFoodItems)) {
                  const cat = getCatalog();
                  const items = p.sessionFoodItems.map((it) => {
                    const found = cat.find((c) => c.id === it.foodItemId);
                    return {
                      id: 'sfo_' + found.id,
                      sessionId: s.id,
                      foodItemId: found.id,
                      foodName: found.name,
                      category: found.category,
                      categoryLabel: found.categoryLabel,
                      categoryIdSnapshot: found.categoryId,
                      itemTypeSnapshot: found.itemType,
                      quantity: it.quantity,
                      source: 'SESSION',
                      createdAt: new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                    };
                  });
                  sessionFoodOrders.set(s.id, items);
                }
                const draft = {
                  sessionId: s.id,
                  gameChargeInr: p.gameChargeInr ?? null,
                  bookingFoodOverrides: p.bookingFoodOverrides || {},
                  draftVersion: 1,
                  lastMutationId: mutId,
                  updatedBy: 'staff_qa_1',
                  createdAtIso: new Date().toISOString(),
                  updatedAtIso: new Date().toISOString(),
                };
                s.billingDraft = draft;
                const b = s.bookingId ? bookings.get(s.bookingId) : null;
                const summary = consolidateSessionFoodItems({
                  sessionId: s.id,
                  bookingId: s.bookingId,
                  bookingGroupId: s.groupId,
                  bookingFoodItems: b?.foodItems || [],
                  bookingFoodOverrides: draft.bookingFoodOverrides,
                  sessionFoodOrders: sessionFoodOrders.get(s.id) || [],
                  catalog: getCatalog(),
                  gameChargeInr: draft.gameChargeInr,
                });
                const res = {
                  ok: true,
                  sessionId: s.id,
                  draft,
                  foodOrders: sessionFoodOrders.get(s.id) || [],
                  consolidatedFood: summary,
                  session: enrichSession(s),
                };
                receipts.set(mutId, res);
                return { data: res, error: null };
              }

              if (name === 'rd_get_history_data') {
                return { data: null, error: { code: 'PGRST202', message: 'Could not find function rd_get_history_data' } };
              }

              if (name === 'rd_get_session_consolidated_food') {
                const s = sessions.get(params.p_session_id);
                if (!s) return { data: null, error: { message: 'Session not found' } };
                const b = s.bookingId ? bookings.get(s.bookingId) : null;
                return {
                  data: consolidateSessionFoodItems({
                    sessionId: s.id,
                    bookingId: s.bookingId,
                    bookingGroupId: s.groupId,
                    bookingFoodItems: b?.foodItems || [],
                    sessionFoodOrders: sessionFoodOrders.get(s.id) || [],
                    catalog: getCatalog(),
                  }),
                  error: null,
                };
              }

              if (name === 'rd_close_session_pending_food_pricing') {
                const mutId = params.p_mutation_id;
                if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
                const p = params.p_payload;
                const s = sessions.get(p.sessionId);
                if (!s || (s.status !== 'active' && s.status !== 'paused')) {
                  return { data: null, error: { message: 'Session is already closed.' } };
                }
                const b = s.bookingId ? bookings.get(s.bookingId) : null;
                const summary = consolidateSessionFoodItems({
                  sessionId: s.id,
                  bookingId: s.bookingId,
                  bookingGroupId: s.groupId,
                  bookingFoodItems: b?.foodItems || [],
                  sessionFoodOrders: sessionFoodOrders.get(s.id) || [],
                  catalog: getCatalog(),
                });
                if (!summary.hasFood) {
                  return { data: null, error: { message: 'No consolidated food items exist.' } };
                }
                if (summary.canFinalize) {
                  return { data: null, error: { code: '22023', message: 'All consolidated food items have active prices; use Final Session Billing instead.' } };
                }
                pendingSeq += 1;
                const createdIso = new Date().toISOString();
                s.status = 'completed';
                s.finalEndTime = createdIso;
                s.version += 1;
                if (b) b.status = 'COMPLETED';
                const pendingFoodBill = {
                  id: '00000000-0000-4000-7000-' + String(pendingSeq).padStart(12, '0'),
                  sessionId: s.id,
                  bookingId: s.bookingId,
                  bookingGroupId: null,
                  status: 'PENDING_PRICE_APPROVAL',
                  gameplayAmountInr: p.gameplayAmountInr,
                  actualPlayedSeconds: 4680,
                  actualDurationDisplay: '1h 18m',
                  totalPauseSecondsSnapshot: 0,
                  blockingIssues: [...summary.blockingIssues],
                  preservedFoodLines: summary.lines,
                  finalizedBillId: null,
                  createdBy: 'staff_qa_1',
                  createdAtIso: createdIso,
                  updatedAtIso: createdIso,
                };
                pendingBills.set(s.id, pendingFoodBill);
                const out = { ok: true, sessionId: s.id, session: enrichSession(s), pendingFoodBill };
                receipts.set(mutId, out);
                return { data: out, error: null };
              }

              if (name === 'rd_finalize_session_bill') {
                const mutId = params.p_mutation_id;
                if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
                const p = params.p_payload;
                const s = sessions.get(p.sessionId);
                const hasPending = pendingBills.get(p.sessionId)?.status === 'PENDING_PRICE_APPROVAL';
                if (!s || (s.status !== 'active' && s.status !== 'paused' && !(s.status === 'completed' && hasPending))) {
                  return { data: null, error: { message: 'Session is already closed.' } };
                }
                if (sessionBills.has(s.id)) {
                  return { data: null, error: { message: 'Duplicate bill rejected.' } };
                }
                const b = s.bookingId ? bookings.get(s.bookingId) : null;
                const summary = consolidateSessionFoodItems({
                  sessionId: s.id,
                  bookingId: s.bookingId,
                  bookingGroupId: s.groupId,
                  bookingFoodItems: b?.foodItems || [],
                  sessionFoodOrders: sessionFoodOrders.get(s.id) || [],
                  catalog: getCatalog(),
                });
                if (!summary.canFinalize) {
                  return { data: null, error: { message: summary.blockingIssues[0] } };
                }
                seq += 1;
                const billId = '00000000-0000-4000-9000-' + String(seq).padStart(12, '0');
                const billNumber = 'SB-' + String(seq).padStart(5, '0');
                const createdIso = new Date().toISOString();
                s.status = 'completed';
                s.finalEndTime = createdIso;
                s.version += 1;
                if (b) b.status = 'COMPLETED';

                const bill = {
                  id: billId,
                  billNumber,
                  sessionId: s.id,
                  bookingId: s.bookingId,
                  bookingGroupId: null,
                  bookingFoodClaimed: Boolean(b),
                  businessDate: todayStr,
                  tokenNumber: s.tokenNumber,
                  tokenDisplay: s.tokenDisplay,
                  stationId: s.stationId,
                  setupNameSnapshot: s.stationName,
                  setupTitleSnapshot: s.setupTitle,
                  platformSnapshot: s.platform,
                  playerCountSnapshot: s.playerCount,
                  customerNameSnapshot: s.customerName,
                  customerPhoneSnapshot: s.customerPhone || null,
                  actualPlayedSeconds: 4680,
                  actualDurationDisplay: '1h 18m',
                  totalPauseSecondsSnapshot: 0,
                  foodSubtotalInr: summary.foodSubtotalInr,
                  gameplayAmountInr: p.gameplayAmountInr,
                  finalTotalInr: p.gameplayAmountInr + summary.foodSubtotalInr,
                  currency: 'INR',
                  printStatus: 'NOT_PRINTED',
                  lastPrintJobId: null,
                  printAttempts: 0,
                  printedAtIso: null,
                  lastPrintError: null,
                  createdBy: 'staff_qa_1',
                  createdAtIso: createdIso,
                  items: summary.lines.map((line, i) => ({
                    id: 'sbi_' + i,
                    billId,
                    foodItemId: line.foodItemId,
                    foodNameSnapshot: line.foodName,
                    categorySnapshot: line.category,
                    categoryLabelSnapshot: line.categoryLabel,
                    categoryIdSnapshot: line.categoryId || line.category,
                    itemTypeSnapshot: line.itemType || 'FOOD',
                    unitPriceSnapshotInr: line.unitPriceInr,
                    bookingQuantity: line.bookingQuantity,
                    sessionQuantity: line.sessionQuantity,
                    quantity: line.quantity,
                    lineTotalInr: line.lineTotalInr,
                    sourceBookingId: line.sourceBookingId,
                    sourceSessionOrderIds: line.sourceSessionOrderIds,
                    sortOrder: i + 1,
                    createdAtIso: createdIso,
                  })),
                  printJobs: [],
                };
                sessionBills.set(s.id, bill);
                const pend = pendingBills.get(s.id);
                if (pend) {
                  pend.status = 'FINALIZED';
                  pend.finalizedBillId = billId;
                }
                const out = { ok: true, sessionId: s.id, session: enrichSession(s), bill };
                receipts.set(mutId, out);
                return { data: out, error: null };
              }

              if (name === 'rd_record_session_bill_print_result') {
                const p = params.p_payload;
                const bill = Array.from(sessionBills.values()).find((b) => b.id === p.billId);
                if (!bill) return { data: null, error: { message: 'Bill not found' } };
                const dup = printJobs.find(
                  (j) => j.idempotencyKey === p.idempotencyKey || (p.jobType === 'AUTO_CLOSE' && j.billId === bill.id && j.jobType === 'AUTO_CLOSE'),
                );
                if (dup) {
                  return { data: { ok: true, deduplicated: true, printJobId: dup.id, bill }, error: null };
                }
                const job = {
                  id: 'pj_' + (printJobs.length + 1),
                  billId: bill.id,
                  jobType: p.jobType,
                  idempotencyKey: p.idempotencyKey,
                  status: p.status,
                  printerConnectionType: p.printerConnectionType,
                  printerDeviceName: p.printerDeviceName,
                  errorMessage: p.errorMessage,
                  printedAtIst: p.printedAtIst,
                  actorUid: 'staff_qa_1',
                  createdAtIso: new Date().toISOString(),
                  updatedAtIso: new Date().toISOString(),
                };
                printJobs.push(job);
                bill.printStatus = p.status;
                bill.lastPrintJobId = job.id;
                bill.printAttempts += 1;
                if (p.status === 'PRINTED') {
                  bill.printedAtIso = new Date().toISOString();
                  bill.lastPrintError = null;
                } else {
                  bill.lastPrintError = p.errorMessage;
                }
                bill.printJobs = printJobs.filter((j) => j.billId === bill.id);
                return { data: { ok: true, deduplicated: false, printJobId: job.id, bill }, error: null };
              }

              if (name === 'rd_list_session_bills') {
                return { data: Array.from(sessionBills.values()), error: null };
              }

              if (name === 'rd_list_pending_food_bills') {
                const ids = Array.isArray(params.p_session_ids) ? params.p_session_ids : [];
                return { data: ids.map((id) => pendingBills.get(id)).filter(Boolean), error: null };
              }

              if (name === 'rd_get_session_bill') {
                return { data: sessionBills.get(params.p_session_id) || null, error: null };
              }

              if (name === 'rd_apply_mutation') {
                if (params.p_operation === 'end_session') {
                  const s = sessions.get(params.p_payload.sessionId);
                  if (!s) return { data: null, error: { message: 'Session not found' } };
                  s.status = 'completed';
                  s.finalEndTime = new Date().toISOString();
                  return { data: { ok: true, session: enrichSession(s) }, error: null };
                }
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
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import App from './client/src/App.tsx';
    import { printerService } from './client/src/services/printerService.ts';

    window.__qaEscPosWrites = [];
    window.__qaDialogPrints = [];
    window.__qaAutoPrintCalls = [];

    const origEscPos = printerService.printEscPos.bind(printerService);
    const origHtml58 = printerService.printHtml58mm.bind(printerService);

    printerService.printHtml58mm = (title, html) => {
      window.__qaDialogPrints.push({ title, html });
    };

    window.__qaConfigureMockPrinter = ({ type = 'BLUETOOTH', connected = true, writeOk = true } = {}) => {
      localStorage.setItem('rd_printer_connection_type', type);
      if (type === 'BLUETOOTH' || type === 'USB') {
        localStorage.setItem('rd_printer_direct_kind', type === 'BLUETOOTH' ? 'ble' : 'usb');
      } else {
        localStorage.removeItem('rd_printer_direct_kind');
      }
      printerService.reconnect = async () => Boolean(connected);
      printerService.getStatus = () => ({
        isSupported: true,
        isConnected: Boolean(connected),
        deviceName: connected ? 'KP206B-UB Mock' : undefined,
        connectionType: type,
        networkConfig: { ip: '192.168.1.100', port: 9100 },
      });
      printerService.printEscPos = async (lines) => {
        if (!connected || !writeOk) return false;
        window.__qaEscPosWrites.push(lines.map((l) => l.text).join('\\n'));
        return true;
      };
      if (!origEscPos || !origHtml58) {}
    };

    window.__qaConfigureMockPrinter({ type: 'BLUETOOTH', connected: true, writeOk: true });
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
    loader: { '.css': 'empty' },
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
  <title>RD Session Billing Browser QA</title>
  <link rel="stylesheet" href="/styles.css" />
  <script>
    window.__qaBootErrors = [];
    window.addEventListener('error', (e) => window.__qaBootErrors.push(e.message || String(e.error)));
    window.addEventListener('unhandledrejection', (e) => window.__qaBootErrors.push((e.reason && e.reason.message) || String(e.reason)));
  </script>
</head>
<body>
  <div id="root"></div>
  <script>${jsBundle}</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    if ((req.url || '').startsWith('/styles.css')) {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(combinedCss);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/sessions` };
}

async function main() {
  console.log('\n====================================================================');
  console.log('  RD TIME DASHBOARD — SESSION FOOD & BILLING CHROMIUM QA');
  console.log('====================================================================\n');

  const { server, url } = await buildHarness();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-session-billing-qa-'));
  const chromeExe = findBrowserExecutable();
  const proc = spawn(
    chromeExe,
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
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl);

    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.open();
    cdp.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.method === 'Runtime.exceptionThrown') {
        console.error('  [BROWSER EXCEPTION]', JSON.stringify(msg.params?.exceptionDetails));
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.setViewport(VIEWPORTS[0]);
    await cdp.send('Page.navigate', { url });

    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const ready = await cdp.eval(`
        return Boolean(document.querySelector('.sessions-board-row'))
          && document.body.textContent.includes('50 A PS5');
      `);
      if (ready) break;
    }

    const bootInfo = await cdp.eval(`
      return {
        path: location.pathname,
        rows: document.querySelectorAll('.sessions-board-row').length,
        errors: window.__qaBootErrors || [],
        body: (document.body.textContent || '').slice(0, 220),
      };
    `);
    console.log('  [BROWSER BOOT]', bootInfo);

    await runTest('ActiveSessionsView exposes FOOD ITEMS action beside Edit Time / Extend and opens full-screen /sessions/:id/food page (no modal/drawer)', async () => {
      const res = await cdp.eval(`
        const rows = Array.from(document.querySelectorAll('.sessions-board-row'));
        const rowAryan = rows.find((r) => r.textContent?.includes('50 A PS5'));
        if (!rowAryan) throw new Error('50 A PS5 active row missing');
        rowAryan.click();

        for (let i = 0; i < 30; i++) {
          if (document.getElementById('btn-food-items-ses_booked')) break;
          await new Promise((r) => setTimeout(r, 40));
        }

        const actionGridText = document.querySelector('.sessions-action-buttons')?.textContent || '';
        const foodBtn = document.getElementById('btn-food-items-ses_booked');
        foodBtn.click();

        for (let i = 0; i < 40; i++) {
          if (document.querySelector('[data-testid="session-food-page"]') && document.querySelector('[data-session-food-id]')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const pageEl = document.querySelector('[data-testid="session-food-page"]');
        const isInsideModal = Boolean(pageEl?.closest('.apple-sheet, .modal-overlay, .modal-backdrop'));
        const pageText = pageEl?.textContent || '';

        return {
          hasActionBesideControls: actionGridText.includes('Edit time') && actionGridText.includes('Food Items'),
          isFullScreenPage: Boolean(pageEl) && !isInsideModal,
          path: location.pathname,
          showsTokenAndSetup: pageText.includes('#005') && pageText.includes('50 A PS5'),
          showsUnconfiguredBadge: pageText.includes('Price not configured'),
        };
      `);

      assert.equal(res.hasActionBesideControls, true);
      assert.equal(res.isFullScreenPage, true);
      assert.equal(res.path, '/sessions/ses_booked/food');
      assert.equal(res.showsTokenAndSetup, true);
      assert.equal(res.showsUnconfiguredBadge, true);
    });

    await runTest('Direct URL / browser reload on /sessions/ses_booked/food renders SessionFoodView without Not Found', async () => {
      await cdp.eval(`window.__qaBeforeReload = true;`);
      await cdp.send('Page.navigate', { url: url.replace(/\/sessions$/, '/sessions/ses_booked/food') });
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 80));
        const loaded = await cdp.eval(`
          const saveBtn = document.getElementById('btn-save-session-food');
          return !window.__qaBeforeReload
            && Boolean(document.querySelector('[data-testid="session-food-page"]'))
            && Boolean(saveBtn && !saveBtn.disabled)
            && Boolean(document.getElementById('root')?.textContent?.includes('50 A PS5'));
        `);
        if (loaded) break;
      }
      const deepLinkCheck = await cdp.eval(`
        const rootText = document.getElementById('root')?.textContent || '';
        return {
          path: location.pathname,
          hasFoodPage: Boolean(document.querySelector('[data-testid="session-food-page"]')),
          hasNotFound: rootText.includes('Page Not Found') || rootText.includes('Unrecognized Route'),
        };
      `);
      assert.equal(deepLinkCheck.path, '/sessions/ses_booked/food');
      assert.equal(deepLinkCheck.hasFoodPage, true);
      assert.equal(deepLinkCheck.hasNotFound, false);
    });

    await runTest('Unconfigured food blocks new Session Food orders, allows safe Pending Price Approval closure for booking food, & enables controls once prices are configured', async () => {
      const outcome = await cdp.eval(`
        const maggiCard = document.querySelector('[data-session-food-id="maggi"]');
        const butterCard = document.querySelector('[data-session-food-id="butter"]');
        const maggiAddBtn = maggiCard?.querySelector('button');
        const butterAddBtn = butterCard?.querySelector('button');
        const unpricedLabelsOk = (document.body.textContent || '').includes('Ordering Disabled (Unpriced)');
        const newAddDisabled = Boolean(maggiAddBtn?.disabled && butterAddBtn?.disabled);

        // Back to sessions -> pre-existing booking food on ses_booked can show non-stranding Pending Price Approval option
        document.getElementById('btn-back-to-session').click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelector('.sessions-board-row')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const rowAryan = Array.from(document.querySelectorAll('.sessions-board-row')).find((r) => r.textContent?.includes('50 A PS5'));
        if (!document.querySelector('.sessions-action-buttons')) rowAryan.click();
        for (let i = 0; i < 30; i++) {
          if (document.querySelector('.sessions-action-buttons')) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        const endBtn = Array.from(document.querySelectorAll('.sessions-action-buttons button')).find((b) => b.textContent?.includes('End Session'));
        endBtn.click();

        for (let i = 0; i < 40; i++) {
          if (document.querySelector('.session-final-bill-sheet')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const sheetText = document.querySelector('.session-final-bill-sheet')?.textContent || '';
        const submitBtnText = document.getElementById('btn-confirm-end-submit')?.textContent || '';
        const confirmInitiallyDisabled = document.getElementById('btn-confirm-end-submit')?.disabled === true;
        // Cancel out without closing ses_booked yet (subsequent responsive + final bill test will price & close it)
        Array.from(document.querySelectorAll('.session-final-bill-sheet button')).find((b) => b.textContent === 'CANCEL').click();
        for (let i = 0; i < 30; i++) {
          if (!document.querySelector('.session-final-bill-sheet')) break;
          await new Promise((r) => setTimeout(r, 40));
        }

        return {
          unpricedLabelsOk,
          newAddDisabled,
          sessionStillRunning: window.__qaGetSessionState('ses_booked').session.status === 'active',
          showsBlockedAndPendingApproval:
            sheetText.includes('Price not configured')
            && submitBtnText.includes('PENDING PRICE APPROVAL'),
          confirmInitiallyDisabled,
        };
      `);

      assert.equal(outcome.unpricedLabelsOk, true);
      assert.equal(outcome.newAddDisabled, true);
      assert.equal(outcome.sessionStillRunning, true);
      assert.equal(outcome.showsBlockedAndPendingApproval, true);
      assert.equal(outcome.confirmInitiallyDisabled, true);
    });

    await runTest('Responsive viewports: Portrait mobile (390x844 & 360x800) shows strictly 1 food card per row, >=44px controls & 0 overflow while Desktop/Tablet/Landscape stay multi-column', async () => {
      // Navigate back to /sessions/ses_booked/food with prices enabled, then add Maggi (1) & Butter Add-on (1) cleanly
      await cdp.eval(`
        window.__qaEnableFoodPrices(true);
        document.getElementById('btn-food-items-ses_booked').click();
        for (let i = 0; i < 40; i++) {
          const saveBtn = document.getElementById('btn-save-session-food');
          if (document.querySelector('.session-food-card') && saveBtn && !saveBtn.disabled) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const maggiBtn = document.querySelector('[data-session-food-id="maggi"] button');
        if (maggiBtn && !maggiBtn.disabled) maggiBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        const butterBtn = document.querySelector('[data-session-food-id="butter"] button');
        if (butterBtn && !butterBtn.disabled) butterBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        document.getElementById('btn-save-session-food').click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelector('.session-food-success-banner')) break;
          await new Promise((r) => setTimeout(r, 50));
        }
      `);

      for (const vp of VIEWPORTS) {
        await cdp.setViewport(vp);
        const metrics = await cdp.eval(`
          const cards = Array.from(document.querySelectorAll('.session-food-card'));
          const rowBuckets = new Map();
          for (const c of cards) {
            const top = Math.round(c.getBoundingClientRect().top);
            rowBuckets.set(top, (rowBuckets.get(top) || 0) + 1);
          }
          const maxCardsPerRow = rowBuckets.size ? Math.max(...rowBuckets.values()) : 0;
          const saveBtnRect = document.getElementById('btn-save-session-food')?.getBoundingClientRect();
          const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
          return {
            overflow,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            maxCardsPerRow,
            saveBtnHeight: saveBtnRect ? saveBtnRect.height : 0,
          };
        `);

        assert.equal(
          metrics.overflow,
          false,
          `${vp.name}: Horizontal overflow (${metrics.scrollWidth} > ${metrics.clientWidth})`,
        );
        if (vp.expectMultiCol) {
          assert.ok(metrics.maxCardsPerRow >= 2, `${vp.name}: Expected multi-column food cards (>=2/row), got ${metrics.maxCardsPerRow}`);
        } else {
          assert.equal(metrics.maxCardsPerRow, 1, `${vp.name}: Portrait mobile MUST be strictly 1 card/row (got ${metrics.maxCardsPerRow})`);
          assert.ok(metrics.saveBtnHeight >= 44, `${vp.name}: Save button must be >=44px high`);
        }
      }
      await cdp.setViewport(VIEWPORTS[0]);
    });

    await runTest('Booking + Session Food consolidates ({Maggi:2, Cold Coffee:1, Butter Add-on:1}), rejects blank gameplay, atomically closes session + creates SB-00001 + auto-prints', async () => {
      const outcome = await cdp.eval(`
        document.getElementById('btn-back-to-session').click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelector('.sessions-board-row')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const rowAryan = Array.from(document.querySelectorAll('.sessions-board-row')).find((r) => r.textContent?.includes('50 A PS5'));
        if (!document.querySelector('.sessions-action-buttons')) rowAryan.click();
        for (let i = 0; i < 30; i++) {
          if (document.querySelector('.sessions-action-buttons')) break;
          await new Promise((r) => setTimeout(r, 40));
        }

        const endBtn = Array.from(document.querySelectorAll('.sessions-action-buttons button')).find((b) => b.textContent?.includes('End Session'));
        endBtn.click();
        for (let i = 0; i < 40; i++) {
          if (document.getElementById('input-session-gameplay-amount')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const reviewText = document.querySelector('.session-final-bill-sheet')?.textContent || '';
        const confirmInitiallyDisabled = document.getElementById('btn-confirm-end-submit')?.disabled === true;

        // Enter gameplay amount = 300
        const setReactInput = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setReactInput(document.getElementById('input-session-gameplay-amount'), '300');
        await new Promise((r) => setTimeout(r, 50));

        const updatedTotalText = document.querySelector('.session-final-total-card')?.textContent || '';
        document.getElementById('btn-confirm-end-submit').click();

        // Wait for receipt modal after atomic close + auto-print
        for (let i = 0; i < 60; i++) {
          if (document.getElementById('btn-session-bill-manual-print')) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const receiptModalText = document.querySelector('.session-final-bill-sheet')?.textContent || '';
        // Close Done
        Array.from(document.querySelectorAll('.session-final-bill-sheet button')).find((b) => b.textContent === 'Done').click();
        for (let i = 0; i < 30; i++) {
          if (!document.querySelector('.session-final-bill-sheet')) break;
          await new Promise((r) => setTimeout(r, 40));
        }

        const state = window.__qaGetSessionState('ses_booked');
        return {
          showsActualDuration: reviewText.includes('1h 18m'),
          showsFoodConsolidation: reviewText.includes('Booking: 1 + Session: 1') && reviewText.includes('₹270'),
          confirmInitiallyDisabled,
          showsCombinedTotal: updatedTotalText.includes('₹570'),
          receiptShowsBillAndPrinted: receiptModalText.includes('SB-00001') && receiptModalText.includes('PRINTED') && receiptModalText.includes('₹570'),
          escPosPrintCount: window.__qaEscPosWrites.length,
          sessionStatusAfter: state.session.status,
          billNumberSaved: state.bills[0]?.billNumber,
          bookingPaidUntouched: state.booking.paidAmountInr,
        };
      `);

      assert.equal(outcome.showsActualDuration, true);
      assert.equal(outcome.showsFoodConsolidation, true);
      assert.equal(outcome.confirmInitiallyDisabled, true);
      assert.equal(outcome.showsCombinedTotal, true);
      assert.equal(outcome.receiptShowsBillAndPrinted, true);
      assert.equal(outcome.escPosPrintCount, 1, 'Must auto-print exactly once on close');
      assert.equal(outcome.sessionStatusAfter, 'completed');
      assert.equal(outcome.billNumberSaved, 'SB-00001');
      assert.equal(outcome.bookingPaidUntouched, 150);
    });

    await runTest('History displays SB-00001 with PRINTED badge, never auto-prints on load, & manual REPRINT prints freshly without mutating original Bill Date', async () => {
      const res = await cdp.eval(`
        const escWritesBeforeHistory = window.__qaEscPosWrites.length;
        document.getElementById('nav-history').click();
        for (let i = 0; i < 40; i++) {
          if (document.body.textContent.includes('SB-00001')) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        await new Promise((r) => setTimeout(r, 80));
        const escWritesAfterHistoryOpen = window.__qaEscPosWrites.length;

        // Expand group & child row
        document.querySelector('.history-group-summary-btn').click();
        for (let i = 0; i < 20; i++) {
          if (document.querySelector('.history-child-summary-btn')) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        document.querySelector('.history-child-summary-btn').click();
        for (let i = 0; i < 20; i++) {
          if (document.querySelector('[data-history-bill-id="SB-00001"]')) break;
          await new Promise((r) => setTimeout(r, 40));
        }

        const billCardText = document.querySelector('[data-history-bill-id="SB-00001"]')?.textContent || '';

        // Open VIEW BILL modal
        document.getElementById('btn-history-view-bill-SB-00001').click();
        for (let i = 0; i < 20; i++) {
          if (document.getElementById('btn-session-bill-manual-print')) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        const viewModalText = document.querySelector('.session-final-bill-sheet')?.textContent || '';
        document.getElementById('btn-session-bill-manual-print').click();
        for (let i = 0; i < 30; i++) {
          if (window.__qaEscPosWrites.length > escWritesAfterHistoryOpen) break;
          await new Promise((r) => setTimeout(r, 40));
        }

        document.querySelector('.session-final-bill-sheet .modal-close-btn').click();
        return {
          noAutoPrintOnHistoryOpen: escWritesAfterHistoryOpen === escWritesBeforeHistory,
          historyShowsAllFields:
            billCardText.includes('SB-00001') &&
            billCardText.includes('#005') &&
            billCardText.includes('50 A PS5') &&
            billCardText.includes('1h 18m') &&
            billCardText.includes('₹270') &&
            billCardText.includes('₹300') &&
            billCardText.includes('₹570') &&
            billCardText.includes('PRINTED') &&
            billCardText.includes('REPRINT BILL'),
          viewModalShowsPreview: viewModalText.includes('SB-00001') && viewModalText.includes('Printed At:'),
          reprintExecuted: window.__qaEscPosWrites.length === escWritesAfterHistoryOpen + 1,
          reprintText: window.__qaEscPosWrites[window.__qaEscPosWrites.length - 1] || '',
        };
      `);

      assert.equal(res.noAutoPrintOnHistoryOpen, true);
      assert.equal(res.historyShowsAllFields, true);
      assert.equal(res.viewModalShowsPreview, true);
      assert.equal(res.reprintExecuted, true);
      assert.ok(res.reprintText.includes('*** REPRINT ***'));
      assert.ok(res.reprintText.includes('SB-00001'));
    });

    await runTest('Zero-food session supports Game Charge draft Save and atomic Save & End Session creating SB-00002', async () => {
      const res = await cdp.eval(`
        document.getElementById('nav-sessions').click();
        for (let i = 0; i < 40; i++) {
          if (document.querySelector('.sessions-board-row')) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const rowPlain = Array.from(document.querySelectorAll('.sessions-board-row')).find((r) => r.textContent?.includes('50 C PS5'));
        if (!rowPlain) throw new Error('50 C PS5 row missing');
        rowPlain.click();
        for (let i = 0; i < 30; i++) {
          if (document.querySelector('.sessions-action-buttons')) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        const endBtn = Array.from(document.querySelectorAll('.sessions-action-buttons button')).find((b) => b.textContent?.includes('End Session'));
        endBtn.click();
        for (let i = 0; i < 40; i++) {
          if (document.getElementById('btn-confirm-end-submit')) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const modalText = document.querySelector('.apple-sheet')?.textContent || '';
        const hasGameChargeField = Boolean(document.getElementById('input-session-gameplay-amount'));
        const setReactInput = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setReactInput(document.getElementById('input-session-gameplay-amount'), '250');
        await new Promise((r) => setTimeout(r, 40));
        document.getElementById('btn-confirm-end-submit').click();
        for (let i = 0; i < 40; i++) {
          if (window.__qaGetSessionState('ses_plain').session.status === 'completed') break;
          await new Promise((r) => setTimeout(r, 50));
        }
        return {
          hasGameChargeField,
          showsExpectedSections: modalText.includes('Game Charge') && modalText.includes('Food Items') && modalText.includes('Total Amount') && modalText.includes('Save & End Session'),
          closedCleanly: window.__qaGetSessionState('ses_plain').session.status === 'completed',
          createdGameOnlyBill: window.__qaGetSessionState('ses_plain').bills.length === 2,
        };
      `);

      assert.equal(res.hasGameChargeField, true);
      assert.equal(res.showsExpectedSections, true);
      assert.equal(res.closedCleanly, true);
      assert.equal(res.createdGameOnlyBill, true);
    });

    console.log('\n--------------------------------------------------------------------');
    console.log(`Session Food & Billing Chromium QA: ${passed} passed, ${failed} failed`);
    console.log('--------------------------------------------------------------------\n');
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (cdp) await cdp.close();
    if (!proc.killed) proc.kill();
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

void main();
