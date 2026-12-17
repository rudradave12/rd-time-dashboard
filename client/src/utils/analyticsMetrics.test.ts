import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryRecord, PosFinancialsReport } from '@rd-dashboard/shared';
import {
  computeBusinessAnalytics,
  formatShortDateLabel,
  normalizeSetupCategoryKey,
} from './analyticsMetrics';

function makeRecord(overrides: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    id: 'rec-1',
    sessionId: 'sess-1',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    setupTypeId: '50_ps5',
    setupTitle: '50" PS5',
    platform: 'PS5',
    category: '50_ps5',
    customerName: 'Aarav',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-12T10:00:00.000Z',
    startTime: '2026-12-12T10:00:00.000Z',
    endTime: '2026-12-12T11:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    finalEndTime: '2026-12-12T11:00:00.000Z',
    totalPlayedSeconds: 3600,
    totalPauseSeconds: 0,
    businessDate: '2026-12-12',
    status: 'COMPLETED',
    completedAt: '2026-12-12T11:00:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    ...overrides,
  };
}

test('computeBusinessAnalytics returns honest zeros when inputs are empty', () => {
  const result = computeBusinessAnalytics([], null);
  assert.equal(result.hasAnyData, false);
  assert.equal(result.totalRevenueInr, 0);
  assert.equal(result.cashPercent, 0);
  assert.equal(result.upiPercent, 0);
  assert.equal(result.totalSessions, 0);
  assert.equal(result.avgDurationMinutes, 0);
  assert.equal(result.dailyTrend.length, 0);
});

test('computeBusinessAnalytics aggregates real POS financials and completed/cancelled history', () => {
  const records: HistoryRecord[] = [
    makeRecord({ id: 'r1', stationId: '50-ps5-a', category: '50_ps5', totalPlayedSeconds: 3600, businessDate: '2026-12-11' }),
    makeRecord({ id: 'r2', stationId: 'pc-01', category: 'pc', totalPlayedSeconds: 5400, businessDate: '2026-12-12' }),
    makeRecord({ id: 'r3', stationId: '32-ps4-a', category: '32_ps4', status: 'CANCELLED', totalPlayedSeconds: 0, businessDate: '2026-12-12' }),
  ];

  const financials: PosFinancialsReport = {
    timeZone: 'Asia/Kolkata',
    dateRange: 'last7days',
    startDate: '2026-12-06',
    endDate: '2026-12-12',
    billCount: 4,
    totalBilledSalesInr: 2000,
    totalSetupSalesInr: 1500,
    totalFoodSalesInr: 500,
    totalCashInr: 700,
    totalUpiInr: 1300,
    totalReceivedInr: 2000,
    paymentBreakdown: {
      fullCashCount: 1,
      fullCashTotalInr: 500,
      fullUpiCount: 2,
      fullUpiTotalInr: 1000,
      partialSplitCount: 1,
      partialCashInr: 200,
      partialUpiInr: 300,
      partialTotalInr: 500,
      ledgerCashInr: 700,
      ledgerUpiInr: 1300,
    },
    setupRevenue: [],
    categoryRevenue: [
      { category: '50_ps5' as any, categoryLabel: '50" PS5', billCount: 2, totalRevenueInr: 1200 },
      { category: 'pc' as any, categoryLabel: 'PC Arena', billCount: 2, totalRevenueInr: 800 },
    ],
    dailyBreakdown: [
      { businessDate: '2026-12-11', billCount: 1, totalBilledSalesInr: 800, totalCashInr: 300, totalUpiInr: 500, totalReceivedInr: 800 },
      { businessDate: '2026-12-12', billCount: 3, totalBilledSalesInr: 1200, totalCashInr: 400, totalUpiInr: 800, totalReceivedInr: 1200 },
    ],
  };

  const result = computeBusinessAnalytics(records, financials);
  assert.equal(result.hasAnyData, true);
  assert.equal(result.totalRevenueInr, 2000);
  assert.equal(result.setupSalesInr, 1500);
  assert.equal(result.foodSalesInr, 500);
  assert.equal(result.cashPercent, 35);
  assert.equal(result.upiPercent, 65);
  assert.equal(result.totalSessions, 3);
  assert.equal(result.completedSessions, 2);
  assert.equal(result.cancelledSessions, 1);
  assert.equal(result.avgDurationMinutes, 75);
  assert.equal(result.dailyTrend.length, 2);
  assert.equal(result.dailyTrend[0].label, '11 Dec');
  assert.equal(result.dailyTrend[1].revenueInr, 1200);
  assert.equal(result.dailyTrend[1].sessionsCount, 1);

  const ps5 = result.categoryBreakdown.find((c) => c.key === '50_ps5');
  assert.equal(ps5?.sessionsCount, 1);
  assert.equal(ps5?.revenueInr, 1200);
  assert.equal(ps5?.sharePercent, 50);
});

test('category normalization and short date formatting handle edge values', () => {
  assert.equal(normalizeSetupCategoryKey('32_ps4', '32-ps4-d'), '50_ps4');
  assert.equal(normalizeSetupCategoryKey('50_ps5', '50-ps5-a'), '50_ps5');
  assert.equal(normalizeSetupCategoryKey('65_ps5', '65-ps5-a'), '65_ps5');
  assert.equal(normalizeSetupCategoryKey('pc', 'pc-02'), 'pc');
  assert.equal(formatShortDateLabel('2026-12-13'), '13 Dec');
});
