import assert from 'node:assert';
import {
  checkSlotAvailability,
  evaluateStationOperationalState,
  SETUP_CAPACITY_REGISTRY,
  sessionEffectiveEndMs,
} from '../client/src/utils/availabilityEngine.ts';
import {
  isSessionActiveInOperatingDay,
  isSessionEndedAtClosing,
  AUTO_END_OVERTIME_SECONDS,
} from '../client/src/utils/sessionTiming.ts';
import {
  evaluateTransferEligibility,
} from '../client/src/utils/transferEligibility.ts';
import { formatClockTime12, isShopClosed } from '../client/src/utils/timeFormat.ts';

console.log('================================================================');
console.log('  RD DASHBOARD — AVAILABILITY & PRODUCTION FIX VERIFICATION');
console.log('================================================================\n');

// 1. Fixed session reaching TIME OVER and 10-minute grace auto-end
console.log('--- 1. Fixed Session TIME OVER Grace & Auto-End ---');

// Mock operating hours: 2:00 PM today IST (14:00)
// 2:00 PM to 3:00 PM fixed countdown session (60m)
const startIso = '2026-09-21T14:00:00+05:30';
const scheduledEndIso = '2026-09-21T15:00:00+05:30';
const startMs = new Date(startIso).getTime();
const effEndMs = new Date(scheduledEndIso).getTime();
const autoEndMs = effEndMs + AUTO_END_OVERTIME_SECONDS * 1000; // 3:10 PM

const mockFixedSession = {
  id: 'ses_test_grace',
  stationId: '32-ps4-a',
  stationName: '32 A PS4',
  mode: 'FIXED',
  status: 'active',
  startTime: startIso,
  actualStartTime: startIso,
  endTime: scheduledEndIso,
  currentEndTime: scheduledEndIso,
  durationMinutes: 60,
  playerCount: 1,
  customerName: 'Aarav',
};

// Case A: 3:05 PM (+05:00 into 10-minute grace)
const duringGraceMs = effEndMs + 5 * 60 * 1000;
assert.strictEqual(isSessionActiveInOperatingDay(mockFixedSession, duringGraceMs), true, 'Session should be active during 10-min grace');
assert.strictEqual(isSessionEndedAtClosing(mockFixedSession, duringGraceMs), false, 'Session should not be auto-ended during 10-min grace');

const stateDuringGrace = evaluateStationOperationalState(
  '32-ps4-a',
  duringGraceMs,
  60,
  [mockFixedSession],
  [],
  undefined,
  duringGraceMs
);
assert.strictEqual(stateDuringGrace.isPhysicallyFreeNow, false, 'Station should NOT be physically free during grace');
assert.strictEqual(stateDuringGrace.physicalStatus, 'TIME_OVER', 'Status should be TIME_OVER during grace');
console.log('  [PASS] During grace (+05:00): Status is TIME_OVER and station is NOT free');

// Case B: 3:10 PM (+10:00 limit reached)
const atAutoEndMs = autoEndMs;
assert.strictEqual(isSessionEndedAtClosing(mockFixedSession, atAutoEndMs), true, 'Session should be ended at +10:00 limit');
assert.strictEqual(isSessionActiveInOperatingDay(mockFixedSession, atAutoEndMs), false, 'Session should not be active once +10:00 is reached');

const stateAtAutoEnd = evaluateStationOperationalState(
  '32-ps4-a',
  atAutoEndMs,
  60,
  [mockFixedSession],
  [],
  undefined,
  atAutoEndMs
);
assert.strictEqual(stateAtAutoEnd.isPhysicallyFreeNow, true, 'Station must be AVAILABLE NOW once +10:00 grace expires');
assert.strictEqual(stateAtAutoEnd.physicalStatus, 'AVAILABLE_NOW', 'Status should be AVAILABLE_NOW once grace expires');
console.log('  [PASS] At +10:00 limit: Station immediately released as AVAILABLE NOW');

// Case C: 3:20 PM (+20:00 - stale session in memory)
const pastGraceMs = effEndMs + 20 * 60 * 1000;
const statePastGrace = evaluateStationOperationalState(
  '32-ps4-a',
  pastGraceMs,
  60,
  [mockFixedSession],
  [],
  undefined,
  pastGraceMs
);
assert.strictEqual(statePastGrace.isPhysicallyFreeNow, true, 'Stale overdue session must never block setup');
assert.strictEqual(statePastGrace.physicalStatus, 'AVAILABLE_NOW', 'Stale overdue session must show AVAILABLE_NOW');
console.log('  [PASS] Stale session (+20m overdue) does not keep setup blocked (evaluated as AVAILABLE NOW)');

// 2. Full-interval regular booking validation
console.log('\n--- 2. Full-Interval Booking Validation ---');
const bookingStartIso = '2026-09-21T16:00:00+05:30';
const bookingEndIso = '2026-09-21T18:00:00+05:30';
const bStartMs = new Date(bookingStartIso).getTime();
const bEndMs = new Date(bookingEndIso).getTime();

