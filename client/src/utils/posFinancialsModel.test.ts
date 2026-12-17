import test from 'node:test';
import assert from 'node:assert/strict';
import type { PosFinancialsReport } from '@rd-dashboard/shared';
import {
  buildCategoryRevenuePresentation,
  buildMatrixChartModel,
  buildPaymentSplitSummary,
  computeFinancialReconciliationSummary,
  filterAndGroupFoodRevenue,
  formatInrAmount,
  formatSignedInrDiff,
  groupSetupRevenueByCategory,
  hasInvertedCustomDateRange,
} from './posFinancialsModel';

function makeSampleFinancials(overrides: Partial<PosFinancialsReport> = {}): PosFinancialsReport {
  return {
    timeZone: 'Asia/Kolkata',
    dateRange: 'today',
    startDate: '2026-12-13',
    endDate: '2026-12-13',
    billCount: 14,
    totalBilledSalesInr: 11850,
    totalSetupSalesInr: 9200,
    totalFoodSalesInr: 2650,
    totalCashInr: 4350,
    totalUpiInr: 7500,
    totalReceivedInr: 11850,
    paymentBreakdown: {
      fullCashCount: 5,
      fullCashTotalInr: 3450,
      fullUpiCount: 7,
      fullUpiTotalInr: 6400,
      partialSplitCount: 2,
      partialCashInr: 900,
      partialUpiInr: 1100,
      partialTotalInr: 2000,
      ledgerCashInr: 4350,
      ledgerUpiInr: 7500,
    },
    setupRevenue: [
      {
        setupId: '50-A',
        setupCode: '50-A',
        setupName: '50-A',
        category: '50_ps5',
        categoryLabel: '50-inch PS5',
        billCount: 4,
        totalPlayers: 8,
        totalHours: 5,
        totalExtensions: 2,
        initialRevenueInr: 3000,
        extensionRevenueInr: 400,
        totalRevenueInr: 3400,
      },
      {
        setupId: '50-B',
        setupCode: '50-B',
        setupName: '50-B',
        category: '50_ps5',
        categoryLabel: '50-inch PS5',
        billCount: 2,
        totalPlayers: 4,
        totalHours: 3,
        totalExtensions: 0,
        initialRevenueInr: 1200,
        extensionRevenueInr: 0,
        totalRevenueInr: 1200,
      },
      {
        setupId: '65-A',
        setupCode: '65-A',
        setupName: '65-A',
        category: '65_ps5',
        categoryLabel: '65-inch PS5',
        billCount: 3,
        totalPlayers: 10,
        totalHours: 4,
        totalExtensions: 1,
        initialRevenueInr: 2700,
        extensionRevenueInr: 200,
        totalRevenueInr: 2900,
      },
      {
        setupId: 'Pro-01',
        setupCode: 'Pro-01',
        setupName: 'Pro-01',
        category: 'pro_pc',
        categoryLabel: 'Pro PC',
        billCount: 3,
        totalPlayers: 3,
        totalHours: 6,
        totalExtensions: 0,
        initialRevenueInr: 1700,
        extensionRevenueInr: 0,
        totalRevenueInr: 1700,
      },
    ],
    foodRevenue: [
      {
        foodItemId: 'f-coffee',
        foodName: 'Cold Coffee',
        categoryId: 'cat-bev',
        category: 'beverages',
        categoryLabel: 'Beverages',
        itemType: 'FOOD',
        billCount: 6,
        totalQuantity: 10,
        totalRevenueInr: 1100,
      },
      {
        foodItemId: 'f-fries',
        foodName: 'Peri Peri Fries',
        categoryId: 'cat-snacks',
        category: 'snacks',
        categoryLabel: 'Snacks',
        itemType: 'FOOD',
        billCount: 5,
        totalQuantity: 8,
        totalRevenueInr: 960,
      },
      {
        foodItemId: 'f-dip',
        foodName: 'Extra Cheese Dip',
        categoryId: 'cat-snacks',
        category: 'snacks',
        categoryLabel: 'Snacks',
        itemType: 'ADD_ON',
        billCount: 4,
        totalQuantity: 12,
        totalRevenueInr: 590,
      },
    ],
    categoryRevenue: [
      { category: '50_ps5', categoryLabel: '50-inch PS5', billCount: 6, totalRevenueInr: 4600 },
      { category: '65_ps5', categoryLabel: '65-inch PS5', billCount: 3, totalRevenueInr: 2900 },
      { category: 'pro_pc', categoryLabel: 'Pro PC', billCount: 3, totalRevenueInr: 1700 },
      { category: 'beverages', categoryLabel: 'Beverages', billCount: 6, totalRevenueInr: 1100 },
      { category: 'snacks', categoryLabel: 'Snacks', billCount: 7, totalRevenueInr: 1550 },
    ],
    dailyBreakdown: [
      {
        businessDate: '2026-12-13',
        billCount: 14,
        totalBilledSalesInr: 11850,
        totalSetupSalesInr: 9200,
        totalFoodSalesInr: 2650,
        totalCashInr: 4350,
        totalUpiInr: 7500,
        totalReceivedInr: 11850,
      },
    ],
    ...overrides,
  };
}

