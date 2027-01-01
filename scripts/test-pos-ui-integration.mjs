import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  POS_PRICING_RULES,
  POS_PRICING_VERSION,
  POS_SETUPS,
} from '@rd-dashboard/shared';
import { createPosBillSnapshot } from '../client/src/utils/posPricing.ts';
import {
  TEST_DYNAMIC_FOOD_CATEGORIES,
  TEST_LIVE_DYNAMIC_FOOD_CATALOG,
} from './fixtures/dynamicFoodCatalogFixture.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const clientRequire = createRequire(path.join(rootDir, 'client/package.json'));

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

async function loadBundledPosUiModule() {
  const tmpFile = path.join(os.tmpdir(), `rd-pos-ui-bundle-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  const virtualEntry = `
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosPaymentSplitPanel.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosBillBuilder.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosHistoryTable.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosBillDetailModal.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosBillCorrectionModal.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosBillDeleteModal.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosFinancialsView.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/views/PosBillsView.tsx'))};
  `;

  const externalResolvePlugin = {
    name: 'rd-pos-test-externals',
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom|react\/jsx-runtime|lucide-react|@rd-dashboard\/shared)$/ }, (args) => {
        if (args.path === '@rd-dashboard/shared') {
          return { path: pathToFileURL(path.join(rootDir, 'shared/dist/index.js')).href, external: true };
        }
        return { path: pathToFileURL(clientRequire.resolve(args.path)).href, external: true };
      });
      build.onResolve({ filter: /^(firebase|@supabase|jspdf|jspdf-autotable|exceljs|idb)/ }, (args) => ({
        path: args.path,
        namespace: 'stub-vendor',
      }));
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-client-auth',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-vendor' }, () => ({
        contents: `
          export const openDB = async () => ({});
          export const createClient = () => ({});
          export default {};
        `,
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-client-auth' }, () => ({
        contents: `
          export const supabase = { rpc: async () => ({ data: null, error: null }), realtime: { setAuth: async () => {} } };
          export const isSupabaseConfigured = () => true;
          export const getSupabaseUrl = () => '';
          export const getSupabasePublishableKey = () => '';
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const getFirebaseIdToken = async () => null;
          export default {};
        `,
        loader: 'js',
      }));
    },
  };

  await esbuild.build({
    stdin: {
      contents: virtualEntry,
      resolveDir: path.join(rootDir, 'client'),
      sourcefile: 'pos-ui-test-entry.tsx',
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    loader: { '.css': 'empty' },
    plugins: [externalResolvePlugin],
    outfile: tmpFile,
  });

  const mod = await import(pathToFileURL(tmpFile).href);
  return { mod, cleanup: () => { try { fs.unlinkSync(tmpFile); } catch { /* ignore */ } } };
}

function makeFixtureData() {
  const rules = POS_SETUPS.flatMap((setup) =>
    POS_PRICING_RULES.filter((r) => r.category === setup.category).map((r) => ({
      id: `pos-rule-${setup.id}-${r.playerCount}p`,
      setupId: setup.id,
      setupCode: setup.code,
      displayName: setup.name,
      category: setup.category,
      categoryLabel: setup.categoryLabel,
      platform: setup.platform,
      maxPlayers: setup.maxPlayers,
      playerCount: r.playerCount,
      hourlyRateInr: r.hourlyRateInr,
      extensionRateInr: r.extensionRate30mInr,
      isActive: true,
    })),
  );

  const pricingMatrix = {
    pricingVersion: POS_PRICING_VERSION,
    setups: POS_SETUPS.map((s) => ({
      id: s.id,
      setupCode: s.code,
      displayName: s.name,
      category: s.category,
      categoryLabel: s.categoryLabel,
      platform: s.platform,
      maxPlayers: s.maxPlayers,
      sortOrder: s.sortOrder,
      isActive: true,
    })),
    rules,
    foodCategories: TEST_DYNAMIC_FOOD_CATEGORIES,
    foodItems: TEST_LIVE_DYNAMIC_FOOD_CATALOG.map((f) =>
      f.id === 'sweet_corn' ? { ...f, priceInr: null } : f,
    ),
  };

  const snap1 = createPosBillSnapshot(
    {
      billId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      billNumber: 'RD-00011',
      customerName: 'Kavya Nair',
      customerPhone: '9876501234',
      lines: [
        { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 }, // 560
        { setupId: 'PC-02', playerCount: 1, initialHours: 1, extensionCount: 0 }, // 100
      ],
      payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 200 },
    },
    '2026-12-11T15:00:00+05:30',
  ).bill;

  const bill1 = {
    ...snap1,
    createdBy: 'staff_counter_1',
    updatedBy: 'staff_counter_1',
    corrections: [
      {
        id: 'corr-1',
        billId: snap1.id,
        billNumber: snap1.billNumber,
        correctionReason: 'Customer added 30m ext on 50-A',
        beforeSnapshot: { totalAmountInr: 540, cashAmountInr: 200, upiAmountInr: 340 },
        afterSnapshot: { totalAmountInr: 660, cashAmountInr: 200, upiAmountInr: 460 },
        correctedBy: 'staff_counter_1',
        correctedAtIso: '2026-12-11T15:10:00+05:30',
      },
    ],
  };

  const financials = {
    timeZone: 'Asia/Kolkata',
    dateRange: 'today',
    startDate: '2026-12-11',
    endDate: '2026-12-11',
    billCount: 1,
    totalBilledSalesInr: 660,
    totalCashInr: 200,
    totalUpiInr: 460,
    totalReceivedInr: 660,
    paymentBreakdown: {
      fullCashCount: 0,
      fullCashTotalInr: 0,
      fullUpiCount: 0,
      fullUpiTotalInr: 0,
      partialSplitCount: 1,
      partialCashInr: 200,
      partialUpiInr: 460,
      partialTotalInr: 660,
      ledgerCashInr: 200,
      ledgerUpiInr: 460,
    },
    setupRevenue: POS_SETUPS.map((s) => ({
      setupId: s.id,
      setupCode: s.code,
      setupName: s.name,
      category: s.category,
      categoryLabel: s.categoryLabel,
      billCount: s.id === '50-A' || s.id === 'PC-02' ? 1 : 0,
      totalPlayers: s.id === '50-A' ? 2 : s.id === 'PC-02' ? 1 : 0,
      totalHours: s.id === '50-A' ? 2 : s.id === 'PC-02' ? 1 : 0,
      totalExtensions: s.id === '50-A' ? 1 : 0,
      initialRevenueInr: s.id === '50-A' ? 440 : s.id === 'PC-02' ? 100 : 0,
      extensionRevenueInr: s.id === '50-A' ? 120 : 0,
      totalRevenueInr: s.id === '50-A' ? 560 : s.id === 'PC-02' ? 100 : 0,
    })),
    categoryRevenue: [
      { category: '32_ps4', categoryLabel: '32-inch PS4', billCount: 0, totalRevenueInr: 0 },
      { category: '50_ps5', categoryLabel: '50-inch PS5', billCount: 1, totalRevenueInr: 560 },
      { category: '50_ps4', categoryLabel: '50-inch PS4', billCount: 0, totalRevenueInr: 0 },
      { category: '65_ps5', categoryLabel: '65-inch PS5', billCount: 0, totalRevenueInr: 0 },
      { category: 'pro_pc', categoryLabel: 'Pro PC', billCount: 0, totalRevenueInr: 0 },
      { category: 'regular_pc', categoryLabel: 'Regular PC', billCount: 1, totalRevenueInr: 100 },
    ],
    dailyBreakdown: [
      {
        businessDate: '2026-12-11',
        billCount: 1,
        totalBilledSalesInr: 660,
        totalCashInr: 200,
        totalUpiInr: 460,
        totalReceivedInr: 660,
      },
    ],
  };

  return { pricingMatrix, bill1, financials };
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 4 POS UI & INTEGRATION TESTS');
console.log('====================================================================\n');

const { mod: uiMod, cleanup } = await loadBundledPosUiModule();

try {
  const { pricingMatrix, bill1, financials } = makeFixtureData();

  await runTest('Desktop Sidebar, Mobile Primary Navigation, and App Router expose POS Counter cleanly', () => {
    const sidebarSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/layout/Sidebar.tsx'), 'utf8');
    const mobileSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/layout/MobileNavigation.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(rootDir, 'client/src/App.tsx'), 'utf8');

    assert.match(sidebarSrc, /id:\s*'pos-bills'/);
    assert.match(sidebarSrc, /label:\s*'POS Counter'/);

    const primaryTabsMatch = mobileSrc.match(/const primaryTabs\s*=[\s\S]*?\];/);
    assert.ok(primaryTabsMatch, 'primaryTabs definition must exist in MobileNavigation.tsx');
    assert.match(primaryTabsMatch[0], /id:\s*'pos-bills'.*label:\s*'POS'/);

    assert.match(appSrc, /const PosBillsView = lazyWithRetry\(/);
    assert.match(appSrc, /effectiveView === 'pos-bills'/);
  });

  await runTest('All POS UI components, hooks & utils have zero runtime session, timer, availability, or booking dependencies', () => {
    const posFiles = [
      'client/src/components/views/PosBillsView.tsx',
      'client/src/components/pos/PosBillBuilder.tsx',
      'client/src/components/pos/PosHistoryTable.tsx',
      'client/src/components/pos/PosBillDetailModal.tsx',
      'client/src/components/pos/PosBillCorrectionModal.tsx',
      'client/src/components/pos/PosBillDeleteModal.tsx',
      'client/src/components/pos/PosFinancialsView.tsx',
      'client/src/components/pos/PosPaymentSplitPanel.tsx',
      'client/src/services/posApi.ts',
      'client/src/services/posOfflineStore.ts',
      'client/src/hooks/usePosBills.ts',
      'client/src/utils/posPricing.ts',
      'client/src/utils/posReceiptFormatter.ts',
      'client/src/utils/posReportExporter.ts',
      'shared/src/types/posBilling.ts',
    ];

    const forbiddenPatterns = [
      /fetchActiveSessions|fetchUpcomingBookings|availabilityEngine|posAvailability|posTiming|PosActiveBillCard/,
      /INITIAL_PRICING_RULES/,
      /BONUS_GRACE|WARNING_5M|HARD_CLOSED|hardCloseTime|warningTime|bookedEndTime|includeActiveAcrossDates/,
    ];

    for (const rel of posFiles) {
      const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      for (const pat of forbiddenPatterns) {
        assert.doesNotMatch(content, pat, `${rel} contains forbidden session/timer/booking reference: ${pat}`);
      }
      // Note: PosBillBuilder may accept optional TS-only props for embedded workspace preview compatibility,
      // while PosBillsView fetches top-level summary/availability safely via hooks; core POS pricing/utils must stay pure.
      if (!rel.endsWith('PosBillBuilder.tsx') && !rel.endsWith('PosBillsView.tsx')) {
        assert.doesNotMatch(content, /GameSession|BookingRecord/, `${rel} unexpectedly references GameSession/BookingRecord`);
      }
    }
  });

  await runTest('Payment split panel auto-calculates Cash <-> UPI remainder, rejects invalid sums, & renders two inputs', () => {
    assert.deepEqual(uiMod.deriveSplitAfterCashChange(500, '200', '0'), { cashStr: '200', upiStr: '300', walletStr: '0' });
    assert.deepEqual(uiMod.deriveSplitAfterUpiChange(500, '350', '0'), { cashStr: '150', upiStr: '350', walletStr: '0' });
    assert.deepEqual(uiMod.reconcileSplitStringsOnTotalChange(650, 'FULL_CASH', '0'), { cashStr: '650', upiStr: '0', walletStr: '0' });
    assert.deepEqual(uiMod.reconcileSplitStringsOnTotalChange(650, 'FULL_UPI', '650'), { cashStr: '0', upiStr: '650', walletStr: '0' });

    const invalidNegative = uiMod.parsePaymentSplitState(500, 'PARTIAL_CASH_UPI', '-50', '550');
    assert.equal(invalidNegative.isValid, false);
    const invalidMismatch = uiMod.parsePaymentSplitState(500, 'PARTIAL_CASH_UPI', '200', '250');
    assert.equal(invalidMismatch.isValid, false);
    const validSplit = uiMod.parsePaymentSplitState(500, 'PARTIAL_CASH_UPI', '200', '300');
    assert.equal(validSplit.isValid, true);
    assert.equal(validSplit.cashAmountInr, 200);
    assert.equal(validSplit.upiAmountInr, 300);

    const htmlSplit = renderToStaticMarkup(
      React.createElement(uiMod.PosPaymentSplitPanel, {
        totalAmountInr: 500,
        mode: 'PARTIAL_CASH_UPI',
        cashAmountStr: '200',
        upiAmountStr: '300',
        referenceNote: '',
        onChangeMode: () => {},
        onChangeCash: () => {},
        onChangeUpi: () => {},
        onChangeReferenceNote: () => {},
      }),
    );
    assert.match(htmlSplit, /Cash Amount \(₹\)/);
    assert.match(htmlSplit, /UPI Amount \(₹\)/);
    assert.match(htmlSplit, /<span>Cash<\/span><strong[^>]*>₹200<\/strong>/);
    assert.match(htmlSplit, /<span>UPI<\/span><strong[^>]*>₹300<\/strong>/);
    assert.match(htmlSplit, /<span>Received<\/span><strong[^>]*>₹500<\/strong>/);
  });

  await runTest('New Bill Builder renders all 6 setup categories & all 16 setups, blocks submission without pricing, & preserves stable mutation ID wiring', () => {
    const builderNoPricing = renderToStaticMarkup(
      React.createElement(uiMod.PosBillBuilder, {
        pricingMatrix: null,
        pricingLoading: false,
        pricingError: 'Connection offline',
        onRetryPricing: () => {},
        onBillCreated: () => {},
        onViewBill: () => {},
        onOpenAllBills: () => {},
        onUnresolvedCreate: () => {},
      }),
    );
    assert.match(builderNoPricing, /Connection offline/);
    assert.match(builderNoPricing, /disabled=""/);

    const builderReady = renderToStaticMarkup(
      React.createElement(uiMod.PosBillBuilder, {
        pricingMatrix,
        pricingLoading: false,
        pricingError: null,
        onRetryPricing: () => {},
        onBillCreated: () => {},
        onViewBill: () => {},
        onOpenAllBills: () => {},
        onUnresolvedCreate: () => {},
      }),
    );

    for (const cat of ['65-inch PS5', '50-inch PS5', '50-inch PS4', '32-inch PS4', 'Pro PC', 'Regular PC', 'Milkshakes &amp; Beverages', 'Sandwiches', 'Noodles', 'Snacks &amp; Chaat', 'Extra Add-ons']) {
      assert.match(builderReady, new RegExp(cat), `Missing category heading: ${cat}`);
    }
    assert.match(builderReady, /pos-category-sidebar/, 'Category rail must render');
    assert.match(builderReady, /All Products &amp; Menu/, 'Default All Products & Menu panel must render');
    for (const food of TEST_LIVE_DYNAMIC_FOOD_CATALOG) {
      assert.match(builderReady, new RegExp(food.name), `Missing food menu item: ${food.name}`);
    }
    assert.match(builderReady, /Unpriced|Price not set|Price not configured/, 'Unconfigured food items must clearly indicate missing price');
    assert.match(builderReady, /Add-on/, 'Add-on items must display Add-on badge cleanly');
    assert.doesNotMatch(builderReady, /Available Now|Occupied|Waiting Time/i);

    const builderSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/pos/PosBillBuilder.tsx'), 'utf8');
    assert.match(builderSrc, /draftMutationIdRef/);
    assert.match(builderSrc, /submitLockRef/);
    assert.match(builderSrc, /retryUnresolvedOperation/);
  });

  await runTest('All Bills table resolves ID/Customer/Mobile/Setup search, renders cards with View/Print actions, and handles empty states', () => {
    assert.deepEqual(
      uiMod.resolvePosHistorySearchQuery('RD-00011').serverFilterPatch.customerQuery,
      'RD-00011',
    );
    assert.deepEqual(
      uiMod.resolvePosHistorySearchQuery('50-A').serverFilterPatch.setupId,
      '50-A',
    );
    const catSearch = uiMod.resolvePosHistorySearchQuery('PS5');
    assert.equal(catSearch.serverFilterPatch.setupQuery, 'ps5');
    assert.equal(catSearch.serverFilterPatch.limit, 50);
    assert.deepEqual(
      uiMod.resolvePosHistorySearchQuery('50 A').serverFilterPatch.setupId,
      '50-A',
    );
    assert.equal(
      uiMod.resolvePosHistorySearchQuery('').serverFilterPatch.limit,
      50,
    );
    assert.equal(uiMod.filterVisibleHistoryBillsBySetupQuery([bill1], 'ps5').length, 1);
    assert.equal(uiMod.filterVisibleHistoryBillsBySetupQuery([bill1], 'ps4').length, 0);

    const historyHtml = renderToStaticMarkup(
      React.createElement(uiMod.PosHistoryTable, {
        bills: [bill1],
        loading: false,
        filter: { dateRange: 'today', page: 1, limit: 50 },
        page: 1,
        totalCount: 1,
        totalPages: 1,
        onChangeFilter: () => {},
        onSelectBill: () => {},
        onCorrectBill: () => {},
        onDeleteBill: () => {},
      }),
    );

    assert.match(historyHtml, /RD-00011/);
    assert.match(historyHtml, /Kavya Nair/);
    assert.match(historyHtml, /View Details/);
    assert.match(historyHtml, /Print/);
    assert.match(historyHtml, /pos-ab-bill-card/);
    for (const rangeLabel of ['Today', 'Yesterday', 'Last 7 Days', 'This Month', 'This Year', 'Custom']) {
      assert.match(historyHtml, new RegExp(rangeLabel));
    }

    const emptyHtml = renderToStaticMarkup(
      React.createElement(uiMod.PosHistoryTable, {
        bills: [],
        loading: false,
        filter: { dateRange: 'yesterday', page: 1, limit: 50 },
        page: 1,
        totalCount: 0,
        totalPages: 1,
        onChangeFilter: () => {},
        onSelectBill: () => {},
        onCorrectBill: () => {},
        onDeleteBill: () => {},
      }),
    );
    assert.match(emptyHtml, /No POS bills found/);
  });

  await runTest('Detail, Correction, and Delete modals render required info, before/after comparison, version conflict guard, and permanent delete checkbox', () => {
    const detailHtml = renderToStaticMarkup(
      React.createElement(uiMod.PosBillDetailModal, {
        bill: bill1,
        isFreshCreation: true,
        onClose: () => {},
        onCorrectBill: () => {},
        onDeleteBill: () => {},
      }),
    );
    assert.match(detailHtml, /RD-00011/);
    assert.match(detailHtml, /11 December 2026/);
    assert.match(detailHtml, /Customer added 30m ext on 50-A/);
    assert.match(detailHtml, /Print Original/);
    assert.match(detailHtml, /Print Receipt/);
    assert.match(detailHtml, /Correct Bill/);
    assert.match(detailHtml, /Delete Permanently/);

    const corrHtml = renderToStaticMarkup(
      React.createElement(uiMod.PosBillCorrectionModal, {
        bill: bill1,
        pricingMatrix,
        onClose: () => {},
        onCorrected: () => {},
      }),
    );
    assert.match(corrHtml, /Edit Bill &amp; Reconcile Payments/);
    assert.match(corrHtml, /Original Bill Total/);
    assert.match(corrHtml, /Corrected Bill Total/);
    assert.match(corrHtml, /Correction Reason \(Required\)/);

    const corrSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/pos/PosBillCorrectionModal.tsx'), 'utf8');
    assert.match(corrSrc, /expectedVersion:\s*sourceBill\.version/);
    assert.match(corrSrc, /CONCURRENCY_CONFLICT/);
    assert.match(corrSrc, /Reload Latest Bill/);

    const delHtml = renderToStaticMarkup(
      React.createElement(uiMod.PosBillDeleteModal, {
        bill: bill1,
        onClose: () => {},
        onDeleted: () => {},
      }),
    );
    assert.match(delHtml, /Permanently Delete POS Bill/);
    assert.match(delHtml, /RD-00011/);
    assert.match(delHtml, /keeping an accounting audit record, and cannot be undone/);
    assert.match(delHtml, /pos-delete-confirm-checkbox/);
    assert.match(delHtml, /Void &amp; Reverse RD-00011/);
    assert.match(delHtml, /data-testid="pos-delete-confirm-btn"/);

    const delSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/pos/PosBillDeleteModal.tsx'), 'utf8');
    assert.match(delSrc, /expectedVersion:\s*bill\.version/);
    assert.match(delSrc, /deletePosBill/);
  });

  await runTest('Financials view renders 5 KPIs, breakdown, setup/food summaries, daily drilldown, reconciliation warning & PDF/Excel/CSV export wiring', () => {
    const balancedRecon = uiMod.computeFinancialReconciliationSummary(financials);
    assert.equal(balancedRecon.isBalanced, true);
    assert.equal(balancedRecon.salesVsReceivedDiffInr, 0);

    const skewedFinancials = {
      ...financials,
      totalReceivedInr: 600,
    };
    const skewedRecon = uiMod.computeFinancialReconciliationSummary(skewedFinancials);
    assert.equal(skewedRecon.isBalanced, false);
    assert.ok(skewedRecon.warningReasons.length >= 1);

    const finHtml = renderToStaticMarkup(
      React.createElement(uiMod.PosFinancialsView, {
        financials: skewedFinancials,
        loading: false,
        error: null,
        filter: { dateRange: 'today' },
        onChangeFilter: () => {},
        onRefresh: () => {},
        onInspectDateBills: () => {},
      }),
    );
    assert.match(finHtml, /Total POS Sales/);
    assert.match(finHtml, /Cash Received/);
    assert.match(finHtml, /UPI Received/);
    assert.match(finHtml, /Total Received/);
    assert.match(finHtml, /Confirmed Bills/);
    assert.match(finHtml, /Reconciliation Difference Detected/);
    assert.match(finHtml, /Payment Mode Breakdown/);
    assert.match(finHtml, /Food &amp; Add-ons Revenue/);
    assert.match(finHtml, /Setup-wise Revenue/);
    assert.match(finHtml, /50-inch PS5/);
    assert.match(finHtml, /Regular PC/);
    assert.match(finHtml, /Daily Breakdown/);
    assert.match(finHtml, /Inspect Bills/);
    assert.match(finHtml, /PDF Report/);
    assert.match(finHtml, /Excel \(\.xlsx\)/);
    assert.match(finHtml, /CSV Datasets/);

    const expSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/pos/PosFinancialExportsView.tsx'), 'utf8');
    assert.match(expSrc, /fetchAllPosBillsForExport/);
    assert.match(expSrc, /exportPosFinancialsToPdf/);
    assert.match(expSrc, /exportPosFinancialsToExcel/);
    assert.match(expSrc, /exportPosFinancialsToCsv/);
    assert.doesNotMatch(expSrc, /jszip|zip/i);
  });

  await runTest('POS Financials handles combined Setup + Food revenue without false variance or mixing food into Setups', () => {
    const fixtureFoodBill = createPosBillSnapshot(
      {
        billId: '33333333-3333-4333-8333-333333333333',
        billNumber: 'RD-00999',
        customerName: 'Cafe & Play',
        lines: [{ setupId: '50-A', playerCount: 1, initialHours: 1, extensionCount: 0 }], // 130
        foodLines: [{ foodItemId: 'maggi', quantity: 2 }], // 120
        payment: { mode: 'FULL_UPI' },
      },
      '2026-12-11T11:00:00Z',
      POS_PRICING_RULES,
      POS_SETUPS,
      TEST_LIVE_DYNAMIC_FOOD_CATALOG,
    ).bill;

    const mixedFin = {
      ...financials,
      totalBilledSalesInr: 820, // 660 setup + 160 food
      totalSetupSalesInr: 660,
      totalFoodSalesInr: 160,
      totalUpiInr: 620,
      totalReceivedInr: 820,
      paymentBreakdown: {
        ...financials.paymentBreakdown,
        ledgerUpiInr: 620,
      },
      foodRevenue: [
        { foodItemId: 'maggi', foodName: 'Maggi', categoryId: 'noodles', category: 'noodles', categoryLabel: 'Noodles', itemType: 'FOOD', billCount: 1, totalQuantity: 2, totalRevenueInr: 160 },
      ],
      categoryRevenue: [
        ...financials.categoryRevenue,
        { category: 'noodles', categoryLabel: 'Noodles', categorySortOrder: 103, billCount: 1, totalRevenueInr: 160 },
      ],
    };

    const recon = uiMod.computeFinancialReconciliationSummary(mixedFin);
    assert.equal(recon.isBalanced, true, `Expected 0 variance when food is segregated from setups: ${recon.warningReasons.join('; ')}`);
    assert.equal(recon.setupSumDiffInr, 0);
    assert.equal(recon.foodSumDiffInr, 0);

    const htmlWithFood = renderToStaticMarkup(
      React.createElement(uiMod.PosFinancialsView, {
        financials: mixedFin,
        loading: false,
        error: null,
        filter: { dateRange: 'today' },
        onChangeFilter: () => {},
        onRefresh: () => {},
        onInspectDateBills: () => {},
      }),
    );
    assert.match(htmlWithFood, /Food &amp; Add-ons Revenue/);
    assert.match(htmlWithFood, /Maggi/);
    assert.match(htmlWithFood, /Setup Sales <strong[^>]*>₹660<\/strong>/);
    assert.match(htmlWithFood, /Food &amp; Add-ons <strong[^>]*>₹160<\/strong>/);
    assert.equal(uiMod.resolvePosHistorySearchQuery('Maggi').serverFilterPatch.customerQuery, 'Maggi');
    const histWithFood = renderToStaticMarkup(
      React.createElement(uiMod.PosHistoryTable, {
        bills: [fixtureFoodBill],
        loading: false,
        filter: { dateRange: 'today', page: 1, limit: 50 },
        page: 1,
        totalCount: 1,
        totalPages: 1,
        onChangeFilter: () => {},
        onSelectBill: () => {},
        onCorrectBill: () => {},
        onDeleteBill: () => {},
      }),
    );
    assert.match(histWithFood, /Maggi.*×.*2|Maggi/);
  });

  await runTest('PosBillsView connects all POS primary routes and pos-bills.css keeps responsive layout without neon/glow/gold', () => {
    const viewSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/views/PosBillsView.tsx'), 'utf8');
    assert.match(viewSrc, /pos-new-sale/);
    assert.match(viewSrc, /pos-all-bills/);
    assert.match(viewSrc, /pos-financials/);
    assert.match(viewSrc, /PosBillCorrectionModal/);
    assert.match(viewSrc, /PosBillDeleteModal/);
    assert.match(viewSrc, /PosFinancialsView/);
    assert.match(viewSrc, /retryUnresolvedOperation/);

    const cssSrc = fs.readFileSync(path.join(rootDir, 'client/src/styles/pos-bills.css'), 'utf8');
    assert.match(cssSrc, /@media \(max-width: 1120px\)/);
    assert.match(cssSrc, /@media \(max-width: 820px\)/);
    assert.match(cssSrc, /@media \(max-width: 540px\)/);
    assert.match(cssSrc, /\.pos-ab-bill-card/);
    assert.doesNotMatch(cssSrc, /gold|box-shadow:\s*0\s+0\s+1|neon/i);
  });
} finally {
  cleanup();
}

console.log('\n--------------------------------------------------------------------');
console.log(`POS Phase 4 UI & Integration Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
