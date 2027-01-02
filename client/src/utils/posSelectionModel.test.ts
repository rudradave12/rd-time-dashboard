import test from 'node:test';
import assert from 'node:assert/strict';
import { POS_SETUPS, type PosBill, type PosFoodItem, type PosPricingRule } from '@rd-dashboard/shared';
import { calculatePosBillPricing } from './posPricing.ts';
import {
  buildPosSelectionSummary,
  computeTodayPosCollection,
  computeTodayPosCollectionDetail,
  filterPosSetupsByCategory,
  getDefaultPosSelectionState,
  partitionPosFoodLines,
  resolveNextStageOnContinue,
  resolvePreviousStageOnBack,
  shouldHideGlobalNavInPos,
} from './posSelectionModel.ts';
import { isPosDarkRoute } from './navigationModel.ts';

const SAMPLE_RULES: PosPricingRule[] = [
  {
    id: 'r-50-ps5-2p',
    category: '50_ps5',
    categoryLabel: '50-inch PS5',
    playerCount: 2,
    hourlyRateInr: 220,
    extensionRate30mInr: 110,
    currency: 'INR',
  },
  {
    id: 'r-pc-1p',
    category: 'regular_pc',
    categoryLabel: 'Regular PC',
    playerCount: 1,
    hourlyRateInr: 80,
    extensionRate30mInr: 40,
    currency: 'INR',
  },
];

const SAMPLE_FOODS: PosFoodItem[] = [
  {
    id: 'cold-coffee',
    code: 'BEV-01',
    name: 'Cold Coffee',
    categoryId: 'cat-bev',
    categoryName: 'Beverages',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'beverages',
    categoryLabel: 'Beverages',
    itemType: 'FOOD',
    priceInr: 110,
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 'extra-cheese',
    code: 'ADD-01',
    name: 'Melted Cheese',
    categoryId: 'cat-add',
    categoryName: 'Extra Add-ons',
    categorySortOrder: 2,
    categoryIsActive: true,
    category: 'addons',
    categoryLabel: 'Extra Add-ons',
    itemType: 'ADD_ON',
    priceInr: 30,
    sortOrder: 2,
    isActive: true,
  },
];

test('defaults New POS Bill to GAME tab and select stage', () => {
  const defaults = getDefaultPosSelectionState();
  assert.equal(defaults.activeTab, 'GAME');
  assert.equal(defaults.stage, 'select');
});

test('buildPosSelectionSummary returns disabled empty state when nothing is selected', () => {
  const summary = buildPosSelectionSummary(null);
  assert.equal(summary.selectedSetupCount, 0);
  assert.equal(summary.totalFoodUnits, 0);
  assert.equal(summary.totalBillInr, 0);
  assert.equal(summary.hasSelection, false);
  assert.equal(summary.canContinue, false);
});

test('partitions regular food vs add-ons without double-counting into combined POS totals', () => {
  const calculated = calculatePosBillPricing(
    [
      { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 },
      { setupId: 'PC-03', playerCount: 1, initialHours: 1, extensionCount: 0 },
    ],
    SAMPLE_RULES,
    POS_SETUPS,
    [
      { foodItemId: 'cold-coffee', quantity: 2 },
      { foodItemId: 'extra-cheese', quantity: 3 },
    ],
    SAMPLE_FOODS,
  );

  const partitioned = partitionPosFoodLines(calculated.foodLines);
  assert.equal(partitioned.regularFoodLines.length, 1);
  assert.equal(partitioned.addOnFoodLines.length, 1);
  assert.equal(partitioned.regularFoodSubtotalInr, 220);
  assert.equal(partitioned.addOnSubtotalInr, 90);
  assert.equal(partitioned.combinedFoodSubtotalInr, calculated.foodSubtotalInr);

  const summary = buildPosSelectionSummary(calculated);
  assert.equal(summary.selectedSetupCount, 2);
  assert.equal(summary.selectedRegularFoodCount, 2);
  assert.equal(summary.selectedAddOnCount, 3);
  assert.equal(summary.totalFoodUnits, 5);
  assert.equal(summary.initialSetupSubtotalInr, 520);
  assert.equal(summary.extensionSubtotalInr, 110);
  assert.equal(summary.gamingSubtotalInr, 630);
  assert.equal(summary.foodSubtotalInr, 310);
  assert.equal(summary.regularFoodSubtotalInr + summary.addOnSubtotalInr, summary.foodSubtotalInr);
  assert.equal(summary.gamingSubtotalInr + summary.foodSubtotalInr, summary.totalBillInr);
  assert.equal(summary.totalBillInr, 940);
  assert.equal(summary.canContinue, true);
});

