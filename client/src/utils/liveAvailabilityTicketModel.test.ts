import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookingRecord, GameSession, PhysicalStationInfo } from '@rd-dashboard/shared';
import { SETUP_CAPACITY_REGISTRY } from './availabilityEngine.ts';
import {
  STITCH_CATEGORY_GROUP_ORDER,
  buildLiveAvailabilityTicket,
  computeLiveAvailabilitySummary,
  formatStitchGroupMeta,
  formatStitchStationName,
  groupTicketsByCategory,
} from './liveAvailabilityTicketModel.ts';

// 2026-12-21 15:00:00 IST (09:30:00 UTC)
const NOW_MS = Date.parse('2026-12-21T09:30:00.000Z');
const MIN = 60_000;

function makeSession(overrides: Partial<GameSession>): GameSession {
  return {
    id: 'sess-1',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    customerName: 'Test Player',
    mode: 'REGULAR',
    status: 'active',
    playerCount: 2,
    durationMinutes: 60,
    startTime: new Date(NOW_MS - 20 * MIN).toISOString(),
    actualStartTime: new Date(NOW_MS - 20 * MIN).toISOString(),
    endTime: new Date(NOW_MS + 40 * MIN).toISOString(),
    currentEndTime: new Date(NOW_MS + 40 * MIN).toISOString(),
    totalPauseSeconds: 0,
    isPaused: false,
    foodOrders: [],
    ...overrides,
  } as GameSession;
}

function makeBooking(overrides: Partial<BookingRecord>): BookingRecord {
  return {
    id: 'bk-1',
    stationId: '65-ps5-b',
    stationName: '65 B PS5',
    customerName: 'Private Guest Name',
    customerPhone: '9876543210',
    playerCount: 2,
    durationMinutes: 60,
    scheduledStartTime: new Date(NOW_MS + 90 * MIN).toISOString(),
    scheduledEndTime: new Date(NOW_MS + 150 * MIN).toISOString(),
    status: 'SCHEDULED',
    ...overrides,
  } as BookingRecord;
}

test('covers all 6 authoritative categories and locks 50 C PS4 (32-ps4-d) strictly inside 50-inch PS4', () => {
  const tickets = Object.values(SETUP_CAPACITY_REGISTRY).map((s) =>
    buildLiveAvailabilityTicket(s.id, [], [], NOW_MS),
  );
  assert.equal(tickets.length, 16);

  const groups = groupTicketsByCategory(tickets);
  assert.deepEqual(
    groups.map((g) => g.categoryId),
    ['32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pc_reg', 'pc_pro'],
  );

  const g50Ps4 = groups.find((g) => g.categoryId === '50_ps4')!;
  const g50Ps5 = groups.find((g) => g.categoryId === '50_ps5')!;
  const g32Ps4 = groups.find((g) => g.categoryId === '32_ps4')!;
  assert.deepEqual(g50Ps4.tickets.map((t) => t.stationId), ['32-ps4-d']);
  assert.equal(g50Ps4.tickets[0].name, '50 C PS4');
  assert.ok(!g50Ps4.tickets[0].name.includes('32 D'));
  assert.equal(g50Ps5.tickets.length, 2);
  assert.equal(g32Ps4.tickets.length, 3);

  // Even with poisoned stale metadata tv50_ps5, 32-ps4-d stays in 50_ps4
  const poisonedMeta: PhysicalStationInfo = {
    id: '32-ps4-d',
    setupTypeId: 'tv50_ps5',
    name: '50 C PS4',
    label: '50 C PS4',
    type: '50" TV • PS5',
    category: '50_ps5',
    status: 'available',
    hourlyRate: 0,
  };
  const ticket = buildLiveAvailabilityTicket('32-ps4-d', [], [], NOW_MS, poisonedMeta);
  assert.equal(ticket.categoryId, '50_ps4');
  assert.equal(ticket.categoryLabel, '50-inch PS4');
});

test('State A: available station with no booking allows Start Session and shows FREE TO PLAY', () => {
  const t = buildLiveAvailabilityTicket('pc-03', [], [], NOW_MS);
  assert.equal(t.stateKind, 'available-free');
  assert.equal(t.footerHeadline, 'FREE TO PLAY');
  assert.equal(t.actionKind, 'start-session');
  assert.equal(t.isDarkInset, false);
});

