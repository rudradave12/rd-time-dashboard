import assert from 'node:assert/strict';
import {
  evaluateStationOperationalState,
  checkSlotAvailability,
  SETUP_CAPACITY_REGISTRY,
} from '../client/src/utils/availabilityEngine.ts';
import {
  validateRegularDurationMinutes,
  REGULAR_SESSION_DURATION,
  formatClockTime12,
  getOperatingDayLimits,
} from '../client/src/utils/timeFormat.ts';

console.log('================================================================');
console.log('   TASK 12: SHORT-GAP REMOVAL & STRICT 1-HOUR DURATION SUITE    ');
console.log('================================================================\n');

let passedTests = 0;
let failedTests = 0;

function runTest(testId, name, fn) {
  try {
    fn();
    console.log(`  [PASS] Test ${testId}: ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] Test ${testId}: ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

// Fixed anchor day: 2026-09-22 (Tuesday) in Asia/Kolkata
const baseDate = new Date('2026-09-22T00:00:00+05:30');
function timeMs(hours, minutes = 0) {
  const d = new Date(baseDate.getTime());
  d.setHours(hours, minutes, 0, 0);
  return d.getTime();
}

// Mock creators
function makeMockBooking(id, stationId, startH, startM, endH, endM, customer = 'Booking Customer') {
  const start = new Date(timeMs(startH, startM)).toISOString();
  const end = new Date(timeMs(endH, endM)).toISOString();
  return {
    id,
    stationId,
    setupTypeId: 'ps5-50',
    setupTitle: '50" PS5',
    platform: 'PS5',
    playerCount: 1,
    scheduledDate: '2026-09-22',
    scheduledStartTime: start,
    scheduledEndTime: end,
    durationMinutes: Math.round((timeMs(endH, endM) - timeMs(startH, startM)) / 60_000),
    customerName: customer,
    status: 'SCHEDULED',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

async function main() {
  const testStation = '50-ps5-a'; // 50" PS5 (SETUP 1)

  // -------------------------------------------------------------
  // Test 1: Duration validation: Strictly [60, 120, 180, 240, 300] allowed
  // -------------------------------------------------------------
  runTest(1, 'Regular duration strictly accepts [60, 120, 180, 240, 300] minutes', () => {
    assert.deepEqual(REGULAR_SESSION_DURATION.allowedDurations, [60, 120, 180, 240, 300]);
    assert.equal(REGULAR_SESSION_DURATION.stepMinutes, 60);

    for (const d of [60, 120, 180, 240, 300]) {
      const res = validateRegularDurationMinutes(d);
      assert.equal(res.valid, true, `Duration ${d} min should be valid`);
    }
  });

  // -------------------------------------------------------------
  // Test 2: Duration validation: All non-1H increments are rejected
  // -------------------------------------------------------------
  runTest(2, 'Regular duration rejects all 30m steps and partial minutes', () => {
    const invalid = [30, 45, 50, 55, 90, 150, 210, 270, 330, 360, 0, -60];
    for (const d of invalid) {
      const res = validateRegularDurationMinutes(d);
      assert.equal(res.valid, false, `Duration ${d} min must be rejected`);
      assert.match(res.error, /strictly 1, 2, 3, 4, or 5 hours/i);
    }
  });

  // -------------------------------------------------------------
  // Test 3: Upcoming booking leaves 55 min -> 1H request marks UNAVAILABLE (no short gap)
  // -------------------------------------------------------------
  runTest(3, '55-minute gap before upcoming booking marks setup as UNAVAILABLE for 1H request', () => {
    const currentMs = timeMs(13, 5); // 1:05 PM
    const booking = makeMockBooking('bok_1', testStation, 14, 0, 15, 0, 'Rahul'); // 2:00 PM - 3:00 PM (55m gap)

    const state = evaluateStationOperationalState(
      testStation,
      currentMs,
      60, // requested 1 hour
      [],
      [booking],
      undefined,
      currentMs,
      { bookingMode: 'REGULAR' }
    );

    assert.equal(state.isEligibleForRequestedWindow, false, 'Setup must be ineligible for 1H session');
    assert.equal(state.windowStatusBadgeText, 'UNAVAILABLE');
    assert.equal(state.windowStatusKind, 'BOOKED');
    assert.match(state.windowSecondaryNotice, /Next booking/i);
    assert.equal(state.shortGapInfo, undefined, 'shortGapInfo must be completely undefined');
  });

  // -------------------------------------------------------------
  // Test 4: Setup with sufficient gap (e.g. 2 hours free) is AVAILABLE NOW for 1H
  // -------------------------------------------------------------
  runTest(4, 'Setup with sufficient free window before upcoming booking is AVAILABLE NOW', () => {
    const currentMs = timeMs(13, 0); // 1:00 PM
    const booking = makeMockBooking('bok_2', testStation, 15, 0, 16, 0, 'Suresh'); // 3:00 PM - 4:00 PM (2h free)

    const state = evaluateStationOperationalState(
      testStation,
      currentMs,
      60, // requested 1 hour (1:00 PM -> 2:00 PM)
      [],
      [booking],
      undefined,
      currentMs,
      { bookingMode: 'REGULAR' }
    );

    assert.equal(state.isEligibleForRequestedWindow, true, 'Setup must be eligible for 1H session');
    assert.equal(state.windowStatusBadgeText, 'AVAILABLE NOW');
    assert.equal(state.windowStatusKind, 'AVAILABLE');
  });

  // -------------------------------------------------------------
  // Test 5: checkSlotAvailability rejects request that overlaps upcoming booking
  // -------------------------------------------------------------
  runTest(5, 'checkSlotAvailability rejects slot overlapping future booking', () => {
    const currentMs = timeMs(13, 5); // 1:05 PM
    const requestedEndMs = currentMs + 60 * 60_000; // 2:05 PM (overlaps booking starting at 2:00 PM)
    const booking = makeMockBooking('bok_3', testStation, 14, 0, 15, 0, 'Ankit');

    const result = checkSlotAvailability(
      testStation,
      currentMs,
      requestedEndMs,
      [],
      [booking],
      undefined,
      1,
      false,
      currentMs
    );

    assert.equal(result.available, false, 'Must be unavailable due to booking overlap');
  });

  console.log('\n================================================================');
  console.log(`   SUITE COMPLETE: ${passedTests} passed, ${failedTests} failed   `);
  console.log('================================================================\n');

  if (failedTests > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
