import test from 'node:test';
import assert from 'node:assert/strict';
import type { PosBill } from '@rd-dashboard/shared';
import {
  buildDownloadablePosReceiptDocument,
  buildPosAllBillsChartSeries,
  classifyPosBillPaymentMode,
  computePosAllBillsOverview,
  filterPosBillsByStatus,
  formatPosBillCustomerDisplay,
  formatPosPaymentModeLabel,
  getPosBillItemsBreakdown,
  groupPosBillsByDate,
} from './posAllBillsModel';

function makePosBill(overrides: Partial<PosBill> = {}): PosBill {
  const createdAtIso = '2026-12-14T11:30:00.000Z';
  return {
    id: 'pos-bill-1',
    billNumber: 'RD-00101',
    businessDate: '2026-12-14',
    customerName: 'Aarav Sharma',
    customerPhone: '9876543210',
    initialSubtotalInr: 440,
    extensionSubtotalInr: 0,
    setupSubtotalInr: 440,
    foodSubtotalInr: 180,
    totalAmountInr: 620,
    paymentMode: 'FULL_UPI',
    paymentStatus: 'PAID',
    cashAmountInr: 0,
    upiAmountInr: 620,
    totalReceivedInr: 620,
    currency: 'INR',
    pricingVersion: 'v1',
    version: 1,
    correctionCount: 0,
    createdAtIso,
    updatedAtIso: createdAtIso,
    items: [
      {
        id: 'item-1',
        billId: 'pos-bill-1',
        setupId: '50-A',
        setupCodeSnapshot: '50-A',
        setupNameSnapshot: '50-A',
        categorySnapshot: '50_ps5',
        categoryLabelSnapshot: '50-inch PS5',
        platformSnapshot: 'PS5',
        playerCount: 2,
        initialHours: 2,
        initialDurationMinutes: 120,
        extensionCount: 0,
        extensionDurationMinutes: 0,
        totalDurationMinutes: 120,
        hourlyRateSnapshotInr: 220,
        extensionRate30mSnapshotInr: 110,
        initialAmountInr: 440,
        extensionAmountInr: 0,
        lineTotalInr: 440,
        pricingVersionSnapshot: 'v1',
        createdAtIso,
      },
    ],
    foodItems: [
      {
        id: 'food-1',
        billId: 'pos-bill-1',
        foodItemId: 'cold-coffee',
        foodNameSnapshot: 'Cold Coffee',
        categorySnapshot: 'beverages',
        categoryLabelSnapshot: 'Beverages',
        categoryIdSnapshot: 'cat-beverages',
        itemTypeSnapshot: 'FOOD',
        quantity: 2,
        unitPriceSnapshotInr: 90,
        lineTotalInr: 180,
        sortOrder: 1,
        createdAtIso,
      },
    ],
    categorySubtotals: [
      {
        category: '50_ps5',
        categoryLabel: '50-inch PS5',
        setupCount: 1,
        totalPlayers: 2,
        initialAmountInr: 440,
        extensionAmountInr: 0,
        subtotalInr: 440,
      },
    ],
    payments: [
      {
        id: 'pay-1',
        billId: 'pos-bill-1',
        entryType: 'INITIAL',
        method: 'UPI',
        amountInr: 620,
        received: true,
        referenceNote: null,
        createdAtIso,
      },
    ],
    ...overrides,
  };
}

test('computePosAllBillsOverview keeps Cash, UPI, and Split Payment counts strictly independent without double counting', () => {
  const bills: PosBill[] = [
    makePosBill({
      id: 'b-cash',
      billNumber: 'RD-00101',
      paymentMode: 'FULL_CASH',
      totalAmountInr: 400,
      cashAmountInr: 400,
      upiAmountInr: 0,
      totalReceivedInr: 400,
    }),
    makePosBill({
      id: 'b-upi',
      billNumber: 'RD-00102',
      paymentMode: 'FULL_UPI',
      totalAmountInr: 600,
      cashAmountInr: 0,
      upiAmountInr: 600,
      totalReceivedInr: 600,
    }),
    makePosBill({
      id: 'b-split',
      billNumber: 'RD-00103',
      paymentMode: 'PARTIAL_CASH_UPI',
      totalAmountInr: 1000,
      cashAmountInr: 300,
      upiAmountInr: 700,
      totalReceivedInr: 1000,
    }),
  ];

  const overview = computePosAllBillsOverview(bills);
  assert.equal(overview.totalBills, 3);
  assert.equal(overview.paidCount, 3);
  assert.equal(overview.fullCashCount, 1);
  assert.equal(overview.fullUpiCount, 1);
  assert.equal(overview.splitCount, 1);
  assert.equal(overview.fullCashCount + overview.fullUpiCount + overview.splitCount, overview.totalBills);

  assert.equal(overview.totalSalesInr, 2000);
  assert.equal(overview.totalCashInr, 700);
  assert.equal(overview.totalUpiInr, 1300);
  assert.equal(overview.totalReceivedInr, 2000);
  assert.equal(overview.totalOutstandingInr, 0);
  assert.equal(overview.cashSharePct, 35);
  assert.equal(overview.upiSharePct, 65);
  assert.equal(classifyPosBillPaymentMode(bills[2]), 'PARTIAL_CASH_UPI');
  assert.equal(formatPosPaymentModeLabel('PARTIAL_CASH_UPI'), 'Split (Cash + UPI)');
});

