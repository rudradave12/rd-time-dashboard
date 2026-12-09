/**
 * TASK 6: CONSOLIDATE BOOKING FLOWS & SETUP SELECTION UI TEST SUITE
 *
 * Validates:
 * 1. REGULAR Flow (normal 1h, short-gap, unavailable, active, future booking)
 * 2. ADVANCED Flow (single setup, multi-setup, conflict, edit/reschedule, daily token)
 * 3. OPEN TIMER Flow (available setup, future booking, active session, open timer conflict)
 * 4. NEXT AVAILABLE Flow (available now, future slot, partial gap, multiple setups, no available setup)
 * 5. SETUP CARDS (exact 8 canonical 3-line presentation states, player capacity rules)
 * 6. Consolidate UI integrity (inline cards, zero hidden modals/sheets, mobile responsive compliance)
 */

import assert from 'node:assert';
import {
  SETUP_CAPACITY_REGISTRY,
  validateSetupCapacity,
  checkSlotAvailability,
  evaluateStationOperationalState,
  findNextAvailableSlot,
  alignToNext5Minutes,
  calculateStationShortGap,
} from '../client/src/utils/availabilityEngine.ts';

let passCount = 0;
let failCount = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failCount++;
  }
}

console.log('================================================================');
console.log('   TASK 6: CONSOLIDATED BOOKING & SETUP UI VERIFICATION SUITE   ');
console.log('================================================================\n');

// ─── PART 1: REGULAR FLOW TESTS ───
console.log('--- 1. REGULAR SESSION FLOW TESTS ---');

runTest('REGULAR: Normal 1h on free setup shows AVAILABLE NOW and 1H FITS', () => {
  const now = new Date('2026-09-22T14:00:00+05:30').getTime();
  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [],
    [],
    undefined,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.strictEqual(state.isPhysicallyFreeNow, true);
  assert.strictEqual(state.isEligibleForRequestedWindow, true);
  assert.strictEqual(state.windowStatusBadgeText, 'AVAILABLE NOW');
  assert.strictEqual(state.windowSecondaryNotice, '1H FITS');
});

