import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  checkSlotAvailability,
  getUpcomingBookingGapConstraint,
} from './availabilityEngine.ts';
import {
  calculateSetupGamingChargeInr,
  computeAutomaticTodayBookingSchedule,
  resolveSetupHourlyRateInr,
} from './bookingsModel.ts';
import { evaluateManualBookingSchedule } from './bookingTimeEditorModel.ts';
import {
  validateBookingDurationMinutes,
  validateRegularDurationMinutes,
} from './timeFormat.ts';

const DAY_ISO = '2026-12-22';
const istMs = (hh: string, mm: string) =>
  new Date(`${DAY_ISO}T${hh}:${mm}:00+05:30`).getTime();

function makeBooking(overrides: Partial<BookingRecord>): BookingRecord {
  const start = overrides.scheduledStartTime ?? new Date(istMs('15', '40')).toISOString();
  const end = overrides.scheduledEndTime ?? new Date(istMs('16', '40')).toISOString();
  return {
    id: overrides.id ?? 'bk-upcoming-1',
    stationId: overrides.stationId ?? '50-ps5-a',
    stationName: overrides.stationName ?? '50 A PS5',
    stationLabel: overrides.stationLabel ?? 'A',
    setupTypeId: overrides.setupTypeId ?? 'tv50_ps5',
    setupTitle: overrides.setupTitle ?? '50" PS5',
    platform: overrides.platform ?? 'PS5',
    playerCount: overrides.playerCount ?? 2,
    customerName: overrides.customerName ?? 'Upcoming Player',
    scheduledDate: overrides.scheduledDate ?? DAY_ISO,
    scheduledStartTime: start,
    scheduledEndTime: end,
    durationMinutes: overrides.durationMinutes ?? 60,
    status: overrides.status ?? 'SCHEDULED',
    createdAt: start,
    updatedAt: start,
    ...overrides,
  };
}

test('10:50 AM -> 3:35 PM (285m) succeeds before 3:40 PM confirmed booking and bills exact minutes without prep fee', () => {
  const nowMs = istMs('10', '50');
  const upcoming = makeBooking({
    id: 'bk-340',
    stationId: '50-ps5-a',
    scheduledStartTime: new Date(istMs('15', '40')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '40')).toISOString(),
    status: 'SCHEDULED',
  });

  const evalRes = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('10', '50'),
    endMs: istMs('15', '35'),
    durationMinutes: 285,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [] as GameSession[],
    bookings: [upcoming],
    nowMs,
  });

  assert.equal(evalRes.valid, true);
  assert.equal(evalRes.durationMinutes, 285);
  assert.equal(evalRes.durationLabel, '4 hours 45 minutes');
  assert.equal(evalRes.shortGapConstraint?.hasUpcomingBooking, true);
  assert.equal(evalRes.shortGapConstraint?.latestPermittedEndMs, istMs('15', '35'));

  const slotCheck = checkSlotAvailability(
    '50-ps5-a',
    istMs('10', '50'),
    istMs('15', '35'),
    [],
    [upcoming],
    undefined,
    2,
    false,
    nowMs,
    true,
    { enforceUpcomingFiveMinBuffer: true },
  );
  assert.equal(slotCheck.available, true);

  // Exact prorated pricing for 285 minutes (never rounded down to 270m, never billing 5-min prep buffer)
  const hourlyRate = resolveSetupHourlyRateInr('50-ps5-a', 2);
  const expectedCharge = Math.round((hourlyRate * 285) / 60);
  const actualCharge = calculateSetupGamingChargeInr('50-ps5-a', 2, 285);
  assert.equal(actualCharge, expectedCharge);
  assert.ok(actualCharge > calculateSetupGamingChargeInr('50-ps5-a', 2, 270));
  assert.ok(actualCharge < calculateSetupGamingChargeInr('50-ps5-a', 2, 290));
});

