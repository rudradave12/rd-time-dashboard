import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import WebSocket from 'ws';
import ExcelJS from 'exceljs';
import * as foodMenuAdminApiModule from '../client/src/services/foodMenuAdminApi.ts';

const {
  createFoodMenuAdminApi,
  FoodMenuAdminApiError,
} = foodMenuAdminApiModule;
import { formatPosBillHtml, formatPosBillReceipt } from '../client/src/utils/posReceiptFormatter.ts';
import {
  exportPosFinancialsToCsv,
  exportPosFinancialsToExcel,
  exportPosFinancialsToPdf,
  validatePosExportConsistency,
} from '../client/src/utils/posReportExporter.ts';
import {
  TEST_DYNAMIC_FOOD_CATEGORIES,
  TEST_LIVE_DYNAMIC_FOOD_CATALOG,
} from './fixtures/dynamicFoodCatalogFixture.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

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
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for headless browser DevToolsActivePort');
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  async open() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Browser eval exception',
      );
    }
    return res.result?.value;
  }
  async setViewport({ width, height }) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 844,
    });
  }
  async close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — DYNAMIC FOOD MENU, ADD-ONS, RBAC & SYNC QA');
console.log('====================================================================\n');

// --- PART A: Unit & Export Validation -----------------------------------------
await runTest('foodMenuAdminApi enforces validation, classifies Firebase auth/conflict errors, removes role/admin APIs, & emits sync events', async () => {
  assert.equal(foodMenuAdminApiModule.upsertFoodMenuAdmin, undefined, 'Obsolete upsertFoodMenuAdmin export must not exist');
  assert.equal(foodMenuAdminApiModule.normalizeFoodMenuRole, undefined, 'Obsolete normalizeFoodMenuRole export must not exist');

  let cacheInvalidated = 0;
  let changeEmitted = 0;
  let serverErrCode = null;
  let serverErrMsg = '';
  let authTokenValue = 'mock-firebase-token';

  const api = createFoodMenuAdminApi({
    invokeRpc: async (fnName) => {
      assert.notEqual(fnName, 'rd_food_menu_upsert_admin', 'Must never call removed rd_food_menu_upsert_admin RPC');
      if (serverErrMsg) {
        return { data: null, error: { code: serverErrCode, message: serverErrMsg } };
      }
      return {
        data: {
          ok: true,
          catalog: {
            catalogVersion: 'v-custom-1',
            categories: TEST_DYNAMIC_FOOD_CATEGORIES,
            items: TEST_LIVE_DYNAMIC_FOOD_CATALOG,
            access: { uid: 'firebase_user_1', authProvider: 'FIREBASE', authenticated: true, canManageMenu: true },
            canEdit: true,
          },
        },
        error: null,
      };
    },
    getAuthToken: async () => authTokenValue,
    isOnline: () => true,
    invalidateCaches: async () => { cacheInvalidated += 1; },
    onCatalogChanged: () => { changeEmitted += 1; },
  });

  // Client validation rejects empty category / invalid active price
  await assert.rejects(
    () => api.saveFoodCategory({ name: '   ', sortOrder: 1 }),
    (err) => err instanceof FoodMenuAdminApiError && err.code === 'VALIDATION_ERROR',
  );
  await assert.rejects(
    () => api.saveFoodItem({ name: 'Cheese Fries', categoryId: 'snacks_chaat', itemType: 'FOOD', priceInr: 0, sortOrder: 1, isActive: true }),
    (err) => err instanceof FoodMenuAdminApiError && err.code === 'VALIDATION_ERROR',
  );

  // Success broadcasts event & invalidates caches
  const res = await api.saveFoodCategory({ name: 'Fries & Sides', sortOrder: 6 });
  assert.equal(res.categories.length, 5);
  assert.equal(res.access.canManageMenu, true);
  assert.equal(res.canEdit, true);
  assert.equal(cacheInvalidated, 1);
  assert.equal(changeEmitted, 1);

  // Anonymous / missing Firebase token blocked client-side before RPC
  authTokenValue = '';
  await assert.rejects(
    () => api.fetchFoodMenuCatalog(true),
    (err) => err instanceof FoodMenuAdminApiError && err.code === 'AUTH_REQUIRED',
  );
  authTokenValue = 'mock-firebase-token';

  // Server 42501 foreign Firebase project / unauthenticated rejection classifies as FORBIDDEN
  serverErrCode = '42501';
  serverErrMsg = 'A valid signed-in Firebase account from the RD Dashboard Firebase project is required.';
  await assert.rejects(
    () => api.archiveFoodItem({ id: 'butter', restore: false }),
    (err) => err instanceof FoodMenuAdminApiError && err.code === 'FORBIDDEN',
  );

  // Server 23505 duplicate name classifies cleanly
  serverErrCode = '23505';
  serverErrMsg = 'A food item with name "Maggi" already exists.';
  await assert.rejects(
    () => api.saveFoodItem({ name: 'Maggi', categoryId: 'noodles', itemType: 'FOOD', priceInr: 80, sortOrder: 1, isActive: true }),
    (err) => err instanceof FoodMenuAdminApiError && err.code === 'DUPLICATE_NAME',
  );
});

