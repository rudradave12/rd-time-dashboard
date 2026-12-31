import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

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
  throw new Error('No Chromium/Edge/Chrome executable found for browser QA.');
}

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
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
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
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

async function buildBrowserTestHarness() {
  const distAssetsDir = path.join(rootDir, 'client/dist/assets');
  const cssFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.css'));
  const indexCss = cssFiles.find((f) => f.startsWith('index-'));
  const posCss = cssFiles.find((f) => f.startsWith('PosBillsView-') || f.startsWith('PosTodaysCollectionView-'));
  const foodCardCss = cssFiles.find((f) => f.startsWith('FoodProductCard-'));
  assert.ok(indexCss && posCss, 'Built production CSS files must exist in client/dist/assets');

  const combinedCss = [
    fs.readFileSync(path.join(distAssetsDir, indexCss), 'utf8'),
    fs.readFileSync(path.join(distAssetsDir, posCss), 'utf8'),
    ...(foodCardCss ? [fs.readFileSync(path.join(distAssetsDir, foodCardCss), 'utf8')] : []),
  ].join('\n');

  const mockSupabasePlugin = {
    name: 'pos-browser-qa-mocks',
    setup(build) {
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => {
        if (args.path.endsWith('firebase.ts')) {
          return { path: 'mock-firebase-singleton', namespace: 'mock-firebase' };
        }
        return { path: 'mock-supabase-singleton', namespace: 'mock-supabase' };
      });
      build.onLoad({ filter: /.*/, namespace: 'mock-firebase' }, () => ({
        contents: `
          export const firebaseAuth = {
            currentUser: { uid: 'qa_staff', email: 'staff@rd.local' },
            onIdTokenChanged: () => () => {},
          };
          export const getFirebaseIdToken = async () => 'qa_firebase_staff_token';
          export const getFirebaseIdTokenResult = async () => ({
            token: 'qa_firebase_staff_token',
            claims: { role: 'admin' },
          });
          export const signOutFromFirebase = async () => {};
          export default {};
        `,
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        contents: `
          import { POS_SETUPS, POS_PRICING_RULES, POS_PRICING_VERSION } from '@rd-dashboard/shared';
          import { TEST_DYNAMIC_FOOD_CATEGORIES, makeUnpricedFoodCatalog } from '../scripts/fixtures/dynamicFoodCatalogFixture.mjs';
          import { createPosBillSnapshot, calculatePosCorrectionReconciliation, getPosIstBusinessDate, formatRdBillNumber } from '../client/src/utils/posPricing.ts';

          export function isSupabaseConfigured() { return true; }
          export function getSupabaseUrl() { return 'https://qa-mock.supabase.co'; }
          export function getSupabasePublishableKey() { return 'qa-mock-anon-key'; }

          let seq = 0;
          const bills = new Map();
          window.__qaSeedPosCategoryBills = (totalPs4, totalPs5) => {
            bills.clear();
            const total = totalPs4 + totalPs5;
            const todayIso = getPosIstBusinessDate();
            const dayBaseMs = Date.parse(todayIso + 'T10:00:00+05:30');
            for (let i = 1; i <= total; i++) {
              const isPs5 = i > totalPs4;
              seq += 1;
              const billId = '00000000-0000-4000-8000-' + String(seq).padStart(12, '0');
              const billNumber = formatRdBillNumber(seq);
              const iso = new Date(dayBaseMs + (total - i) * 30000).toISOString();
              const snap = createPosBillSnapshot({
                billId,
                billNumber,
                customerName: (isPs5 ? 'PS5 Gamer ' : 'PS4 Gamer ') + i,
                lines: [{ setupId: isPs5 ? '50-A' : '32-A', playerCount: 1, initialHours: 1, extensionCount: 0 }],
                payment: { mode: 'FULL_CASH' },
              }, iso).bill;
              bills.set(billId, { ...snap, businessDate: todayIso, createdBy: 'qa_staff', updatedBy: 'qa_staff', corrections: [] });
            }
          };
          const listeners = [];

          let foodItemsCatalog = makeUnpricedFoodCatalog();
          window.__qaEnableFixtureFoodPrices = () => {
            foodItemsCatalog = makeUnpricedFoodCatalog().map((f) => ({
              ...f,
              priceInr: f.id === 'maggi' ? 60 : f.id === 'cold_coffee' ? 90 : null,
            }));
            pricingRulesPayload.foodItems = foodItemsCatalog;
            window.__qaDiagRealtime = {
              listenerTables: listeners.map((l) => l.table),
            };
            emitChange('pos_food_items', 'UPDATE', { id: 'maggi' });
          };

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
                twoHourRateInr: r.twoHourRateInr ?? null,
                durationOptions: r.durationOptions ?? null,
                isActive: true,
              }))
            ),
            foodItems: foodItemsCatalog,
          };

          function emitChange(table, eventType, record) {
            for (const l of listeners) {
              if (l.table === table) {
                l.cb({ eventType, new: eventType === 'DELETE' ? undefined : record, old: eventType === 'DELETE' ? record : undefined });
              }
            }
          }

          export const supabase = {
            realtime: { setAuth: async () => {} },
            channel() {
              const ch = {
                on(_type, filter, cb) { listeners.push({ table: filter.table, cb }); return ch; },
                subscribe(cb) { setTimeout(() => cb('SUBSCRIBED'), 5); return ch; },
                unsubscribe: async () => {},
              };
              return ch;
            },
            removeChannel: async () => {},
            rpc: async (fnName, params = {}) => {
              window.__qaRpcLog = window.__qaRpcLog || [];
              window.__qaRpcLog.push(fnName);
              if (fnName === 'rd_get_current_firebase_role') {
                return { data: { ok: true, role: 'admin', isAdmin: true }, error: null };
              }
              if (fnName === 'rd_auto_end_midnight_sessions') {
                return { data: { endedCount: 0 }, error: null };
              }
              if (fnName === 'rd_mark_due_bookings_ready') {
                return { data: { updatedCount: 0 }, error: null };
              }
              if (fnName === 'rd_staff_dashboard_snapshot') {
                return {
                  data: {
                    serverTime: new Date().toISOString(),
                    sessions: [],
                    bookings: [],
                    stations: POS_SETUPS.map((s) => ({
                      id: s.id,
                      setupTypeId: s.category,
                      name: s.name,
                      label: s.code,
                      type: s.categoryLabel,
                      category: s.category,
                      tier: null,
                      status: 'available',
                      hourlyRate: 0,
                      setupTitle: s.categoryLabel,
                      displaySize: '',
                      platform: s.platform,
                      allowedPlayerCounts: [1],
                    })),
                    displayProfile: {
                      id: 'default',
                      name: 'Main Reception Display',
                      selectedStationIds: [],
                      showUpcoming: true,
                      layoutMode: 'board',
                    },
                  },
                  error: null,
                };
              }
              if (fnName === 'rd_list_wallet_members') {
                return { data: { ok: true, members: [], totalCount: 0 }, error: null };
              }
              if (fnName === 'rd_pos_get_pricing_rules') {
                return { data: pricingRulesPayload, error: null };
              }
              if (fnName === 'rd_pos_create_bill') {
                seq += 1;
                const p = params.p_payload;
                const billId = '00000000-0000-4000-8000-' + String(seq).padStart(12, '0');
                const billNumber = formatRdBillNumber(seq);
                const snap = createPosBillSnapshot(
                  {
                    billId,
                    billNumber,
                    customerName: p.customerName,
                    customerPhone: p.customerPhone,
                    lines: p.lines || [],
                    foodLines: p.foodLines || [],
                    payment: p.payment,
                  },
                  new Date().toISOString(),
                  POS_PRICING_RULES,
                  POS_SETUPS,
                  foodItemsCatalog,
                ).bill;
                const stored = { ...snap, createdBy: 'qa_staff', updatedBy: 'qa_staff', corrections: [] };
                bills.set(billId, stored);
                emitChange('pos_bills', 'INSERT', { id: billId });
                return { data: { ok: true, bill: stored }, error: null };
              }
              if (fnName === 'rd_pos_correct_bill') {
                const p = params.p_payload;
                const cur = bills.get(p.billId);
                if (!cur) return { data: null, error: { message: 'POS bill not found.' } };
                if (p.expectedVersion && cur.version !== p.expectedVersion) {
                  return { data: null, error: { code: '40001', message: 'Concurrency conflict' } };
                }
                const recon = calculatePosCorrectionReconciliation({
                  billId: cur.id,
                  existingTotalInr: cur.totalAmountInr,
                  existingCashInr: cur.cashAmountInr,
                  existingUpiInr: cur.upiAmountInr,
                  correctedLines: p.lines || [],
                  correctedFoodLines: p.foodLines || [],
                  correctedCashInr: p.cashAmountInr,
                  correctedUpiInr: p.upiAmountInr,
                  correctionReason: p.correctionReason,
                  foodCatalog: foodItemsCatalog,
                });
                const updated = {
                  ...cur,
                  customerName: p.customerName || 'Walk-in Customer',
                  customerPhone: p.customerPhone || null,
                  initialSubtotalInr: recon.correctedPricing.initialSubtotalInr,
                  extensionSubtotalInr: recon.correctedPricing.extensionSubtotalInr,
                  foodSubtotalInr: recon.correctedPricing.foodSubtotalInr,
                  totalAmountInr: recon.correctedPricing.totalAmountInr,
                  cashAmountInr: recon.correctedCashInr,
                  upiAmountInr: recon.correctedUpiInr,
                  totalReceivedInr: recon.correctedCashInr + recon.correctedUpiInr,
                  paymentMode: recon.correctedPaymentMode,
                  items: recon.correctedPricing.lines.map((line, i) => ({
                    id: cur.id + '-item-' + (i + 1),
                    billId: cur.id,
                    setupId: line.setup.id,
                    setupCodeSnapshot: line.setup.code,
                    setupNameSnapshot: line.setup.name,
                    categorySnapshot: line.setup.category,
                    categoryLabelSnapshot: line.setup.categoryLabel,
                    platformSnapshot: line.setup.platform,
                    productSku: line.productSku ?? null,
                    durationMinutes: line.durationMinutes ?? line.totalDurationMinutes,
                    quantity: line.quantity ?? 1,
                    unitPriceSnapshotInr: line.unitPriceSnapshotInr ?? line.hourlyRateInr,
                    playerCount: line.playerCount,
                    initialHours: line.initialHours,
                    initialDurationMinutes: line.initialDurationMinutes,
                    extensionCount: line.extensionCount,
                    extensionDurationMinutes: line.extensionDurationMinutes,
                    totalDurationMinutes: line.totalDurationMinutes,
                    hourlyRateSnapshotInr: line.hourlyRateInr,
                    extensionRate30mSnapshotInr: line.extensionRate30mInr,
                    initialAmountInr: line.initialAmountInr,
                    extensionAmountInr: line.extensionAmountInr,
                    lineTotalInr: line.lineTotalInr,
                    pricingRuleIdSnapshot: line.rule.id,
                    pricingVersionSnapshot: POS_PRICING_VERSION,
                    createdAtIso: cur.createdAtIso,
                  })),
                  categorySubtotals: recon.correctedPricing.categorySubtotals,
                  payments: [...cur.payments, ...recon.adjustmentEntries],
                  correctionCount: cur.correctionCount + 1,
                  version: cur.version + 1,
                  corrections: [
                    ...(cur.corrections || []),
                    {
                      id: 'corr-' + (cur.correctionCount + 1),
                      billId: cur.id,
                      billNumber: cur.billNumber,
                      correctionReason: p.correctionReason,
                      beforeSnapshot: { totalAmountInr: cur.totalAmountInr, cashAmountInr: cur.cashAmountInr, upiAmountInr: cur.upiAmountInr },
                      afterSnapshot: { totalAmountInr: recon.correctedPricing.totalAmountInr, cashAmountInr: recon.correctedCashInr, upiAmountInr: recon.correctedUpiInr },
                      correctedBy: 'qa_staff',
                      correctedAtIso: new Date().toISOString(),
                    },
                  ],
                };
                bills.set(cur.id, updated);
                return { data: { ok: true, bill: updated }, error: null };
              }
              if (fnName === 'rd_pos_delete_bill') {
                const p = params.p_payload;
                const cur = bills.get(p.billId);
                if (!cur) return { data: null, error: { message: 'Bill not found' } };
                bills.delete(cur.id);
                emitChange('pos_bills', 'DELETE', { id: cur.id });
                return {
                  data: {
                    ok: true,
                    deletedBillId: cur.id,
                    billNumber: cur.billNumber,
                    deleteMode: 'HARD_DELETE',
                    deletionAudit: { id: 'del-1', billNumber: cur.billNumber, businessDate: cur.businessDate, deletedTotalInr: cur.totalAmountInr, cashAmountInr: cur.cashAmountInr, upiAmountInr: cur.upiAmountInr, deletionReason: p.deletionReason, deletedBy: 'qa_staff', deletedAtIso: new Date().toISOString() },
                  },
                  error: null,
                };
              }
              if (fnName === 'rd_pos_get_bill') {
                const k = String(params.p_bill_id || '');
                for (const b of bills.values()) {
                  if (b.id === k || b.billNumber.toUpperCase() === k.toUpperCase()) return { data: b, error: null };
                }
                return { data: null, error: { message: 'POS bill not found.' } };
              }
              if (fnName === 'rd_pos_list_bills') {
                const pf = params.p_filter || {};
                const todayIso = getPosIstBusinessDate();
                const all = [...bills.values()].sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
                const filtered = all.filter((b) => {
                  if ((pf.dateRange === 'today' || !pf.dateRange) && b.businessDate !== todayIso) return false;
                  if (pf.setupId && pf.setupId !== 'ALL' && !b.items.some((i) => i.setupId === pf.setupId)) return false;
                  if (pf.setupQuery) {
                    const sq = String(pf.setupQuery).toLowerCase();
                    if (!b.items.some((i) =>
                      i.setupId.toLowerCase().includes(sq)
                      || i.setupCodeSnapshot.toLowerCase().includes(sq)
                      || i.setupNameSnapshot.toLowerCase().includes(sq)
                      || i.categorySnapshot.toLowerCase().includes(sq)
                      || i.categoryLabelSnapshot.toLowerCase().includes(sq)
                    )) return false;
                  }
                  if (pf.customerQuery) {
                    const q = pf.customerQuery.toLowerCase();
                    if (!b.billNumber.toLowerCase().includes(q) && !b.customerName.toLowerCase().includes(q) && !(b.customerPhone || '').includes(q)) return false;
                  }
                  return true;
                });
                const pageNum = Math.max(1, Number(pf.page || 1));
                const limitNum = Math.min(100, Math.max(1, Number(pf.limit || 50)));
                const offset = (pageNum - 1) * limitNum;
                const paged = filtered.slice(offset, offset + limitNum);
                const summary = {
                  totalBills: filtered.length,
                  totalBilledInr: filtered.reduce((s, b) => s + b.totalAmountInr, 0),
                  totalCashInr: filtered.reduce((s, b) => s + b.cashAmountInr, 0),
                  totalUpiInr: filtered.reduce((s, b) => s + b.upiAmountInr, 0),
                  totalWalletInr: filtered.reduce((s, b) => s + (b.walletAmountInr ?? 0), 0),
                  totalReceivedInr: filtered.reduce((s, b) => s + b.totalReceivedInr, 0),
                  fullCashCount: filtered.filter((b) => b.paymentMode === 'FULL_CASH').length,
                  fullUpiCount: filtered.filter((b) => b.paymentMode === 'FULL_UPI').length,
                  partialSplitCount: filtered.filter((b) => b.paymentMode === 'PARTIAL_CASH_UPI').length,
                };
                return {
                  data: {
                    items: paged,
                    totalCount: filtered.length,
                    page: pageNum,
                    limit: limitNum,
                    totalPages: Math.max(1, Math.ceil(filtered.length / limitNum)),
                    summary,
                  },
                  error: null,
                };
              }
              if (fnName === 'rd_pos_get_financials') {
                const todayIso = getPosIstBusinessDate();
                const all = [...bills.values()];
                const setupRevenue = POS_SETUPS.map((s) => {
                  let billCount = 0, totalPlayers = 0, totalHours = 0, totalExtensions = 0, initialRevenueInr = 0, extensionRevenueInr = 0, totalRevenueInr = 0;
                  for (const b of all) {
                    const m = b.items.filter((i) => i.setupId === s.id);
                    if (m.length > 0) {
                      billCount++;
                      for (const item of m) {
                        totalPlayers += item.playerCount * (item.quantity ?? 1);
                        totalHours += item.initialHours * (item.quantity ?? 1);
                        totalExtensions += item.extensionCount * (item.quantity ?? 1);
                        initialRevenueInr += item.initialAmountInr;
                        extensionRevenueInr += item.extensionAmountInr;
                        totalRevenueInr += item.lineTotalInr;
                      }
                    }
                  }
                  return { setupId: s.id, setupCode: s.code, setupName: s.name, category: s.category, categoryLabel: s.categoryLabel, billCount, totalPlayers, totalHours, totalExtensions, initialRevenueInr, extensionRevenueInr, totalRevenueInr };
                });
                const setupCats = ['32_ps4','50_ps5','50_ps4','65_ps5','pro_pc','regular_pc'];
                const setupCategoryRevenue = setupCats.map((c) => {
                  const rows = setupRevenue.filter((r) => r.category === c);
                  const bIds = new Set(all.filter((b) => b.items.some((i) => i.categorySnapshot === c)).map((b) => b.id));
                  return { category: c, categoryLabel: rows[0]?.categoryLabel || c, billCount: bIds.size, totalRevenueInr: rows.reduce((sum, r) => sum + r.totalRevenueInr, 0) };
                });
                const foodRevenue = foodItemsCatalog.map((f) => {
                  let billCount = 0, totalQuantity = 0, totalRevenueInr = 0;
                  for (const b of all) {
                    const m = (b.foodItems || []).find((fi) => fi.foodItemId === f.id);
                    if (m) {
                      billCount++;
                      totalQuantity += m.quantity;
                      totalRevenueInr += m.lineTotalInr;
                    }
                  }
                  return {
                    foodItemId: f.id,
                    foodName: f.name,
                    category: f.category,
                    categoryLabel: f.categoryLabel,
                    categoryId: f.categoryId,
                    categoryName: f.categoryName,
                    categorySortOrder: f.categorySortOrder,
                    itemType: f.itemType,
                    billCount,
                    totalQuantity,
                    totalRevenueInr,
                  };
                });
                const foodCategoryRevenue = TEST_DYNAMIC_FOOD_CATEGORIES.map((fc) => {
                  const rows = foodRevenue.filter((r) => (r.categoryId || r.category) === fc.id);
                  const bIds = new Set(all.filter((b) => (b.foodItems || []).some((fi) => (fi.categoryIdSnapshot || fi.categorySnapshot) === fc.id)).map((b) => b.id));
                  return { category: fc.id, categoryLabel: fc.name, categorySortOrder: fc.sortOrder, billCount: bIds.size, totalRevenueInr: rows.reduce((sum, r) => sum + r.totalRevenueInr, 0) };
                });
                const categoryRevenue = [...setupCategoryRevenue, ...foodCategoryRevenue];
                const totalCashInr = all.reduce((s, b) => s + b.cashAmountInr, 0);
                const totalUpiInr = all.reduce((s, b) => s + b.upiAmountInr, 0);
                const totalBilledSalesInr = all.reduce((s, b) => s + b.totalAmountInr, 0);
                const totalFoodSalesInr = foodRevenue.reduce((s, f) => s + f.totalRevenueInr, 0);
                const totalSetupSalesInr = totalBilledSalesInr - totalFoodSalesInr;
                return {
                  data: {
                    timeZone: 'Asia/Kolkata',
                    dateRange: 'today',
                    startDate: todayIso,
                    endDate: todayIso,
                    billCount: all.length,
                    totalBilledSalesInr,
                    totalSetupSalesInr,
                    totalFoodSalesInr,
                    totalCashInr,
                    totalUpiInr,
                    totalReceivedInr: totalCashInr + totalUpiInr,
                    paymentBreakdown: {
                      fullCashCount: all.filter((b) => b.paymentMode === 'FULL_CASH').length,
                      fullCashTotalInr: all.filter((b) => b.paymentMode === 'FULL_CASH').reduce((s, b) => s + b.totalAmountInr, 0),
                      fullUpiCount: all.filter((b) => b.paymentMode === 'FULL_UPI').length,
                      fullUpiTotalInr: all.filter((b) => b.paymentMode === 'FULL_UPI').reduce((s, b) => s + b.totalAmountInr, 0),
                      partialSplitCount: all.filter((b) => b.paymentMode === 'PARTIAL_CASH_UPI').length,
                      partialCashInr: all.filter((b) => b.paymentMode === 'PARTIAL_CASH_UPI').reduce((s, b) => s + b.cashAmountInr, 0),
                      partialUpiInr: all.filter((b) => b.paymentMode === 'PARTIAL_CASH_UPI').reduce((s, b) => s + b.upiAmountInr, 0),
                      partialTotalInr: all.filter((b) => b.paymentMode === 'PARTIAL_CASH_UPI').reduce((s, b) => s + b.totalAmountInr, 0),
                      ledgerCashInr: totalCashInr,
                      ledgerUpiInr: totalUpiInr,
                    },
                    setupRevenue,
                    foodRevenue,
                    categoryRevenue,
                    dailyBreakdown: all.length > 0 ? [{ businessDate: todayIso, billCount: all.length, totalBilledSalesInr, totalSetupSalesInr, totalFoodSalesInr, totalCashInr, totalUpiInr, totalReceivedInr: totalCashInr + totalUpiInr }] : [],
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
        `,
        loader: 'ts',
        resolveDir: path.join(rootDir, 'client'),
      }));
    },
  };

  const entrySource = `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { StaffAuthRoleContext } from ${JSON.stringify(path.join(rootDir, 'client/src/services/staffRoleService.ts'))};
    import { PosBillsView } from ${JSON.stringify(path.join(rootDir, 'client/src/components/views/PosBillsView.tsx'))};

    window.print = () => { window.__qaLastPrintCount = (window.__qaLastPrintCount || 0) + 1; };
    window.__qaRuntimeErrors = [];
    window.addEventListener('error', (ev) => {
      window.__qaRuntimeErrors.push(String(ev.message || ev.error || 'Unknown error'));
    });
    window.addEventListener('unhandledrejection', (ev) => {
      window.__qaRuntimeErrors.push(String(ev.reason || 'Unhandled promise rejection'));
    });

    const ADMIN_ROLE_CONTEXT = {
      role: 'admin',
      isAdmin: true,
      isStaff: true,
      roleLabel: 'Admin',
    };

    function PosBrowserQaHarness() {
      const [activeRoute, setActiveRoute] = useState('pos-bills');
      const [selectedBillId, setSelectedBillId] = useState(undefined);

      const navigateTo = (nextView, entityId) => {
        setActiveRoute(nextView);
        setSelectedBillId(entityId);
      };

      return React.createElement(StaffAuthRoleContext.Provider, { value: ADMIN_ROLE_CONTEXT },
        React.createElement('div', { className: 'layout-root' },
          React.createElement('main', { className: 'layout-main', style: { marginLeft: 0 } },
            React.createElement('nav', {
              role: 'navigation',
              'aria-label': 'POS section navigation',
              'data-testid': 'qa-pos-shell-nav',
              style: { display: 'flex', gap: '8px', flexWrap: 'wrap', padding: '10px 16px 0' },
            },
              [
                ['pos-bills', 'POS Home'],
                ['pos-new-sale', 'New Sale'],
                ['pos-collection', "Today's Collection"],
                ['pos-all-bills', 'All Bills'],
                ['pos-financials', 'Financials'],
              ].map(([routeId, label]) =>
                React.createElement('button', {
                  key: routeId,
                  type: 'button',
                  className: activeRoute === routeId ? 'btn btn-primary compact' : 'btn btn-secondary compact',
                  'aria-current': activeRoute === routeId ? 'page' : undefined,
                  'data-testid': 'qa-nav-' + routeId,
                  onClick: () => navigateTo(routeId),
                }, label)
              )
            ),
            React.createElement('div', { className: 'content-container' },
              React.createElement(PosBillsView, {
                activeRoute,
                selectedBillId,
                onNavigate: navigateTo,
              })
            )
          )
        )
      );
    }

    const rootEl = document.getElementById('root');
    if (rootEl) {
      createRoot(rootEl).render(React.createElement(PosBrowserQaHarness));
    }
  `;

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: path.join(rootDir, 'client'),
      sourcefile: 'pos-browser-qa.tsx',
      loader: 'tsx',
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    define: {
      'process.env.NODE_ENV': '"production"',
      global: 'globalThis',
      'import.meta.env': JSON.stringify({
        DEV: false,
        MODE: 'production',
        VITE_ENABLE_DEV_AUTH_BYPASS: 'false',
        VITE_SUPABASE_URL: 'https://qa-mock.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'qa-mock-anon-key',
      }),
    },
    loader: { '.css': 'empty' },
    plugins: [mockSupabasePlugin],
    write: false,
  });

  const bundleJs = result.outputFiles[0].text;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RD POS Browser QA</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <div id="root"></div>
  <script src="/app.js"></script>