test('10:50 AM -> 3:36 PM (286m) and 3:40 PM (290m) are rejected before 3:40 PM booking with 3:35 PM suggestion', () => {
  const nowMs = istMs('10', '50');
  const upcoming = makeBooking({
    id: 'bk-340',
    stationId: '50-ps5-a',
    scheduledStartTime: new Date(istMs('15', '40')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '40')).toISOString(),
    status: 'READY',
  });

  for (const [endH, endM, dur] of [
    ['15', '36', 286],
    ['15', '40', 290],
  ] as const) {
    const evalRes = evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs(endH, endM),
      durationMinutes: dur,
      selectedSetups: { '50-ps5-a': 2 },
      sessions: [],
      bookings: [upcoming],
      nowMs,
    });
    assert.equal(evalRes.valid, false);
    assert.match(evalRes.reason ?? '', /5-minute preparation gap/i);
    assert.equal(evalRes.suggestedValidEndMs, istMs('15', '35'));
    assert.equal(evalRes.suggestedValidDurationMinutes, 285);

    const slotCheck = checkSlotAvailability(
      '50-ps5-a',
      istMs('10', '50'),
      istMs(endH, endM),
      [],
      [upcoming],
      undefined,
      2,
      false,
      nowMs,
      true,
      { enforceUpcomingFiveMinBuffer: true },
    );
    assert.equal(slotCheck.available, false);
  }
});

test('Normal 30-minute duration (10:50 AM -> 3:20 PM = 270m) succeeds before 3:40 PM booking, while 2:40 PM -> 3:40 PM (60m) is blocked by 5m prep rule', () => {
  const nowMs = istMs('10', '50');
  const upcoming = makeBooking({
    id: 'bk-340',
    stationId: '50-ps5-a',
    scheduledStartTime: new Date(istMs('15', '40')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '40')).toISOString(),
  });

  const normalValid = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('10', '50'),
    endMs: istMs('15', '20'),
    durationMinutes: 270,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [upcoming],
    nowMs,
  });
  assert.equal(normalValid.valid, true);
  assert.equal(normalValid.durationMinutes, 270);

  const normalViolatingBuffer = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('14', '40'),
    endMs: istMs('15', '40'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [upcoming],
    nowMs,
  });
  assert.equal(normalViolatingBuffer.valid, false);
  assert.match(normalViolatingBuffer.reason ?? '', /5-minute preparation gap/i);
  assert.equal(normalViolatingBuffer.suggestedValidEndMs, istMs('15', '35'));
  assert.equal(normalViolatingBuffer.suggestedValidDurationMinutes, 55);
});

test('Custom non-30m / <60m durations are strictly rejected when there is NO upcoming confirmed booking', () => {
  const nowMs = istMs('10', '50');
  const cancelledUpcoming = makeBooking({
    id: 'bk-cancelled',
    status: 'CANCELLED',
    scheduledStartTime: new Date(istMs('15', '40')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '40')).toISOString(),
  });

  // 285m with no active upcoming booking
  const noUpcoming285 = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('10', '50'),
    endMs: istMs('15', '35'),
    durationMinutes: 285,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [cancelledUpcoming],
    nowMs,
  });
  assert.equal(noUpcoming285.valid, false);

  // 35m with no active upcoming booking
  const noUpcoming35 = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('10', '50'),
    endMs: istMs('11', '25'),
    durationMinutes: 35,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(noUpcoming35.valid, false);

  // Auto-scheduler must also reject unjustified custom duration
  const autoRes = computeAutomaticTodayBookingSchedule({
    selectedSetups: { '50-ps5-a': 2 },
    durationMinutes: 285,
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(autoRes.valid, false);

  // 1-arg regular validator remains strict [60, 120, 180, 240, 300]
  assert.equal(validateRegularDurationMinutes(285).valid, false);
  assert.equal(validateRegularDurationMinutes(90).valid, false);
  assert.equal(validateRegularDurationMinutes(60).valid, true);
  assert.equal(validateBookingDurationMinutes(90).valid, true);
  assert.equal(validateBookingDurationMinutes(285).valid, false);
  assert.equal(validateBookingDurationMinutes(285, true).valid, true);
});