await runTest('Receipts & Exports (CSV/Excel/PDF) support custom categories + ADD_ON badge while preserving historical bill snapshots', async () => {
  const historicalBill = {
    id: '00000000-0000-4000-8000-000000000101',
    billNumber: 'RD-00101',
    businessDate: '2026-12-12',
    customerName: 'Kabir Mehta',
    customerPhone: '9876543210',
    paymentMode: 'PARTIAL_CASH_UPI',
    cashAmountInr: 100,
    upiAmountInr: 130,
    totalReceivedInr: 230,
    subtotalInr: 230,
    discountInr: 0,
    totalAmountInr: 230,
    setupSubtotalInr: 0,
    foodSubtotalInr: 230,
    hasFoodItems: true,
    hasSetupItems: false,
    billKind: 'FOOD_ONLY',
    payments: [
      { id: 'pay_1', billId: '00000000-0000-4000-8000-000000000101', method: 'CASH', amountInr: 100, isAdjustment: false, recordedAtIso: '2026-12-12T10:00:00.000Z', recordedBy: 'owner_1' },
      { id: 'pay_2', billId: '00000000-0000-4000-8000-000000000101', method: 'UPI', amountInr: 130, isAdjustment: false, recordedAtIso: '2026-12-12T10:00:00.000Z', recordedBy: 'owner_1' },
    ],
    correctionCount: 0,
    lastCorrectedAtIso: null,
    createdAtIso: '2026-12-12T10:00:00.000Z',
    pricingSnapshotAtIso: '2026-12-12T10:00:00.000Z',
    createdBy: 'owner_1',
    updatedBy: 'owner_1',
    items: [],
    foodItems: [
      {
        id: 'pbfi_1',
        foodItemId: 'peri_peri_fries',
        foodNameSnapshot: 'Peri Peri Fries',
        categorySnapshot: 'fries_sides',
        categoryLabelSnapshot: 'Fries & Sides',
        categoryIdSnapshot: 'fries_sides',
        itemTypeSnapshot: 'FOOD',
        unitPriceSnapshotInr: 120,
        quantity: 1,
        lineTotalInr: 120,
      },
      {
        id: 'pbfi_2',
        foodItemId: 'maggi',
        foodNameSnapshot: 'Maggi',
        categorySnapshot: 'noodles',
        categoryLabelSnapshot: 'Noodles',
        categoryIdSnapshot: 'noodles',
        itemTypeSnapshot: 'FOOD',
        unitPriceSnapshotInr: 80,
        quantity: 1,
        lineTotalInr: 80,
      },
      {
        id: 'pbfi_3',
        foodItemId: 'melted_cheese',
        foodNameSnapshot: 'Melted Cheese',
        categorySnapshot: 'extra_add_ons',
        categoryLabelSnapshot: 'Extra Add-ons',
        categoryIdSnapshot: 'extra_add_ons',
        itemTypeSnapshot: 'ADD_ON',
        unitPriceSnapshotInr: 30,
        quantity: 1,
        lineTotalInr: 30,
      },
    ],
    corrections: [],
  };

  // Thermal ESC/POS + HTML receipt
  const receipt = formatPosBillReceipt(historicalBill);
  const thermalText = receipt.lines.map((l) => l.text).join('\n');
  assert.ok(thermalText.includes('Peri Peri Fries'));
  assert.ok(thermalText.includes('Melted Cheese [Add-on]'));
  const html = formatPosBillHtml(historicalBill);
  assert.ok(html.includes('Fries &amp; Sides') || html.includes('Peri Peri Fries'));
  assert.ok(html.includes('Add-on'));

  // Financials & Exports consistency
  const financials = {
    timeZone: 'Asia/Kolkata',
    dateRange: 'today',
    startDate: '2026-12-12',
    endDate: '2026-12-12',
    billCount: 1,
    totalBilledSalesInr: 230,
    totalSetupSalesInr: 0,
    totalFoodSalesInr: 230,
    totalCashInr: 100,
    totalUpiInr: 130,
    totalReceivedInr: 230,
    paymentBreakdown: {
      fullCashCount: 0,
      fullCashTotalInr: 0,
      fullUpiCount: 0,
      fullUpiTotalInr: 0,
      partialSplitCount: 1,
      partialCashInr: 100,
      partialUpiInr: 130,
      partialTotalInr: 230,
      ledgerCashInr: 100,
      ledgerUpiInr: 130,
    },
    setupRevenue: [],
    foodRevenue: [
      { foodItemId: 'peri_peri_fries', foodName: 'Peri Peri Fries', category: 'fries_sides', categoryLabel: 'Fries & Sides', itemType: 'FOOD', billCount: 1, totalQuantity: 1, totalRevenueInr: 120 },
      { foodItemId: 'maggi', foodName: 'Maggi', category: 'noodles', categoryLabel: 'Noodles', itemType: 'FOOD', billCount: 1, totalQuantity: 1, totalRevenueInr: 80 },
      { foodItemId: 'melted_cheese', foodName: 'Melted Cheese', category: 'extra_add_ons', categoryLabel: 'Extra Add-ons', itemType: 'ADD_ON', billCount: 1, totalQuantity: 1, totalRevenueInr: 30 },
    ],
    categoryRevenue: [
      { category: 'fries_sides', categoryLabel: 'Fries & Sides', categorySortOrder: 6, billCount: 1, totalRevenueInr: 120 },
      { category: 'noodles', categoryLabel: 'Noodles', categorySortOrder: 3, billCount: 1, totalRevenueInr: 80 },
      { category: 'extra_add_ons', categoryLabel: 'Extra Add-ons', categorySortOrder: 5, billCount: 1, totalRevenueInr: 30 },
    ],
    dailyBreakdown: [
      { businessDate: '2026-12-12', billCount: 1, totalBilledSalesInr: 230, totalSetupSalesInr: 0, totalFoodSalesInr: 230, totalCashInr: 100, totalUpiInr: 130, totalReceivedInr: 230 },
    ],
  };

  validatePosExportConsistency(financials, [historicalBill]);
  const csv = exportPosFinancialsToCsv({ financials, bills: [historicalBill], csvType: 'bill_details', includeBom: false });
  assert.ok(csv.content.includes('Peri Peri Fries'));
  assert.ok(csv.content.includes('Melted Cheese'));

  const xlsx = await exportPosFinancialsToExcel({ financials, bills: [historicalBill], generatedAtIso: '2026-12-12T12:00:00Z' });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(xlsx.bytes));
  const catSheet = wb.getWorksheet('Category-wise Revenue');
  assert.ok(catSheet);
  const catValues = [];
  catSheet.eachRow((r) => catValues.push(String(r.getCell(1).value)));
  assert.ok(catValues.includes('Fries & Sides'));
  assert.ok(catValues.includes('Extra Add-ons'));

  const pdf = await exportPosFinancialsToPdf({ financials, bills: [historicalBill], variant: 'detailed', generatedAtIso: '2026-12-12T12:00:00Z' });
  assert.match(new TextDecoder().decode(pdf.bytes.slice(0, 8)), /^%PDF-1\./);
});