test('groupPosBillsByDate organizes bills under Today, Yesterday, and older dates newest-first', () => {
  const bills: PosBill[] = [
    makePosBill({ id: 'old', businessDate: '2026-12-11', createdAtIso: '2026-12-11T10:00:00.000Z', totalAmountInr: 300 }),
    makePosBill({ id: 'today-1', businessDate: '2026-12-14', createdAtIso: '2026-12-14T08:00:00.000Z', totalAmountInr: 500 }),
    makePosBill({ id: 'today-2', businessDate: '2026-12-14', createdAtIso: '2026-12-14T12:00:00.000Z', totalAmountInr: 700 }),
    makePosBill({ id: 'yday', businessDate: '2026-12-13', createdAtIso: '2026-12-13T09:00:00.000Z', totalAmountInr: 450 }),
  ];

  const groups = groupPosBillsByDate(bills, '2026-12-14');
  assert.equal(groups.length, 3);
  assert.equal(groups[0].businessDate, '2026-12-14');
  assert.match(groups[0].label, /^Today/);
  assert.equal(groups[0].totalInr, 1200);
  assert.deepEqual(groups[0].bills.map((b) => b.id), ['today-2', 'today-1']);

  assert.equal(groups[1].businessDate, '2026-12-13');
  assert.match(groups[1].label, /^Yesterday/);

  assert.equal(groups[2].businessDate, '2026-12-11');
  assert.equal(groups[2].label, '11 Dec 2026');
});

test('buildPosAllBillsChartSeries aggregates real daily or intra-day hourly totals with empty fallback', () => {
  assert.deepEqual(buildPosAllBillsChartSeries([]), []);

  const multiDay = buildPosAllBillsChartSeries([
    makePosBill({ id: 'd1', businessDate: '2026-12-12', totalAmountInr: 500, cashAmountInr: 200, upiAmountInr: 300 }),
    makePosBill({ id: 'd2', businessDate: '2026-12-14', totalAmountInr: 900, cashAmountInr: 0, upiAmountInr: 900 }),
  ]);
  assert.equal(multiDay.length, 2);
  assert.equal(multiDay[0].label, '12 Dec');
  assert.equal(multiDay[0].totalInr, 500);
  assert.equal(multiDay[1].label, '14 Dec');
  assert.equal(multiDay[1].totalInr, 900);

  const singleDay = buildPosAllBillsChartSeries([
    makePosBill({ id: 'h1', businessDate: '2026-12-14', createdAtIso: '2026-12-14T06:00:00.000Z', totalAmountInr: 300 }),
    makePosBill({ id: 'h2', businessDate: '2026-12-14', createdAtIso: '2026-12-14T10:00:00.000Z', totalAmountInr: 800 }),
  ]);
  assert.equal(singleDay.length, 2);
  assert.equal(singleDay[0].totalInr, 300);
  assert.equal(singleDay[1].totalInr, 800);
});

test('customer display, items breakdown, status filter, and downloadable receipt document work accurately', () => {
  const walkin = makePosBill({ customerName: 'Walk-in Customer' });
  assert.equal(formatPosBillCustomerDisplay(walkin), 'Walk-in');
  assert.equal(formatPosBillCustomerDisplay(makePosBill({ customerName: '   ' })), 'Walk-in');
  assert.equal(formatPosBillCustomerDisplay(makePosBill({ customerName: 'Meera Joshi' })), 'Meera Joshi');

  const items = getPosBillItemsBreakdown(walkin);
  assert.equal(items.setupLineCount, 1);
  assert.equal(items.foodQuantityCount, 2);
  assert.equal(items.totalItemCount, 3);
  assert.match(items.combinedSummary, /50-A/);
  assert.match(items.combinedSummary, /Cold Coffee ×2/);

  assert.equal(filterPosBillsByStatus([walkin], 'PAID').length, 1);
  assert.equal(filterPosBillsByStatus([walkin], 'ALL').length, 1);

  const html = buildDownloadablePosReceiptDocument(walkin, '<div class="rcpt">RD GAME ZONE</div>');
  assert.match(html, /RD GAME ZONE - RD-00101/);
  assert.doesNotMatch(html, /REPRINT/);
});

test('computePosAllBillsOverview tracks FULL_WALLET and PARTIAL_WALLET totals cleanly', () => {
  const walletBill = makePosBill({
    id: 'b-wallet',
    billNumber: 'RD-00104',
    paymentMode: 'FULL_WALLET',
    totalAmountInr: 400,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 400,
    totalReceivedInr: 400,
  });
  const partialWalletBill = makePosBill({
    id: 'b-wallet-split',
    billNumber: 'RD-00105',
    paymentMode: 'PARTIAL_WALLET',
    totalAmountInr: 600,
    cashAmountInr: 200,
    upiAmountInr: 100,
    walletAmountInr: 300,
    totalReceivedInr: 600,
  });
  const overview = computePosAllBillsOverview([walletBill, partialWalletBill]);
  assert.equal(overview.fullWalletCount, 1);
  assert.equal(overview.splitCount, 1);
  assert.equal(overview.totalWalletInr, 700);
  assert.equal(overview.totalReceivedInr, 1000);
  assert.equal(classifyPosBillPaymentMode(walletBill), 'FULL_WALLET');
  assert.equal(formatPosPaymentModeLabel('PARTIAL_WALLET'), 'Wallet + Split');
});
