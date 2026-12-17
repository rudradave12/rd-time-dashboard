import test from 'node:test';
import assert from 'node:assert/strict';
import type { GameSession, PosFinancialsReport } from '@rd-dashboard/shared';
import {
  buildOperationalBannerState,
  buildOperationalSubtitle,
  buildSessionCardPresentation,
  computeFloorAvailabilitySummary,
  computeFoodOrdersSummary,
  countHomeSessionFilters,
  deriveStationCode,
  extractGreetingFirstName,
  filterHomeSessions,
  getTimeOfDayGreeting,
} from './dashboardModel';

function makeSession(overrides: Partial<GameSession> = {}): GameSession {
  const start = '2026-12-13T05:00:00.000Z';
  const end = '2026-12-13T06:00:00.000Z';
  return {
    id: 'sess-1',
    stationId: 'PS5-65-1',
    stationName: '65" PS5 #1',
    stationLabel: '65" PS5 #1',
    setupTypeId: 'ps5-65',
    setupTitle: '65" PS5',
    platform: 'PS5',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: start,
    startTime: start,
    endTime: end,
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    currentEndTime: end,
    isPaused: false,
    totalPauseSeconds: 0,
    status: 'active',
    customerName: 'Aarav Patel',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    createdAt: start,
    updatedAt: start,
    ...overrides,
  };
}

test('getTimeOfDayGreeting resolves IST morning, afternoon, and evening accurately', () => {
  // 04:00 UTC = 09:30 IST (morning)
  assert.equal(getTimeOfDayGreeting(Date.parse('2026-12-13T04:00:00.000Z')), 'Good morning');
  // 09:00 UTC = 14:30 IST (afternoon)
  assert.equal(getTimeOfDayGreeting(Date.parse('2026-12-13T09:00:00.000Z')), 'Good afternoon');
  // 14:00 UTC = 19:30 IST (evening)
  assert.equal(getTimeOfDayGreeting(Date.parse('2026-12-13T14:00:00.000Z')), 'Good evening');
});

test('extractGreetingFirstName trims and falls back safely', () => {
  assert.equal(extractGreetingFirstName('Rudra Dave'), 'Rudra');
  assert.equal(extractGreetingFirstName('   '), 'Staff');
  assert.equal(extractGreetingFirstName(null), 'Staff');
});

test('deriveStationCode normalizes PS5, PS4, and PC station identifiers', () => {
  assert.equal(deriveStationCode('PS5-65-2', '65" PS5 #2'), 'PS5-652');
  assert.equal(deriveStationCode('ps5_65_a', '65 A PS5'), 'PS5-65A');
  assert.equal(deriveStationCode('ps5_50_a', '50 A PS5'), 'PS5-50A');
  assert.equal(deriveStationCode('ps4_32_b', '32 B PS4'), 'PS4-32B');
  assert.equal(deriveStationCode('PC-4', 'PRO PC 04'), 'PC-04');
});

test('countHomeSessionFilters and filterHomeSessions separate running vs attention sessions', () => {
  const now = Date.parse('2026-12-13T05:30:00.000Z'); // 30m into a 60m session

  const running = makeSession({ id: 'run-1', currentEndTime: '2026-12-13T06:00:00.000Z' }); // 30m left
  const endingSoon = makeSession({ id: 'end-1', currentEndTime: '2026-12-13T05:36:00.000Z' }); // 6m left
  const paused = makeSession({ id: 'pause-1', status: 'paused', isPaused: true });
  const openTimer = makeSession({ id: 'open-1', mode: 'OPEN_TIMER' });

  const all = [running, endingSoon, paused, openTimer];
  const counts = countHomeSessionFilters(all, now);

  assert.deepEqual(counts, { all: 4, running: 2, attention: 2 });
  assert.deepEqual(
    filterHomeSessions(all, now, 'running').map((s) => s.id),
    ['run-1', 'open-1'],
  );
  assert.deepEqual(
    filterHomeSessions(all, now, 'attention').map((s) => s.id),
    ['end-1', 'pause-1'],
  );
});

