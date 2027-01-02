import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookingRecord, SessionBill } from '@rd-dashboard/shared';
import {
  BOOKING_SETUP_CATEGORY_TABS,
  buildBookingFoodSummary,
  buildBookingMilestones,
  calculateSetupGamingChargeInr,
  computeAutomaticTodayBookingSchedule,
  computeBookingBillingSummary,
  computeBookingsDashboardKpis,
  computeBookingTimeProgress,
  computeLiveBookingTimerState,
  filterBookingGroups,
  findEarliestAvailableStartTodayForSetup,
  formatConciseCountdown,
  groupBookingsForDisplay,
  resolveBookingCustomerName,
  resolveBookingFoodOrderStatus,
} from './bookingsModel';
import type { GameSession } from '@rd-dashboard/shared';
import { SETUP_GROUPS } from './availabilityEngine';
import { validateBookingFoodSelections } from './bookingEnhancements';

const BASE_NOW = new Date('2026-12-13T10:30:00.000Z').getTime(); // 4:00 PM IST

function makeBooking(overrides: Partial<BookingRecord> = {}): BookingRecord {
  return {
    id: 'bk-1',
    stationId: '65-ps5-a',
    stationName: '65 A PS5',
    stationLabel: 'A',
    setupTypeId: 'tv65_ps5',
    setupTitle: '65" TV · PS5',
    platform: 'PS5',
    playerCount: 4,
    customerName: 'Meera Joshi',
    customerPhone: '9811122233',
    scheduledDate: '2026-12-13',
    scheduledStartTime: new Date(BASE_NOW + 60 * 60_000).toISOString(), // +1h
    scheduledEndTime: new Date(BASE_NOW + 180 * 60_000).toISOString(), // +3h (2h duration)
    durationMinutes: 120,
    status: 'SCHEDULED',
    tokenDisplay: 'B-008',
    paymentStatus: 'PAID',
    paidAmountInr: 300,
    foodItems: [
      { itemId: 'cold-coffee', name: 'Cold Coffee', quantity: 2, categoryName: 'Beverages' },
      { itemId: 'peri-fries', name: 'Peri Peri Fries', quantity: 1, categoryName: 'Snacks' },
    ],
    createdAt: new Date(BASE_NOW - 60 * 60_000).toISOString(),
    updatedAt: new Date(BASE_NOW - 30 * 60_000).toISOString(),
    ...overrides,
  };
}

test('calculateSetupGamingChargeInr matches authoritative RD hourly rates', () => {
  assert.equal(calculateSetupGamingChargeInr('32-ps4-a', 1, 60), 100);
  assert.equal(calculateSetupGamingChargeInr('50-ps5-a', 2, 90), 330); // 220 * 1.5
  assert.equal(calculateSetupGamingChargeInr('65-ps5-a', 4, 120), 800); // 400 * 2
  assert.equal(calculateSetupGamingChargeInr('pc-01', 1, 60), 130); // PRO PC
  assert.equal(calculateSetupGamingChargeInr('pc-03', 1, 120), 200); // REG PC
});

test('buildBookingFoodSummary computes real line totals and flags unpriced items honestly', () => {
  const priceMap = new Map<string, { priceInr: number | null; categoryName?: string }>([
    ['cold-coffee', { priceInr: 110, categoryName: 'Beverages' }],
    ['peri-fries', { priceInr: null, categoryName: 'Snacks' }],
  ]);

  const summary = buildBookingFoodSummary(makeBooking().foodItems, priceMap);
  assert.equal(summary.itemCount, 2);
  assert.equal(summary.totalQuantity, 3);
  assert.equal(summary.pricedSubtotalInr, 220);
  assert.equal(summary.hasUnpricedItems, true);
  assert.equal(summary.allPriced, false);
  assert.equal(summary.lines[0].lineTotalInr, 220);
  assert.equal(summary.lines[1].lineTotalInr, null);
});

test('computeBookingBillingSummary combines gaming + food - advance and switches to final SessionBill without double-charging', () => {
  const priceMap = new Map<string, { priceInr: number | null }>([
    ['cold-coffee', { priceInr: 110 }],
    ['peri-fries', { priceInr: 140 }],
  ]);

  const booking = makeBooking(); // 65 A PS5 4P 2h = ₹800, food = ₹360, total = ₹1160, advance = ₹300
  const est = computeBookingBillingSummary([booking], priceMap, null);
  assert.equal(est.gamingChargeInr, 800);
  assert.equal(est.foodSubtotalInr, 360);
  assert.equal(est.estimatedTotalInr, 1160);
  assert.equal(est.advancePaidInr, 300);
  assert.equal(est.remainingBalanceInr, 860);
  assert.equal(est.isBilledFinal, false);

  const billed = computeBookingBillingSummary([booking], priceMap, {
    billNumber: 'SB-20261213-004',
    gameplayAmountInr: 800,
    foodSubtotalInr: 360,
    finalTotalInr: 1160,
  } as unknown as SessionBill);
  assert.equal(billed.isBilledFinal, true);
  assert.equal(billed.billNumber, 'SB-20261213-004');
  assert.equal(billed.estimatedTotalInr, 1160);
  assert.equal(billed.remainingBalanceInr, 860);
});

