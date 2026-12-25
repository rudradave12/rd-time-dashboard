import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import WebSocket from 'ws';
import {
  POS_PRICING_RULES,
  POS_PRICING_VERSION,
  POS_SETUPS,
} from '@rd-dashboard/shared';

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
      try {
        const content = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
        if (content.length >= 2) {
          const port = Number(content[0]);
          const wsPath = content[1].trim();
          if (Number.isFinite(port) && port > 0 && wsPath.startsWith('/')) {
            return { port, browserWsUrl: `ws://127.0.0.1:${port}${wsPath}` };
          }
        }
      } catch {
        // Chrome briefly holds an exclusive lock on DevToolsActivePort while writing it on Windows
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

async function buildBrowserTestHarness() {
  const distAssetsDir = path.join(rootDir, 'client/dist/assets');
  const cssFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.css'));
  const indexCss = cssFiles.find((f) => f.startsWith('index-'));
  const posCss = cssFiles.find((f) => f.startsWith('PosBillsView-'));
  assert.ok(indexCss && posCss, 'Built production CSS files must exist in client/dist/assets');

  const combinedCss = [
    fs.readFileSync(path.join(distAssetsDir, indexCss), 'utf8'),
    fs.readFileSync(path.join(distAssetsDir, posCss), 'utf8'),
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
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const getFirebaseIdToken = async () => 'qa_firebase_staff_token';
          export default {};
        `,
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        contents: `
          import { POS_SETUPS, POS_PRICING_RULES, POS_PRICING_VERSION } from '@rd-dashboard/shared';
          import { TEST_DYNAMIC_FOOD_CATEGORIES, makeUnpricedFoodCatalog } from '../scripts/fixtures/dynamicFoodCatalogFixture.mjs';
          import { calculatePosBillPricing, derivePosPaymentMode, createPosBillSnapshot, calculatePosCorrectionReconciliation, getPosIstBusinessDate, formatRdBillNumber } from '../client/src/utils/posPricing.ts';

          let seq = 0;
          const bills = new Map();
          window.__qaSeedPosCategoryBills = (totalPs4, totalPs5) => {
            bills.clear();
            const total = totalPs4 + totalPs5;
            for (let i = 1; i <= total; i++) {
              const isPs5 = i > totalPs4;
              seq += 1;
              const billId = '00000000-0000-4000-8000-' + String(seq).padStart(12, '0');
              const billNumber = formatRdBillNumber(seq);
              const iso = new Date(Date.parse('2026-12-11T10:00:00+05:30') + (total - i) * 60000).toISOString();
              const snap = createPosBillSnapshot({
                billId,
                billNumber,
                customerName: (isPs5 ? 'PS5 Gamer ' : 'PS4 Gamer ') + i,
                lines: [{ setupId: isPs5 ? '50-A' : '32-A', playerCount: 1, initialHours: 1, extensionCount: 0 }],
                payment: { mode: 'FULL_CASH' },
              }, iso).bill;
              bills.set(billId, { ...snap, createdBy: 'qa_staff', updatedBy: 'qa_staff', corrections: [] });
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
              pill: document.querySelector('.topbar-status-pill')?.textContent || '',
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
                  '2026-12-11T15:00:00+05:30',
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
                      correctedAtIso: '2026-12-11T15:05:00+05:30',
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
                const all = [...bills.values()].sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
                const filtered = all.filter((b) => {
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
                const all = [...bills.values()];
                const setupRevenue = POS_SETUPS.map((s) => {
                  let billCount = 0, totalPlayers = 0, totalHours = 0, totalExtensions = 0, initialRevenueInr = 0, extensionRevenueInr = 0, totalRevenueInr = 0;
                  for (const b of all) {
                    const m = b.items.find((i) => i.setupId === s.id);
                    if (m) {
                      billCount++; totalPlayers += m.playerCount; totalHours += m.initialHours;
                      totalExtensions += m.extensionCount; initialRevenueInr += m.initialAmountInr;
                      extensionRevenueInr += m.extensionAmountInr; totalRevenueInr += m.lineTotalInr;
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
                    startDate: '2026-12-11',
                    endDate: '2026-12-11',
                    billCount: all.length,
                    totalBilledSalesInr,
                    totalSetupSalesInr,
                    totalFoodSalesInr,
                    totalCashInr,
                    totalUpiInr,
                    totalReceivedInr: totalBilledSalesInr,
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
                    dailyBreakdown: all.length > 0 ? [{ businessDate: '2026-12-11', billCount: all.length, totalBilledSalesInr, totalSetupSalesInr, totalFoodSalesInr, totalCashInr, totalUpiInr, totalReceivedInr: totalBilledSalesInr }] : [],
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
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { PosBillsView } from ${JSON.stringify(path.join(rootDir, 'client/src/components/views/PosBillsView.tsx'))};

    // Intercept window.print to avoid blocking headless Chrome modal dialog
    window.print = () => { window.__qaLastPrintCount = (window.__qaLastPrintCount || 0) + 1; };
    window.addEventListener('error', (ev) => {
      const el = document.getElementById('root');
      if (el) el.textContent = 'QA_WIN_ERR: ' + (ev.message || ev.error);
    });

    try {
      const rootEl = document.getElementById('root');
      if (rootEl) {
        createRoot(rootEl).render(
          React.createElement('div', { className: 'layout-root' },
            React.createElement('main', { className: 'layout-main', style: { marginLeft: 0 } },
              React.createElement('div', { className: 'content-container' },
                React.createElement(PosBillsView, {})
              )
            )
          )
        );
      }
    } catch (err) {
      const el = document.getElementById('root');
      if (el) el.textContent = 'QA_RENDER_ERR: ' + (err && err.stack ? err.stack : String(err));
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
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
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
console.log('  RD TIME DASHBOARD — PHASE 5 REAL BROWSER & RESPONSIVE QA');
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
  const { port: cdpPort } = await waitForDevToolsWs(userDataDir, browserProc);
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
    if (msg.method === 'Runtime.consoleAPICalled') {
      console.log('  [BROWSER CONSOLE]', msg.params?.type, JSON.stringify(msg.params?.args?.map((a) => a.value ?? a.description)));
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  await cdp.send('Page.navigate', { url: baseUrl });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const ready = await cdp.eval(`
      return document.querySelectorAll('.pos-setup-tile button').length > 0
        && !document.querySelector('.pos-setup-tile button').disabled;
    `);
    if (ready) break;
  }

  const bootDebug = await cdp.eval(`
    return {
      href: location.href,
      onLine: navigator.onLine,
      rootLen: document.getElementById('root')?.innerHTML?.length || 0,
      banners: [...document.querySelectorAll('.apple-error-banner, .pos-info-banner, .pos-sync-banner')].map((el) => el.textContent),
      rpcLog: window.__qaRpcLog || [],
      firstAddBtnDisabled: document.querySelector('.pos-setup-tile button')?.disabled,
    };
  `);
  console.log('  [BROWSER BOOT]', bootDebug);

  await runTest('Headless Chromium renders full PosBillsView, adds multiple setups, calculates Cash+UPI split, and saves RD-00001', async () => {
    const setupCount = await cdp.eval(`
      return document.querySelectorAll('.pos-setup-tile').length;
    `);
    assert.equal(setupCount, 16, 'Expected 16 setup tiles in DOM');

    // Click Add Setup on 50-A and PC-01
    const pricingCheck = await cdp.eval(`
      const tiles = [...document.querySelectorAll('.pos-setup-tile')];
      const findTile = (code) => tiles.find((t) => t.querySelector('.pos-setup-code')?.textContent === code);
      findTile('50-A').querySelector('button').click();
      findTile('PC-01').querySelector('button').click();
      await new Promise((r) => setTimeout(r, 60));

      // Switch 50-A to 2P
      const p2Btn = [...findTile('50-A').querySelectorAll('.pos-mini-pill')].find((b) => b.textContent === '2P');
      p2Btn.click();
      // Add +1 hour & +1 extension on 50-A => 2*220 + 1*120 = 560 (+ PC-01 100 = 660)
      findTile('50-A').querySelector('[aria-label="Increase initial hours for 50-A"]').click();
      findTile('50-A').querySelector('[aria-label="Increase extensions for 50-A"]').click();
      await new Promise((r) => setTimeout(r, 60));

      const totalHeading = document.querySelector('aside[aria-label="POS bill summary"] strong')?.textContent;
      return { totalHeading, itemizedRows: document.querySelectorAll('.pos-itemized-table tbody tr').length };
    `);
    assert.equal(pricingCheck.totalHeading, '₹660');
    assert.equal(pricingCheck.itemizedRows, 2);

    // Switch to Cash + UPI split, enter 200 Cash -> expect 460 UPI auto-calculated, then submit bill
    const splitAndSave = await cdp.eval(`
      const splitBtn = [...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.includes('Cash + UPI'));
      splitBtn.click();
      await new Promise((r) => setTimeout(r, 50));

      const cashInput = document.getElementById('pos-builder-cash-input');
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      nativeSetter.call(cashInput, '200');
      cashInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));

      const upiVal = document.getElementById('pos-builder-upi-input')?.value;
      const submitBtn = [...document.querySelectorAll('aside button')].find((b) => b.textContent.includes('Create Paid Bill'));
      submitBtn.click();
      let statusText = '';
      for (let i = 0; i < 40; i++) {
        statusText = [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent || '').join(' | ');
        if (statusText.includes('RD-00001')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      return { upiVal, statusText };
    `);
    assert.equal(splitAndSave.upiVal, '460', 'Auto-calculated UPI input should equal 660 - 200 = 460');
    assert.match(splitAndSave.statusText, /RD-00001/);
  });

  await runTest('All Bills -> View Details -> Correction Modal -> Update -> Financials Verification & Export in Browser', async () => {
    const flowCheck = await cdp.eval(`
      const tabs = [...document.querySelectorAll('.pos-mode-tab')];
      tabs.find((t) => t.textContent.includes('ALL BILLS')).click();
      await new Promise((r) => setTimeout(r, 120));

      const firstRowText = document.querySelector('.pos-desktop-bill-table tbody tr')?.textContent || '';

      // Open Correction modal for RD-00001
      const corrBtn = document.querySelector('[aria-label="Correct bill RD-00001"]');
      corrBtn.click();
      await new Promise((r) => setTimeout(r, 100));

      const reasonBox = document.getElementById('pos-correction-reason');
      const areaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      areaSetter.call(reasonBox, 'Browser QA correction check');
      reasonBox.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));

      const fullCashRadio = [...document.querySelectorAll('[aria-labelledby="pos-correct-modal-title"] [role="radio"]')].find((b) => b.textContent.trim() === 'Cash' || b.textContent.includes('Cash'));
      fullCashRadio.click();
      await new Promise((r) => setTimeout(r, 50));

      const saveBtn = [...document.querySelectorAll('[aria-labelledby="pos-correct-modal-title"] button')].find((b) => b.textContent.includes('Save Correction'));
      saveBtn.click();
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 50));
        if (!document.querySelector('[aria-labelledby="pos-correct-modal-title"]')) break;
      }

      // Switch to FINANCIALS tab and wait for refreshed ledger figures
      tabs.find((t) => t.textContent.includes('FINANCIALS')).click();
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const k = [...document.querySelectorAll('.pos-financials-kpi-grid .pos-kpi-value')].map((el) => el.textContent);
        if (k[1] === '₹660') break;
      }

      const finKpis = [...document.querySelectorAll('.pos-financials-kpi-grid .pos-kpi-value')].map((el) => el.textContent);
      const reconBadge = document.querySelector('[aria-label="Financial reconciliation summary"] .badge')?.textContent;

      // Test CSV, PDF, and Excel downloads execute cleanly in real browser without runtime errors
      const csvBtn = [...document.querySelectorAll('.pos-export-actions button')].find((b) => b.textContent.includes('Download CSV'));
      csvBtn.click();
      let csvBanner = '';
      for (let i = 0; i < 40; i++) {
        csvBanner = document.getElementById('pos-export-status')?.textContent || '';
        if (csvBanner.includes('Downloaded CSV report:')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const pdfBtn = [...document.querySelectorAll('.pos-export-actions button')].find((b) => b.textContent.includes('Download PDF'));
      pdfBtn.click();
      let pdfBanner = '';
      for (let i = 0; i < 60; i++) {
        pdfBanner = document.getElementById('pos-export-status')?.textContent || '';
        if (pdfBanner.includes('Downloaded PDF report:')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const xlsBtn = [...document.querySelectorAll('.pos-export-actions button')].find((b) => b.textContent.includes('Download Excel'));
      xlsBtn.click();
      let xlsBanner = '';
      for (let i = 0; i < 60; i++) {
        xlsBanner = document.getElementById('pos-export-status')?.textContent || '';
        if (xlsBanner.includes('Downloaded 6-sheet Excel workbook:')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      return { firstRowText, finKpis, reconBadge, csvBanner, pdfBanner, xlsBanner };
    `);

    assert.match(flowCheck.firstRowText, /RD-00001/);
    assert.deepEqual(flowCheck.finKpis, ['₹660', '₹660', '₹0', '₹660', '1']);
    assert.match(flowCheck.reconBadge, /Balanced/);
    assert.match(flowCheck.csvBanner, /Downloaded CSV report: RD_Game_Zone_POS_Bill_Details_/);
    assert.match(flowCheck.pdfBanner, /Downloaded PDF report: RD_Game_Zone_POS_Report_/);
    assert.match(flowCheck.xlsBanner, /Downloaded 6-sheet Excel workbook: RD_Game_Zone_POS_Report_/);
  });

  await runTest('Permanent deletion requires reason + checkbox and removes RD-00001 cleanly from All Bills and Financials', async () => {
    const deleteCheck = await cdp.eval(`
      const tabs = [...document.querySelectorAll('.pos-mode-tab')];
      tabs.find((t) => t.textContent.includes('ALL BILLS')).click();
      await new Promise((r) => setTimeout(r, 100));

      document.querySelector('[aria-label="Delete bill RD-00001"]').click();
      await new Promise((r) => setTimeout(r, 80));

      const delBtn = [...document.querySelectorAll('[aria-labelledby="pos-delete-modal-title"] button')].find((b) => b.textContent.includes('Delete RD-00001 Permanently'));
      const initiallyDisabled = delBtn.disabled;

      const reasonInput = document.getElementById('pos-delete-reason');
      const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      inputSetter.call(reasonInput, 'Browser QA permanent deletion test');
      reasonInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
      const stillDisabledWithoutCheck = delBtn.disabled;

      document.getElementById('pos-delete-confirm-checkbox').click();
      await new Promise((r) => setTimeout(r, 30));
      const enabledAfterCheck = !delBtn.disabled;

      delBtn.click();
      await new Promise((r) => setTimeout(r, 150));

      const emptyText = document.querySelector('.pos-desktop-bill-table tbody')?.textContent || '';

      // Create second bill and verify ID advances cleanly to RD-00002 (never reuses RD-00001)
      tabs.find((t) => t.textContent.includes('NEW BILL')).click();
      await new Promise((r) => setTimeout(r, 80));
      const tilePc = [...document.querySelectorAll('.pos-setup-tile')].find((t) => t.querySelector('.pos-setup-code')?.textContent === 'PC-02');
      tilePc.querySelector('button').click();
      await new Promise((r) => setTimeout(r, 40));
      const createBtn = [...document.querySelectorAll('aside button')].find((b) => b.textContent.includes('Create Paid Bill'));
      createBtn.click();
      let secondBillStatus = '';
      for (let i = 0; i < 40; i++) {
        secondBillStatus = [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent || '').join(' | ');
        if (secondBillStatus.includes('RD-00002')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      return { initiallyDisabled, stillDisabledWithoutCheck, enabledAfterCheck, emptyText, secondBillStatus };
    `);

    assert.equal(deleteCheck.initiallyDisabled, true);
    assert.equal(deleteCheck.stillDisabledWithoutCheck, true);
    assert.equal(deleteCheck.enabledAfterCheck, true);
    assert.match(deleteCheck.emptyText, /No POS bills found/);
    assert.match(deleteCheck.secondBillStatus, /RD-00002/, 'Deleted RD-00001 must never be reused');
  });

  for (const vp of VIEWPORTS) {
    await runTest(`Responsive viewport ${vp.name}: zero horizontal overflow, visible controls & bounded modals across all 3 POS tabs`, async () => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.width <= 844,
      });
      await new Promise((r) => setTimeout(r, 120));

      const metrics = await cdp.eval(`
        const tabs = [...document.querySelectorAll('.pos-mode-tab')];
        const report = {};

        // 1. New Bill tab
        tabs.find((t) => t.textContent.includes('NEW BILL')).click();
        await new Promise((r) => setTimeout(r, 90));
        report.newBillOverflow = document.documentElement.scrollWidth - window.innerWidth;

        // 2. All Bills tab
        tabs.find((t) => t.textContent.includes('ALL BILLS')).click();
        await new Promise((r) => setTimeout(r, 100));
        report.allBillsOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const desktopStyle = getComputedStyle(document.querySelector('.pos-desktop-bill-table')).display;
        const mobileStyle = getComputedStyle(document.querySelector('.pos-mobile-bill-list')).display;
        report.tableMode = { desktopStyle, mobileStyle };

        // Verify mobile cards vs desktop buttons are reachable inside viewport width
        const actionSelector = ${vp.width <= 1040 ? "'.pos-mobile-bill-actions button'" : "'.pos-row-actions button'"};
        const visibleActions = [...document.querySelectorAll(actionSelector)];
        report.actionCount = visibleActions.length;
        report.actionsInsideWidth = visibleActions.every((b) => {
          const rect = b.getBoundingClientRect();
          return rect.width >= 36 && rect.height >= 28 && rect.right <= window.innerWidth + 1;
        });

        // Open Detail Modal & check modal fits viewport cleanly
        visibleActions[0].click();
        await new Promise((r) => setTimeout(r, 100));
        const modalRect = document.querySelector('.apple-sheet')?.getBoundingClientRect();
        report.modalFitsViewport = Boolean(
          modalRect && modalRect.width <= window.innerWidth + 1 && modalRect.height <= window.innerHeight + 1
        );
        document.querySelector('.apple-close-btn[aria-label="Close bill details"]')?.click();
        await new Promise((r) => setTimeout(r, 60));

        // 3. Financials tab
        tabs.find((t) => t.textContent.includes('FINANCIALS')).click();
        await new Promise((r) => setTimeout(r, 120));
        report.financialsOverflow = document.documentElement.scrollWidth - window.innerWidth;

        return report;
      `);

      assert.ok(metrics.newBillOverflow <= 1, `${vp.name} NEW BILL overflowed horizontally by ${metrics.newBillOverflow}px`);
      assert.ok(metrics.allBillsOverflow <= 1, `${vp.name} ALL BILLS overflowed horizontally by ${metrics.allBillsOverflow}px`);
      assert.ok(metrics.financialsOverflow <= 1, `${vp.name} FINANCIALS overflowed horizontally by ${metrics.financialsOverflow}px`);
      assert.ok(metrics.actionCount >= 4, `${vp.name} expected >= 4 row action buttons`);
      assert.equal(metrics.actionsInsideWidth, true, `${vp.name} action buttons clipped outside viewport width`);
      assert.equal(metrics.modalFitsViewport, true, `${vp.name} Detail modal overflowed viewport bounds`);
      if (vp.width <= 1040) {
        assert.equal(metrics.tableMode.desktopStyle, 'none');
        assert.equal(metrics.tableMode.mobileStyle, 'flex');
      } else {
        assert.equal(metrics.tableMode.desktopStyle, 'block');
        assert.equal(metrics.tableMode.mobileStyle, 'none');
      }
    });
  }

  await runTest('AUD-07 Browser: Category search "PS5" searches beyond first 100 bills cleanly with pagination', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const searchCheck = await cdp.eval(`
      // Seed 110 newest PS4 bills followed by 65 older PS5 bills (175 total)
      window.__qaSeedPosCategoryBills(110, 65);
      const tabs = [...document.querySelectorAll('.pos-mode-tab')];
      tabs.find((t) => t.textContent.includes('ALL BILLS')).click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('.history-filter-bar button')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const resetBtn = [...document.querySelectorAll('.history-filter-bar button')].find((b) => b.textContent.includes('Reset'));
      resetBtn?.click();
      await new Promise((r) => setTimeout(r, 150));

      const searchBox = document.querySelector('.filter-search-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(searchBox, 'PS5');
      searchBox.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));

      const searchBtn = [...document.querySelectorAll('.history-filter-bar button')].find((b) => b.textContent.trim() === 'Search');
      searchBtn.click();
      for (let i = 0; i < 50; i++) {
        const k = document.querySelector('.pos-kpi-row .pos-kpi-value')?.textContent?.trim();
        const r1 = document.querySelectorAll('.pos-desktop-bill-table tbody tr').length;
        const firstTxt = document.querySelector('.pos-desktop-bill-table tbody tr')?.textContent || '';
        if (k === '65' && r1 === 50 && firstTxt.includes('PS5 Gamer')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const kpiText = document.querySelector('.pos-kpi-row .pos-kpi-value')?.textContent?.trim();
      const page1Rows = document.querySelectorAll('.pos-desktop-bill-table tbody tr').length;
      const firstRowText = document.querySelector('.pos-desktop-bill-table tbody tr')?.textContent || '';

      // Advance to page 2 (remaining 15 PS5 bills)
      const nextBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Next'));
      nextBtn?.click();
      for (let i = 0; i < 50; i++) {
        const r2 = document.querySelectorAll('.pos-desktop-bill-table tbody tr').length;
        const p2Txt = document.querySelector('.pos-desktop-bill-table tbody tr')?.textContent || '';
        if (r2 === 15 && p2Txt.includes('PS5 Gamer')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const page2Rows = document.querySelectorAll('.pos-desktop-bill-table tbody tr').length;

      return { kpiText, page1Rows, page2Rows, firstRowText };
    `);

    assert.equal(searchCheck.kpiText, '65');
    assert.equal(searchCheck.page1Rows, 50);
    assert.equal(searchCheck.page2Rows, 15);
    assert.match(searchCheck.firstRowText, /PS5 Gamer/);
  });

  await runTest('POS Food Menu shows unconfigured disabled state, enables fixture food-only billing on price config, & keeps Setup-wise revenue isolated', async () => {
    const foodCheck = await cdp.eval(`
      const tabs = [...document.querySelectorAll('.pos-mode-tab')];
      tabs.find((t) => t.textContent.includes('NEW BILL')).click();
      await new Promise((r) => setTimeout(r, 80));

      const foodCardsBefore = [...document.querySelectorAll('.pos-food-card')];
      const allDisabledBefore = foodCardsBefore.length === 19 && foodCardsBefore.every((c) => {
        const btn = c.querySelector('button');
        return btn && btn.disabled && c.textContent.includes('Price not configured');
      });

      window.__qaEnableFixtureFoodPrices();
      for (let i = 0; i < 40; i++) {
        const addMaggi = document.querySelector('[aria-label="Add Maggi"]');
        if (addMaggi && !addMaggi.disabled) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const addMaggiEl = document.querySelector('[aria-label="Add Maggi"]');
      if (!addMaggiEl) {
        return {
          debugMissingMaggi: true,
          rpcLogTail: (window.__qaRpcLog || []).slice(-8),
          diagRealtime: window.__qaDiagRealtime,
          foodCardHtml: [...document.querySelectorAll('.pos-food-card')].map((c) => c.textContent),
        };
      }
      addMaggiEl.click();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector('[aria-label="Increase quantity for Maggi"]').click();
      document.querySelector('[aria-label="Add Cold Coffee"]').click();
      await new Promise((r) => setTimeout(r, 60));

      const totalHeading = document.querySelector('aside[aria-label="POS bill summary"] strong')?.textContent;
      const createBtn = [...document.querySelectorAll('aside button')].find((b) => b.textContent.includes('Create Paid Bill'));
      createBtn.click();
      let savedText = '';
      for (let i = 0; i < 40; i++) {
        savedText = [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent || '').join(' | ');
        if (savedText.includes('BILL SAVED') && savedText.includes('210')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      tabs.find((t) => t.textContent.includes('FINANCIALS')).click();
      for (let i = 0; i < 30; i++) {
        const recon = document.querySelector('[aria-label="Financial reconciliation summary"] .badge')?.textContent || '';
        const foodCardTxt = document.querySelector('[aria-label="Food-wise revenue"]')?.textContent || '';
        if (recon.includes('Balanced') && foodCardTxt.includes('Food Sales: ₹210')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const setupSectionTxt = document.querySelector('[aria-label="Setup-wise revenue"]')?.textContent || '';
      const foodSectionTxt = document.querySelector('[aria-label="Food-wise revenue"]')?.textContent || '';
      const reconText = document.querySelector('[aria-label="Financial reconciliation summary"] .badge')?.textContent || '';
      return { allDisabledBefore, totalHeading, savedText, setupSectionTxt, foodSectionTxt, reconText };
    `);

    assert.equal(foodCheck.debugMissingMaggi, undefined, 'Debug missing Maggi: ' + JSON.stringify(foodCheck));
    assert.equal(foodCheck.allDisabledBefore, true, 'All 19 unconfigured food cards must show Price not configured and be disabled');
    assert.equal(foodCheck.totalHeading, '₹210', '2 Maggi (120) + 1 Cold Coffee (90) = 210');
    assert.match(foodCheck.savedText, /BILL SAVED.*₹210/);
    assert.ok(!foodCheck.setupSectionTxt.includes('Maggi'), 'Food must never appear in Setup-wise revenue');
    assert.match(foodCheck.foodSectionTxt, /Food Sales:\s*₹210/);
    assert.match(foodCheck.reconText, /Balanced/);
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
console.log(`POS Phase 5 Real Chromium Browser QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