test('computeFinancialReconciliationSummary marks balanced report accurately', () => {
  const report = makeSampleFinancials();
  const summary = computeFinancialReconciliationSummary(report);
  assert.equal(summary.status, 'balanced');
  assert.equal(summary.isBalanced, true);
  assert.equal(summary.salesVsReceivedDiffInr, 0);
  assert.equal(summary.cashVsLedgerDiffInr, 0);
  assert.equal(summary.upiVsLedgerDiffInr, 0);
  assert.equal(summary.setupSumDiffInr, 0);
  assert.equal(summary.foodSumDiffInr, 0);
  assert.equal(summary.warningReasons.length, 0);
});

test('computeFinancialReconciliationSummary detects real discrepancies without suppressing them', () => {
  const report = makeSampleFinancials({
    totalReceivedInr: 11500,
    totalCashInr: 4000,
  });
  const summary = computeFinancialReconciliationSummary(report);
  assert.equal(summary.status, 'difference');
  assert.equal(summary.isBalanced, false);
  assert.equal(summary.salesVsReceivedDiffInr, 350);
  assert.equal(summary.cashVsLedgerDiffInr, -350);
  assert.ok(summary.warningReasons.length >= 2);
});

test('computeFinancialReconciliationSummary returns unverified when report is missing', () => {
  const summary = computeFinancialReconciliationSummary(null);
  assert.equal(summary.status, 'unverified');
  assert.equal(summary.isBalanced, false);
});

test('buildPaymentSplitSummary computes Cash vs UPI shares and non-duplicated bill counts', () => {
  const split = buildPaymentSplitSummary(makeSampleFinancials());
  assert.equal(split.totalCashInr, 4350);
  assert.equal(split.totalUpiInr, 7500);
  assert.equal(split.cashSharePct, 36.7);
  assert.equal(split.upiSharePct, 63.3);
  assert.equal(split.totalSettledBillCount, 14);
  assert.equal(split.partialSplitCount, 2);
  assert.equal(split.partialCashInr + split.partialUpiInr, split.partialTotalInr);
});

test('buildCategoryRevenuePresentation routes setup categories to setup page and food categories to food page', () => {
  const cats = buildCategoryRevenuePresentation(makeSampleFinancials());
  assert.equal(cats.length, 5);
  assert.equal(cats[0].category, '50_ps5');
  assert.equal(cats[0].kind, 'setup');
  assert.equal(cats[0].targetRoute, 'pos-financials-setup');
  assert.equal(cats[0].sharePct, 38.8);

  const bev = cats.find((c) => c.category === 'beverages');
  assert.ok(bev);
  assert.equal(bev.kind, 'food');
  assert.equal(bev.targetRoute, 'pos-financials-food');
});