test('computeBookingTimeProgress computes honest future countdown, active elapsed, completed, and cancelled states', () => {
  const upcoming = computeBookingTimeProgress(makeBooking(), BASE_NOW);
  assert.equal(upcoming.phase, 'UPCOMING');
  assert.equal(upcoming.countdownLabel, 'Starts in 1h');
  assert.equal(upcoming.progressPercent, 50); // created 1h ago, starts in 1h

  const activeBooking = makeBooking({
    status: 'ACTIVE',
    actualStartTime: new Date(BASE_NOW - 30 * 60_000).toISOString(),
    scheduledStartTime: new Date(BASE_NOW - 30 * 60_000).toISOString(),
    scheduledEndTime: new Date(BASE_NOW + 30 * 60_000).toISOString(),
    durationMinutes: 60,
  });
  const active = computeBookingTimeProgress(activeBooking, BASE_NOW);
  assert.equal(active.phase, 'ACTIVE');
  assert.equal(active.progressPercent, 50);
  assert.equal(active.countdownLabel, '30m left');

  const completed = computeBookingTimeProgress(makeBooking({ status: 'COMPLETED' }), BASE_NOW);
  assert.equal(completed.phase, 'COMPLETED');
  assert.equal(completed.progressPercent, 100);

  const cancelled = computeBookingTimeProgress(makeBooking({ status: 'CANCELLED' }), BASE_NOW);
  assert.equal(cancelled.phase, 'CANCELLED');
  assert.equal(cancelled.progressPercent, 0);
});

test('buildBookingMilestones and resolveBookingFoodOrderStatus only reflect real events', () => {
  const booking = makeBooking({ status: 'SCHEDULED' });
  const milestones = buildBookingMilestones(booking);
  assert.equal(milestones[0].id, 'created');
  assert.equal(milestones[0].state, 'completed');
  assert.equal(milestones.find((m) => m.id === 'started')?.timestampLabel, null);

  const foodStatusPre = resolveBookingFoodOrderStatus(booking, 2);
  assert.equal(foodStatusPre.tone, 'scheduled');

  const foodStatusEmpty = resolveBookingFoodOrderStatus(booking, 0);
  assert.equal(foodStatusEmpty.tone, 'neutral');

  const foodStatusBilled = resolveBookingFoodOrderStatus(
    makeBooking({ status: 'COMPLETED', sessionId: 'sess-1' }),
    2,
    null,
    { billNumber: 'SB-009' } as unknown as SessionBill,
  );
  assert.equal(foodStatusBilled.tone, 'billed');
  assert.match(foodStatusBilled.label, /SB-009/);
});

test('groupBookingsForDisplay, KPIs, and filters handle multi-setup groups and search accurately', () => {
  const list: BookingRecord[] = [
    makeBooking({ id: 'b1', groupId: 'grp-1', stationId: '65-ps5-a', stationName: '65 A PS5', playerCount: 4, status: 'READY' }),
    makeBooking({ id: 'b2', groupId: 'grp-1', stationId: '65-ps5-b', stationName: '65 B PS5', playerCount: 2, status: 'READY' }),
    makeBooking({ id: 'b3', customerName: 'Rohan Patel', stationId: '50-ps5-b', stationName: '50 B PS5', status: 'SCHEDULED', foodItems: [] }),
    makeBooking({ id: 'b4', customerName: 'Ananya Verma', stationId: 'pc-01', stationName: 'PRO PC 01', status: 'CANCELLED', foodItems: [] }),
  ];

  const groups = groupBookingsForDisplay(list);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].groupId, 'grp-1');
  assert.equal(groups[0].totalPlayers, 6);
  assert.equal(groups[0].stationSummary, '65 A PS5 + 65 B PS5');

  const kpis = computeBookingsDashboardKpis(list, BASE_NOW);
  assert.equal(kpis.totalUpcoming, 2);
  assert.equal(kpis.readyCount, 1);
  assert.equal(kpis.scheduledCount, 1);
  assert.equal(kpis.withFoodCount, 1);

  const readyOnly = filterBookingGroups(groups, { statusFilter: 'READY', nowMs: BASE_NOW });
  assert.equal(readyOnly.length, 1);
  assert.equal(readyOnly[0].primary.customerName, 'Meera Joshi');

  const searchFood = filterBookingGroups(groups, { statusFilter: 'ALL', searchQuery: 'coffee', nowMs: BASE_NOW });
  assert.equal(searchFood.length, 1);
  assert.equal(searchFood[0].primary.id, 'b1');

  assert.equal(formatConciseCountdown(95 * 60_000), '1h 35m');
});