test('supports food-only POS bills cleanly in 3-stage flow', () => {
  const calculated = calculatePosBillPricing(
    [],
    SAMPLE_RULES,
    POS_SETUPS,
    [{ foodItemId: 'extra-cheese', quantity: 2 }],
    SAMPLE_FOODS,
  );

  const summary = buildPosSelectionSummary(calculated);
  assert.equal(summary.selectedSetupCount, 0);
  assert.equal(summary.selectedAddOnCount, 2);
  assert.equal(summary.gamingSubtotalInr, 0);
  assert.equal(summary.foodSubtotalInr, 60);
  assert.equal(summary.totalBillInr, 60);
  assert.equal(summary.canContinue, true);
});

test('stage transitions advance strictly in 2 steps: select -> payment and back to select', () => {
  assert.equal(resolveNextStageOnContinue('select', false), 'select');
  assert.equal(resolveNextStageOnContinue('select', true), 'payment');
  assert.equal(resolveNextStageOnContinue('payment', true), 'payment');
  assert.equal(resolvePreviousStageOnBack('payment'), 'select');
  assert.equal(resolvePreviousStageOnBack('select'), 'select');
});

test('hides global mobile nav during focused POS New Sale and restores on POS Home, All Bills, and Financials', () => {
  assert.equal(shouldHideGlobalNavInPos('pos-new-sale', 'new-bill'), true);
  assert.equal(shouldHideGlobalNavInPos('pos-food', 'new-bill'), true);
  assert.equal(shouldHideGlobalNavInPos('pos-cart', 'new-bill'), true);
  assert.equal(shouldHideGlobalNavInPos('pos-checkout', 'new-bill'), true);
  assert.equal(shouldHideGlobalNavInPos('pos-bills', 'home'), false);
  assert.equal(shouldHideGlobalNavInPos('pos-all-bills', 'all-bills'), false);
  assert.equal(shouldHideGlobalNavInPos('pos-bill-detail', 'all-bills'), false);
  assert.equal(shouldHideGlobalNavInPos('pos-financials', 'financials'), false);
  assert.equal(shouldHideGlobalNavInPos('dashboard', 'home'), false);
});

test('filterPosSetupsByCategory preserves 50-inch PS4 (50-C) separate from 50-inch PS5 (50-A, 50-B)', () => {
  const all = filterPosSetupsByCategory(POS_SETUPS, 'ALL');
  assert.equal(all.length, POS_SETUPS.length);

  const ps4Fifty = filterPosSetupsByCategory(POS_SETUPS, '50_ps4');
  assert.deepEqual(
    ps4Fifty.map((s) => s.id),
    ['50-C'],
  );

  const ps5Fifty = filterPosSetupsByCategory(POS_SETUPS, '50_ps5');
  assert.deepEqual(
    ps5Fifty.map((s) => s.id),
    ['50-A', '50-B'],
  );
});

