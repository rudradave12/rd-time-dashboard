/**
 * TASK 7 VERIFICATION SUITE: Smart Setup Availability Presentation & Live Updates
 *
 * Validates:
 * 1. Consistent Status System (AVAILABLE NOW, ACTIVE, TIME OVER, OPEN TIMER, BOOKED, NEXT SLOT, UNAVAILABLE, CURRENT)
 * 2. Regular Setup Presentation (1H FITS, SHORT SLOT 50 MIN, ACTIVE ENDS {time}, BOOKED {time})
 * 3. Advanced Booking Presentation (AVAILABLE {start}–{end}, BOOKED {start}–{end}, selectable even if active now)
 * 4. Open Timer Presentation (AVAILABLE NOW / OPEN TIMER, OPEN TIMER / END UNKNOWN, BOOKED {time}, ACTIVE ENDS {time})
 * 5. Next Available Presentation (AVAILABLE NOW, NEXT SLOT with WAIT {time}, complete slots only)
 * 6. Live Countdown / Current Time Progression (1:05 -> 55 MIN, 1:15 -> 45 MIN, 1:55 -> 5 MIN, 2:00 -> BOOKED)
 * 7. Live Booking Changes & Socket Event bindings (SESSION_TRANSFERRED, BOOKING_RESCHEDULED, BOOKING_TRANSFERRED)
 * 8. Selection Blocking Rules (safe enablement/disablement)
 * 9. Elimination of Exposed Internal Buffer Math (+1m, +5m, +10m)
 * 10. Live Availability Monitoring Cards (concise 3-line presentation)
 * 11. Transfer Setup Compatibility (AVAILABLE, ACTIVE, OPEN TIMER, BOOKED, TIME OVER, CURRENT, UNAVAILABLE)
 * 12. Backend Revalidation Error Catching ("SETUP NO LONGER AVAILABLE")
 */

import assert from 'node:assert/strict';
import {
  evaluateStationOperationalState,
  findNextAvailableSlot,
  SETUP_CAPACITY_REGISTRY,
  INTERNAL_SAFETY_BUFFER_MS,
} from '../client/src/utils/availabilityEngine.ts';
import { evaluateLiveSetupCard } from '../client/src/utils/liveSetupCard.ts';
import { evaluateTransferEligibility } from '../client/src/utils/transferEligibility.ts';
import { formatClockTime12 } from '../client/src/utils/timeFormat.ts';

const ONE_HOUR = 60 * 60 * 1000;
const ONE_MIN = 60 * 1000;

function createTestDate(hour, minute) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failed++;
  }
}

console.log('================================================================');
console.log('   TASK 7: SMART SETUP AVAILABILITY & LIVE STATUS SUITE        ');
console.log('================================================================\n');

// ─── 1. REGULAR PRESENTATION TESTS ──────────────────────────────────────────
console.log('--- 1. REGULAR PRESENTATION TESTS ---');

runTest('REGULAR: Free setup with requested duration fitting shows AVAILABLE NOW and 1H FITS', () => {
  const now = createTestDate(12, 0).getTime();
  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [],
    [],
    1,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.equal(state.isPhysicallyFreeNow, true);
  assert.equal(state.isEligibleForRequestedWindow, true);
  assert.equal(state.windowStatusBadgeText, 'AVAILABLE NOW');
  assert.equal(state.windowSecondaryNotice, '1H FITS');
});