test('State B1: available station with valid >= 60m gap before booking shows usable play time & Start Session', () => {
  const bk = makeBooking({
    stationId: '65-ps5-b',
    scheduledStartTime: new Date(NOW_MS + 91 * MIN).toISOString(), // 90m usable after 1m buffer
    scheduledEndTime: new Date(NOW_MS + 151 * MIN).toISOString(),
  });
  const t = buildLiveAvailabilityTicket('65-ps5-b', [], [bk], NOW_MS);
  assert.equal(t.stateKind, 'available-booking-valid');
  assert.equal(t.insetPillValue, '1 HOUR 30 MIN');
  assert.ok(t.footerHeadline.startsWith('FREE TO PLAY UNTIL'));
  assert.equal(t.actionKind, 'start-session');
});

test('State B2: available station with < 60m gap blocks Start Session and flags BOOKING STARTING SOON', () => {
  const bk = makeBooking({
    stationId: '50-ps5-b',
    scheduledStartTime: new Date(NOW_MS + 35 * MIN).toISOString(),
    scheduledEndTime: new Date(NOW_MS + 95 * MIN).toISOString(),
  });
  const t = buildLiveAvailabilityTicket('50-ps5-b', [], [bk], NOW_MS);
  assert.equal(t.stateKind, 'available-booking-soon');
  assert.equal(t.footerHeadline, 'BOOKING STARTING SOON');
  assert.equal(t.actionKind, 'view-booking');
  assert.notEqual(t.actionKind, 'start-session');
  // Never expose customer phone or name in booking note
  assert.ok(!(t.insetNote || '').includes('Private Guest Name'));
  assert.ok(!(t.insetNote || '').includes('9876543210'));
});

test('State C1 & C2: active fixed session & overtime grace render dark inset timer panels', () => {
  const active = makeSession({ stationId: '50-ps5-a' });
  const tActive = buildLiveAvailabilityTicket('50-ps5-a', [active], [], NOW_MS);
  assert.equal(tActive.stateKind, 'active-fixed');
  assert.equal(tActive.isDarkInset, true);
  assert.equal(tActive.actionKind, 'view-session');
  assert.equal(tActive.activeSessionId, 'sess-1');
  assert.ok(tActive.digitalMain?.includes(':'));

  const overtime = makeSession({
    id: 'sess-ot',
    stationId: '32-ps4-a',
    startTime: new Date(NOW_MS - 64 * MIN).toISOString(),
    actualStartTime: new Date(NOW_MS - 64 * MIN).toISOString(),
    endTime: new Date(NOW_MS - 4 * MIN).toISOString(),
    currentEndTime: new Date(NOW_MS - 4 * MIN).toISOString(),
  });
  const tOver = buildLiveAvailabilityTicket('32-ps4-a', [overtime], [], NOW_MS);
  assert.equal(tOver.stateKind, 'active-overtime');
  assert.equal(tOver.isDarkInset, true);
  assert.ok(tOver.digitalMain?.startsWith('+04:'));
  assert.ok(tOver.footerHeadline.includes('GRACE LEFT'));
});

test('State D: active open timer shows elapsed time and never invents an end time', () => {
  const open = makeSession({
    id: 'sess-open',
    stationId: 'pc-01',
    mode: 'OPEN_TIMER',
    endTime: undefined,
    currentEndTime: undefined,
    durationMinutes: 0,
    actualStartTime: new Date(NOW_MS - 41 * MIN).toISOString(),
    startTime: new Date(NOW_MS - 41 * MIN).toISOString(),
  });
  const t = buildLiveAvailabilityTicket('pc-01', [open], [], NOW_MS);
  assert.equal(t.stateKind, 'active-open');
  assert.equal(t.isDarkInset, true);
  assert.equal(t.insetRightValue, undefined);
  assert.equal(t.progressRightLabel, 'NO FIXED END');
  assert.equal(t.digitalCaption, 'ELAPSED TIME');
  assert.equal(t.progressPct, undefined);
});

