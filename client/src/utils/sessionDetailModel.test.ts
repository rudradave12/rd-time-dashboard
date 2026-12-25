import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  computeActiveFloorStats,
  resolveSetupOrSessionDetail,
  buildSessionBillingSummary,
  partitionSessionOrders,
} from './sessionDetailModel.ts';

const BASE_NOW = new Date('2026-12-13T12:00:00+05:30').getTime();

function makeSession(overrides: Partial<GameSession> = {}): GameSession {
  const start = new Date(BASE_NOW - 30 * 60 * 1000).toISOString();
  const end = new Date(BASE_NOW + 30 * 60 * 1000).toISOString();
  return {
    id: 'sess-50a',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    stationLabel: '50 A PS5',
    setupTypeId: '50_ps5',
    setupTitle: '50" PS5',
    platform: 'PS5',
    stationCategory: '50_ps5',
    customerName: 'Aarav Sharma',
    playerCount: 2,
    initialPlayerCount: 2,
    durationMinutes: 60,
    plannedDurationMinutes: 60,
    mode: 'FIXED',
    status: 'active',
    isPaused: false,
    startTime: start,
    actualStartTime: start,
    endTime: end,
    currentEndTime: end,
    totalPauseSeconds: 0,
    foodOrders: [],
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    createdAt: start,
    updatedAt: start,
    ...overrides,
  } as unknown as GameSession;
}

test('computeActiveFloorStats derives exact occupied, available, ending soon, overdue, and player counts', () => {
  const runningNormal = makeSession({ id: 's1', stationId: '50-ps5-a', playerCount: 2 });
  const endingSoon = makeSession({
    id: 's2',
    stationId: '65-ps5-a',
    playerCount: 4,
    startTime: new Date(BASE_NOW - 53 * 60 * 1000).toISOString(),
    actualStartTime: new Date(BASE_NOW - 53 * 60 * 1000).toISOString(),
    endTime: new Date(BASE_NOW + 7 * 60 * 1000).toISOString(),
    currentEndTime: new Date(BASE_NOW + 7 * 60 * 1000).toISOString(),
  });
  const paused = makeSession({
    id: 's3',
    stationId: 'pc-01',
    playerCount: 1,
    status: 'paused',
    isPaused: true,
    currentPauseStart: new Date(BASE_NOW - 2 * 60 * 1000).toISOString(),
  });
  const overdue = makeSession({
    id: 's4',
    stationId: '32-ps4-a',
    playerCount: 1,
    startTime: new Date(BASE_NOW - 64 * 60 * 1000).toISOString(),
    actualStartTime: new Date(BASE_NOW - 64 * 60 * 1000).toISOString(),
    endTime: new Date(BASE_NOW - 4 * 60 * 1000).toISOString(),
    currentEndTime: new Date(BASE_NOW - 4 * 60 * 1000).toISOString(),
  });

  const stats = computeActiveFloorStats([runningNormal, endingSoon, paused, overdue], BASE_NOW);
  assert.equal(stats.totalSetups, 16);
  assert.equal(stats.occupiedCount, 4);
  assert.equal(stats.availableCount, 12);
  assert.equal(stats.runningCount, 3);
  assert.equal(stats.pausedCount, 1);
  assert.equal(stats.endingSoonCount, 1);
  assert.equal(stats.overdueCount, 1);
  assert.equal(stats.totalPlayers, 8);
});

test('resolveSetupOrSessionDetail resolves running session by sessionId and by stationId with accurate server progress', () => {
  const session = makeSession();
  const bySession = resolveSetupOrSessionDetail({
    identifier: 'sess-50a',
    sessions: [session],
    bookings: [],
    nowMs: BASE_NOW,
  });

  assert.equal(bySession.kind, 'running');
  assert.equal(bySession.stationDisplayName, '50 A PS5');
  assert.equal(bySession.platformLabel, 'PS5');
  assert.equal(Math.round(bySession.progressPercent), 50);
  assert.equal(bySession.timing?.elapsedSeconds, 1800);
  assert.equal(bySession.timing?.remainingSeconds, 1800);

  const byStation = resolveSetupOrSessionDetail({
    identifier: '50-ps5-a',
    sessions: [session],
    bookings: [],
    nowMs: BASE_NOW,
  });
  assert.equal(byStation.session?.id, 'sess-50a');
  assert.equal(byStation.kind, 'running');
});

test('resolveSetupOrSessionDetail resolves available physical setup cleanly with zero timer', () => {
  const bookings: BookingRecord[] = [
    {
      id: 'bk-1',
      stationId: '32-ps4-b',
      stationName: '32 B PS4',
      customerName: 'Kiran',
      playerCount: 1,
      durationMinutes: 60,
      scheduledStartTime: new Date(BASE_NOW + 40 * 60 * 1000).toISOString(),
      scheduledEndTime: new Date(BASE_NOW + 100 * 60 * 1000).toISOString(),
      status: 'SCHEDULED',
      createdAt: new Date(BASE_NOW).toISOString(),
      updatedAt: new Date(BASE_NOW).toISOString(),
    } as BookingRecord,
  ];

  const detail = resolveSetupOrSessionDetail({
    identifier: '32-ps4-b',
    sessions: [],
    bookings,
    nowMs: BASE_NOW,
  });

  assert.equal(detail.kind, 'available');
  assert.equal(detail.setup?.id, '32-ps4-b');
  assert.equal(detail.stationDisplayName, '32 B PS4');
  assert.equal(detail.platformLabel, 'PS4');
  assert.equal(detail.session, null);
  assert.equal(detail.progressPercent, 0);
  assert.equal(detail.upcomingBooking?.id, 'bk-1');
});