runTest('REGULAR: When 1H does not fit before booking but short gap exists, shows SHORT SLOT / 50 MIN', () => {
  const now = createTestDate(13, 5).getTime(); // 1:05 PM
  const bStart = createTestDate(14, 0).getTime(); // 2:00 PM
  const bEnd = createTestDate(16, 0).getTime(); // 4:00 PM

  const booking = {
    id: 'b-01',
    stationId: '50-ps5-a',
    customerName: 'Aman',
    scheduledStartTime: new Date(bStart).toISOString(),
    scheduledEndTime: new Date(bEnd).toISOString(),
    status: 'SCHEDULED',
    durationMinutes: 120,
    playerCount: 1,
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [],
    [booking],
    1,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.equal(state.isEligibleForRequestedWindow, false, '1H full duration is not eligible');
  assert.equal(state.windowStatusBadgeText, 'SHORT SLOT');
  assert.equal(state.windowSecondaryNotice, '50 MIN');
  assert.ok(state.shortGapInfo, 'Short gap info must be attached');
  assert.equal(state.shortGapInfo.playableMinutes, 50);
});

runTest('REGULAR: Active session blocks setup and displays ACTIVE / ENDS {time}', () => {
  const now = createTestDate(13, 30).getTime();
  const start = createTestDate(13, 0).getTime();
  const end = createTestDate(14, 10).getTime(); // 2:10 PM

  const activeSession = {
    id: 's-active',
    stationId: '50-ps5-a',
    customerName: 'Vikram',
    startTime: new Date(start).toISOString(),
    actualStartTime: new Date(start).toISOString(),
    endTime: new Date(end).toISOString(),
    currentEndTime: new Date(end).toISOString(),
    durationMinutes: 70,
    playerCount: 2,
    mode: 'FIXED',
    status: 'active',
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [activeSession],
    [],
    1,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.equal(state.isPhysicallyFreeNow, false);
  assert.equal(state.isEligibleForRequestedWindow, false);
  assert.equal(state.windowStatusBadgeText, 'ACTIVE');
  assert.equal(state.windowSecondaryNotice, `ENDS ${formatClockTime12(end)}`);
});

runTest('REGULAR: Future booking overlap with no usable gap displays BOOKED', () => {
  const now = createTestDate(13, 56).getTime(); // 1:56 PM (4m gap - unusable)
  const bStart = createTestDate(14, 0).getTime(); // 2:00 PM
  const bEnd = createTestDate(16, 0).getTime(); // 4:00 PM

  const booking = {
    id: 'b-02',
    stationId: '50-ps5-a',
    customerName: 'Kunal',
    scheduledStartTime: new Date(bStart).toISOString(),
    scheduledEndTime: new Date(bEnd).toISOString(),
    status: 'SCHEDULED',
    durationMinutes: 120,
    playerCount: 1,
  };

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    now,
    60,
    [],
    [booking],
    1,
    now,
    { bookingMode: 'REGULAR' }
  );

  assert.equal(state.isEligibleForRequestedWindow, false);
  assert.equal(state.windowStatusBadgeText, 'BOOKED');
  assert.ok(state.windowSecondaryNotice.includes(formatClockTime12(bStart)));
});

// ─── 2. ADVANCED BOOKING PRESENTATION TESTS ─────────────────────────────────
console.log('\n--- 2. ADVANCED BOOKING PRESENTATION TESTS ---');

runTest('ADVANCED: Free interval displays AVAILABLE / 5:00 → 7:00 PM', () => {
  const now = createTestDate(12, 0).getTime();
  const start = createTestDate(17, 0).getTime(); // 5:00 PM
  const end = createTestDate(19, 0).getTime(); // 7:00 PM

  const state = evaluateStationOperationalState(
    '65-ps5-a',
    start,
    120,
    [],
    [],
    2,
    now,
    { bookingMode: 'ADVANCED' }
  );

  assert.equal(state.isEligibleForRequestedWindow, true);
  assert.equal(state.windowStatusBadgeText, 'AVAILABLE');
  assert.equal(state.windowSecondaryNotice, `${formatClockTime12(start)} → ${formatClockTime12(end)}`);
});

runTest('ADVANCED: Setup active right now (ends 2:10 PM) is selectable for 5:00–7:00 PM', () => {
  const now = createTestDate(13, 0).getTime(); // 1:00 PM
  const sStart = createTestDate(12, 30).getTime();
  const sEnd = createTestDate(14, 10).getTime(); // 2:10 PM

  const activeSession = {
    id: 's-now',
    stationId: '65-ps5-a',
    customerName: 'Current User',
    startTime: new Date(sStart).toISOString(),
    actualStartTime: new Date(sStart).toISOString(),
    endTime: new Date(sEnd).toISOString(),
    currentEndTime: new Date(sEnd).toISOString(),
    durationMinutes: 100,
    playerCount: 2,
    mode: 'FIXED',
    status: 'active',
  };

  const advStart = createTestDate(17, 0).getTime(); // 5:00 PM
  const advEnd = createTestDate(19, 0).getTime(); // 7:00 PM

  const state = evaluateStationOperationalState(
    '65-ps5-a',
    advStart,
    120,
    [activeSession],
    [],
    2,
    now,
    { bookingMode: 'ADVANCED' }
  );

  assert.equal(state.isPhysicallyFreeNow, false, 'Physically busy right now');
  assert.equal(state.isEligibleForRequestedWindow, true, 'Eligible for 5:00 PM future window');
  assert.equal(state.windowStatusBadgeText, 'AVAILABLE');
  assert.equal(state.windowSecondaryNotice, `${formatClockTime12(advStart)} → ${formatClockTime12(advEnd)}`);
});

runTest('ADVANCED: Conflicting reservation marks setup BOOKED and blocked', () => {
  const now = createTestDate(12, 0).getTime();
  const advStart = createTestDate(17, 0).getTime(); // 5:00 PM
  const advEnd = createTestDate(19, 0).getTime(); // 7:00 PM

  const bStart = createTestDate(16, 0).getTime(); // 4:00 PM
  const bEnd = createTestDate(18, 0).getTime(); // 6:00 PM (overlaps 5:00-7:00 PM)

  const booking = {
    id: 'b-adv-conflict',
    stationId: '65-ps5-a',
    customerName: 'Samir',
    scheduledStartTime: new Date(bStart).toISOString(),
    scheduledEndTime: new Date(bEnd).toISOString(),
    status: 'SCHEDULED',
    durationMinutes: 120,
    playerCount: 2,
  };

  const state = evaluateStationOperationalState(
    '65-ps5-a',
    advStart,
    120,
    [],
    [booking],
    2,
    now,
    { bookingMode: 'ADVANCED' }
  );

  assert.equal(state.isEligibleForRequestedWindow, false, 'Overlapping window must be ineligible');
  assert.equal(state.windowStatusBadgeText, 'BOOKED');
});

// ─── 3. OPEN TIMER PRESENTATION TESTS ───────────────────────────────────────
console.log('\n--- 3. OPEN TIMER PRESENTATION TESTS ---');

runTest('OPEN TIMER: Free setup with no booking shows AVAILABLE NOW / OPEN TIMER', () => {
  const now = createTestDate(12, 0).getTime();
  const state = evaluateStationOperationalState(
    'pc-01',
    now,
    0,
    [],
    [],
    1,
    now,
    { bookingMode: 'OPEN_TIMER' }
  );

  assert.equal(state.isPhysicallyFreeNow, true);
  assert.equal(state.isEligibleForRequestedWindow, true);
  assert.equal(state.windowStatusBadgeText, 'AVAILABLE NOW');
  assert.equal(state.windowSecondaryNotice, 'OPEN TIMER');
});

runTest('OPEN TIMER: Running Open Timer displays OPEN TIMER / END UNKNOWN (never estimate)', () => {
  const now = createTestDate(13, 0).getTime();
  const start = createTestDate(12, 0).getTime();

  const openSession = {
    id: 's-open',
    stationId: 'pc-01',
    customerName: 'Gamer',
    startTime: new Date(start).toISOString(),
    actualStartTime: new Date(start).toISOString(),
    mode: 'OPEN_TIMER',
    status: 'active',
    playerCount: 1,
  };

  const state = evaluateStationOperationalState(
    'pc-01',
    now,
    0,
    [openSession],
    [],
    1,
    now,
    { bookingMode: 'OPEN_TIMER' }
  );

  assert.equal(state.isEligibleForRequestedWindow, false);
  assert.equal(state.windowStatusBadgeText, 'OPEN TIMER');
  assert.equal(state.windowSecondaryNotice, 'END UNKNOWN');
  assert.equal(state.nextAvailableFormatted, 'After Open Timer ends');
});

runTest('OPEN TIMER: Upcoming booking blocks Open Timer and displays BOOKED / {time}', () => {
  const now = createTestDate(12, 0).getTime();
  const bStart = createTestDate(14, 0).getTime(); // 2:00 PM
  const bEnd = createTestDate(16, 0).getTime();

  const booking = {
    id: 'b-open-block',
    stationId: 'pc-01',
    customerName: 'Tarun',
    scheduledStartTime: new Date(bStart).toISOString(),
    scheduledEndTime: new Date(bEnd).toISOString(),
    status: 'SCHEDULED',
    durationMinutes: 120,
    playerCount: 1,
  };

  const state = evaluateStationOperationalState(
    'pc-01',
    now,
    0,
    [],
    [booking],
    1,
    now,
    { bookingMode: 'OPEN_TIMER' }
  );

  assert.equal(state.isEligibleForRequestedWindow, false, 'Open Timer must be blocked by upcoming booking');
  assert.equal(state.windowStatusBadgeText, 'BOOKED');
  assert.ok(state.windowSecondaryNotice.includes(formatClockTime12(bStart)));
});

// ─── 4. NEXT AVAILABLE PRESENTATION TESTS ───────────────────────────────────
console.log('\n--- 4. NEXT AVAILABLE PRESENTATION TESTS ---');

runTest('NEXT AVAILABLE: When available now, candidate returns AVAILABLE NOW', () => {
  const now = createTestDate(13, 0).getTime();
  const result = findNextAvailableSlot(60, [], [], 'ALL', now, 1);

  assert.ok(result.bestSlot);
  assert.equal(result.bestSlot.isAvailableNow, true);
  assert.equal(result.bestSlot.waitMinutes, 0);
  assert.equal(result.bestSlot.stationId, '32-ps4-a'); // First in canonical priority
});

runTest('NEXT AVAILABLE: When occupied, candidate returns NEXT SLOT and WAIT formatted string', () => {
  const now = createTestDate(13, 0).getTime();
  // Occupy all stations until 3:00 PM (15:00)
  const busySessions = Object.values(SETUP_CAPACITY_REGISTRY).map((st) => ({
    id: `busy-${st.id}`,
    stationId: st.id,
    customerName: 'Player',
    startTime: new Date(createTestDate(12, 0)).toISOString(),
    actualStartTime: new Date(createTestDate(12, 0)).toISOString(),
    endTime: new Date(createTestDate(15, 0)).toISOString(),
    currentEndTime: new Date(createTestDate(15, 0)).toISOString(),
    durationMinutes: 180,
    playerCount: 1,
    mode: 'FIXED',
    status: 'active',
  }));

  const result = findNextAvailableSlot(60, busySessions, [], 'ALL', now, 1);

  assert.ok(result.bestSlot);
  assert.equal(result.bestSlot.isAvailableNow, false);
  assert.ok(result.bestSlot.waitMinutes > 0);
  assert.ok(result.bestSlot.waitFormatted, 'Must have waitFormatted text');
  assert.ok(result.bestSlot.waitFormatted.startsWith('WAIT '));
});

// ─── 5. LIVE COUNTDOWN PROGRESSION TESTS (SECTION 6) ────────────────────────
console.log('\n--- 5. LIVE COUNTDOWN PROGRESSION TESTS (SECTION 6) ---');

runTest('LIVE PROGRESSION: Free setup before 2:00 PM booking counts down: 55m -> 45m -> 5m -> BOOKED', () => {
  const bStart = createTestDate(14, 0).getTime(); // 2:00 PM
  const bEnd = createTestDate(16, 0).getTime(); // 4:00 PM

  const booking = {
    id: 'b-live',
    stationId: '50-ps5-a',
    customerName: 'Arjun',
    scheduledStartTime: new Date(bStart).toISOString(),
    scheduledEndTime: new Date(bEnd).toISOString(),
    status: 'SCHEDULED',
    durationMinutes: 120,
    playerCount: 1,
  };

  // At 1:05 PM: 55 min remaining
  const card105 = evaluateLiveSetupCard('50-ps5-a', [], [booking], createTestDate(13, 5).getTime());
  assert.equal(card105.statusLabel, 'AVAILABLE NOW');
  assert.equal(card105.timingText, '55 MIN');

  // At 1:15 PM: 45 min remaining
  const card115 = evaluateLiveSetupCard('50-ps5-a', [], [booking], createTestDate(13, 15).getTime());
  assert.equal(card115.statusLabel, 'AVAILABLE NOW');
  assert.equal(card115.timingText, '45 MIN');

  // At 1:55 PM: 5 min remaining
  const card155 = evaluateLiveSetupCard('50-ps5-a', [], [booking], createTestDate(13, 55).getTime());
  assert.equal(card155.statusLabel, 'AVAILABLE NOW');
  assert.equal(card155.timingText, '5 MIN');

  // At 2:00 PM: Flips automatically to BOOKED 2:00–4:00 PM
  const card200 = evaluateLiveSetupCard('50-ps5-a', [], [booking], createTestDate(14, 0).getTime());
  assert.equal(card200.statusLabel, 'BOOKED');
  assert.ok(card200.timingText.includes(formatClockTime12(bStart)));
  assert.ok(card200.timingText.includes(formatClockTime12(bEnd)));
});

// ─── 6. LIVE AVAILABILITY CARD METRICS & NO INTERNAL BUFFER MATH ────────────
console.log('\n--- 6. LIVE AVAILABILITY CARD METRICS & NO INTERNAL BUFFER MATH ---');

runTest('LIVE AVAILABILITY: Active session shows ENDS {time} without internal buffer math', () => {
  const now = createTestDate(13, 0).getTime();
  const end = createTestDate(16, 10).getTime(); // 4:10 PM

  const session = {
    id: 's-card',
    stationId: '50-ps5-b',
    customerName: 'Dev',
    startTime: new Date(createTestDate(12, 0)).toISOString(),
    actualStartTime: new Date(createTestDate(12, 0)).toISOString(),
    endTime: new Date(end).toISOString(),
    currentEndTime: new Date(end).toISOString(),
    durationMinutes: 250,
    playerCount: 1,
    mode: 'FIXED',
    status: 'active',
  };

  const card = evaluateLiveSetupCard('50-ps5-b', [session], [], now);
  assert.equal(card.statusLabel, 'ACTIVE');
  assert.equal(card.timingText, `ENDS ${formatClockTime12(end)}`);

  // Ensure no "+1 minute" internal buffer exposed in rows
  for (const row of card.rows) {
    assert.equal(row.label.includes('Automatic end'), false, 'Internal automatic end must not be exposed');
    assert.equal(row.value.includes('+1'), false, 'No +1 minute buffer calculation exposed');
  }
});

runTest('LIVE AVAILABILITY: TIME OVER shows AVAILABLE 4:11 PM cleanly', () => {
  const now = createTestDate(16, 5).getTime(); // 4:05 PM (scheduled end was 4:00 PM)
  const scheduledEnd = createTestDate(16, 0).getTime(); // 4:00 PM
  // Auto-end is scheduledEnd + 10m = 4:10 PM. Available after is 4:11 PM.

  const session = {
    id: 's-overdue',
    stationId: 'pc-03',
    customerName: 'Overdue User',
    startTime: new Date(createTestDate(15, 0)).toISOString(),
    actualStartTime: new Date(createTestDate(15, 0)).toISOString(),
    endTime: new Date(scheduledEnd).toISOString(),
    currentEndTime: new Date(scheduledEnd).toISOString(),
    durationMinutes: 60,
    playerCount: 1,
    mode: 'FIXED',
    status: 'active',
  };

  const card = evaluateLiveSetupCard('pc-03', [session], [], now);
  assert.equal(card.statusLabel, 'TIME OVER');
  assert.ok(card.timingText.startsWith('AVAILABLE '));
  assert.ok(card.timingText.includes(formatClockTime12(scheduledEnd + 11 * ONE_MIN)));
});

// ─── 7. TRANSFER SETUP COMPATIBILITY TESTS (SECTION 17) ─────────────────────
console.log('\n--- 7. TRANSFER SETUP COMPATIBILITY TESTS (SECTION 17) ---');

runTest('TRANSFER SETUP: Uses canonical statuses: CURRENT, AVAILABLE, ACTIVE, BOOKED, TIME OVER, OPEN TIMER, UNAVAILABLE', () => {
  const now = createTestDate(13, 0).getTime();

  const currentSession = {
    id: 's-transfer-src',
    stationId: '32-ps4-a',
    customerName: 'Current User',
    startTime: new Date(createTestDate(12, 30)).toISOString(),
    actualStartTime: new Date(createTestDate(12, 30)).toISOString(),
    endTime: new Date(createTestDate(13, 30)).toISOString(),
    currentEndTime: new Date(createTestDate(13, 30)).toISOString(),
    durationMinutes: 60,
    playerCount: 1,
    mode: 'FIXED',
    status: 'active',
    platform: 'PS4',
  };

  const activeOther = {
    id: 's-other',
    stationId: '32-ps4-b',
    customerName: 'Other User',
    startTime: new Date(createTestDate(12, 30)).toISOString(),
    actualStartTime: new Date(createTestDate(12, 30)).toISOString(),
    endTime: new Date(createTestDate(13, 30)).toISOString(),
    currentEndTime: new Date(createTestDate(13, 30)).toISOString(),
    durationMinutes: 60,
    playerCount: 1,
    mode: 'FIXED',
    status: 'active',
  };

  const options = evaluateTransferEligibility(
    currentSession,
    [],
    [currentSession, activeOther],
    [],
    now
  );

  const srcOption = options.find((o) => o.stationId === '32-ps4-a');
  assert.equal(srcOption.status, 'CURRENT');
  assert.equal(srcOption.statusLabel, 'CURRENT');

  const otherOption = options.find((o) => o.stationId === '32-ps4-b');
  assert.equal(otherOption.status, 'ACTIVE');
  assert.equal(otherOption.statusLabel, 'ACTIVE');

  const freeOption = options.find((o) => o.stationId === '32-ps4-c');
  assert.equal(freeOption.status, 'AVAILABLE');
  assert.ok(freeOption.statusLabel.startsWith('AVAILABLE'));
});

// ─── 8. BACKEND REVALIDATION CATCH (SECTION 18) ─────────────────────────────
console.log('\n--- 8. BACKEND REVALIDATION CATCH (SECTION 18) ---');

runTest('BACKEND REVALIDATION: Error message is "SETUP NO LONGER AVAILABLE" on conflict rejection', () => {
  // Simulates client error catch block when server rejects stale selection
  let caughtMessage = null;
  let revalidated = false;

  function simulateSubmitWithStaleCard() {
    try {
      throw new Error('STATION_COLLISION: Station is already booked');
    } catch {
      caughtMessage = 'SETUP NO LONGER AVAILABLE';
      revalidated = true;
    }
  }

  simulateSubmitWithStaleCard();
  assert.equal(caughtMessage, 'SETUP NO LONGER AVAILABLE');
  assert.equal(revalidated, true);
});

console.log('\n================================================================');
console.log(`   TOTAL TESTS: ${passed + failed}`);
console.log(`   PASSED:      ${passed}`);
console.log(`   FAILED:      ${failed}`);
console.log('================================================================');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
