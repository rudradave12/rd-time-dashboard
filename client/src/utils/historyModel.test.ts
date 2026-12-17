import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryRecord } from '@rd-dashboard/shared';
import {
  computeHistoryOverviewMetrics,
  deriveSessionFinancialSummary,
  extractSessionFoodOrderFromRecord,
  extractSessionFoodOrders,
  filterHistoryRecordsClient,
  filterSessionFoodOrders,
  findHistoryRecordById,
  findSessionFoodOrderById,
  formatBusinessDateHeading,
  groupFoodOrdersByBusinessDate,
  groupSessionsByBusinessDate,
} from './historyModel';

const SAMPLE_RECORDS: HistoryRecord[] = [
  {
    id: 'hist-1',
    sessionId: 'sess-101',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    setupTypeId: '50_ps5',
    setupTitle: '50" PS5',
    platform: 'PS5',
    category: '50_ps5',
    customerName: 'Aarav Sharma',
    customerPhone: '9876543210',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-13T07:30:00.000Z',
    startTime: '2026-12-13T07:30:00.000Z',
    endTime: '2026-12-13T09:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 90,
    mode: 'FIXED',
    finalEndTime: '2026-12-13T09:00:00.000Z',
    totalPlayedSeconds: 5400,
    totalPauseSeconds: 300,
    tokenDisplay: 'T-021',
    businessDate: '2026-12-13',
    status: 'COMPLETED',
    completedAt: '2026-12-13T09:00:00.000Z',
    extensions: [
      { id: 'ext-1', sessionId: 'sess-101', addedMinutes: 30, createdAt: '2026-12-13T08:30:00.000Z' },
    ],
    playerChanges: [],
    pauseIntervals: [],
    sessionBill: {
      id: 'bill-101',
      billNumber: 'SB-20261213-001',
      sessionId: 'sess-101',
      bookingId: null,
      bookingGroupId: null,
      bookingFoodClaimed: false,
      businessDate: '2026-12-13',
      tokenNumber: 21,
      tokenDisplay: 'T-021',
      stationId: '50-ps5-a',
      setupNameSnapshot: '50 A PS5',
      setupTitleSnapshot: '50" PS5',
      platformSnapshot: 'PS5',
      playerCountSnapshot: 2,
      customerNameSnapshot: 'Aarav Sharma',
      customerPhoneSnapshot: '9876543210',
      actualPlayedSeconds: 5400,
      actualDurationDisplay: '1h 30m',
      totalPauseSecondsSnapshot: 300,
      gameplayAmountInr: 450,
      foodSubtotalInr: 290,
      finalTotalInr: 740,
      currency: 'INR',
      printStatus: 'PRINTED',
      lastPrintJobId: 'pj-1',
      printAttempts: 1,
      printedAtIso: '2026-12-13T09:01:00.000Z',
      lastPrintError: null,
      createdBy: 'staff-1',
      createdAtIso: '2026-12-13T09:00:30.000Z',
      items: [
        {
          id: 'li-1',
          billId: 'bill-101',
          foodItemId: 'cold-coffee',
          foodNameSnapshot: 'Cold Coffee',
          categorySnapshot: 'beverages',
          categoryLabelSnapshot: 'Beverages',
          categoryIdSnapshot: 'beverages',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 90,
          bookingQuantity: 0,
          sessionQuantity: 2,
          quantity: 2,
          lineTotalInr: 180,
          sourceBookingId: null,
          sourceSessionOrderIds: ['sfo-a'],
          sortOrder: 1,
          createdAtIso: '2026-12-13T09:00:30.000Z',
        },
        {
          id: 'li-2',
          billId: 'bill-101',
          foodItemId: 'peri-fries',
          foodNameSnapshot: 'Peri-Peri Fries',
          categorySnapshot: 'snacks',
          categoryLabelSnapshot: 'Snacks',
          categoryIdSnapshot: 'snacks',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 110,
          bookingQuantity: 0,
          sessionQuantity: 1,
          quantity: 1,
          lineTotalInr: 110,
          sourceBookingId: null,
          sourceSessionOrderIds: ['sfo-b'],
          sortOrder: 2,
          createdAtIso: '2026-12-13T09:00:30.000Z',
        },
      ],
    },
  },
  {
    id: 'hist-2',
    sessionId: 'sess-102',
    stationId: '65-ps5-a',
    stationName: '65 A PS5',
    setupTypeId: '65_ps5',
    setupTitle: '65" PS5',
    platform: 'PS5',
    category: '65_ps5',
    customerName: 'Meera Joshi',
    playerCount: 4,
    initialPlayerCount: 4,
    actualStartTime: '2026-12-12T10:00:00.000Z',
    startTime: '2026-12-12T10:00:00.000Z',
    endTime: '2026-12-12T11:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    finalEndTime: '2026-12-12T11:00:00.000Z',
    totalPlayedSeconds: 3600,
    totalPauseSeconds: 0,
    tokenDisplay: 'T-019',
    businessDate: '2026-12-12',
    status: 'COMPLETED',
    completedAt: '2026-12-12T11:00:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    pendingFoodBill: {
      id: 'pfb-202',
      sessionId: 'sess-102',
      bookingId: null,
      bookingGroupId: null,
      status: 'PENDING_PRICE_APPROVAL',
      gameplayAmountInr: 400,
      actualPlayedSeconds: 3600,
      actualDurationDisplay: '1h',
      totalPauseSecondsSnapshot: 0,
      blockingIssues: ['Missing approved price for Signature Mocha'],
      preservedFoodLines: [
        {
          foodItemId: 'sig-mocha',
          foodName: 'Signature Mocha',
          category: 'beverages',
          categoryLabel: 'Beverages',
          categoryId: 'beverages',
          categoryName: 'Beverages',
          itemType: 'FOOD',
          bookingQuantity: 0,
          sessionQuantity: 2,
          quantity: 2,
          unitPriceInr: null,
          lineTotalInr: null,
          isActive: true,
          isPriceConfigured: false,
          issueReason: 'Price not configured',
          sourceBookingId: null,
          sourceSessionOrderIds: ['sfo-c'],
        },
      ],
      finalizedBillId: null,
      createdBy: 'staff-1',
      createdAtIso: '2026-12-12T11:00:10.000Z',
      updatedAtIso: '2026-12-12T11:00:10.000Z',
    },
    hasUnbilledFood: true,
  },
  {
    id: 'hist-3',
    sessionId: 'sess-103',
    stationId: 'pc-01',
    stationName: 'PRO PC 01',
    setupTypeId: 'pc',
    setupTitle: 'PC Arena',
    platform: 'PC',
    category: 'pc',
    customerName: 'Rohan Patel',
    playerCount: 1,
    initialPlayerCount: 1,
    actualStartTime: '2026-12-12T06:00:00.000Z',
    startTime: '2026-12-12T06:00:00.000Z',
    endTime: '2026-12-12T07:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    finalEndTime: '2026-12-12T07:00:00.000Z',
    totalPlayedSeconds: 0,
    totalPauseSeconds: 0,
    businessDate: '2026-12-12',
    status: 'CANCELLED',
    completedAt: '2026-12-12T06:05:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
  },
];

