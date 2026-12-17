import test from 'node:test';
import assert from 'node:assert/strict';
import { POS_SETUPS, type PosBill, type PosFoodItem, type PosPricingRule } from '@rd-dashboard/shared';
import { calculatePosBillPricing } from './posPricing.ts';
import {
  buildPosSelectionSummary,
  computeTodayPosCollection,
  filterPosSetupsByCategory,
  getDefaultPosSelectionState,
  partitionPosFoodLines,
  resolveNextStageOnContinue,
  resolvePreviousStageOnBack,
  shouldHideGlobalNavInPos,
} from './posSelectionModel.ts';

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
      status: 'PAID',
      paymentMode: 'FULL_UPI',
      setupSubtotalInr: 300,
      foodSubtotalInr: 100,
      totalAmountInr: 400,
      cashAmountInr: 0,
      upiAmountInr: 400,
      referenceNote: null,
      createdByStaffName: null,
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
      customerName: null,
      customerPhone: null,
      status: 'PAID',
      paymentMode: 'CASH_UPI_SPLIT',
      setupSubtotalInr: 400,
      foodSubtotalInr: 200,
      totalAmountInr: 600,
      cashAmountInr: 250,
      upiAmountInr: 350,
      referenceNote: null,
      createdByStaffName: null,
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
      status: 'PAID',
      paymentMode: 'FULL_CASH',
      setupSubtotalInr: 500,
      foodSubtotalInr: 0,
      totalAmountInr: 500,
      cashAmountInr: 500,
      upiAmountInr: 0,
      referenceNote: null,
      createdByStaffName: null,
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