test('computeTodayPosCollection aggregates only today IST bills and computes accurate Cash/UPI shares', () => {
  const sampleBills: PosBill[] = [
    {
      id: 'b1',
      billNumber: 'RD-00101',
      businessDate: '2026-12-15',
      createdAtIso: '2026-12-15T10:00:00+05:30',
      updatedAtIso: '2026-12-15T10:00:00+05:30',
      customerName: 'Aarav',
      customerPhone: null,
      paymentStatus: 'PAID',
      paymentMode: 'FULL_UPI',
      categorySubtotals: [],
      initialSubtotalInr: 300,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 300,
      foodSubtotalInr: 100,
      totalAmountInr: 400,
      cashAmountInr: 0,
      upiAmountInr: 400,
      totalReceivedInr: 400,
      correctionCount: 0,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      items: [],
      foodItems: [],
      payments: [],
    },
    {
      id: 'b2',
      billNumber: 'RD-00102',
      businessDate: '2026-12-15',
      createdAtIso: '2026-12-15T12:30:00+05:30',
      updatedAtIso: '2026-12-15T12:30:00+05:30',
      customerName: 'Walk-in Guest',
      customerPhone: null,
      paymentStatus: 'PAID',
      paymentMode: 'PARTIAL_CASH_UPI',
      categorySubtotals: [],
      initialSubtotalInr: 400,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 400,
      foodSubtotalInr: 200,
      totalAmountInr: 600,
      cashAmountInr: 250,
      upiAmountInr: 350,
      totalReceivedInr: 600,
      correctionCount: 0,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      items: [],
      foodItems: [],
      payments: [],
    },
    {
      id: 'b-old',
      billNumber: 'RD-00099',
      businessDate: '2026-12-14',
      createdAtIso: '2026-12-14T21:00:00+05:30',
      updatedAtIso: '2026-12-14T21:00:00+05:30',
      customerName: 'Yesterday Guest',
      customerPhone: null,
      paymentStatus: 'PAID',
      paymentMode: 'FULL_CASH',
      categorySubtotals: [],
      initialSubtotalInr: 500,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 500,
      foodSubtotalInr: 0,
      totalAmountInr: 500,
      cashAmountInr: 500,
      upiAmountInr: 0,
      totalReceivedInr: 500,
      correctionCount: 0,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      items: [],
      foodItems: [],
      payments: [],
    },
  ];

  const today = computeTodayPosCollection(sampleBills, null, '2026-12-15', false);
  assert.equal(today.billsToday, 2);
  assert.equal(today.totalSalesInr, 1000);
  assert.equal(today.cashCollectedInr, 250);
  assert.equal(today.upiCollectedInr, 750);
  assert.equal(today.cashSharePct, 25);
  assert.equal(today.upiSharePct, 75);
});