test('deriveSessionFinancialSummary separates gaming charges and session food charges without fabricating totals', () => {
  const fin1 = deriveSessionFinancialSummary(SAMPLE_RECORDS[0]);
  assert.equal(fin1.hasFinalizedBill, true);
  assert.equal(fin1.baseGamingInr, 450);
  assert.equal(fin1.foodChargesInr, 290);
  assert.equal(fin1.finalTotalInr, 740);
  assert.equal(fin1.extensionMinutesTotal, 30);
  assert.equal(fin1.pauseMinutesTotal, 5);
  assert.equal(fin1.paymentTone, 'settled');

  const fin2 = deriveSessionFinancialSummary(SAMPLE_RECORDS[1]);
  assert.equal(fin2.hasFinalizedBill, false);
  assert.equal(fin2.hasPendingFoodBill, true);
  assert.equal(fin2.baseGamingInr, 400);
  assert.equal(fin2.foodChargesInr, null);
  assert.equal(fin2.finalTotalInr, null);
  assert.equal(fin2.paymentTone, 'pending');

  const fin3 = deriveSessionFinancialSummary(SAMPLE_RECORDS[2]);
  assert.equal(fin3.paymentTone, 'cancelled');
  assert.equal(fin3.finalTotalInr, null);
});

test('extractSessionFoodOrders returns only gaming-session food orders with exact subtotals and item counts', () => {
  const orders = extractSessionFoodOrders(SAMPLE_RECORDS);
  assert.equal(orders.length, 2);

  assert.equal(orders[0].orderId, 'sfo-bill-101');
  assert.equal(orders[0].sessionId, 'sess-101');
  assert.equal(orders[0].itemCount, 3);
  assert.equal(orders[0].foodSubtotalInr, 290);
  assert.equal(orders[0].status, 'FINALIZED');

  assert.equal(orders[1].orderId, 'pfo-pfb-202');
  assert.equal(orders[1].sessionId, 'sess-102');
  assert.equal(orders[1].itemCount, 2);
  assert.equal(orders[1].foodSubtotalInr, null);
  assert.equal(orders[1].status, 'PENDING_PRICE_APPROVAL');

  assert.equal(extractSessionFoodOrderFromRecord(SAMPLE_RECORDS[2]), null);
});

