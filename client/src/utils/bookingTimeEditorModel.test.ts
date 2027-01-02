import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_STATIONS } from '@rd-dashboard/shared';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  computeTimeRangeProgressMetrics,
  evaluateAllSetupsAvailabilityForBooking,
  evaluateManualBookingSchedule,
  formatBookingDurationReadable,
  from12HourIstParts,
  getAvailableBookingPresetSlots,
  getOperatingBoundsIstFromConfig,
  resolveEndTimeAfterStartChange,
  resolveInitialBookingDurationMinutes,
  snapMinuteTo5Increment,
  to12HourIstParts,
} from './bookingTimeEditorModel';
import { calculateSetupGamingChargeInr } from './bookingsModel';

const DAY_ISO = '2026-12-19';
const istMs = (hh: string, mm: string) => new Date(`${DAY_ISO}T${hh}:${mm}:00+05:30`).getTime();

function makeBooking(overrides: Partial<BookingRecord>): BookingRecord {
  const start = overrides.scheduledStartTime ?? new Date(istMs('11', '00')).toISOString();
  const end = overrides.scheduledEndTime ?? new Date(istMs('12', '00')).toISOString();
  return {
    id: overrides.id ?? 'bk-1',
    stationId: overrides.stationId ?? '50-ps5-a',
    stationName: overrides.stationName ?? '50 A PS5',
    stationLabel: overrides.stationLabel ?? 'A',
    setupTypeId: overrides.setupTypeId ?? '50_ps5',
    setupTitle: overrides.setupTitle ?? '50" PS5',
    platform: overrides.platform ?? 'PS5',
    playerCount: overrides.playerCount ?? 2,
    customerName: overrides.customerName ?? 'Test Player',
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

test('to12HourIstParts and from12HourIstParts handle 12 AM, 12 PM, and 5-minute snapping accurately', () => {
  const midnight = istMs('00', '00');
  assert.deepEqual(to12HourIstParts(midnight), { hour12: 12, minute: 0, period: 'AM' });
  assert.equal(from12HourIstParts(DAY_ISO, 12, 0, 'AM'), midnight);

  const noon = istMs('12', '00');
  assert.deepEqual(to12HourIstParts(noon), { hour12: 12, minute: 0, period: 'PM' });
  assert.equal(from12HourIstParts(DAY_ISO, 12, 0, 'PM'), noon);

  const evening = istMs('19', '35');
  assert.deepEqual(to12HourIstParts(evening), { hour12: 7, minute: 35, period: 'PM' });
  assert.equal(from12HourIstParts(DAY_ISO, 7, 35, 'PM'), evening);

  assert.equal(snapMinuteTo5Increment(0), 0);
  assert.equal(snapMinuteTo5Increment(7), 5);
  assert.equal(snapMinuteTo5Increment(8), 10);
  assert.equal(snapMinuteTo5Increment(59), 55);
});

test('formatBookingDurationReadable renders human-friendly hour and minute phrasing', () => {
  assert.equal(formatBookingDurationReadable(60), '1 hour');
  assert.equal(formatBookingDurationReadable(90), '1 hour 30 minutes');
  assert.equal(formatBookingDurationReadable(120), '2 hours');
  assert.equal(formatBookingDurationReadable(210), '3 hours 30 minutes');
  assert.equal(formatBookingDurationReadable(45), '45 minutes');
});

test('resolveInitialBookingDurationMinutes always enforces at least 60 minutes', () => {
  assert.equal(resolveInitialBookingDurationMinutes(undefined), 60);
  assert.equal(resolveInitialBookingDurationMinutes(null), 60);
  assert.equal(resolveInitialBookingDurationMinutes(30), 60);
  assert.equal(resolveInitialBookingDurationMinutes(45), 60);
  assert.equal(resolveInitialBookingDurationMinutes(90), 90);
  assert.equal(resolveInitialBookingDurationMinutes(180), 180);
});

test('resolveEndTimeAfterStartChange preserves valid duration and shrinks near closing while keeping >= 1 hour', () => {
  const bounds = getOperatingBoundsIstFromConfig(istMs('10', '00'));

  const earlyStart = resolveEndTimeAfterStartChange({
    newStartMs: istMs('14', '00'),
    currentDurationMinutes: 120,
    closeMs: bounds.closeMs,
  });
  assert.equal(earlyStart.durationMinutes, 120);
  assert.equal(earlyStart.endMs, istMs('16', '00'));
  assert.equal(earlyStart.adjustedFromPrevious, false);

  // Moving start to 10:00 PM with previous 2h duration shrinks smoothly to 1h 30m finishing at 11:30 PM close
  const nearClose = resolveEndTimeAfterStartChange({
    newStartMs: istMs('22', '00'),
    currentDurationMinutes: 120,
    closeMs: bounds.closeMs,
  });
  assert.equal(nearClose.durationMinutes, 90);
  assert.equal(nearClose.endMs, istMs('23', '30'));
  assert.equal(nearClose.adjustedFromPrevious, true);

  // Starting 30m before close still projects 1 hour so validation rejects cleanly
  const tooLate = resolveEndTimeAfterStartChange({
    newStartMs: istMs('23', '00'),
    currentDurationMinutes: 120,
    closeMs: bounds.closeMs,
  });
  assert.equal(tooLate.durationMinutes, 60);
  assert.ok(tooLate.endMs > bounds.closeMs);
});

test('evaluateManualBookingSchedule recalculates end time on START edits and duration on END edits', () => {
  const nowMs = istMs('10', '00');
  const startMs = istMs('14', '00');

  const startEdit = evaluateManualBookingSchedule({
    editedField: 'START',
    startMs,
    endMs: istMs('14', '30'),
    durationMinutes: 120,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(startEdit.valid, true);
  assert.equal(startEdit.durationMinutes, 120);
  assert.equal(startEdit.durationLabel, '2 hours');
  assert.equal(startEdit.endMs, istMs('16', '00'));

  const endEdit = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs,
    endMs: istMs('15', '30'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(endEdit.valid, true);
  assert.equal(endEdit.durationMinutes, 90);
  assert.equal(endEdit.durationLabel, '1 hour 30 minutes');

  const longEndEdit = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('10', '00'),
    endMs: istMs('13', '30'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(longEndEdit.valid, true);
  assert.equal(longEndEdit.durationMinutes, 210);
  assert.equal(longEndEdit.durationLabel, '3 hours 30 minutes');
});

test('evaluateManualBookingSchedule rejects < 1 hour, end <= start, past times, closing overrun, and non-30m steps', () => {
  const nowMs = istMs('12', '00');
  const bounds = getOperatingBoundsIstFromConfig(nowMs);

  const reversed = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('15', '00'),
    endMs: istMs('15', '00'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(reversed.valid, false);
  assert.match(reversed.reason ?? '', /after start time/i);

  const underOneHour = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('15', '00'),
    endMs: istMs('15', '45'),
    durationMinutes: 45,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(underOneHour.valid, false);
  assert.match(underOneHour.reason ?? '', /minimum booking duration is 1 hour/i);
  assert.equal(underOneHour.suggestedValidDurationMinutes, 60);
  assert.equal(underOneHour.suggestedValidEndMs, istMs('16', '00'));

  const past = evaluateManualBookingSchedule({
    editedField: 'START',
    startMs: istMs('10', '30'),
    endMs: istMs('11', '30'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(past.valid, false);
  assert.match(past.reason ?? '', /earlier than current/i);

  const afterClose = evaluateManualBookingSchedule({
    editedField: 'START',
    startMs: bounds.closeMs - 30 * 60_000,
    endMs: bounds.closeMs + 30 * 60_000,
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(afterClose.valid, false);
  assert.match(afterClose.reason ?? '', /past closing/i);

  const badStep = evaluateManualBookingSchedule({
    editedField: 'END',
    startMs: istMs('14', '00'),
    endMs: istMs('15', '05'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2 },
    sessions: [],
    bookings: [],
    nowMs,
  });
  assert.equal(badStep.valid, false);
  assert.ok(badStep.suggestedValidEndMs, 'Should suggest nearest valid 30-minute end time');
});

test('evaluateManualBookingSchedule checks conflicts across ALL selected setups and suggests actual Next Available', () => {
  const nowMs = istMs('10', '00');
  const existingBooking = makeBooking({
    id: 'bk-conflict',
    stationId: '50-ps5-b',
    scheduledStartTime: new Date(istMs('10', '00')).toISOString(),
    scheduledEndTime: new Date(istMs('11', '30')).toISOString(),
    durationMinutes: 90,
  });

  const evalRes = evaluateManualBookingSchedule({
    editedField: 'START',
    startMs: istMs('10', '30'),
    endMs: istMs('11', '30'),
    durationMinutes: 60,
    selectedSetups: { '50-ps5-a': 2, '50-ps5-b': 2 },
    sessions: [] as GameSession[],
    bookings: [existingBooking],
    nowMs,
  });

  assert.equal(evalRes.valid, false);
  assert.equal(evalRes.conflictingSetups.length, 1);
  assert.equal(evalRes.conflictingSetups[0].id, '50-ps5-b');
  assert.equal(evalRes.nextAvailable.valid, true);
  assert.ok(evalRes.nextAvailable.startMs >= istMs('11', '30'));
});

test('evaluateAllSetupsAvailabilityForBooking refreshes setup eligibility and estimated pricing reacts to duration changes', () => {
  const nowMs = istMs('10', '00');
  const afternoonBooking = makeBooking({
    id: 'bk-afternoon',
    stationId: '50-ps5-a',
    scheduledStartTime: new Date(istMs('14', '00')).toISOString(),
    scheduledEndTime: new Date(istMs('16', '00')).toISOString(),
    durationMinutes: 120,
  });

  const manualConflictMap = evaluateAllSetupsAvailabilityForBooking({
    stations: INITIAL_STATIONS,
    selectedSetups: {},
    timeMode: 'MANUAL',
    windowStartMs: istMs('14', '30'),
    windowEndMs: istMs('15', '30'),
    durationMinutes: 60,
    sessions: [],
    bookings: [afternoonBooking],
    nowMs,
  });
  assert.equal(manualConflictMap.get('50-ps5-a')?.availableToday, false);
  assert.equal(manualConflictMap.get('50-ps5-a')?.statusLabel, 'Busy in Slot');
  assert.equal(manualConflictMap.get('50-ps5-b')?.availableToday, true);
  assert.equal(manualConflictMap.get('50-ps5-b')?.statusLabel, 'Available');

  const manualFreeMap = evaluateAllSetupsAvailabilityForBooking({
    stations: INITIAL_STATIONS,
    selectedSetups: {},
    timeMode: 'MANUAL',
    windowStartMs: istMs('16', '00'),
    windowEndMs: istMs('17', '30'),
    durationMinutes: 90,
    sessions: [],
    bookings: [afternoonBooking],
    nowMs,
  });
  assert.equal(manualFreeMap.get('50-ps5-a')?.availableToday, true);
  assert.equal(manualFreeMap.get('50-ps5-a')?.statusLabel, 'Available');

  const charge1h = calculateSetupGamingChargeInr('50-ps5-a', 2, 60);
  const charge90m = calculateSetupGamingChargeInr('50-ps5-a', 2, 90);
  assert.ok(charge90m > charge1h, '90m gaming charge must increase dynamically compared to 60m');

  const metrics = computeTimeRangeProgressMetrics(istMs('10', '00'), istMs('12', '30'));
  assert.equal(metrics.durationMinutes, 150);
  assert.ok(metrics.durationRatio > 0.4 && metrics.durationRatio <= 1);
});

test('getAvailableBookingPresetSlots hides conflicting preset times and slots extending past closing', () => {
  const nowMs = istMs('10', '00');
  const existingBooking = makeBooking({
    id: 'bk-block-morning',
    stationId: '50-ps5-a',
    scheduledStartTime: new Date(istMs('10', '30')).toISOString(),
    scheduledEndTime: new Date(istMs('12', '00')).toISOString(),
    durationMinutes: 90,
  });

  const slots = getAvailableBookingPresetSlots({
    selectedSetups: { '50-ps5-a': 2 },
    durationMinutes: 60,
    sessions: [],
    bookings: [existingBooking],
    nowMs,
    maxSlots: 20,
  });

  assert.ok(slots.length > 0);
  for (const slot of slots) {
    const overlapsBlocked =
      slot.startMs < istMs('12', '00') && slot.endMs > istMs('10', '30');
    assert.equal(
      overlapsBlocked,
      false,
      `Preset slot ${slot.startLabel}–${slot.endLabel} must not overlap existing booking 10:30 AM–12:00 PM`,
    );
    assert.ok(slot.endMs <= istMs('23', '30'), 'Preset slot must not exceed closing time');
  }
  assert.equal(slots[0].isEarliest, true);
});

test('20261215190000_rd_pos_delete_bill_admin_and_ack.sql enforces admin guard, trigger flag, real receipt columns, and zero anon access', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261215190000_rd_pos_delete_bill_admin_and_ack.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');

  assert.match(sql, /public\.rd_pos_require_admin\(\)/);
  assert.match(sql, /rd_get_food_menu_role\(\)/);
  assert.match(sql, /set_config\('rd_pos\.allow_permanent_delete',\s*'on',\s*true\)/);
  assert.match(sql, /set_config\('rd_pos\.allow_permanent_delete',\s*'off',\s*true\)/);
  assert.match(sql, /delete from public\.pos_mutation_receipts where entity_id = v_bill\.id;/);
  assert.match(sql, /public\.rd_pos_payload_hash\(p_payload\)/);
  assert.match(sql, /public\.rd_pos_record_mutation_result\(/);
  assert.match(sql, /revoke all on function public\.rd_pos_require_admin\(\) from public, anon;/);
  assert.match(sql, /revoke all on function public\.rd_pos_delete_bill\(jsonb, text, timestamptz\) from public, anon;/);
  assert.doesNotMatch(sql, /response_json|bill_id,\s*response_json/);
});