test('State E: upcoming reservation holding slot right now hides customer PII', () => {
  const currentBk = makeBooking({
    id: 'bk-live',
    stationId: '65-ps5-a',
    scheduledStartTime: new Date(NOW_MS - 10 * MIN).toISOString(),
    scheduledEndTime: new Date(NOW_MS + 50 * MIN).toISOString(),
    status: 'READY',
  });
  const t = buildLiveAvailabilityTicket('65-ps5-a', [], [currentBk], NOW_MS);
  assert.equal(t.stateKind, 'reserved-upcoming');
  assert.equal(t.actionKind, 'view-booking');
  const serialized = JSON.stringify(t);
  assert.ok(!serialized.includes('Private Guest Name'));
  assert.ok(!serialized.includes('9876543210'));
});

test('State F & summary counts: maintenance station excluded from start and counts never double-count', () => {
  const maintMeta: PhysicalStationInfo = {
    id: 'pc-08',
    setupTypeId: 'pc_reg',
    name: 'PC 08',
    label: 'PC 08',
    type: 'Regular PC',
    category: 'pc',
    tier: 'REG',
    status: 'maintenance',
    hourlyRate: 0,
  };
  const active = makeSession({ stationId: '50-ps5-a' });
  const liveBk = makeBooking({
    id: 'bk-hold',
    stationId: '65-ps5-a',
    scheduledStartTime: new Date(NOW_MS - 5 * MIN).toISOString(),
    scheduledEndTime: new Date(NOW_MS + 55 * MIN).toISOString(),
  });
  // Overlapping booking on the SAME station as active session must NOT double-count
  const overlapBk = makeBooking({
    id: 'bk-overlap',
    stationId: '50-ps5-a',
    scheduledStartTime: new Date(NOW_MS - 5 * MIN).toISOString(),
    scheduledEndTime: new Date(NOW_MS + 55 * MIN).toISOString(),
  });

  const tickets = Object.values(SETUP_CAPACITY_REGISTRY).map((s) =>
    buildLiveAvailabilityTicket(
      s.id,
      [active],
      [liveBk, overlapBk],
      NOW_MS,
      s.id === 'pc-08' ? maintMeta : undefined,
    ),
  );

  const pc08 = tickets.find((t) => t.stationId === 'pc-08')!;
  assert.equal(pc08.stateKind, 'maintenance');
  assert.equal(pc08.actionKind, 'none');

  const summary = computeLiveAvailabilitySummary(tickets, false);
  assert.equal(summary.total, 16);
  assert.equal(summary.active, 1);
  assert.equal(summary.reserved, 1);
  assert.equal(summary.maintenance, 1);
  assert.equal(summary.available, 13);
  assert.equal(summary.occupied, 3);
  assert.equal(summary.occupancyPct, Math.round((3 / 16) * 100));
});

test('Stitch display helpers format PC labels, gap durations, group order, and group meta cleanly', () => {
  assert.deepEqual(STITCH_CATEGORY_GROUP_ORDER, [
    '65_ps5',
    '50_ps5',
    '50_ps4',
    '32_ps4',
    'pc_reg',
    'pc_pro',
  ]);
  assert.equal(formatStitchStationName('pc-01', 'PC 01'), 'PC-01');
  assert.equal(formatStitchStationName('pc-08', 'PC 08'), 'PC-08');
  assert.equal(formatStitchStationName('32-ps4-d', '50 C PS4'), '50 C PS4');
  assert.equal(formatStitchStationName('65-ps5-a', '65 A PS5'), '65 A PS5');
  assert.equal(formatStitchGroupMeta(1, 2), '1 STATION · 2P MAX');
  assert.equal(formatStitchGroupMeta(2, 4), '2 STATIONS · 4P MAX');

  const bk = makeBooking({
    stationId: '65-ps5-a',
    scheduledStartTime: new Date(NOW_MS + 121 * MIN).toISOString(), // 120m usable after 1m buffer
    scheduledEndTime: new Date(NOW_MS + 181 * MIN).toISOString(),
  });
  const t = buildLiveAvailabilityTicket('65-ps5-a', [], [bk], NOW_MS);
  assert.equal(t.stateKind, 'available-booking-valid');
  assert.equal(t.compactGapLabel, '2h 00m');
});