test('groupSetupRevenueByCategory groups setups with accurate category subtotals and contribution shares', () => {
  const groups = groupSetupRevenueByCategory(makeSampleFinancials());
  assert.equal(groups.length, 3);
  assert.equal(groups[0].category, '50_ps5');
  assert.equal(groups[0].rows.length, 2);
  assert.equal(groups[0].totalRevenueInr, 4600);
  assert.equal(groups[0].totalBills, 6);
  assert.equal(groups[0].totalPlayers, 12);
  assert.equal(groups[0].totalHours, 8);
  assert.equal(groups[0].shareOfSetupSalesPct, 50);
});

test('filterAndGroupFoodRevenue supports search, category filtering, and sorting by revenue or quantity', () => {
  const report = makeSampleFinancials();

  const byRevenue = filterAndGroupFoodRevenue(report.foodRevenue, { sortBy: 'revenue' });
  assert.equal(byRevenue.totalRevenueInr, 2650);
  assert.equal(byRevenue.totalQuantity, 30);
  assert.equal(byRevenue.groups.length, 2);
  assert.equal(byRevenue.groups[0].categoryLabel, 'Snacks');
  assert.equal(byRevenue.filteredItems[0].foodName, 'Cold Coffee');

  const byQuantity = filterAndGroupFoodRevenue(report.foodRevenue, { sortBy: 'quantity' });
  assert.equal(byQuantity.filteredItems[0].foodName, 'Extra Cheese Dip');
  assert.equal(byQuantity.filteredItems[0].totalQuantity, 12);

  const searched = filterAndGroupFoodRevenue(report.foodRevenue, { searchQuery: 'coffee' });
  assert.equal(searched.filteredItems.length, 1);
  assert.equal(searched.totalRevenueInr, 1100);

  const catFiltered = filterAndGroupFoodRevenue(report.foodRevenue, { categoryFilter: 'cat-snacks' });
  assert.equal(catFiltered.filteredItems.length, 2);
  assert.equal(catFiltered.totalRevenueInr, 1550);
});

test('buildMatrixChartModel uses category bars for single-day periods and daily bars for multi-day periods', () => {
  const singleDayChart = buildMatrixChartModel(makeSampleFinancials());
  assert.ok(singleDayChart);
  assert.equal(singleDayChart.mode, 'category');
  assert.equal(singleDayChart.bars.length, 5);
  assert.equal(singleDayChart.bars[0].isPeak, true);
  assert.equal(singleDayChart.bars[0].valueInr, 4600);

  const multiDayChart = buildMatrixChartModel(
    makeSampleFinancials({
      dailyBreakdown: [
        { businessDate: '2026-12-11', billCount: 8, totalBilledSalesInr: 6200, totalCashInr: 2200, totalUpiInr: 4000, totalReceivedInr: 6200 },
        { businessDate: '2026-12-12', billCount: 12, totalBilledSalesInr: 9800, totalCashInr: 3600, totalUpiInr: 6200, totalReceivedInr: 9800 },
        { businessDate: '2026-12-13', billCount: 14, totalBilledSalesInr: 11850, totalCashInr: 4350, totalUpiInr: 7500, totalReceivedInr: 11850 },
      ],
    }),
  );
  assert.ok(multiDayChart);
  assert.equal(multiDayChart.mode, 'daily');
  assert.equal(multiDayChart.bars.length, 3);
  assert.equal(multiDayChart.bars[2].isPeak, true);
});

test('currency formatting and custom date validation handle edge cases cleanly', () => {
  assert.equal(formatInrAmount(11850), '₹11,850');
  assert.equal(formatInrAmount(-450), '-₹450');
  assert.equal(formatSignedInrDiff(0), '₹0');
  assert.equal(formatSignedInrDiff(250), '+₹250');
  assert.equal(formatSignedInrDiff(-120), '-₹120');
  assert.equal(
    hasInvertedCustomDateRange({ dateRange: 'custom', startDate: '2026-12-15', endDate: '2026-12-10' }),
    true,
  );
  assert.equal(
    hasInvertedCustomDateRange({ dateRange: 'custom', startDate: '2026-12-10', endDate: '2026-12-15' }),
    false,
  );
});