test('resolveBookingCustomerName defaults empty/blank inputs to Customer and preserves entered names', () => {
  assert.equal(resolveBookingCustomerName(''), 'Customer');
  assert.equal(resolveBookingCustomerName('   '), 'Customer');
  assert.equal(resolveBookingCustomerName(null), 'Customer');
  assert.equal(resolveBookingCustomerName(undefined), 'Customer');
  assert.equal(resolveBookingCustomerName('  Meera Joshi  '), 'Meera Joshi');
  assert.equal(resolveBookingCustomerName('Aarav'), 'Aarav');
});

test('computeAutomaticTodayBookingSchedule uses immediate today IST slot when open and recalculates end time on duration change', () => {
  // 4:00 PM IST on 2026-12-13
  const res1h = computeAutomaticTodayBookingSchedule({
    selectedSetups: { '50-ps5-a': 2 },
    durationMinutes: 60,
    sessions: [],
    bookings: [],
    nowMs: BASE_NOW,
  });
  assert.equal(res1h.valid, true);
  assert.equal(res1h.todayDateStr, '2026-12-13');
  assert.equal(res1h.isImmediate, true);
  assert.equal(res1h.shiftedDueToConflict, false);
  assert.equal(res1h.endMs - res1h.startMs, 60 * 60_000);

  const res2h = computeAutomaticTodayBookingSchedule({
    selectedSetups: { '50-ps5-a': 2 },
    durationMinutes: 120,
    sessions: [],
    bookings: [],
    nowMs: BASE_NOW,
  });
  assert.equal(res2h.valid, true);
  assert.equal(res2h.endMs - res2h.startMs, 120 * 60_000);
  assert.equal(calculateSetupGamingChargeInr('50-ps5-a', 2, 120), 440);
});

test('computeAutomaticTodayBookingSchedule shifts to earliest free slot TODAY when selected setup is busy', () => {
  const activeSession: GameSession = {
    id: 'sess-busy-1',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    stationLabel: 'A',
    setupTypeId: 'tv50_ps5',
    setupTitle: '50" TV · PS5',
    platform: 'PS5',
    playerCount: 2,
    customerName: 'Active Gamer',
    mode: 'FIXED',
    status: 'active',
    startTime: new Date(BASE_NOW - 30 * 60_000).toISOString(),
    actualStartTime: new Date(BASE_NOW - 30 * 60_000).toISOString(),
    endTime: new Date(BASE_NOW + 30 * 60_000).toISOString(),
    currentEndTime: new Date(BASE_NOW + 30 * 60_000).toISOString(),
    initialPlayerCount: 2,
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    isPaused: false,
    totalPauseSeconds: 0,
    createdAt: new Date(BASE_NOW - 30 * 60_000).toISOString(),
    updatedAt: new Date(BASE_NOW - 30 * 60_000).toISOString(),
  };

  const auto = computeAutomaticTodayBookingSchedule({
    selectedSetups: { '50-ps5-a': 2 },
    durationMinutes: 60,
    sessions: [activeSession],
    bookings: [],
    nowMs: BASE_NOW,
  });

  assert.equal(auto.valid, true);
  assert.equal(auto.todayDateStr, '2026-12-13');
  assert.equal(auto.shiftedDueToConflict, true);
  assert.ok(auto.startMs > BASE_NOW + 30 * 60_000, 'Should wait past running session and buffers');

  const setupSlot = findEarliestAvailableStartTodayForSetup(
    '50-ps5-a',
    60,
    2,
    [activeSession],
    [],
    BASE_NOW,
  );
  assert.ok(setupSlot !== null);
  assert.equal(setupSlot.isImmediate, false);
  assert.equal(setupSlot.startMs, auto.startMs);
});