test('filtering, searching, date grouping, and lookups work deterministically across sessions and food orders', () => {
  const onlyCompleted = filterHistoryRecordsClient(SAMPLE_RECORDS, { status: 'COMPLETED' });
  assert.equal(onlyCompleted.length, 2);

  const byBillNumber = filterHistoryRecordsClient(SAMPLE_RECORDS, { query: 'SB-20261213-001' });
  assert.equal(byBillNumber.length, 1);
  assert.equal(byBillNumber[0].sessionId, 'sess-101');

  const nowMs = Date.parse('2026-12-13T10:00:00.000Z');
  assert.match(formatBusinessDateHeading('2026-12-13', nowMs), /^Today,/);
  assert.match(formatBusinessDateHeading('2026-12-12', nowMs), /^Yesterday,/);

  const sessionGroups = groupSessionsByBusinessDate(SAMPLE_RECORDS, nowMs);
  assert.equal(sessionGroups.length, 2);
  assert.equal(sessionGroups[0].dateKey, '2026-12-13');
  assert.equal(sessionGroups[0].groupTotalInr, 740);

  const orders = extractSessionFoodOrders(SAMPLE_RECORDS);
  const finalizedOrders = filterSessionFoodOrders(orders, { status: 'FINALIZED' });
  assert.equal(finalizedOrders.length, 1);

  const searchFood = filterSessionFoodOrders(orders, { query: 'Mocha' });
  assert.equal(searchFood.length, 1);
  assert.equal(searchFood[0].orderId, 'pfo-pfb-202');

  const foodGroups = groupFoodOrdersByBusinessDate(orders, nowMs);
  assert.equal(foodGroups.length, 2);
  assert.equal(foodGroups[0].groupTotalInr, 290);

  assert.equal(findHistoryRecordById(SAMPLE_RECORDS, 'sess-101')?.id, 'hist-1');
  assert.equal(findSessionFoodOrderById(SAMPLE_RECORDS, 'sfo-bill-101')?.record.id, 'hist-1');

  const metrics = computeHistoryOverviewMetrics(SAMPLE_RECORDS);
  assert.equal(metrics.totalSessions, 3);
  assert.equal(metrics.completedCount, 2);
  assert.equal(metrics.cancelledCount, 1);
  assert.equal(metrics.billedSessionsCount, 1);
  assert.equal(metrics.totalBilledInr, 740);
  assert.equal(metrics.gamingTotalInr, 450);
  assert.equal(metrics.sessionFoodTotalInr, 290);
  assert.equal(metrics.foodOrderCount, 2);
});