const existingBooking = {
  id: 'bok_existing',
  stationId: '50-ps5-a',
  stationName: '50 A PS5',
  scheduledStartTime: bookingStartIso,
  scheduledEndTime: bookingEndIso,
  durationMinutes: 120,
  playerCount: 2,
  status: 'SCHEDULED',
  customerName: 'Kabir',
};

// Test A: Proposing slot 3:00 PM to 5:00 PM (overlaps 4:00 PM to 5:00 PM)
const overlapCheck1 = checkSlotAvailability(
  '50-ps5-a',
  bStartMs - 60 * 60 * 1000, // 15:00
  bStartMs + 60 * 60 * 1000, // 17:00
  [],
  [existingBooking],
  undefined,
  2
);
assert.strictEqual(overlapCheck1.available, false, 'Should reject slot overlapping start of existing booking');
console.log('  [PASS] Full-interval check: Rejects slot overlapping start [15:00, 17:00] vs [16:00, 18:00]');

// Test B: Proposing slot 17:00 to 19:00 (overlaps 17:00 to 18:00)
const overlapCheck2 = checkSlotAvailability(
  '50-ps5-a',
  bStartMs + 60 * 60 * 1000, // 17:00
  bEndMs + 60 * 60 * 1000,   // 19:00
  [],
  [existingBooking],
  undefined,
  2
);
assert.strictEqual(overlapCheck2.available, false, 'Should reject slot overlapping end of existing booking');
console.log('  [PASS] Full-interval check: Rejects slot overlapping end [17:00, 19:00] vs [16:00, 18:00]');

// Test C: Proposing slot 14:00 to 16:00 (ends exactly when booking starts)
const nonOverlapCheckBefore = checkSlotAvailability(
  '50-ps5-a',
  bStartMs - 120 * 60 * 1000, // 14:00
  bStartMs,                   // 16:00
  [],
  [existingBooking],
  undefined,
  2
);
assert.strictEqual(nonOverlapCheckBefore.available, true, 'Slot ending at booking start should be available');
console.log('  [PASS] Full-interval check: Allows slot [14:00, 16:00] ending at booking start');

// Test D: Proposing slot 18:00 to 20:00 (starts exactly when booking ends)
const nonOverlapCheckAfter = checkSlotAvailability(
  '50-ps5-a',
  bEndMs,                    // 18:00
  bEndMs + 120 * 60 * 1000,  // 20:00
  [],
  [existingBooking],
  undefined,
  2
);
assert.strictEqual(nonOverlapCheckAfter.available, true, 'Slot starting at booking end should be available');
console.log('  [PASS] Full-interval check: Allows slot [18:00, 20:00] starting at booking end');

// 3. Transfer Eligibility with Auto-Ended Sessions and Structured Info
console.log('\n--- 3. Transfer Eligibility ---');
const activeSessionForTransfer = {
  id: 'ses_to_transfer',
  stationId: 'pc-01',
  stationName: 'PRO PC 01',
  mode: 'FIXED',
  status: 'active',
  startTime: '2026-09-21T14:00:00+05:30',
  actualStartTime: '2026-09-21T14:00:00+05:30',
  endTime: '2026-09-21T15:00:00+05:30',
  currentEndTime: '2026-09-21T15:00:00+05:30',
  durationMinutes: 60,
  playerCount: 1,
  customerName: 'Transfer User',
};

// Target station pc-02 has an auto-ended session (past 10-minute grace)
const staleSessionOnTarget = {
  id: 'ses_stale_target',
  stationId: 'pc-02',
  stationName: 'PRO PC 02',
  mode: 'FIXED',
  status: 'active',
  startTime: '2026-09-21T12:00:00+05:30',
  actualStartTime: '2026-09-21T12:00:00+05:30',
  endTime: '2026-09-21T13:00:00+05:30',
  currentEndTime: '2026-09-21T13:00:00+05:30',
  durationMinutes: 60,
  playerCount: 1,
  customerName: 'Old User',
};

const transferEvaluation = evaluateTransferEligibility(
  activeSessionForTransfer,
  [],
  [activeSessionForTransfer, staleSessionOnTarget],
  [],
  startMs // 14:00 PM
);

const pc02Option = transferEvaluation.find(opt => opt.stationId === 'pc-02');
assert(pc02Option, 'pc-02 option should exist');
assert.strictEqual(pc02Option.status, 'AVAILABLE', 'Target station with auto-ended session must be AVAILABLE for transfer');
assert.strictEqual(pc02Option.isEligible, true, 'Target station must be eligible');
assert(pc02Option.timingInfo, 'timingInfo must be present');
console.log(`  [PASS] Transfer option pc-02: status=${pc02Option.statusLabel}, eligible=${pc02Option.isEligible}, timingInfo="${pc02Option.timingInfo}"`);

console.log('\n====================================================');
console.log('  ALL AVAILABILITY & RESPONSIBILITY TESTS PASSED!');
console.log('====================================================');