test('buildSessionCardPresentation computes progress, tone, and remaining labels', () => {
  const now = Date.parse('2026-12-13T05:45:00.000Z'); // 45m elapsed, 15m remaining
  const activeCard = buildSessionCardPresentation(makeSession(), now);
  assert.equal(activeCard.tone, 'active');
  assert.equal(activeCard.statusLabel, 'Running');
  assert.equal(activeCard.progressPercent, 75);
  assert.equal(activeCard.remainingClockText, '00:15:00');
  assert.equal(activeCard.timerSubLabel, 'Time remaining');
  assert.equal(activeCard.needsAttention, false);

  const endingNow = Date.parse('2026-12-13T05:54:00.000Z'); // 6m left
  const endingCard = buildSessionCardPresentation(makeSession(), endingNow);
  assert.equal(endingCard.tone, 'warning');
  assert.equal(endingCard.statusLabel, 'Ending Soon');
  assert.equal(endingCard.remainingClockText, '00:06:00');
  assert.equal(endingCard.needsAttention, true);

  const openCard = buildSessionCardPresentation(makeSession({ mode: 'OPEN_TIMER' }), now);
  assert.equal(openCard.tone, 'open');
  assert.equal(openCard.statusLabel, 'Open Timer');
  assert.equal(openCard.remainingClockText, '00:45:00');
  assert.equal(openCard.isOpenTimer, true);
});

test('computeFloorAvailabilitySummary calculates occupancy and zone breakdown', () => {
  const sessions = [
    makeSession({ id: 's1', stationId: 'PS5-65-1', stationName: '65" PS5 #1' }),
    makeSession({ id: 's2', stationId: 'PC-1', stationName: 'PC Arena #1' }),
    makeSession({ id: 's3', stationId: 'PC-2', stationName: 'PC Arena #2' }),
  ];

  const summary = computeFloorAvailabilitySummary(sessions, 16);
  assert.equal(summary.total, 16);
  assert.equal(summary.occupied, 3);
  assert.equal(summary.available, 13);
  assert.equal(summary.utilizationPct, 19);

  const vip = summary.zones.find((z) => z.id === '65_ps5');
  const pc = summary.zones.find((z) => z.id === 'pc');
  assert.equal(vip?.active, 1);
  assert.equal(vip?.available, 1);
  assert.equal(pc?.active, 2);
  assert.equal(pc?.available, 6);
});

test('computeFoodOrdersSummary aggregates active food quantities and today food revenue', () => {
  const sessions = [
    makeSession({
      id: 's1',
      hasUnbilledFood: true,
      foodOrders: [
        {
          id: 'fo-1',
          sessionId: 's1',
          foodItemId: 'coke',
          foodNameSnapshot: 'Cold Coffee',
          categoryIdSnapshot: 'drinks',
          categoryLabelSnapshot: 'Drinks',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 80,
          quantity: 2,
          lineTotalInr: 160,
          createdAtIso: '2026-12-13T05:10:00.000Z',
        } as any,
      ],
    }),
  ];
  const financials = {
    totalFoodSalesInr: 540,
  } as PosFinancialsReport;

  const res = computeFoodOrdersSummary(sessions, financials);
  assert.equal(res.activeItemCount, 2);
  assert.equal(res.unbilledSessionsCount, 1);
  assert.equal(res.todayFoodSalesInr, 540);
});

test('buildOperationalBannerState prioritizes conflicts, closed hours, attention, and nominal', () => {
  assert.equal(
    buildOperationalBannerState({
      conflictsCount: 2,
      attentionCount: 1,
      activeCount: 3,
      availableCount: 13,
      isClosed: false,
    }).tone,
    'danger',
  );

  assert.equal(
    buildOperationalBannerState({
      conflictsCount: 0,
      attentionCount: 1,
      activeCount: 3,
      availableCount: 13,
      isClosed: false,
    }).tone,
    'warning',
  );

  assert.equal(
    buildOperationalBannerState({
      conflictsCount: 0,
      attentionCount: 0,
      activeCount: 4,
      availableCount: 12,
      isClosed: false,
    }).tone,
    'nominal',
  );

  assert.match(
    buildOperationalSubtitle({
      activeCount: 3,
      availableCount: 13,
      upcomingCount: 2,
      isClosed: false,
    }),
    /3 live sessions running · 13 setups open · 2 upcoming bookings/,
  );
});