// --- PART B: Full Headless Chromium Dynamic Menu Management & Cross-View QA ---
async function buildChromiumHarness() {
  const combinedCss = [
    'client/src/index.css',
    'client/src/styles/pos-bills.css',
    'client/src/styles/session-billing.css',
    'client/src/styles/food-menu-admin.css',
  ]
    .map((rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8'))
    .join('\n');

  const mockPlugin = {
    name: 'dynamic-food-qa-mocks',
    setup(build) {
      build.onResolve({ filter: /^firebase\/auth$/ }, () => ({
        path: 'mock-firebase-auth',
        namespace: 'mock-firebase-auth',
      }));
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => {
        if (args.path.endsWith('firebase.ts')) return { path: 'mock-firebase', namespace: 'mock-firebase' };
        return { path: 'mock-supabase', namespace: 'mock-supabase' };
      });

      build.onLoad({ filter: /.*/, namespace: 'mock-firebase-auth' }, () => ({
        contents: `
          window.__qaFirebaseSession = window.__qaFirebaseSession || {
            uid: 'firebase_dashboard_user_01',
            email: 'dashboard@rdgamezone.in',
            isAnonymous: false,
            iss: 'https://securetoken.google.com/rd-time-management-web',
            aud: 'rd-time-management-web',
            role: 'authenticated',
          };
          const authListeners = new Set();
          window.__qaEmitFirebaseAuth = (nextSession) => {
            window.__qaFirebaseSession = nextSession;
            const userObj = nextSession ? {
              uid: nextSession.uid,
              email: nextSession.email || 'dashboard@rdgamezone.in',
              isAnonymous: Boolean(nextSession.isAnonymous),
              getIdToken: async () => 'qa_firebase_jwt_' + nextSession.uid,
              getIdTokenResult: async () => ({
                token: 'qa_firebase_jwt_' + nextSession.uid,
                claims: {
                  role: nextSession.role,
                  iss: nextSession.iss,
                  aud: nextSession.aud,
                  sub: nextSession.uid,
                },
              }),
            } : null;
            for (const cb of authListeners) cb(userObj);
          };
          export function onAuthStateChanged(_auth, cb) {
            authListeners.add(cb);
            const cur = window.__qaFirebaseSession;
            setTimeout(() => {
              cb(cur ? {
                uid: cur.uid,
                email: cur.email || 'dashboard@rdgamezone.in',
                isAnonymous: Boolean(cur.isAnonymous),
                getIdToken: async () => 'qa_firebase_jwt_' + cur.uid,
                getIdTokenResult: async () => ({
                  token: 'qa_firebase_jwt_' + cur.uid,
                  claims: { role: cur.role, iss: cur.iss, aud: cur.aud, sub: cur.uid },
                }),
              } : null);
            }, 0);
            return () => authListeners.delete(cb);
          }
          export default {};
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'mock-firebase' }, () => ({
        contents: `
          const buildCurrentUser = () => {
            const cur = window.__qaFirebaseSession;
            if (!cur) return null;
            return {
              uid: cur.uid,
              email: cur.email || 'dashboard@rdgamezone.in',
              isAnonymous: Boolean(cur.isAnonymous),
              getIdToken: async () => 'qa_firebase_jwt_' + cur.uid,
              getIdTokenResult: async () => ({
                token: 'qa_firebase_jwt_' + cur.uid,
                claims: { role: cur.role, iss: cur.iss, aud: cur.aud, sub: cur.uid },
              }),
            };
          };
          export const firebaseAuth = {
            get currentUser() { return buildCurrentUser(); },
            onIdTokenChanged: () => () => {},
          };
          export const firebaseAuthPersistenceReady = Promise.resolve();
          export const getFirebaseIdToken = async () => {
            const u = buildCurrentUser();
            return u ? u.getIdToken() : null;
          };
          export const getFirebaseIdTokenResult = async () => {
            const u = buildCurrentUser();
            return u ? u.getIdTokenResult() : null;
          };
          export const signInWithFirebaseEmailPassword = async () => buildCurrentUser();
          export const signOutFromFirebase = async () => {};
          export default {};
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        resolveDir: rootDir,
        contents: `
          import { POS_SETUPS, POS_PRICING_RULES, POS_PRICING_VERSION } from '@rd-dashboard/shared';
          import { formatRdBillNumber, getPosIstBusinessDate } from './client/src/utils/posPricing.ts';
          import { TEST_DYNAMIC_FOOD_CATEGORIES, TEST_LIVE_DYNAMIC_FOOD_CATALOG } from './scripts/fixtures/dynamicFoodCatalogFixture.mjs';

          const now = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const todayStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());

          // Persist QA state across full page reloads inside headless Chromium via localStorage key
          const QA_PERSIST_KEY = '__qa_dynamic_menu_state_v1';
          const loadInitial = () => {
            try {
              const raw = sessionStorage.getItem(QA_PERSIST_KEY);
              if (raw) return JSON.parse(raw);
            } catch { /* ignore */ }
            return {
              catalogVersionSeq: 1,
              categories: TEST_DYNAMIC_FOOD_CATEGORIES.map((c) => ({ ...c, createdAtIso: now.toISOString(), updatedAtIso: now.toISOString() })),
              items: TEST_LIVE_DYNAMIC_FOOD_CATALOG.map((it) => ({ ...it, createdAtIso: now.toISOString(), updatedAtIso: now.toISOString() })),
              sessionFoodOrders: [],
            };
          };
          const persisted = loadInitial();
          let catalogVersionSeq = persisted.catalogVersionSeq;
          const categories = persisted.categories;
          const items = persisted.items;
          let sessionFoodOrders = persisted.sessionFoodOrders || [];
          const savePersisted = () => {
            try {
              sessionStorage.setItem(QA_PERSIST_KEY, JSON.stringify({ catalogVersionSeq, categories, items, sessionFoodOrders }));
            } catch { /* ignore */ }
          };
          const bumpVersion = () => {
            catalogVersionSeq += 1;
            savePersisted();
            return 'v-' + catalogVersionSeq;
          };

          const slugify = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || ('cat_' + Date.now());
          const listeners = [];

          // Pre-seeded historical POS bill proving snapshot immutability when Maggi reprices 80 -> 95 later
          let billSeq = 1;
          const bills = new Map();
          bills.set('00000000-0000-4000-8000-000000000001', {
            id: '00000000-0000-4000-8000-000000000001',
            billNumber: 'RD-00001',
            businessDate: todayStr,
            customerName: 'Historical Patron',
            customerPhone: null,
            paymentMode: 'FULL_CASH',
            cashAmountInr: 80,
            upiAmountInr: 0,
            totalReceivedInr: 80,
            subtotalInr: 80,
            discountInr: 0,
            totalAmountInr: 80,
            setupSubtotalInr: 0,
            foodSubtotalInr: 80,
            hasFoodItems: true,
            hasSetupItems: false,
            billKind: 'FOOD_ONLY',
            payments: [
              { id: 'pay_seed_1', billId: '00000000-0000-4000-8000-000000000001', method: 'CASH', amountInr: 80, isAdjustment: false, recordedAtIso: now.toISOString(), recordedBy: 'owner_qa_uid' },
            ],
            correctionCount: 0,
            lastCorrectedAtIso: null,
            createdAtIso: now.toISOString(),
            pricingSnapshotAtIso: now.toISOString(),
            createdBy: 'owner_qa_uid',
            updatedBy: 'owner_qa_uid',
            items: [],
            foodItems: [
              {
                id: 'pbfi_seed_1',
                foodItemId: 'maggi',
                foodNameSnapshot: 'Maggi',
                categorySnapshot: 'noodles',
                categoryLabelSnapshot: 'Noodles',
                categoryIdSnapshot: 'noodles',
                itemTypeSnapshot: 'FOOD',
                unitPriceSnapshotInr: 80,
                quantity: 1,
                lineTotalInr: 80,
              },
            ],
            corrections: [],
          });

          const emitChange = (table, eventType, record) => {
            for (const l of listeners) {
              if (l.table === table) l.cb({ eventType, new: record, old: record });
            }
          };

          const currentFirebaseAccount = () => {
            const s = window.__qaFirebaseSession;
            if (
              !s
              || s.isAnonymous
              || s.role !== 'authenticated'
              || s.iss !== 'https://securetoken.google.com/rd-time-management-web'
              || s.aud !== 'rd-time-management-web'
              || !String(s.uid || '').trim()
            ) {
              return null;
            }
            return s.uid;
          };

          const requireFirebaseAccount = () => {
            const uid = currentFirebaseAccount();
            if (!uid) {
              return {
                code: '42501',
                message: 'A valid signed-in Firebase account from the RD Dashboard Firebase project is required.',
              };
            }
            return null;
          };

          const currentAccess = () => {
            const uid = currentFirebaseAccount();
            return {
              uid: uid || '',
              authProvider: 'FIREBASE',
              authenticated: Boolean(uid),
              canManageMenu: Boolean(uid),
              canManageAdmins: false,
            };
          };

          const buildCatalogPayload = (includeInactive = true) => {
            const sortedCats = [...categories]
              .filter((c) => includeInactive || c.isActive)
              .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
              .map((c) => ({
                ...c,
                activeItemCount: items.filter((i) => i.categoryId === c.id && i.isActive).length,
                totalItemCount: items.filter((i) => i.categoryId === c.id).length,
              }));
            const catMap = new Map(categories.map((c) => [c.id, c]));
            const sortedItems = [...items]
              .filter((it) => includeInactive || (it.isActive && catMap.get(it.categoryId)?.isActive))
              .sort((a, b) => {
                const ca = catMap.get(a.categoryId);
                const cb = catMap.get(b.categoryId);
                const sA = ca?.sortOrder ?? 999;
                const sB = cb?.sortOrder ?? 999;
                if (sA !== sB) return sA - sB;
                return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
              })
              .map((it) => {
                const c = catMap.get(it.categoryId);
                return {
                  ...it,
                  category: c ? c.id : it.categoryId,
                  categoryLabel: c ? c.name : it.categoryName,
                  categoryId: c ? c.id : it.categoryId,
                  categoryName: c ? c.name : it.categoryName,
                  categorySortOrder: c ? c.sortOrder : 999,
                  categoryIsActive: c ? c.isActive : true,
                };
              });

            const acc = currentAccess();
            return {
              catalogVersion: 'v-' + catalogVersionSeq,
              access: acc,
              categories: sortedCats,
              items: sortedItems,
              canEdit: acc.canManageMenu,
            };
          };

          const STATIONS = [
            { id: '32-ps4-a', setupTypeId: 'tv32_ps4', name: '32 A PS4', label: 'A', type: 'CONSOLE', category: '32_ps4', status: 'available', hourlyRate: 0, setupTitle: '32" PS4', displaySize: '32"', platform: 'PS4', allowedPlayerCounts: [1] },
            { id: '50-ps5-a', setupTypeId: 'tv50_ps5', name: '50 A PS5', label: 'A', type: 'CONSOLE', category: '50_ps5', status: 'active', hourlyRate: 0, setupTitle: '50" TV • PS5', displaySize: '50"', platform: 'PS5', allowedPlayerCounts: [1, 2] },
          ];
          const ACTIVE_SESSION = {
            id: 'ses_qa_food',
            stationId: '50-ps5-a',
            stationName: '50 A PS5',
            stationLabel: 'A',
            setupTypeId: 'tv50_ps5',
            setupTitle: '50" TV • PS5',
            platform: 'PS5',
            playerCount: 2,
            initialPlayerCount: 2,
            actualStartTime: new Date(now.getTime() - 25 * 60000).toISOString(),
            startTime: new Date(now.getTime() - 25 * 60000).toISOString(),
            endTime: new Date(now.getTime() + 35 * 60000).toISOString(),
            plannedDurationMinutes: 60,
            durationMinutes: 60,
            mode: 'FIXED',
            currentEndTime: new Date(now.getTime() + 35 * 60000).toISOString(),
            finalEndTime: null,
            isPaused: false,
            currentPauseStart: null,
            totalPauseSeconds: 0,
            status: 'active',
            customerName: 'Aryan',
            bookingId: null,
            groupId: null,
            tokenNumber: 9,
            tokenDisplay: '#009',
            businessDate: todayStr,
            version: 1,
            extensions: [],
            playerChanges: [],
            pauseIntervals: [],
            foodOrders: [],
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          };

          export const supabase = {
            realtime: { setAuth: async () => {} },
            from(table) {
              const b = {
                select() { return b; }, eq() { return b; }, in() { return b; }, order() { return b; }, limit() { return b; },
                maybeSingle: async () => table === 'display_profiles'
                  ? { data: { id: 'default', name: 'Main Display', selected_station_ids: [], show_upcoming: false, layout_mode: 'board', updated_at: now.toISOString() }, error: null }
                  : { data: null, error: null },
                then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
              };
              return b;
            },
            channel() {
              const ch = {
                on(_t, filter, cb) { listeners.push({ table: filter.table, cb }); return ch; },
                subscribe(cb) { if (typeof cb === 'function') setTimeout(() => cb('SUBSCRIBED'), 5); return ch; },
                unsubscribe: async () => {},
              };
              return ch;
            },
            removeChannel: async () => {},
            async rpc(name, params = {}) {
              if (name === 'rd_staff_dashboard_snapshot') {
                return {
                  data: {
                    serverTime: new Date().toISOString(),
                    sessions: [{ ...ACTIVE_SESSION, foodOrders: sessionFoodOrders }],
                    bookings: [],
                    stations: STATIONS,
                    displayProfile: { id: 'default', name: 'Main Display', selectedStationIds: [], showUpcoming: false, layoutMode: 'board', updatedAt: now.toISOString() },
                  },
                  error: null,
                };
              }
              if (name === 'rd_session_json') {
                return { data: { ...ACTIVE_SESSION, foodOrders: sessionFoodOrders }, error: null };
              }
              if (name === 'rd_get_food_menu_access') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                return { data: currentAccess(), error: null };
              }
              if (name === 'rd_food_menu_list_catalog') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                return { data: buildCatalogPayload(params.p_include_inactive !== false), error: null };
              }
              if (name === 'rd_food_menu_save_category') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                const p = params.p_payload || {};
                const catName = String(p.name || '').trim();
                if (!catName) return { data: null, error: { code: '22023', message: 'Category name is required.' } };
                const dup = categories.find((c) => c.id !== p.id && c.name.toLowerCase() === catName.toLowerCase());
                if (dup) return { data: null, error: { code: '23505', message: 'Category "' + catName + '" already exists.' } };
                if (p.id) {
                  const target = categories.find((c) => c.id === p.id);
                  if (!target) return { data: null, error: { code: '22023', message: 'Category not found.' } };
                  target.name = catName;
                  target.sortOrder = Number(p.sortOrder ?? target.sortOrder);
                  target.isActive = p.isActive !== false;
                } else {
                  const newId = slugify(catName);
                  categories.push({ id: newId, name: catName, sortOrder: Number(p.sortOrder ?? categories.length + 1), isActive: p.isActive !== false, createdAtIso: now.toISOString(), updatedAtIso: now.toISOString() });
                }
                bumpVersion();
                emitChange('pos_food_categories', 'UPDATE', {});
                return { data: { ok: true, catalog: buildCatalogPayload(true) }, error: null };
              }
              if (name === 'rd_food_menu_archive_category') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                const p = params.p_payload || {};
                const target = categories.find((c) => c.id === p.id);
                if (!target) return { data: null, error: { code: '22023', message: 'Category not found.' } };
                if (p.restore) {
                  target.isActive = true;
                } else {
                  const activeChildren = items.filter((i) => i.categoryId === target.id && i.isActive);
                  if (activeChildren.length > 0 && p.reassignToCategoryId) {
                    const dest = categories.find((c) => c.id === p.reassignToCategoryId && c.isActive);
                    if (!dest) return { data: null, error: { code: '22023', message: 'Target category must be active.' } };
                    for (const it of activeChildren) {
                      it.categoryId = dest.id;
                      it.category = dest.id;
                      it.categoryName = dest.name;
                      it.categoryLabel = dest.name;
                    }
                  } else if (activeChildren.length > 0 && p.archiveItemsToo) {
                    for (const it of activeChildren) it.isActive = false;
                  } else if (activeChildren.length > 0) {
                    return { data: null, error: { code: '22023', message: 'Reassign or archive active items first.' } };
                  }
                  target.isActive = false;
                }
                bumpVersion();
                emitChange('pos_food_categories', 'UPDATE', { id: target.id });
                return { data: { ok: true, catalog: buildCatalogPayload(true) }, error: null };
              }
              if (name === 'rd_food_menu_save_item') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                const p = params.p_payload || {};
                const itemName = String(p.name || '').trim();
                const dup = items.find((i) => i.id !== p.id && i.isActive && i.name.toLowerCase() === itemName.toLowerCase());
                if (dup) return { data: null, error: { code: '23505', message: 'Active item "' + itemName + '" already exists.' } };
                const cat = categories.find((c) => c.id === p.categoryId);
                if (!cat) return { data: null, error: { code: '22023', message: 'Category not found.' } };
                const itemType = p.itemType === 'ADD_ON' ? 'ADD_ON' : 'FOOD';
                if (p.id) {
                  const target = items.find((i) => i.id === p.id);
                  if (!target) return { data: null, error: { code: '22023', message: 'Item not found.' } };
                  target.name = itemName;
                  target.categoryId = cat.id;
                  target.category = cat.id;
                  target.categoryName = cat.name;
                  target.categoryLabel = cat.name;
                  target.itemType = itemType;
                  target.priceInr = p.priceInr;
                  target.sortOrder = Number(p.sortOrder ?? target.sortOrder);
                  target.isActive = p.isActive !== false;
                } else {
                  const newId = slugify(itemName);
                  items.push({
                    id: newId,
                    code: newId.toUpperCase().replace(/_/g, '-'),
                    name: itemName,
                    category: cat.id,
                    categoryLabel: cat.name,
                    categoryId: cat.id,
                    categoryName: cat.name,
                    categorySortOrder: cat.sortOrder,
                    itemType,
                    priceInr: p.priceInr,
                    sortOrder: Number(p.sortOrder ?? items.length + 1),
                    isActive: p.isActive !== false,
                    createdAtIso: now.toISOString(),
                    updatedAtIso: now.toISOString(),
                  });
                }
                bumpVersion();
                emitChange('pos_food_items', 'UPDATE', {});
                return { data: { ok: true, catalog: buildCatalogPayload(true) }, error: null };
              }
              if (name === 'rd_food_menu_archive_item') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                const p = params.p_payload || {};
                const target = items.find((i) => i.id === p.id);
                if (!target) return { data: null, error: { code: '22023', message: 'Item not found.' } };
                target.isActive = Boolean(p.restore);
                bumpVersion();
                emitChange('pos_food_items', 'UPDATE', { id: target.id });
                return { data: { ok: true, catalog: buildCatalogPayload(true) }, error: null };
              }
              if (name === 'rd_save_session_food_orders') {
                const err = requireFirebaseAccount();
                if (err) return { data: null, error: err };
                const p = params.p_payload || {};
                const catMap = new Map(categories.map((c) => [c.id, c]));
                sessionFoodOrders = (p.items || []).map((entry) => {
                  const it = items.find((x) => x.id === entry.foodItemId);
                  const c = catMap.get(it.categoryId);
                  return {
                    id: 'sfo_' + it.id,
                    sessionId: p.sessionId,
                    foodItemId: it.id,
                    foodName: it.name,
                    category: c?.id || it.categoryId,
                    categoryLabel: c?.name || it.categoryName,
                    categoryIdSnapshot: c?.id || it.categoryId,
                    itemTypeSnapshot: it.itemType,
                    quantity: entry.quantity,
                    source: 'SESSION',
                    createdAt: now.toISOString(),
                    updatedAt: now.toISOString(),
                  };
                });
                savePersisted();
                return { data: { ok: true, sessionId: p.sessionId, foodOrders: sessionFoodOrders, session: { ...ACTIVE_SESSION, foodOrders: sessionFoodOrders } }, error: null };
              }
              if (name === 'rd_food_menu_upsert_admin') {
                throw new Error('Obsolete RPC rd_food_menu_upsert_admin must NEVER be called');
              }
              if (name === 'rd_get_booking_food_catalog') {
                const activePayload = buildCatalogPayload(false);
                return {
                  data: {
                    catalogVersion: activePayload.catalogVersion,
                    categories: activePayload.categories,
                    items: activePayload.items.map((it) => ({
                      id: it.id,
                      name: it.name,
                      categoryId: it.categoryId,
                      categoryName: it.categoryName,
                      categorySortOrder: it.categorySortOrder,
                      itemType: it.itemType,
                      sortOrder: it.sortOrder,
                      priceConfigured: typeof it.priceInr === 'number' && it.priceInr > 0,
                    })),
                  },
                  error: null,
                };
              }
              if (name === 'rd_get_configured_booking_food_ids') {
                return { data: items.filter((it) => it.isActive && it.priceInr > 0).map((it) => it.id), error: null };
              }
              if (name === 'rd_get_session_food_menu') {
                return { data: buildCatalogPayload(false).items, error: null };
              }
              if (name === 'rd_pos_get_pricing_rules') {
                const activePayload = buildCatalogPayload(false);
                return {
                  data: {
                    pricingVersion: POS_PRICING_VERSION,
                    foodCatalogVersion: activePayload.catalogVersion,
                    foodCategories: activePayload.categories,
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
                    foodItems: activePayload.items,
                  },
                  error: null,
                };
              }
              if (name === 'rd_pos_create_bill') {
                const p = params.p_payload || {};
                const catMap = new Map(categories.map((c) => [c.id, c]));
                const itemMap = new Map(items.map((i) => [i.id, i]));
                billSeq += 1;
                const billId = '00000000-0000-4000-8000-' + String(billSeq).padStart(12, '0');
                const billNumber = formatRdBillNumber(billSeq);
                const foodItems = (p.foodLines || []).map((fl, idx) => {
                  const it = itemMap.get(fl.foodItemId);
                  const c = catMap.get(it.categoryId);
                  return {
                    id: 'pbfi_' + billSeq + '_' + idx,
                    foodItemId: it.id,
                    foodNameSnapshot: it.name,
                    categorySnapshot: c ? c.id : it.categoryId,
                    categoryLabelSnapshot: c ? c.name : it.categoryName,
                    categoryIdSnapshot: c ? c.id : it.categoryId,
                    itemTypeSnapshot: it.itemType,
                    unitPriceSnapshotInr: it.priceInr,
                    quantity: fl.quantity,
                    lineTotalInr: it.priceInr * fl.quantity,
                  };
                });
                const total = foodItems.reduce((s, f) => s + f.lineTotalInr, 0);
                const cash = p.payment?.mode === 'FULL_UPI' ? 0 : total;
                const upi = p.payment?.mode === 'FULL_UPI' ? total : 0;
                const bill = {
                  id: billId,
                  billNumber,
                  businessDate: getPosIstBusinessDate(),
                  customerName: p.customerName || 'Walk-in',
                  customerPhone: p.customerPhone || null,
                  paymentMode: p.payment?.mode || 'FULL_CASH',
                  cashAmountInr: cash,
                  upiAmountInr: upi,
                  totalReceivedInr: total,
                  subtotalInr: total,
                  discountInr: 0,
                  totalAmountInr: total,
                  setupSubtotalInr: 0,
                  foodSubtotalInr: total,
                  hasFoodItems: foodItems.length > 0,
                  hasSetupItems: false,
                  billKind: 'FOOD_ONLY',
                  payments: [
                    { id: 'pay_' + billSeq, billId, method: p.payment?.mode === 'FULL_UPI' ? 'UPI' : 'CASH', amountInr: total, isAdjustment: false, recordedAtIso: new Date().toISOString(), recordedBy: currentAccess().uid },
                  ],
                  correctionCount: 0,
                  lastCorrectedAtIso: null,
                  createdAtIso: new Date().toISOString(),
                  pricingSnapshotAtIso: new Date().toISOString(),
                  createdBy: currentAccess().uid,
                  updatedBy: currentAccess().uid,
                  items: [],
                  foodItems,
                  corrections: [],
                };
                bills.set(billId, bill);
                emitChange('pos_bills', 'INSERT', bill);
                return { data: { ok: true, idempotent: false, bill }, error: null };
              }
              if (name === 'rd_pos_list_bills') {
                const all = Array.from(bills.values()).sort((a, b) => b.billNumber.localeCompare(a.billNumber));
                return {
                  data: {
                    items: all,
                    totalCount: all.length,
                    page: 1,
                    limit: 50,
                    totalPages: 1,
                    summary: {
                      totalBills: all.length,
                      totalBilledInr: all.reduce((s, b) => s + b.totalAmountInr, 0),
                      totalCashInr: all.reduce((s, b) => s + b.cashAmountInr, 0),
                      totalUpiInr: all.reduce((s, b) => s + b.upiAmountInr, 0),
                      totalReceivedInr: all.reduce((s, b) => s + b.totalReceivedInr, 0),
                      fullCashCount: all.length,
                      fullUpiCount: 0,
                      partialSplitCount: 0,
                    },
                  },
                  error: null,
                };
              }
              if (name === 'rd_pos_get_financials') {
                const all = Array.from(bills.values());
                const foodMap = new Map();
                const catMap = new Map();
                const sortedActiveCats = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
                for (const c of sortedActiveCats) {
                  catMap.set(c.id, { category: c.id, categoryLabel: c.name, categorySortOrder: c.sortOrder, billCount: 0, totalRevenueInr: 0 });
                }
                for (const b of all) {
                  const seenCats = new Set();
                  for (const fi of b.foodItems || []) {
                    const fRow = foodMap.get(fi.foodItemId) || {
                      foodItemId: fi.foodItemId,
                      foodName: fi.foodNameSnapshot,
                      category: fi.categoryIdSnapshot || fi.categorySnapshot,
                      categoryLabel: fi.categoryLabelSnapshot,
                      categoryId: fi.categoryIdSnapshot || fi.categorySnapshot,
                      categoryName: fi.categoryLabelSnapshot,
                      itemType: fi.itemTypeSnapshot || 'FOOD',
                      billCount: 0,
                      totalQuantity: 0,
                      totalRevenueInr: 0,
                    };
                    fRow.billCount += 1;
                    fRow.totalQuantity += fi.quantity;
                    fRow.totalRevenueInr += fi.lineTotalInr;
                    foodMap.set(fi.foodItemId, fRow);

                    const cid = fi.categoryIdSnapshot || fi.categorySnapshot;
                    const cRow = catMap.get(cid) || { category: cid, categoryLabel: fi.categoryLabelSnapshot, categorySortOrder: 999, billCount: 0, totalRevenueInr: 0 };
                    if (!seenCats.has(cid)) {
                      cRow.billCount += 1;
                      seenCats.add(cid);
                    }
                    cRow.totalRevenueInr += fi.lineTotalInr;
                    catMap.set(cid, cRow);
                  }
                }
                const total = all.reduce((s, b) => s + b.totalAmountInr, 0);
                return {
                  data: {
                    timeZone: 'Asia/Kolkata',
                    dateRange: 'today',
                    startDate: todayStr,
                    endDate: todayStr,
                    billCount: all.length,
                    totalBilledSalesInr: total,
                    totalSetupSalesInr: 0,
                    totalFoodSalesInr: total,
                    totalCashInr: total,
                    totalUpiInr: 0,
                    totalReceivedInr: total,
                    paymentBreakdown: { fullCashCount: all.length, fullCashTotalInr: total, fullUpiCount: 0, fullUpiTotalInr: 0, partialSplitCount: 0, partialCashInr: 0, partialUpiInr: 0, partialTotalInr: 0, ledgerCashInr: total, ledgerUpiInr: 0 },
                    setupRevenue: [],
                    foodRevenue: Array.from(foodMap.values()),
                    categoryRevenue: Array.from(catMap.values()).filter((c) => c.totalRevenueInr > 0 || categories.some((x) => x.id === c.category && x.isActive)),
                    dailyBreakdown: [{ businessDate: todayStr, billCount: all.length, totalBilledSalesInr: total, totalSetupSalesInr: 0, totalFoodSalesInr: total, totalCashInr: total, totalUpiInr: 0, totalReceivedInr: total }],
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
          window.__qaCallSupabaseRpc = (fnName, params) => supabase.rpc(fnName, params);
        `,
        loader: 'ts',
      }));
    },
  };

  const entrySource = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import App from './client/src/App.tsx';

    window.__qaBootErrors = [];
    window.addEventListener('error', (e) => window.__qaBootErrors.push(e.message || String(e.error)));
    window.addEventListener('unhandledrejection', (e) => window.__qaBootErrors.push((e.reason && e.reason.message) || String(e.reason)));
    window.print = () => { window.__qaPrintCount = (window.__qaPrintCount || 0) + 1; };

    createRoot(document.getElementById('root')).render(<App />);
  `;

  const result = await esbuild.build({
    stdin: { contents: entrySource, resolveDir: rootDir, loader: 'tsx' },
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

  const bundleJs = result.outputFiles[0].text;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RD Dynamic Food Management QA</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <div id="root"></div>
  <script src="/app.js"></script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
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
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

const { server, baseUrl } = await buildChromiumHarness();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-dynamic-food-qa-'));
const exePath = findBrowserExecutable();
const proc = spawn(
  exePath,
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank'],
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
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.setViewport({ width: 1366, height: 768 });
  await cdp.send('Page.navigate', { url: `${baseUrl}/settings` });

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 80));
    const ready = await cdp.eval(`return Boolean(document.getElementById('btn-open-food-menu-manager'));`);
    if (ready) break;
  }

  await runTest('Authenticated Firebase user sees immediate editable Food Menu Manager with zero roles, UID, SQL, or Admin Access UI', async () => {
    const res = await cdp.eval(`
      document.getElementById('btn-open-food-menu-manager').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="food-menu-management-view"]') && document.querySelectorAll('[data-food-admin-item-id]').length === 19) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const txt = document.body.textContent || '';
      return {
        path: location.pathname,
        catCount: document.querySelectorAll('[data-food-cat-id]').length,
        itemCount: document.querySelectorAll('[data-food-admin-item-id]').length,
        hasFirebaseConnectedStatus: (document.querySelector('[data-testid="firebase-account-status"]')?.textContent || '').trim() === 'Firebase account connected',
        hasNewCategoryBtn: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('New Category') && !b.disabled)),
        hasAddMenuItemBtn: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Add Menu Item') && !b.disabled)),
        hasNewAddOnBtn: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('New Add-on') && !b.disabled)),
        leaksUid: txt.includes('firebase_dashboard_user_01'),
        leaksSqlOrRole: /rd_food_menu_admins|INSERT INTO|Role:\s*(STAFF|ADMIN|OWNER)|Owner Authorization Required|Read-Only Mode|Menu Admin Access|Grant Access|Copy Owner Activation SQL/i.test(txt),
      };
    `);

    assert.equal(res.path, '/settings/food-menu');
    assert.equal(res.catCount, 5);
    assert.equal(res.itemCount, 19);
    assert.equal(res.hasFirebaseConnectedStatus, true);
    assert.equal(res.hasNewCategoryBtn, true);
    assert.equal(res.hasAddMenuItemBtn, true);
    assert.equal(res.hasNewAddOnBtn, true);
    assert.equal(res.leaksUid, false, 'Must NEVER display Firebase UID in menu UI');
    assert.equal(res.leaksSqlOrRole, false, 'Must NEVER display SQL, roles, or provisioning banners');
  });

  await runTest('Firebase user can add/rename category, create/edit/reprice/archive/restore Food & Add-ons, persist across reload, & stay responsive', async () => {
    const res = await cdp.eval(`
      const waitForEl = async (selector, timeoutMs = 2500) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const found = document.querySelector(selector);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 35));
        }
        throw new Error('Timed out waiting for selector: ' + selector);
      };
      const setReactInput = async (el, val, label = 'input') => {
        if (!el) throw new Error('Target element missing for ' + label);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
      };
      const setReactSelect = async (el, val, label = 'select') => {
        if (!el) throw new Error('Target select missing for ' + label);
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
      };

      // 1. Add category "Fries & Sides", then rename it "Crispy Fries"
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('New Category')).click();
      const catNameInput = await waitForEl('.apple-sheet input[placeholder*="Sandwiches"]');
      await setReactInput(catNameInput, 'Fries & Sides', 'catNameInput');
      Array.from(document.querySelectorAll('.apple-sheet button')).find((b) => b.textContent?.includes('Save Category')).click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-food-cat-id="fries_sides"]') && !document.querySelector('.apple-sheet')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      const friesCard = document.querySelector('[data-food-cat-id="fries_sides"]');
      Array.from(friesCard.querySelectorAll('button')).find((b) => b.textContent?.includes('Edit')).click();
      const editCatInput = await waitForEl('.apple-sheet input[placeholder*="Sandwiches"]');
      await setReactInput(editCatInput, 'Crispy Fries', 'editCatInput');
      Array.from(document.querySelectorAll('.apple-sheet button')).find((b) => b.textContent?.includes('Save Category')).click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-food-cat-id="fries_sides"]')?.textContent?.includes('Crispy Fries') && !document.querySelector('.apple-sheet')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      // 2. Add Menu Item "Peri Peri Fries" ₹120 in Crispy Fries
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Add Menu Item')).click();
      const friesNameInput = await waitForEl('.apple-sheet input[placeholder*="Paneer"]');
      const sheet = friesNameInput.closest('.apple-sheet');
      await setReactInput(friesNameInput, 'Peri Peri Fries', 'friesNameInput');
      const catSelect = await waitForEl('.apple-sheet select');
      await setReactSelect(catSelect, 'fries_sides', 'catSelect');
      await setReactInput(sheet.querySelector('input[placeholder*="80"]'), '120', 'friesPrice');
      Array.from(sheet.querySelectorAll('button')).find((b) => b.textContent?.includes('Save Item')).click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-food-admin-item-id="peri_peri_fries"]') && !document.querySelector('.apple-sheet input[placeholder*="Paneer"]')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      // 3. Edit Menu Item name & price: "Peri Peri Fries" -> "Loaded Fries" ₹135
      const friesRow = document.querySelector('[data-food-admin-item-id="peri_peri_fries"]');
      Array.from(friesRow.querySelectorAll('button')).find((b) => b.textContent?.includes('Edit')).click();
      const editFriesName = await waitForEl('.apple-sheet input[placeholder*="Paneer"]');
      const editSheet = editFriesName.closest('.apple-sheet');
      await setReactInput(editFriesName, 'Loaded Fries', 'editFriesName');
      await setReactInput(editSheet.querySelector('input[placeholder*="80"]'), '135', 'editFriesPrice');
      Array.from(editSheet.querySelectorAll('button')).find((b) => b.textContent?.includes('Save Item')).click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-food-admin-item-id="peri_peri_fries"]')?.textContent?.includes('Loaded Fries') && !document.querySelector('.apple-sheet input[placeholder*="Paneer"]')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      // 4. Add Add-on "Schezwan Dip" ₹25, archive & restore it
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('New Add-on')).click();
      const dipNameInput = await waitForEl('.apple-sheet input[placeholder*="Paneer"]');
      const sheet2 = dipNameInput.closest('.apple-sheet');
      await setReactInput(dipNameInput, 'Schezwan Dip', 'dipNameInput');
      await setReactInput(sheet2.querySelector('input[placeholder*="80"]'), '25', 'dipPrice');
      Array.from(sheet2.querySelectorAll('button')).find((b) => b.textContent?.includes('Save Item')).click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-food-admin-item-id="schezwan_dip"]') && !document.querySelector('.apple-sheet input[placeholder*="Paneer"]')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      const dipRow = document.querySelector('[data-food-admin-item-id="schezwan_dip"]');
      Array.from(dipRow.querySelectorAll('button')).find((b) => b.textContent?.includes('Archive')).click();
      for (let i = 0; i < 50; i++) {
        if (document.querySelector('[data-food-admin-item-id="schezwan_dip"]')?.textContent?.includes('Restore')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      const dipArchivedOk = Boolean(document.querySelector('[data-food-admin-item-id="schezwan_dip"]')?.textContent?.includes('Restore'));
      Array.from(document.querySelector('[data-food-admin-item-id="schezwan_dip"]').querySelectorAll('button')).find((b) => b.textContent?.includes('Restore')).click();
      for (let i = 0; i < 50; i++) {
        if (document.querySelector('[data-food-admin-item-id="schezwan_dip"]')?.textContent?.includes('Archive')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      // 5. Edit Maggi ₹80 -> ₹95
      const maggiRow = document.querySelector('[data-food-admin-item-id="maggi"]');
      Array.from(maggiRow.querySelectorAll('button')).find((b) => b.textContent?.includes('Edit')).click();
      const maggiPriceInput = await waitForEl('.apple-sheet input[placeholder*="80"]');
      const sheet3 = maggiPriceInput.closest('.apple-sheet');
      await setReactInput(maggiPriceInput, '95', 'maggiPrice');
      Array.from(sheet3.querySelectorAll('button')).find((b) => b.textContent?.includes('Save Item')).click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-food-admin-item-id="maggi"]')?.textContent?.includes('₹95') && !document.querySelector('.apple-sheet input[placeholder*="Paneer"]')) break;
        await new Promise((r) => setTimeout(r, 40));
      }

      return {
        catCount: document.querySelectorAll('[data-food-cat-id]').length,
        itemCount: document.querySelectorAll('[data-food-admin-item-id]').length,
        hasRenamedCat: Boolean(document.querySelector('[data-food-cat-id="fries_sides"]')?.textContent?.includes('Crispy Fries')),
        hasEditedFood: Boolean(document.querySelector('[data-food-admin-item-id="peri_peri_fries"]')?.textContent?.includes('Loaded Fries')) && Boolean(document.querySelector('[data-food-admin-item-id="peri_peri_fries"]')?.textContent?.includes('₹135')),
        dipArchivedOk,
        hasDipAddonRestored: Boolean(document.querySelector('[data-food-admin-item-id="schezwan_dip"]')?.textContent?.includes('Add-on')) && Boolean(document.querySelector('[data-food-admin-item-id="schezwan_dip"]')?.textContent?.includes('Archive')),
        maggiUpdated: document.querySelector('[data-food-admin-item-id="maggi"]')?.textContent?.includes('₹95'),
      };
    `);

    assert.equal(res.catCount, 6);
    assert.equal(res.itemCount, 21);
    assert.equal(res.hasRenamedCat, true);
    assert.equal(res.hasEditedFood, true);
    assert.equal(res.dipArchivedOk, true);
    assert.equal(res.hasDipAddonRestored, true);
    assert.equal(res.maggiUpdated, true);

    // Reload /settings/food-menu and verify NO return to STAFF read-only mode
    await cdp.send('Page.navigate', { url: `${baseUrl}/settings/food-menu` });
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 60));
      const readyAfterReload = await cdp.eval(`
        return Boolean(document.querySelector('[data-testid="firebase-account-status"]'))
          && Boolean(document.querySelector('[data-food-admin-item-id="maggi"]')?.textContent?.includes('₹95'));
      `);
      if (readyAfterReload) break;
    }
    const afterReload = await cdp.eval(`
      const txt = document.body.textContent || '';
      return {
        statusOk: (document.querySelector('[data-testid="firebase-account-status"]')?.textContent || '').trim() === 'Firebase account connected',
        editableBtn: Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('New Category') && !b.disabled)),
        hasLoadedFries: txt.includes('Loaded Fries') && txt.includes('Crispy Fries'),
        noReadonlyOrSql: !/rd_food_menu_admins|Role:\s*STAFF|Read-Only Mode|Owner Authorization Required/i.test(txt),
      };
    `);
    assert.equal(afterReload.statusOk, true);
    assert.equal(afterReload.editableBtn, true);
    assert.equal(afterReload.hasLoadedFries, true);
    assert.equal(afterReload.noReadonlyOrSql, true);

    // Check Desktop 1366 & Mobile 390 zero horizontal overflow
    for (const vp of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await cdp.setViewport(vp);
      const ov = await cdp.eval(`return document.documentElement.scrollWidth <= document.documentElement.clientWidth;`);
      assert.equal(ov, true, `Overflow detected on FoodMenuManagementView at ${vp.width}x${vp.height}`);
    }
    await cdp.setViewport({ width: 1366, height: 768 });
  });

  await runTest('POS Bills & Session Food reflect updated categories, item rename, ₹95 Maggi, and Add-ons while RD-00001 stays ₹80', async () => {
    const res = await cdp.eval(`
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Open POS Bills')).click();
      for (let i = 0; i < 50; i++) {
        if (document.querySelector('[aria-label="Add Loaded Fries"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const addOnsHeading = (document.body.textContent || '').includes('Optional Extra Add-ons');
      const hasSchezwanDip = Boolean(document.querySelector('[aria-label="Add Schezwan Dip"]'));

      // Add 1 Maggi (₹95) + 1 Butter Add-on (₹30) = ₹125
      document.querySelector('[aria-label="Add Maggi"]').click();
      await new Promise((r) => setTimeout(r, 40));
      document.querySelector('[aria-label="Add Butter"]').click();
      await new Promise((r) => setTimeout(r, 60));

      const totalHeading = document.querySelector('aside[aria-label="POS bill summary"] strong')?.textContent;
      Array.from(document.querySelectorAll('aside button')).find((b) => b.textContent?.includes('Create Paid Bill')).click();
      for (let i = 0; i < 40; i++) {
        if ((document.body.textContent || '').includes('RD-00002')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      // Check All Bills: RD-00001 MUST still be ₹80 while RD-00002 is ₹125!
      Array.from(document.querySelectorAll('.pos-mode-tab')).find((t) => t.textContent?.includes('ALL BILLS')).click();
      for (let i = 0; i < 40; i++) {
        if ((document.querySelector('.pos-desktop-bill-table')?.textContent || '').includes('RD-00001')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const rows = Array.from(document.querySelectorAll('.pos-desktop-bill-table tbody tr, .pos-mobile-bill-card'));
      const oldBillText = rows.find((r) => r.textContent?.includes('RD-00001'))?.textContent || '';
      const newBillText = rows.find((r) => r.textContent?.includes('RD-00002'))?.textContent || '';

      // Check Financials: shows Crispy Fries + Extra Add-ons + Add-on badge!
      Array.from(document.querySelectorAll('.pos-mode-tab')).find((t) => t.textContent?.includes('FINANCIALS')).click();
      for (let i = 0; i < 40; i++) {
        if ((document.body.textContent || '').includes('Category-wise Revenue') && (document.body.textContent || '').includes('Extra Add-ons')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const finTxt = document.body.textContent || '';

      // Also check Session Food screen (/sessions/ses_qa_food/food) reflects Loaded Fries + Schezwan Dip!
      document.getElementById('nav-sessions').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('.sessions-board-row')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      document.querySelector('.sessions-board-row').click();
      for (let i = 0; i < 40; i++) {
        if (document.getElementById('btn-food-items-ses_qa_food')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      document.getElementById('btn-food-items-ses_qa_food').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-session-food-id="peri_peri_fries"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const sessionFoodText = document.querySelector('[data-testid="session-food-page"]')?.textContent || '';
      document.querySelector('[data-session-food-id="peri_peri_fries"] button').click();
      await new Promise((r) => setTimeout(r, 40));
      document.querySelector('[data-session-food-id="schezwan_dip"] button').click();
      await new Promise((r) => setTimeout(r, 40));
      document.getElementById('btn-save-session-food').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('.session-food-success-banner')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      const sessionSavedOk = Boolean(document.querySelector('.session-food-success-banner'));

      return {
        addOnsHeading,
        hasSchezwanDip,
        totalHeading,
        oldBillStill80: oldBillText.includes('₹80'),
        newBillIs125: newBillText.includes('₹125'),
        financialsHasDynamicCats: finTxt.includes('Crispy Fries') && finTxt.includes('Extra Add-ons') && finTxt.includes('Add-on'),
        sessionFoodUpdated: sessionFoodText.includes('Loaded Fries') && sessionFoodText.includes('₹135') && sessionFoodText.includes('Schezwan Dip') && sessionSavedOk,
      };
    `);

    assert.equal(res.addOnsHeading, true);
    assert.equal(res.hasSchezwanDip, true);
    assert.equal(res.totalHeading, '₹125');
    assert.equal(res.oldBillStill80, true, 'Historical bill RD-00001 must remain ₹80 despite Maggi repricing');
    assert.equal(res.newBillIs125, true);
    assert.equal(res.financialsHasDynamicCats, true);
    assert.equal(res.sessionFoodUpdated, true);
  });

  await runTest('Safe Category Archive reassigns items cleanly, and NewBookingView renders dynamic items & add-ons with ZERO prices', async () => {
    const res = await cdp.eval(`
      document.getElementById('nav-pos-bills').click();
      for (let i = 0; i < 40; i++) {
        if (Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Manage Menu'))) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Manage Menu')).click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-food-cat-id="fries_sides"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      // Archive Crispy Fries -> dialog prompts reassignment -> choose Snacks & Chaat
      const friesCatCard = document.querySelector('[data-food-cat-id="fries_sides"]');
      Array.from(friesCatCard.querySelectorAll('button')).find((b) => b.textContent?.includes('Archive')).click();
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('.apple-sheet select')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      const dialogSelect = document.querySelector('.apple-sheet select');
      dialogSelect.value = 'snacks_chaat';
      dialogSelect.dispatchEvent(new Event('change', { bubbles: true }));
      Array.from(document.querySelectorAll('.apple-sheet button')).find((b) => b.textContent?.includes('Confirm Archive')).click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-food-cat-id="fries_sides"]')?.textContent?.includes('Archived')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const categoryArchived = Boolean(document.querySelector('[data-food-cat-id="fries_sides"]')?.textContent?.includes('Archived'));
      const reassignedText = document.querySelector('[data-food-admin-item-id="peri_peri_fries"]')?.textContent || '';

      // Navigate to New Booking via Bookings sidebar + New Booking button
      document.getElementById('nav-bookings').click();
      for (let i = 0; i < 40; i++) {
        if (document.getElementById('btn-new-advance-booking')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      document.getElementById('btn-new-advance-booking').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-food-item-id="peri_peri_fries"]') && document.querySelector('[data-food-item-id="schezwan_dip"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const bookingFoodText = document.querySelector('.booking-food-section')?.textContent || '';
      const hasPriceSign = /₹|Rs\.?\s*\d/i.test(bookingFoodText);

      return {
        categoryArchived,
        itemReassignedToSnacks: reassignedText.includes('Snacks & Chaat') && reassignedText.includes('Loaded Fries'),
        bookingShowsLoadedFries: Boolean(document.querySelector('[data-food-item-id="peri_peri_fries"]')),
        bookingShowsSchezwanDip: Boolean(document.querySelector('[data-food-item-id="schezwan_dip"]')),
        bookingHidesOldCat: !bookingFoodText.includes('Crispy Fries'),
        hasPriceSignInBookingFood: hasPriceSign,
      };
    `);

    assert.equal(res.categoryArchived, true);
    assert.equal(res.itemReassignedToSnacks, true);
    assert.equal(res.bookingShowsLoadedFries, true);
    assert.equal(res.bookingShowsSchezwanDip, true);
    assert.equal(res.bookingHidesOldCat, true);
    assert.equal(res.hasPriceSignInBookingFood, false, 'Advance Booking food UI must NEVER show currency prices');
  });

  await runTest('Anonymous Firebase user and foreign-project JWT are strictly rejected by AuthGate and backend RPCs', async () => {
    const authChecks = await cdp.eval(`
      // 1. Foreign Firebase project token rejected by rd_food_menu_list_catalog & rd_food_menu_save_item RPCs
      window.__qaFirebaseSession = {
        uid: 'foreign_uid_999',
        email: 'outsider@other-proj.test',
        isAnonymous: false,
        iss: 'https://securetoken.google.com/other-firebase-project',
        aud: 'other-firebase-project',
        role: 'authenticated',
      };
      const foreignReadRes = await window.__qaCallSupabaseRpc('rd_food_menu_list_catalog', { p_include_inactive: true });
      const foreignWriteRes = await window.__qaCallSupabaseRpc('rd_food_menu_save_item', {
        p_payload: { name: 'Unauthorized Item', categoryId: 'noodles', itemType: 'FOOD', priceInr: 50, sortOrder: 1, isActive: true },
      });

      // 2. Anonymous Firebase session rejected by AuthGate immediately
      window.__qaEmitFirebaseAuth({
        uid: 'anon_uid_1',
        email: '',
        isAnonymous: true,
        iss: 'https://securetoken.google.com/rd-time-management-web',
        aud: 'rd-time-management-web',
        role: 'authenticated',
      });
      for (let i = 0; i < 40; i++) {
        if (!document.querySelector('[data-testid="food-menu-management-view"]') && (document.body.textContent || '').includes('Anonymous sessions cannot access')) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      const blockedAnonInGate = (document.body.textContent || '').includes('Anonymous sessions cannot access');
      return {
        foreignReadCode: foreignReadRes?.error?.code || null,
        foreignWriteCode: foreignWriteRes?.error?.code || null,
        blockedAnonInGate,
      };
    `);
    assert.equal(authChecks.foreignReadCode, '42501');
    assert.equal(authChecks.foreignWriteCode, '42501');
    assert.equal(authChecks.blockedAnonInGate, true);
  });

  await runTest('Zero uncaught runtime errors during complete dynamic food workflow', async () => {
    const errors = await cdp.eval(`return window.__qaBootErrors || [];`);
    assert.deepEqual(errors, []);
  });
} finally {
  if (cdp) await cdp.close();
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log('\n--------------------------------------------------------------------');
console.log(`Dynamic Food Menu & Add-ons QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) process.exit(1);