test('computeTodayPosCollectionDetail breaks down Full Cash, Full UPI, and Cash+UPI Split without double-counting and excludes unpaid/unverified amounts', () => {
  const mkBill = (overrides: Partial<PosBill> & { id: string }): PosBill => ({
    billNumber: overrides.billNumber ?? `RD-${overrides.id}`,
    businessDate: overrides.businessDate ?? '2026-12-15',
    customerName: overrides.customerName ?? 'Walk-in Guest',
    customerPhone: null,
    items: [],
    foodItems: [],
    categorySubtotals: [],
    initialSubtotalInr: overrides.totalAmountInr ?? 0,
    extensionSubtotalInr: 0,
    setupSubtotalInr: overrides.totalAmountInr ?? 0,
    foodSubtotalInr: 0,
    totalAmountInr: overrides.totalAmountInr ?? 0,
    paymentMode: overrides.paymentMode ?? 'FULL_CASH',
    paymentStatus: overrides.paymentStatus ?? 'PAID',
    cashAmountInr: overrides.cashAmountInr ?? 0,
    upiAmountInr: overrides.upiAmountInr ?? 0,
    totalReceivedInr: overrides.totalReceivedInr ?? 0,
    payments: [],
    correctionCount: 0,
    currency: 'INR',
    pricingVersion: 'v1',
    version: 1,
    createdAtIso: overrides.createdAtIso ?? '2026-12-15T12:00:00+05:30',
    updatedAtIso: overrides.createdAtIso ?? '2026-12-15T12:00:00+05:30',
    ...overrides,
  });

  const bills: PosBill[] = [
    // Full Cash: 300
    mkBill({
      id: 'c1',
      paymentMode: 'FULL_CASH',
      paymentStatus: 'PAID',
      totalAmountInr: 300,
      cashAmountInr: 300,
      upiAmountInr: 0,
      totalReceivedInr: 300,
      createdAtIso: '2026-12-15T10:00:00+05:30',
    }),
    // Full UPI: 500
    mkBill({
      id: 'u1',
      paymentMode: 'FULL_UPI',
      paymentStatus: 'PAID',
      totalAmountInr: 500,
      cashAmountInr: 0,
      upiAmountInr: 500,
      totalReceivedInr: 500,
      createdAtIso: '2026-12-15T11:00:00+05:30',
    }),
    // Cash + UPI Split: 600 (200 Cash + 400 UPI)
    mkBill({
      id: 's1',
      paymentMode: 'PARTIAL_CASH_UPI',
      paymentStatus: 'PAID',
      totalAmountInr: 600,
      cashAmountInr: 200,
      upiAmountInr: 400,
      totalReceivedInr: 600,
      createdAtIso: '2026-12-15T13:00:00+05:30',
    }),
    // Unpaid / Pending bill: 250 (must NOT be counted as received)
    mkBill({
      id: 'p1',
      paymentMode: 'FULL_UPI',
      paymentStatus: 'UNPAID',
      totalAmountInr: 250,
      cashAmountInr: 0,
      upiAmountInr: 0,
      totalReceivedInr: 0,
      createdAtIso: '2026-12-15T14:00:00+05:30',
    }),
    // Offline unverified UPI bill: 150 (must NOT be counted as received until verified/synced)
    mkBill({
      id: 'off1',
      paymentMode: 'FULL_UPI',
      paymentStatus: 'PAID',
      syncStatus: 'PENDING_SYNC',
      totalAmountInr: 150,
      cashAmountInr: 0,
      upiAmountInr: 150,
      totalReceivedInr: 150,
      createdAtIso: '2026-12-15T14:30:00+05:30',
    }),
    // Yesterday IST bill: must be ignored completely
    mkBill({
      id: 'old1',
      businessDate: '2026-12-14',
      paymentMode: 'FULL_CASH',
      paymentStatus: 'PAID',
      totalAmountInr: 999,
      cashAmountInr: 999,
      upiAmountInr: 0,
      totalReceivedInr: 999,
      createdAtIso: '2026-12-14T22:00:00+05:30',
    }),
  ];

  const detail = computeTodayPosCollectionDetail(bills, '2026-12-15');

  // Strict bill counts with zero double counting
  assert.equal(detail.totalBillsCount, 5);
  assert.equal(detail.settledBillsCount, 3);
  assert.equal(detail.pendingBillsCount, 2);

  // Method breakdowns
  assert.equal(detail.fullCash.count, 1);
  assert.equal(detail.fullCash.amountInr, 300);
  assert.equal(detail.fullUpi.count, 3);
  assert.equal(detail.fullUpi.amountInr, 500);
  assert.equal(detail.split.count, 1);
  assert.equal(detail.split.totalBillAmountInr, 600);
  assert.equal(detail.split.cashPortionInr, 200);
  assert.equal(detail.split.upiPortionInr, 400);
  assert.equal(detail.split.totalReceivedInr, 600);

  // Totals: Cash = 300 + 200 = 500, UPI = 500 + 400 = 900, Received = 1400, Sales = 1800, Outstanding = 400
  assert.equal(detail.totalCashCollectedInr, 500);
  assert.equal(detail.totalUpiCollectedInr, 900);
  assert.equal(detail.totalReceivedInr, 1400);
  assert.equal(detail.totalPosSalesInr, 1800);
  assert.equal(detail.outstandingInr, 400);
  assert.equal(detail.cashCollectedSharePct + detail.upiCollectedSharePct, 100);
  assert.equal(detail.recentActivity.length, 5);
  assert.equal(detail.recentActivity[0].bill.id, 'off1');
  assert.equal(detail.recentActivity[0].isSettled, false);
});