test('computeAutomaticTodayBookingSchedule NEVER silently rolls into tomorrow past 11:30 PM IST', () => {
  // 10:45 PM IST on 2026-12-13 -> 60 min booking would end at 11:45 PM IST (past 11:30 PM close)
  const lateIstMs = new Date('2026-12-13T22:45:00+05:30').getTime();
  const lateResult = computeAutomaticTodayBookingSchedule({
    selectedSetups: { '32-ps4-a': 1 },
    durationMinutes: 60,
    sessions: [],
    bookings: [],
    nowMs: lateIstMs,
  });
  assert.equal(lateResult.valid, false);
  assert.equal(lateResult.todayDateStr, '2026-12-13');
  assert.ok(lateResult.errorReason && lateResult.errorReason.includes('11:30 PM'));

  // 11:40 PM IST on 2026-12-13 -> completely after closing, must stay blocked for today
  const afterCloseIstMs = new Date('2026-12-13T23:40:00+05:30').getTime();
  const closedResult = computeAutomaticTodayBookingSchedule({
    selectedSetups: {},
    durationMinutes: 60,
    sessions: [],
    bookings: [],
    nowMs: afterCloseIstMs,
  });
  assert.equal(closedResult.valid, false);
  assert.equal(closedResult.todayDateStr, '2026-12-13');
  assert.ok(closedResult.errorReason && closedResult.errorReason.includes('tomorrow'));
});

test('computeLiveBookingTimerState stays non-running before Start Timer and ticks 1s accurately once ACTIVE', () => {
  const readyBooking = makeBooking({ status: 'READY' });
  const preStart = computeLiveBookingTimerState(readyBooking, null, BASE_NOW);
  assert.equal(preStart.isRunning, false);

  const startedAtMs = BASE_NOW - 78 * 1000; // 1m 18s elapsed of a 60m session -> 58m 42s remaining
  const activeBooking = makeBooking({
    status: 'ACTIVE',
    durationMinutes: 60,
    scheduledStartTime: new Date(startedAtMs).toISOString(),
    actualStartTime: new Date(startedAtMs).toISOString(),
    scheduledEndTime: new Date(startedAtMs + 60 * 60_000).toISOString(),
  });

  const t0 = computeLiveBookingTimerState(activeBooking, null, BASE_NOW);
  assert.equal(t0.isRunning, true);
  assert.equal(t0.remainingClockText, '00:58:42');
  assert.equal(t0.elapsedClockText, '00:01:18');
  assert.equal(t0.statusBadgeText, 'RUNNING');

  const t1 = computeLiveBookingTimerState(activeBooking, null, BASE_NOW + 1000);
  assert.equal(t1.remainingClockText, '00:58:41');
  assert.equal(t1.elapsedClockText, '00:01:19');
});

test('Setup category filters strictly separate 50" PS4 (1), 50" PS5 (2), Pro PC (2), and Regular PC (6)', async () => {
  const { matchesBookingSetupCategory } = await import('./bookingsModel');
  const { SETUP_CAPACITY_REGISTRY } = await import('./availabilityEngine');
  const ps4Group = SETUP_GROUPS.find((g) => g.category === '50_ps4');
  const ps5Group = SETUP_GROUPS.find((g) => g.category === '50_ps5');
  assert.ok(ps4Group);
  assert.ok(ps5Group);
  assert.deepEqual(ps4Group.setupIds, ['32-ps4-d']);
  assert.deepEqual(ps5Group.setupIds, ['50-ps5-a', '50-ps5-b']);
  assert.ok(BOOKING_SETUP_CATEGORY_TABS.some((t) => t.id === '50_ps4' && t.label === '50" PS4'));
  assert.ok(BOOKING_SETUP_CATEGORY_TABS.some((t) => t.id === '50_ps5' && t.label === '50" PS5'));

  const allRules = Object.values(SETUP_CAPACITY_REGISTRY);
  assert.equal(allRules.filter((r) => matchesBookingSetupCategory(r, 'pc_pro')).length, 2);
  assert.equal(allRules.filter((r) => matchesBookingSetupCategory(r, 'pc_reg')).length, 6);
  assert.equal(allRules.filter((r) => matchesBookingSetupCategory(r, 'ALL')).length, 16);
});

test('validateBookingFoodSelections preserves clean quantities and rejects duplicates', () => {
  const validRes = validateBookingFoodSelections([
    { itemId: 'cold-coffee', name: 'Cold Coffee', quantity: 2 },
    { itemId: 'extra-dip', name: 'Cheesy Dip Add-on', quantity: 1 },
  ]);
  assert.equal(validRes.valid, true);
  if (validRes.valid) {
    assert.equal(validRes.items.length, 2);
    assert.equal(validRes.items[0].quantity, 2);
  }

  const dupRes = validateBookingFoodSelections([
    { itemId: 'cold-coffee', name: 'Cold Coffee', quantity: 1 },
    { itemId: 'cold-coffee', name: 'Cold Coffee', quantity: 2 },
  ]);
  assert.equal(dupRes.valid, false);
});