test('Short-gap supports 10m..300m boundaries, blocks <10m, and handles non-5-minute booking start times (3:42 PM -> 3:37 PM)', () => {
  const nowMs = istMs('10', '50');

  // 35m (10:50 AM -> 11:25 AM) before 11:30 AM booking -> VALID
  const upcoming1130 = makeBooking({
    id: 'bk-1130',
    scheduledStartTime: new Date(istMs('11', '30')).toISOString(),
    scheduledEndTime: new Date(istMs('12', '30')).toISOString(),
  });
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('11', '25'),
      durationMinutes: 35,
      selectedSetups: { '50-ps5-a': 2 },
      sessions: [],
      bookings: [upcoming1130],
      nowMs,
    }).valid,
    true,
  );

  // Exact 10m minimum before 11:05 AM booking -> VALID; 9m -> REJECTED
  const upcoming1105 = makeBooking({
    id: 'bk-1105',
    scheduledStartTime: new Date(istMs('11', '05')).toISOString(),
    scheduledEndTime: new Date(istMs('12', '05')).toISOString(),
  });
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('11', '00'),
      durationMinutes: 10,
      selectedSetups: { '50-ps5-a': 2 },
      sessions: [],
      bookings: [upcoming1105],
      nowMs,
    }).valid,
    true,
  );
  const under10 = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('10', '50'),
    endMs: istMs('10', '59'),
    durationMinutes: 9,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [upcoming1105],
    nowMs,
  });
  assert.equal(under10.valid, false);
  assert.match(under10.reason ?? '', /10 minutes/i);

  // Non-5-minute boundary: upcoming at 3:42 PM -> 3:37 PM valid, 3:38 PM invalid
  const upcoming342 = makeBooking({
    id: 'bk-342',
    scheduledStartTime: new Date(istMs('15', '42')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '42')).toISOString(),
  });
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('15', '37'),
      durationMinutes: 287,
      selectedSetups: { '50-ps5-a': 2 },
      sessions: [],
      bookings: [upcoming342],
      nowMs,
    }).valid,
    true,
  );
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('15', '38'),
      durationMinutes: 288,
      selectedSetups: { '50-ps5-a': 2 },
      sessions: [],
      bookings: [upcoming342],
      nowMs,
    }).valid,
    false,
  );
});

test('Multi-booking & multi-setup constraints enforce earliest upcoming booking across all selected setups and exclude ignored booking on edit', () => {
  const nowMs = istMs('10', '50');
  const bkEarlier = makeBooking({
    id: 'bk-1400',
    stationId: '50-ps5-b',
    stationName: '50 B PS5',
    scheduledStartTime: new Date(istMs('14', '00')).toISOString(),
    scheduledEndTime: new Date(istMs('15', '00')).toISOString(),
  });
  const bkLater = makeBooking({
    id: 'bk-1540',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    scheduledStartTime: new Date(istMs('15', '40')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '40')).toISOString(),
  });

  // Group with 50-ps5-a (3:40 PM) + 50-ps5-b (2:00 PM) -> constrained to 1:55 PM
  const constraint = getUpcomingBookingGapConstraint({
    stationIds: ['50-ps5-a', '50-ps5-b'],
    startMs: istMs('10', '50'),
    bookings: [bkLater, bkEarlier],
  });
  assert.equal(constraint.latestPermittedEndMs, istMs('13', '55'));
  assert.equal(constraint.earliestBookingStationId, '50-ps5-b');

  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('13', '55'),
      durationMinutes: 185,
      selectedSetups: { '50-ps5-a': 2, '50-ps5-b': 2 },
      sessions: [],
      bookings: [bkLater, bkEarlier],
      nowMs,
    }).valid,
    true,
  );
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('13', '56'),
      durationMinutes: 186,
      selectedSetups: { '50-ps5-a': 2, '50-ps5-b': 2 },
      sessions: [],
      bookings: [bkLater, bkEarlier],
      nowMs,
    }).valid,
    false,
  );

  // Group with 50-ps5-a (3:40 PM) + free pc-01 -> 285m allowed across both
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('10', '50'),
      endMs: istMs('15', '35'),
      durationMinutes: 285,
      selectedSetups: { '50-ps5-a': 2, 'pc-01': 1 },
      sessions: [],
      bookings: [bkLater],
      nowMs,
    }).valid,
    true,
  );

  // Editing bk-1400 itself excludes bk-1400 from upcoming constraint
  const editIgnored = getUpcomingBookingGapConstraint({
    stationIds: ['50-ps5-a', '50-ps5-b'],
    startMs: istMs('10', '50'),
    bookings: [bkLater, bkEarlier],
    ignoreBookingId: 'bk-1400',
  });
  assert.equal(editIgnored.latestPermittedEndMs, istMs('15', '35'));

  // Slot AFTER finished booking (3:40 PM -> 4:40 PM) has no prep delay at start (4:40 PM -> 5:40 PM passes)
  assert.equal(
    evaluateManualBookingSchedule({
      editedField: 'END',
      startMs: istMs('16', '40'),
      endMs: istMs('17', '40'),
      durationMinutes: 60,
      selectedSetups: { '50-ps5-a': 2 },
      sessions: [],
      bookings: [bkLater],
      nowMs: istMs('16', '40'),
    }).valid,
    true,
  );
});