test('isPosDarkRoute enables fixed black shell strictly on POS routes and leaves unrelated views untouched', () => {
  assert.equal(isPosDarkRoute('pos-bills'), true);
  assert.equal(isPosDarkRoute('pos-new-sale'), true);
  assert.equal(isPosDarkRoute('pos-collection'), true);
  assert.equal(isPosDarkRoute('pos-bill-detail'), true);
  assert.equal(isPosDarkRoute('pos-all-bills'), true);
  assert.equal(isPosDarkRoute('pos-financials'), true);

  assert.equal(isPosDarkRoute('dashboard'), false);
  assert.equal(isPosDarkRoute('sessions'), false);
  assert.equal(isPosDarkRoute('bookings'), false);
  assert.equal(isPosDarkRoute('history'), false);
  assert.equal(isPosDarkRoute('analytics'), false);
  assert.equal(isPosDarkRoute('settings'), false);
});

test('computeTodayPosCollectionDetail tracks FULL_WALLET and PARTIAL_WALLET cleanly', () => {
  const mkBill = (overrides: Partial<PosBill> & { id: string }): PosBill => ({
    billNumber: overrides.billNumber ?? `RD-${overrides.id}`,
    businessDate: overrides.businessDate ?? '2026-12-15',
    customerName: overrides.customerName ?? 'Member Guest',
    customerPhone: null,
    items: [],
    foodItems: [],
    categorySubtotals: [],
    initialSubtotalInr: overrides.totalAmountInr ?? 0,
    extensionSubtotalInr: 0,
    setupSubtotalInr: overrides.totalAmountInr ?? 0,
    foodSubtotalInr: 0,
    totalAmountInr: overrides.totalAmountInr ?? 0,
    paymentMode: overrides.paymentMode ?? 'FULL_WALLET',
    paymentStatus: overrides.paymentStatus ?? 'PAID',
    cashAmountInr: overrides.cashAmountInr ?? 0,
    upiAmountInr: overrides.upiAmountInr ?? 0,
    walletAmountInr: overrides.walletAmountInr ?? 0,
    totalReceivedInr: overrides.totalReceivedInr ?? 0,
    payments: [],
    correctionCount: 0,
    currency: 'INR',
    pricingVersion: 'v1',
    version: 1,
    createdAtIso: overrides.createdAtIso ?? '2026-12-15T15:00:00+05:30',
    updatedAtIso: overrides.createdAtIso ?? '2026-12-15T15:00:00+05:30',
    ...overrides,
  });

  const detail = computeTodayPosCollectionDetail(
    [
      mkBill({
        id: 'w1',
        paymentMode: 'FULL_WALLET',
        totalAmountInr: 400,
        walletAmountInr: 400,
        totalReceivedInr: 400,
      }),
      mkBill({
        id: 'pw1',
        paymentMode: 'PARTIAL_WALLET',
        totalAmountInr: 600,
        walletAmountInr: 300,
        cashAmountInr: 100,
        upiAmountInr: 200,
        totalReceivedInr: 600,
      }),
    ],
    '2026-12-15',
  );

  assert.equal(detail.settledBillsCount, 2);
  assert.equal(detail.fullWallet.count, 1);
  assert.equal(detail.fullWallet.amountInr, 400);
  assert.equal(detail.split.count, 1);
  assert.equal(detail.split.walletPortionInr, 300);
  assert.equal(detail.totalWalletCollectedInr, 700);
  assert.equal(detail.totalCashCollectedInr, 100);
  assert.equal(detail.totalUpiCollectedInr, 200);
  assert.equal(detail.totalReceivedInr, 1000);
  assert.equal(
    detail.cashCollectedSharePct + detail.upiCollectedSharePct + detail.walletCollectedSharePct,
    100,
  );
});