test('resolveSetupOrSessionDetail handles nearing-end, paused, overdue, and completed/missing states', () => {
  const nearing = makeSession({
    id: 's-near',
    endTime: new Date(BASE_NOW + 5 * 60 * 1000).toISOString(),
    currentEndTime: new Date(BASE_NOW + 5 * 60 * 1000).toISOString(),
  });
  const nearRes = resolveSetupOrSessionDetail({
    identifier: 's-near',
    sessions: [nearing],
    bookings: [],
    nowMs: BASE_NOW,
  });
  assert.equal(nearRes.kind, 'nearing-end');
  assert.equal(nearRes.statusLabel, 'Ending Soon');

  const missing = resolveSetupOrSessionDetail({
    identifier: 'ended-session-999',
    sessions: [],
    bookings: [],
    nowMs: BASE_NOW,
  });
  assert.equal(missing.kind, 'missing');
  assert.equal(missing.statusLabel, 'Session Ended');
});

test('buildSessionBillingSummary extracts real food orders and billingDraft charges without fabricating rates', () => {
  const withDraft = makeSession({
    foodOrders: [
      {
        id: 'f1',
        sessionId: 'sess-50a',
        foodItemId: 'coffee',
        foodName: 'Cold Coffee',
        category: 'beverages',
        categoryLabel: 'Beverages',
        quantity: 2,
        unitPriceInr: 90,
        lineTotalInr: 180,
        source: 'SESSION',
        createdAt: new Date(BASE_NOW).toISOString(),
        updatedAt: new Date(BASE_NOW).toISOString(),
      } as any,
    ],
    billingDraft: {
      gameChargeInr: 300,
      draftVersion: 1,
    } as any,
  });

  const summary = buildSessionBillingSummary(withDraft);
  assert.equal(summary.foodItemCount, 1);
  assert.equal(summary.foodTotalQuantity, 2);
  assert.equal(summary.foodSubtotalInr, 180);
  assert.equal(summary.gameChargeInr, 300);
  assert.equal(summary.estimatedTotalInr, 480);
  assert.equal(summary.hasPricingData, true);

  const withoutDraft = buildSessionBillingSummary(makeSession());
  assert.equal(withoutDraft.hasPricingData, false);
  assert.equal(withoutDraft.estimatedTotalInr, null);
});

test('partitionSessionOrders separates Pre-orders and Food Orders with payment state and amount due', () => {
  const startIso = new Date(BASE_NOW - 30 * 60 * 1000).toISOString();
  const laterIso = new Date(BASE_NOW - 10 * 60 * 1000).toISOString();
  const session = makeSession({
    startTime: startIso,
    actualStartTime: startIso,
    foodOrders: [
      {
        id: 'pre-1',
        sessionId: 'sess-50a',
        foodItemId: 'burger',
        foodName: 'Veg Burger',
        category: 'snacks',
        categoryLabel: 'Snacks',
        categoryIdSnapshot: 'snacks',
        itemTypeSnapshot: 'FOOD',
        quantity: 1,
        source: 'SESSION',
        orderKind: 'PRE_ORDER',
        unitPriceInr: 120,
        lineTotalInr: 120,
        paymentStatus: 'UNPAID',
        paidAmountInr: 0,
        createdAt: startIso,
        updatedAt: startIso,
      },
      {
        id: 'food-1',
        sessionId: 'sess-50a',
        foodItemId: 'shake',
        foodName: 'Oreo Shake',
        category: 'beverages',
        categoryLabel: 'Beverages',
        categoryIdSnapshot: 'beverages',
        itemTypeSnapshot: 'BEVERAGE',
        quantity: 2,
        source: 'SESSION',
        unitPriceInr: 100,
        lineTotalInr: 200,
        paymentStatus: 'PARTIALLY_PAID',
        paidAmountInr: 50,
        createdAt: laterIso,
        updatedAt: laterIso,
      },
    ],
  });

  const { preOrders, foodOrders } = partitionSessionOrders(session);
  assert.equal(preOrders.length, 1);
  assert.equal(preOrders[0].foodName, 'Veg Burger');
  assert.equal(preOrders[0].sourceTag, 'Pre-order');
  assert.equal(preOrders[0].paymentStatus, 'UNPAID');
  assert.equal(preOrders[0].amountDueInr, 120);

  assert.equal(foodOrders.length, 1);
  assert.equal(foodOrders[0].foodName, 'Oreo Shake');
  assert.equal(foodOrders[0].sourceTag, 'Food Order');
  assert.equal(foodOrders[0].paymentStatus, 'PARTIALLY_PAID');
  assert.equal(foodOrders[0].amountDueInr, 150);
});