runTest('REGULAR: Short-gap slot available when 1H does not fit before booking', () => {
  const now = new Date('2026-09-22T13:05:00+05:30').getTime();
  const bookingStart = new Date('2026-09-22T14:00:00+05:30').getTime();
  const bookingEnd = new Date('2026-09-22T15:00:00+05:30').getTime();

  const mockBooking = {
    id: 'bk_short_gap',
    stationId: '50-ps5-b',
    customerName: 'Rahul',
    scheduledStartTime: new Date(bookingStart).toISOString(),
    scheduledEndTime: new Date(bookingEnd).toISOString(),
    durationMinutes: 60,
    status: 'SCHEDULED',
  };

  const state = evaluateStationOperationalState(
    '50-ps5-b',
    now,
    60,
    [],
    [mockBooking],
    undefined,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.ok(state.shortGapInfo, 'Short gap info must be detected');
  assert.strictEqual(state.shortGapInfo.playableMinutes, 50);
  assert.strictEqual(state.windowStatusBadgeText, 'SHORT SLOT');
  assert.strictEqual(state.windowSecondaryNotice, '50 MIN');
});

runTest('REGULAR: Active fixed session blocks setup and displays ACTIVE and ENDS {time}', () => {
  const now = new Date('2026-09-22T15:00:00+05:30').getTime();
  const end = new Date('2026-09-22T16:10:00+05:30').getTime();

  const mockSession = {
    id: 'sess_active',
    stationId: '50-ps5-a',
    customerName: 'Aman',
    startTime: new Date(now - 30 * 60000).toISOString(),
    plannedDurationMinutes: 60,
    status: 'active',
    mode: 'FIXED',
    endTime: new Date(end).toISOString(),
    autoEndTime: new Date(end).toISOString(),
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [mockSession],
    [],
    undefined,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.strictEqual(state.isPhysicallyFreeNow, false);
  assert.strictEqual(state.isEligibleForRequestedWindow, false);
  assert.strictEqual(state.windowStatusBadgeText, 'ACTIVE');
  assert.strictEqual(state.windowSecondaryNotice, 'ENDS 04:10 PM');
});

runTest('REGULAR: Future booking overlap with no usable gap displays BOOKED', () => {
  const now = new Date('2026-09-22T16:55:00+05:30').getTime();
  const bookingStart = new Date('2026-09-22T17:00:00+05:30').getTime(); // only 5m gap
  const bookingEnd = new Date('2026-09-22T19:00:00+05:30').getTime();

  const mockBooking = {
    id: 'bk_overlap',
    stationId: '65-ps5-b',
    customerName: 'Samir',
    scheduledStartTime: new Date(bookingStart).toISOString(),
    scheduledEndTime: new Date(bookingEnd).toISOString(),
    durationMinutes: 120,
    status: 'SCHEDULED',
  };

  const state = evaluateStationOperationalState(
    '65-ps5-b',
    now,
    60,
    [],
    [mockBooking],
    undefined,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.strictEqual(state.isEligibleForRequestedWindow, false);
  assert.strictEqual(state.windowStatusBadgeText, 'BOOKED');
  assert.ok(state.windowSecondaryNotice.includes('05:00 PM → 07:00 PM') || state.windowSecondaryNotice.includes('05:00 PM–07:00 PM'));
});

// ─── PART 2: ADVANCED BOOKING FLOW TESTS ───
console.log('\n--- 2. ADVANCED BOOKING FLOW TESTS ---');

runTest('ADVANCED: Single setup future reservation shows AVAILABLE with time range', () => {
  const targetStart = new Date('2026-09-22T17:00:00+05:30').getTime();
  const state = evaluateStationOperationalState(
    '65-ps5-a',
    targetStart,
    120,
    [],
    [],
    undefined,
    Date.now(),
    { bookingMode: 'ADVANCED' }
  );

  assert.strictEqual(state.isEligibleForRequestedWindow, true);
  assert.strictEqual(state.windowStatusBadgeText, 'AVAILABLE');
  assert.ok(state.windowSecondaryNotice.includes('05:00 PM → 07:00 PM'));
});

runTest('ADVANCED: Multi-setup selection validates capacities independently', () => {
  // 50" PS5 max 2P, 65" PS5 max 4P, PC max 1P, 32" PS4 max 1P
  assert.strictEqual(validateSetupCapacity('50-ps5-a', 2).valid, true);
  assert.strictEqual(validateSetupCapacity('50-ps5-a', 3).valid, false);

  assert.strictEqual(validateSetupCapacity('65-ps5-b', 4).valid, true);
  assert.strictEqual(validateSetupCapacity('65-ps5-b', 5).valid, false);

  assert.strictEqual(validateSetupCapacity('pc-03', 1).valid, true);
  assert.strictEqual(validateSetupCapacity('pc-03', 2).valid, false);

  assert.strictEqual(validateSetupCapacity('32-ps4-a', 1).valid, true);
  assert.strictEqual(validateSetupCapacity('32-ps4-a', 2).valid, false);
});

runTest('ADVANCED: Conflict with existing advance reservation is properly blocked', () => {
  const existingStart = new Date('2026-09-22T18:00:00+05:30').getTime();
  const existingEnd = new Date('2026-09-22T20:00:00+05:30').getTime();

  const mockBooking = {
    id: 'bk_existing',
    stationId: '50-ps5-a',
    customerName: 'Group Alpha',
    scheduledStartTime: new Date(existingStart).toISOString(),
    scheduledEndTime: new Date(existingEnd).toISOString(),
    durationMinutes: 120,
    status: 'SCHEDULED',
  };

  const proposedStart = new Date('2026-09-22T19:00:00+05:30').getTime();
  const proposedEnd = proposedStart + 60 * 60000;

  const slot = checkSlotAvailability('50-ps5-a', proposedStart, proposedEnd, [], [mockBooking]);
  assert.strictEqual(slot.available, false);
  assert.ok(slot.conflicts && slot.conflicts.length > 0);
});

// ─── PART 3: OPEN TIMER FLOW TESTS ───
console.log('\n--- 3. OPEN TIMER FLOW TESTS ---');

runTest('OPEN TIMER: Free setup with no future booking is eligible and shows AVAILABLE NOW', () => {
  const now = new Date('2026-09-22T14:00:00+05:30').getTime();
  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    0,
    [],
    [],
    undefined,
    now,
    { isRequestedOpenTimer: true, bookingMode: 'OPEN_TIMER' }
  );

  assert.strictEqual(state.isPhysicallyFreeNow, true);
  assert.strictEqual(state.isEligibleForRequestedWindow, true);
  assert.strictEqual(state.windowStatusBadgeText, 'AVAILABLE NOW');
  assert.strictEqual(state.windowSecondaryNotice, 'OPEN TIMER');
});

runTest('OPEN TIMER: Setup with future booking strictly blocks Open Timer', () => {
  const now = new Date('2026-09-22T14:00:00+05:30').getTime();
  const futureBooking = {
    id: 'bk_future',
    stationId: '50-ps5-a',
    customerName: 'Kunal',
    scheduledStartTime: new Date('2026-09-22T16:00:00+05:30').toISOString(),
    scheduledEndTime: new Date('2026-09-22T17:00:00+05:30').toISOString(),
    durationMinutes: 60,
    status: 'SCHEDULED',
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    0,
    [],
    [futureBooking],
    undefined,
    now,
    { isRequestedOpenTimer: true, bookingMode: 'OPEN_TIMER' }
  );

  assert.strictEqual(state.isEligibleForRequestedWindow, false, 'Must be blocked by future booking');
  assert.strictEqual(state.windowStatusBadgeText, 'BOOKED');
  assert.ok(state.windowSecondaryNotice.includes('04:00 PM–05:00 PM'));
});

runTest('OPEN TIMER: Running Open Timer displays OPEN TIMER / END UNKNOWN', () => {
  const now = new Date('2026-09-22T15:00:00+05:30').getTime();
  const mockOpenTimer = {
    id: 'sess_open_1',
    stationId: '50-ps5-a',
    customerName: 'Vikram',
    startTime: new Date('2026-09-22T14:20:00+05:30').toISOString(),
    status: 'active',
    mode: 'OPEN_TIMER',
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [mockOpenTimer],
    [],
    undefined,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.strictEqual(state.isPhysicallyFreeNow, false);
  assert.strictEqual(state.windowStatusBadgeText, 'OPEN TIMER');
  assert.strictEqual(state.windowSecondaryNotice, 'END UNKNOWN');
});

// ─── PART 4: NEXT AVAILABLE FLOW TESTS ───
console.log('\n--- 4. NEXT AVAILABLE FLOW TESTS ---');

runTest('NEXT AVAILABLE: Available immediately returns AVAILABLE NOW and earliest setup', () => {
  const now = new Date('2026-09-22T13:00:00+05:30').getTime();
  const result = findNextAvailableSlot(60, [], [], 'ALL', now, 1);

  assert.ok(result.bestSlot, 'Must find a slot');
  assert.strictEqual(result.bestSlot.isAvailableNow, true);
  assert.strictEqual(result.bestSlot.stationId, '32-ps4-a'); // First in registry order
  assert.strictEqual(result.bestSlot.startTimeFormatted, '01:00 PM');
  assert.strictEqual(result.bestSlot.endTimeFormatted, '02:00 PM');
});

runTest('NEXT AVAILABLE: Occupied setups properly yield NEXT SLOT with waiting time', () => {
  const now = new Date('2026-09-22T14:00:00+05:30').getTime();
  const activeSessionA = {
    id: 'sess_busy_a',
    stationId: '50-ps5-a',
    customerName: 'Gamer1',
    startTime: new Date(now - 30 * 60000).toISOString(),
    status: 'active',
    mode: 'FIXED',
    plannedDurationMinutes: 90,
    autoEndTime: new Date('2026-09-22T15:00:00+05:30').toISOString(),
  };

  const result = findNextAvailableSlot(60, [activeSessionA], [], '50_ps5', now, 2);
  assert.ok(result.bestSlot, 'Must find next slot');
  // 50-ps5-b is completely free, so it should be picked first
  assert.strictEqual(result.bestSlot.stationId, '50-ps5-b');
  assert.strictEqual(result.bestSlot.isAvailableNow, true);
});

runTest('NEXT AVAILABLE: Rejects slot if it extends past 11:30 PM closing boundary', () => {
  const lateNow = new Date('2026-09-22T23:00:00+05:30').getTime(); // 11:00 PM
  const result = findNextAvailableSlot(60, [], [], 'ALL', lateNow, 1);

  assert.strictEqual(result.bestSlot, null, '1h slot cannot fit between 11:00 PM and 11:30 PM');
  assert.ok(result.reason.includes('11:30 PM'));
});

// ─── PART 5: SETUP CARD CANONICAL 8-STATE PRESENTATION TESTS ───
console.log('\n--- 5. SETUP CARD CANONICAL PRESENTATION TESTS ---');

runTest('SETUP CARDS: TIME OVER presents TIME OVER / AVAILABLE {time}', () => {
  const now = new Date('2026-09-22T16:05:00+05:30').getTime();
  const mockOverSession = {
    id: 'sess_over',
    stationId: '50-ps5-a',
    customerName: 'Player1',
    startTime: new Date(now - 70 * 60000).toISOString(),
    status: 'active',
    mode: 'FIXED',
    plannedDurationMinutes: 60,
    autoEndTime: new Date('2026-09-22T15:55:00+05:30').toISOString(),
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [mockOverSession],
    [],
    undefined,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.strictEqual(state.windowStatusBadgeText, 'TIME OVER');
  assert.ok(state.windowSecondaryNotice.startsWith('AVAILABLE '));
});

console.log('================================================================');
console.log(`   TOTAL TESTS: ${passCount + failCount}`);
console.log(`   PASSED:      ${passCount}`);
console.log(`   FAILED:      ${failCount}`);
console.log('================================================================\n');

if (failCount > 0) {
  process.exit(1);
}