test('Operating hours 11:30 PM closing boundary is strictly enforced', () => {
  const nowMs = istMs('22', '00');
  const lateEnd = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('23', '00'),
    endMs: istMs('23', '35'),
    durationMinutes: 35,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(lateEnd.valid, false);
  assert.match(lateEnd.reason ?? '', /closing time/i);
});

test('SQL migration 20261222120000_rd_booking_short_gap_five_min_buffer.sql enforces 5m prep buffer, security definer, and group support', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261222120000_rd_booking_short_gap_five_min_buffer.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');

  assert.match(sql, /^begin;/m);
  assert.match(sql, /^commit;/m);
  assert.match(sql, /public\.rd_apply_mutation_core\(/);
  assert.match(sql, /public\.rd_reschedule_booking_group\(/);
  assert.match(sql, /public\.rd_apply_mutation\(/);
  assert.match(sql, /interval '5 minutes'/);
  assert.match(sql, /groupStationIds/);
  assert.match(sql, /status in \('SCHEDULED', 'READY'\)/);
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path (=|to) '?public'?/);
  assert.match(sql, /revoke all on function public\.rd_apply_mutation_core\(text, jsonb, text, timestamptz\) from public, anon, authenticated;/);
  assert.match(sql, /revoke all on function public\.rd_reschedule_booking_group\(jsonb, text, timestamptz\) from public, anon;/);
  assert.match(sql, /revoke all on function public\.rd_apply_mutation\(text, jsonb, text, timestamptz\) from public, anon;/);
});

test('Sub-minute booking timestamps floor cleanly to exact whole minutes and nextAvailable falls back to standard slot', () => {
  const nowMs = istMs('16', '00');
  const bookingWithSeconds = makeBooking({
    id: 'bk-sec',
    stationId: '50-ps5-b',
    stationName: '50 B PS5',
    scheduledStartTime: '2026-12-22T17:14:45+05:30',
    scheduledEndTime: '2026-12-22T18:44:45+05:30',
    status: 'SCHEDULED',
  });
  const constraint = getUpcomingBookingGapConstraint({
    stationIds: ['50-ps5-b'],
    startMs: nowMs,
    bookings: [bookingWithSeconds],
  });
  assert.equal(constraint.latestPermittedEndMs, istMs('17', '09'));
  assert.equal(constraint.maxDurationMinutes, 69);

  const evalBoundary = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: nowMs,
    endMs: constraint.latestPermittedEndMs,
    durationMinutes: constraint.maxDurationMinutes,
    selectedSetups: { '50-ps5-b': 2 },
    sessions: [],
    bookings: [bookingWithSeconds],
    nowMs,
  });
  assert.equal(evalBoundary.valid, true);
  assert.equal(evalBoundary.durationMinutes, 69);
  assert.equal(calculateSetupGamingChargeInr('50-ps5-b', 2, evalBoundary.durationMinutes), 253);

  const evalExceeded = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: nowMs,
    endMs: istMs('17', '10'),
    durationMinutes: 70,
    selectedSetups: { '50-ps5-b': 2 },
    sessions: [],
    bookings: [bookingWithSeconds],
    nowMs,
  });
  assert.equal(evalExceeded.valid, false);
  assert.equal(evalExceeded.suggestedValidEndMs, istMs('17', '09'));
  assert.equal(evalExceeded.suggestedValidDurationMinutes, 69);
  assert.equal(evalExceeded.nextAvailable.valid, true);
  assert.equal(evalExceeded.nextAvailable.startMs, istMs('16', '00'));
  assert.equal(
    Math.round((evalExceeded.nextAvailable.endMs - evalExceeded.nextAvailable.startMs) / 60_000),
    60,
  );
});