</body>
</html>`;

  return { html, bundleJs, combinedCss };
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — CURRENT POS REAL BROWSER & RESPONSIVE QA');
console.log('====================================================================\n');

const exePath = findBrowserExecutable();
const { html, bundleJs, combinedCss } = await buildBrowserTestHarness();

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
  if (req.url === '/logo-256.png') {
    const pngPath = path.join(rootDir, 'client/public/logo-256.png');
    res.writeHead(200, { 'Content-Type': 'image/png' });
    fs.createReadStream(pngPath).pipe(res);
    return;
  }
  if (req.url === '/icon.svg') {
    const svgPath = path.join(rootDir, 'client/public/icon.svg');
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    fs.createReadStream(svgPath).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port: httpPort } = server.address();
const baseUrl = `http://127.0.0.1:${httpPort}/`;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-pos-cdp-'));
const browserProc = spawn(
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
  let wsUrl = null;
  const start = Date.now();
  while (Date.now() - start < 15000) {
    const devActivePath = path.join(userDataDir, 'DevToolsActivePort');
    if (fs.existsSync(devActivePath)) {
      const lines = fs.readFileSync(devActivePath, 'utf8').trim().split(/\r?\n/);
      const port = Number(lines[0]);
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await resp.json();
      const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
      if (pageTarget?.webSocketDebuggerUrl) {
        wsUrl = pageTarget.webSocketDebuggerUrl;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!wsUrl) throw new Error('Timed out connecting to headless Chromium DevTools');

  cdp = new CdpSession(wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const consoleErrors = [];
  cdp.ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(msg.params.args?.map((a) => a.value || a.description || '').join(' '));
    }
  });
  await cdp.send('Runtime.enable');

  await cdp.send('Page.navigate', { url: baseUrl });
  for (let i = 0; i < 60; i++) {
    const ready = await cdp.eval(
      `return Boolean(document.querySelector('[data-testid="pos-home-view"]'))`,
    );
    if (ready) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const VIEWPORTS = [
    { name: 'Desktop 1920x1080', width: 1920, height: 1080 },
    { name: 'Laptop 1366x768', width: 1366, height: 768 },
    { name: 'Tablet 768x1024', width: 768, height: 1024 },
    { name: 'Mobile Portrait 390x844', width: 390, height: 844 },
    { name: 'Mobile Compact 360x800', width: 360, height: 800 },
    { name: 'Mobile Landscape 844x390', width: 844, height: 390 },
  ];

  // Scenario 1: POS Home -> New Sale -> Multi-SKU Gaming Selection + Quantity + Cash+UPI Split -> Save & Print RD-00001
  await runTest('1. POS Home -> New Sale -> selects multi-SKU gaming items, computes Cash+UPI split, and creates RD-00001', async () => {
    const flow = await cdp.eval(`
      const homeView = document.querySelector('[data-testid="pos-home-view"]');
      const addSaleBtn = document.querySelector('[data-testid="pos-home-add-sale-btn"]');
      if (!homeView || !addSaleBtn) return { error: 'POS Home missing Add Sale CTA' };
      addSaleBtn.click();
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-testid="pos-new-sale-view"]') && document.querySelector('[data-testid="pos-cat-50_ps5"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      // Select 50-inch PS5 -> verify 50-A tab -> wait until authoritative server pricing matrix is loaded (buttons enabled)
      document.querySelector('[data-testid="pos-cat-50_ps5"]').click();
      await new Promise((r) => setTimeout(r, 60));
      document.querySelector('[data-testid="pos-model-tab-50-A"]')?.click();
      for (let i = 0; i < 160; i++) {
        const btn = document.querySelector('[data-testid="pos-gaming-add-50_ps5::50-a::2p::60m"]');
        if (btn && !btn.disabled) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const add50A1h = document.querySelector('[data-testid="pos-gaming-add-50_ps5::50-a::2p::60m"]');
      const add50A30m = document.querySelector('[data-testid="pos-gaming-add-50_ps5::50-a::2p::30m"]');
      if (!add50A1h || !add50A30m || add50A1h.disabled) {
        return {
          error: 'Missing or disabled 50-A SKU buttons: ' + JSON.stringify({
            has1h: Boolean(add50A1h),
            disabled1h: add50A1h?.disabled,
            has30m: Boolean(add50A30m),
            visibleSkus: [...document.querySelectorAll('[data-testid^="pos-gaming-add-"]')].map((e) => e.getAttribute('data-testid')),
            alerts: [...document.querySelectorAll('[role="alert"]')].map((e) => e.textContent),
          }),
        };
      }
      add50A1h.click();
      await new Promise((r) => setTimeout(r, 40));
      document.querySelector('[data-testid="pos-gaming-inc-50_ps5::50-a::2p::60m"]')?.click();
      add50A30m.click();
      await new Promise((r) => setTimeout(r, 40));

      // Add Regular PC 1h 1P (₹100) => ₹440 + ₹120 + ₹100 = ₹660
      document.querySelector('[data-testid="pos-cat-regular_pc"]').click();
      await new Promise((r) => setTimeout(r, 50));
      const addRegPc = document.querySelector('[data-testid="pos-gaming-add-regular_pc::1p::60m"]');
      if (!addRegPc || addRegPc.disabled) {
        return {
          error: 'Missing or disabled Regular PC SKU button: ' + JSON.stringify({
            hasReg: Boolean(addRegPc),
            visibleSkus: [...document.querySelectorAll('[data-testid^="pos-gaming-add-"]')].map((e) => e.getAttribute('data-testid')),
          }),
        };
      }
      addRegPc.click();
      await new Promise((r) => setTimeout(r, 60));

      const step1Total = document.querySelector('[data-testid="pos-footer-total"]')?.textContent?.trim();
      const step1SetupChip = document.querySelector('[data-testid="pos-footer-setup-count"]')?.textContent?.trim();
      const nextStepBtn = document.querySelector('[data-testid="pos-next-step-btn"]');
      if (!nextStepBtn || nextStepBtn.disabled) {
        return {
          error: 'Next Step button disabled: ' + JSON.stringify({
            step1Total,
            step1SetupChip,
            disabled: nextStepBtn?.disabled,
            alerts: [...document.querySelectorAll('[role="alert"]')].map((e) => e.textContent),
          }),
        };
      }

      // Advance to Step 2 payment summary
      nextStepBtn.click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-payment-stage"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!document.querySelector('[data-testid="pos-payment-stage"]')) {
        return { error: 'Did not transition to pos-payment-stage; html=' + document.body.innerText.slice(0, 300) };
      }

      const step2Total = document.querySelector('[data-testid="pos-step2-bill-total"]')?.textContent?.trim();
      const detailRowsCount = document.querySelectorAll('[data-testid="pos-step2-bill-summary"] .rd-pos-detail-row').length;

      // Switch to Cash + UPI split, enter 200 Cash -> expect 460 UPI auto-calculated, then Save & Print
      document.querySelector('[data-testid="pos-pay-mode-split"]').click();
      await new Promise((r) => setTimeout(r, 50));
      const cashInput = document.getElementById('pos-step2-cash-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(cashInput, '200');
      cashInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));

      const upiVal = document.getElementById('pos-step2-upi-input')?.value;
      document.querySelector('[data-testid="pos-save-and-print-btn"]').click();
      let savedText = '';
      for (let i = 0; i < 50; i++) {
        savedText = document.querySelector('[data-testid="pos-bill-saved-card"]')?.textContent || '';
        if (savedText.includes('RD-00001')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      return { step1Total, step1SetupChip, step2Total, detailRowsCount, upiVal, savedText };
    `);

    assert.equal(flow.error, undefined, flow.error);
    assert.equal(flow.step1Total, '₹660');
    assert.match(flow.step1SetupChip, /4 Gaming/);
    assert.equal(flow.step2Total, '₹660');
    assert.equal(flow.detailRowsCount, 3);
    assert.equal(flow.upiVal, '460');
    assert.match(flow.savedText, /RD-00001/);
  });

  // Scenario 2: Today's Collection + All Bills -> Bill Detail -> Correction Modal -> Financials -> PDF/Excel/CSV Export
  await runTest("2. Today's Collection + All Bills -> Bill Detail -> Correction Modal -> Financials & CSV/PDF/Excel Exports", async () => {
    const flow = await cdp.eval(`
      // Ensure handleBillCreated background refresh settles, then switch to Today's Collection
      await new Promise((r) => setTimeout(r, 120));
      document.querySelector('[data-testid="qa-nav-pos-collection"]').click();
      for (let i = 0; i < 160; i++) {
        const navCurrent = document.querySelector('[data-testid="qa-nav-pos-collection"]')?.getAttribute('aria-current');
        const txt = document.querySelector('[data-testid="pos-collection-page"]')?.textContent || '';
        if (navCurrent === 'page' && txt.includes('RD-00001')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const collectionText = document.querySelector('[data-testid="pos-collection-page"]')?.textContent || '';
      const collectionHasBill = collectionText.includes('RD-00001');
      const collectionDebug = {
        navCurrent: document.querySelector('[data-testid="qa-nav-pos-collection"]')?.getAttribute('aria-current'),
        hasCollectionPage: Boolean(document.querySelector('[data-testid="pos-collection-page"]')),
        bodySnippet: document.body.innerText.slice(0, 250),
      };

      // Navigate to All Bills -> View Details -> Bill Detail view
      document.querySelector('[data-testid="qa-nav-pos-all-bills"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-bill-card-RD-00001"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const cardText = document.querySelector('[data-testid="pos-bill-card-RD-00001"]')?.textContent || '';
      document.querySelector('[aria-label="View details for RD-00001"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-bill-detail-page"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      // Open Correction Modal and switch split payment -> FULL_CASH
      const corrBtn = [...document.querySelectorAll('[aria-label="Bill management actions"] button')].find((b) => b.textContent.includes('Correct Bill'));
      corrBtn.click();
      for (let i = 0; i < 30; i++) {
        if (document.getElementById('pos-correction-reason')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const reasonBox = document.getElementById('pos-correction-reason');
      const areaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      areaSetter.call(reasonBox, 'Browser QA correction check');
      reasonBox.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));

      document.querySelector('[aria-labelledby="pos-correct-modal-title"] [data-testid="pos-pay-mode-cash"]').click();
      await new Promise((r) => setTimeout(r, 50));

      const saveCorrBtn = [...document.querySelectorAll('[aria-labelledby="pos-correct-modal-title"] button')].find((b) => b.textContent.includes('Save Correction'));
      saveCorrBtn.click();
      for (let i = 0; i < 30; i++) {
        if (!document.querySelector('[aria-labelledby="pos-correct-modal-title"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const updatedDetailText = document.querySelector('[data-testid="pos-bill-detail-page"]')?.textContent || '';

      // Navigate to Financials -> assert KPI & Balanced status -> Open Export Workspace
      document.querySelector('[data-testid="qa-nav-pos-financials"]').click();
      for (let i = 0; i < 40; i++) {
        const cashKpi = document.querySelector('[aria-label="Key financial metrics"] .rd-posf-kpi-value.is-cash')?.textContent;
        if (cashKpi === '₹660') break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const finKpis = [...document.querySelectorAll('[aria-label="Key financial metrics"] .rd-posf-kpi-value')].map((el) => el.textContent?.trim());
      const reconBadge = document.querySelector('[aria-label^="Reconciliation status:"]')?.textContent?.trim();

      const openExportsBtn = [...document.querySelectorAll('[aria-label="Export reports"] button')].find((b) => b.textContent.includes('Open Export Workspace'));
      openExportsBtn.click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[aria-label="Export report formats"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const csvBtn = [...document.querySelectorAll('[aria-label="Export report formats"] button')].find((b) => b.textContent.includes('CSV'));
      csvBtn.click();
      let csvBanner = '';
      for (let i = 0; i < 40; i++) {
        csvBanner = document.getElementById('pos-export-status')?.textContent || '';
        if (csvBanner.includes('Downloaded CSV export:')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const pdfBtn = [...document.querySelectorAll('[aria-label="Export report formats"] button')].find((b) => b.textContent.includes('Download PDF Report'));
      pdfBtn.click();
      let pdfBanner = '';
      for (let i = 0; i < 60; i++) {
        pdfBanner = document.getElementById('pos-export-status')?.textContent || '';
        if (pdfBanner.includes('Downloaded PDF report:')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const xlsBtn = [...document.querySelectorAll('[aria-label="Export report formats"] button')].find((b) => b.textContent.includes('Download Excel (.xlsx)'));
      xlsBtn.click();
      let xlsBanner = '';
      for (let i = 0; i < 60; i++) {
        xlsBanner = document.getElementById('pos-export-status')?.textContent || '';
        if (xlsBanner.includes('Downloaded 6-sheet Excel workbook:')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      return { collectionHasBill, collectionText: collectionText.slice(0, 400), collectionDebug, cardText, updatedDetailText, finKpis, reconBadge, csvBanner, pdfBanner, xlsBanner };
    `);

    assert.equal(flow.collectionHasBill, true, 'Today collection missing RD-00001: ' + JSON.stringify(flow.collectionDebug) + ' | ' + flow.collectionText);
    assert.match(flow.cardText, /RD-00001/);
    assert.match(flow.updatedDetailText, /Cash/);
    assert.deepEqual(flow.finKpis, ['₹660', '₹0', '₹660', '1']);
    assert.match(flow.reconBadge, /Balanced/);
    assert.match(flow.csvBanner, /Downloaded CSV export: RD_Game_Zone_POS_/);
    assert.match(flow.pdfBanner, /Downloaded PDF report: RD_Game_Zone_POS_Report_/);
    assert.match(flow.xlsBanner, /Downloaded 6-sheet Excel workbook: RD_Game_Zone_POS_Report_/);
  });

  // Scenario 3: Permanent Delete guard + RD-00002 monotonic increment
  await runTest('3. Permanent deletion requires acknowledgement checkbox, clears RD-00001, and next bill advances to RD-00002', async () => {
    const deleteCheck = await cdp.eval(`
      document.querySelector('[data-testid="qa-nav-pos-all-bills"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[aria-label="View details for RD-00001"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      document.querySelector('[aria-label="View details for RD-00001"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[aria-label="Bill management actions"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const delActionBtn = [...document.querySelectorAll('[aria-label="Bill management actions"] button')].find((b) => b.textContent.includes('Delete Permanently'));
      delActionBtn.click();
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('[data-testid="pos-bill-delete-modal"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const confirmBtn = document.querySelector('[data-testid="pos-delete-confirm-btn"]');
      const initiallyDisabled = confirmBtn.disabled;

      const ackCheckbox = document.querySelector('[data-testid="pos-delete-confirm-checkbox"]');
      ackCheckbox.click();
      await new Promise((r) => setTimeout(r, 40));
      const enabledAfterCheck = !confirmBtn.disabled;

      ackCheckbox.click();
      await new Promise((r) => setTimeout(r, 40));
      const disabledAfterUncheck = confirmBtn.disabled;

      ackCheckbox.click();
      await new Promise((r) => setTimeout(r, 40));

      confirmBtn.click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-ab-empty-state"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const emptyText = document.querySelector('[data-testid="pos-ab-empty-state"]')?.textContent || '';

      // Create second bill -> must issue RD-00002 cleanly
      document.querySelector('[data-testid="qa-nav-pos-new-sale"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-cat-pro_pc"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      document.querySelector('[data-testid="pos-cat-pro_pc"]').click();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector('[data-testid="pos-gaming-add-pro_pc::1p::60m"]').click();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector('[data-testid="pos-next-step-btn"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-save-and-print-btn"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      document.querySelector('[data-testid="pos-save-and-print-btn"]').click();
      let secondBillText = '';
      for (let i = 0; i < 50; i++) {
        secondBillText = document.querySelector('[data-testid="pos-bill-saved-card"]')?.textContent || '';
        if (secondBillText.includes('RD-00002')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      return { initiallyDisabled, enabledAfterCheck, disabledAfterUncheck, emptyText, secondBillText };
    `);

    assert.equal(deleteCheck.initiallyDisabled, true);
    assert.equal(deleteCheck.enabledAfterCheck, true);
    assert.equal(deleteCheck.disabledAfterUncheck, true);
    assert.match(deleteCheck.emptyText, /No POS bills found/);
    assert.match(deleteCheck.secondBillText, /RD-00002/, 'Deleted RD-00001 must never be reused');
  });

  // Scenarios 4-9: Responsive checks across 6 viewports on current POS views & receipt dialog
  for (let idx = 0; idx < VIEWPORTS.length; idx += 1) {
    const vp = VIEWPORTS[idx];
    await runTest(`${4 + idx}. Responsive viewport ${vp.name}: zero horizontal overflow & bounded views/receipt across POS routes`, async () => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.width <= 844 ? 2 : 1,
        mobile: vp.width <= 844,
      });
      await new Promise((r) => setTimeout(r, 140));

      const metrics = await cdp.eval(`
        const report = {};

        // 1. POS Home
        document.querySelector('[data-testid="qa-nav-pos-bills"]').click();
        await new Promise((r) => setTimeout(r, 100));
        report.homeOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const addCtaRect = document.querySelector('[data-testid="pos-home-add-sale-btn"]')?.getBoundingClientRect();
        report.addCtaVisible = Boolean(addCtaRect && addCtaRect.width >= 80 && addCtaRect.right <= window.innerWidth + 1);

        // 2. New Sale (Category + Items + Sticky Footer)
        document.querySelector('[data-testid="qa-nav-pos-new-sale"]').click();
        await new Promise((r) => setTimeout(r, 120));
        report.newSaleOverflow = document.documentElement.scrollWidth - window.innerWidth;

        // 3. Today's Collection
        document.querySelector('[data-testid="qa-nav-pos-collection"]').click();
        await new Promise((r) => setTimeout(r, 100));
        report.collectionOverflow = document.documentElement.scrollWidth - window.innerWidth;

        // 4. All Bills + Action buttons in viewport bounds
        document.querySelector('[data-testid="qa-nav-pos-all-bills"]').click();
        await new Promise((r) => setTimeout(r, 120));
        report.allBillsOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const cardActions = [...document.querySelectorAll('.pos-ab-bill-actions button')];
        report.actionCount = cardActions.length;
        report.actionsInsideWidth = cardActions.every((b) => {
          const rect = b.getBoundingClientRect();
          return rect.width >= 36 && rect.height >= 28 && rect.right <= window.innerWidth + 1;
        });

        // 5. Bill Detail + 58mm Receipt Modal bounded inside viewport
        document.querySelector('[aria-label^="View details for RD-"]')?.click();
        for (let i = 0; i < 30; i++) {
          if (document.querySelector('[data-testid="pos-bill-detail-page"]')) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        report.billDetailOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const receiptPreviewBtn = [...document.querySelectorAll('[data-testid="pos-bill-detail-page"] button')]
          .find((b) => b.textContent.includes('58mm Receipt') || b.textContent.includes('View Receipt') || b.textContent.includes('Preview'));
        if (receiptPreviewBtn) {
          receiptPreviewBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const modalRect = document.querySelector('.pos-bd-receipt-modal')?.getBoundingClientRect();
          report.receiptModalOk = Boolean(modalRect && modalRect.width <= window.innerWidth + 1 && modalRect.height <= window.innerHeight + 1);
          document.querySelector('[aria-label="Close receipt preview"]')?.click();
          await new Promise((r) => setTimeout(r, 50));
        } else {
          report.receiptModalOk = true;
        }

        // 6. Financials
        document.querySelector('[data-testid="qa-nav-pos-financials"]').click();
        await new Promise((r) => setTimeout(r, 140));
        report.financialsOverflow = document.documentElement.scrollWidth - window.innerWidth;

        return report;
      `);

      assert.ok(metrics.homeOverflow <= 1, `${vp.name} POS Home overflowed horizontally by ${metrics.homeOverflow}px`);
      assert.equal(metrics.addCtaVisible, true, `${vp.name} ADD SALE CTA clipped or missing`);
      assert.ok(metrics.newSaleOverflow <= 1, `${vp.name} New Sale overflowed horizontally by ${metrics.newSaleOverflow}px`);
      assert.ok(metrics.collectionOverflow <= 1, `${vp.name} Today's Collection overflowed horizontally by ${metrics.collectionOverflow}px`);
      assert.ok(metrics.allBillsOverflow <= 1, `${vp.name} All Bills overflowed horizontally by ${metrics.allBillsOverflow}px`);
      assert.ok(metrics.billDetailOverflow <= 1, `${vp.name} Bill Detail overflowed horizontally by ${metrics.billDetailOverflow}px`);
      assert.ok(metrics.financialsOverflow <= 1, `${vp.name} Financials overflowed horizontally by ${metrics.financialsOverflow}px`);
      assert.ok(metrics.actionCount >= 2, `${vp.name} expected >= 2 bill card action buttons`);
      assert.equal(metrics.actionsInsideWidth, true, `${vp.name} card action buttons clipped outside viewport width`);
      assert.equal(metrics.receiptModalOk, true, `${vp.name} 58mm receipt modal overflowed viewport bounds`);
    });
  }

  // Scenario 10: AUD-07 Category search "PS5" across >100 bills with pagination
  await runTest('10. AUD-07 Browser: Category search "PS5" finds 65 older bills beyond top 100 with clean pagination', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const searchCheck = await cdp.eval(`
      // Seed 110 newest PS4 bills followed by 65 older PS5 bills (175 total on today's IST date)
      window.__qaSeedPosCategoryBills(110, 65);
      document.querySelector('[data-testid="qa-nav-pos-all-bills"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[aria-label="Search POS bills by bill ID, customer, mobile, or setup"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const resetBtn = [...document.querySelectorAll('.pos-ab-filters-card button')].find((b) => b.textContent.includes('Reset'));
      resetBtn?.click();
      await new Promise((r) => setTimeout(r, 120));

      const searchBox = document.querySelector('[aria-label="Search POS bills by bill ID, customer, mobile, or setup"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(searchBox, 'PS5');
      searchBox.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));

      const searchBtn = document.querySelector('.pos-ab-search-go');
      searchBtn.click();
      for (let i = 0; i < 60; i++) {
        const cards = document.querySelectorAll('[data-testid^="pos-bill-card-"]');
        const meta = document.querySelector('.pos-ab-pagination-meta')?.textContent || '';
        const firstTxt = cards[0]?.textContent || '';
        if (cards.length === 50 && meta.includes('65') && firstTxt.includes('PS5 Gamer')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const page1Cards = document.querySelectorAll('[data-testid^="pos-bill-card-"]').length;
      const paginationMeta = document.querySelector('.pos-ab-pagination-meta')?.textContent?.trim() || '';
      const firstRowText = document.querySelector('[data-testid^="pos-bill-card-"]')?.textContent || '';

      const nextBtn = [...document.querySelectorAll('[aria-label="POS bills pagination"] button')].find((b) => b.textContent.includes('Next'));
      nextBtn?.click();
      for (let i = 0; i < 60; i++) {
        const cards = document.querySelectorAll('[data-testid^="pos-bill-card-"]');
        const pageTxt = document.querySelector('.pos-ab-pagination-page')?.textContent || '';
        if (cards.length === 15 && pageTxt.includes('2 / 2')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const page2Cards = document.querySelectorAll('[data-testid^="pos-bill-card-"]').length;

      return { page1Cards, page2Cards, paginationMeta, firstRowText };
    `);

    assert.match(searchCheck.paginationMeta, /65 standalone POS bills/);
    assert.equal(searchCheck.page1Cards, 50);
    assert.equal(searchCheck.page2Cards, 15);
    assert.match(searchCheck.firstRowText, /PS5 Gamer/);
  });

  // Scenario 11: Unconfigured food disabled state -> Realtime enable -> Food-only ₹210 bill -> Setup revenue isolation
  await runTest('11. POS Food Menu unconfigured disabled state, live enablement, food-only ₹210 bill, & Setup revenue isolation', async () => {
    const foodCheck = await cdp.eval(`
      document.querySelector('[data-testid="qa-nav-pos-new-sale"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-cat-food_items"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      document.querySelector('[data-testid="pos-cat-all"]')?.click();
      await new Promise((r) => setTimeout(r, 60));

      const foodCardsBefore = [...document.querySelectorAll('[data-food-product-id]')];
      const allDisabledBefore = foodCardsBefore.length === 19 && foodCardsBefore.every((c) => {
        const btn = c.querySelector('button');
        return btn && btn.disabled && c.textContent.includes('Unpriced') && c.textContent.includes('Price not set');
      });

      window.__qaEnableFixtureFoodPrices();
      for (let i = 0; i < 50; i++) {
        const addMaggi = document.querySelector('[aria-label="Add Maggi"]');
        if (addMaggi && !addMaggi.disabled) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      document.querySelector('[aria-label="Add Maggi"]').click();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector('[aria-label="Increase Maggi quantity"]').click();
      document.querySelector('[aria-label="Add Cold Coffee"]').click();
      await new Promise((r) => setTimeout(r, 60));

      const step1Total = document.querySelector('[data-testid="pos-footer-total"]')?.textContent?.trim();
      document.querySelector('[data-testid="pos-next-step-btn"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-testid="pos-save-and-print-btn"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      document.querySelector('[data-testid="pos-save-and-print-btn"]').click();
      let savedText = '';
      for (let i = 0; i < 50; i++) {
        savedText = document.querySelector('[data-testid="pos-bill-saved-card"]')?.textContent || '';
        if (savedText.includes('210')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      document.querySelector('[data-testid="qa-nav-pos-financials"]').click();
      for (let i = 0; i < 40; i++) {
        const recon = document.querySelector('[aria-label^="Reconciliation status:"]')?.textContent || '';
        const foodCardTxt = document.querySelector('[aria-label="Food and add-ons revenue summary"]')?.textContent || '';
        if (recon.includes('Balanced') && foodCardTxt.includes('210')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const setupSectionTxt = document.querySelector('[aria-label="Setup-wise revenue summary"]')?.textContent || '';
      const foodSectionTxt = document.querySelector('[aria-label="Food and add-ons revenue summary"]')?.textContent || '';
      const reconText = document.querySelector('[aria-label^="Reconciliation status:"]')?.textContent?.trim() || '';
      return {
        allDisabledBefore,
        foodCardCountBefore: foodCardsBefore.length,
        step1Total,
        savedText,
        setupSectionTxt,
        foodSectionTxt,
        reconText,
        runtimeErrors: window.__qaRuntimeErrors || [],
      };
    `);

    assert.equal(foodCheck.allDisabledBefore, true, `Expected 19 unpriced food cards disabled, count=${foodCheck.foodCardCountBefore}`);
    assert.equal(foodCheck.step1Total, '₹210');
    assert.match(foodCheck.savedText, /₹210/);
    assert.ok(!foodCheck.setupSectionTxt.includes('Maggi'), 'Food must never appear in Setup-wise revenue');
    assert.match(foodCheck.foodSectionTxt, /₹210/);
    assert.match(foodCheck.reconText, /Balanced/);
    assert.deepEqual(foodCheck.runtimeErrors, []);
    assert.deepEqual(consoleErrors, []);
  });
} finally {
  if (cdp) await cdp.close();
  try {
    browserProc.kill('SIGKILL');
  } catch {
    // ignore
  }
  server.close();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore locked temp file cleanup
  }
}

console.log('\n--------------------------------------------------------------------');
console.log(`POS Current UI Real Chromium Browser QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
