import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const sessionTimingModule = await import(pathToFileURL(path.join(projectRoot, 'client', 'src', 'utils', 'sessionTiming.ts')).href);
const { getSessionTiming } = sessionTimingModule;

let passed = 0;
let failed = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${testName}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${testName} - ${details}`);
  }
}

console.log('================================================================');
console.log('  ADVANCED BOOKING TIMER & SESSION DURATION VERIFICATION TESTS  ');
console.log('================================================================\n');

console.log('--- 1. Advance Booking Timer Authoritative Timestamp Calculations ---');

const scheduledStart = new Date('2026-09-20T16:00:00+05:30').toISOString(); // 4:00 PM IST
const scheduledEnd = new Date('2026-09-20T18:00:00+05:30').toISOString();   // 6:00 PM IST

// Case A: Before scheduled start (e.g. 3:50 PM)
const timeBeforeStart = new Date('2026-09-20T15:50:00+05:30').getTime();
const advanceSessionUpcoming = {
  id: 'ses-advance-1',
  stationId: 'st-ps5-1',
  stationName: '50 A PS5',
  stationLabel: 'PS5 #1',
  setupTypeId: 'ps5',
  setupTitle: 'PlayStation 5',
  platform: 'PS5',
  playerCount: 1,
  initialPlayerCount: 1,
  actualStartTime: new Date('2026-09-20T15:50:00+05:30').toISOString(),
  startTime: scheduledStart,
  endTime: scheduledEnd,
  currentEndTime: scheduledEnd,
  plannedDurationMinutes: 120,
  durationMinutes: 120,
  mode: 'FIXED',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  customerName: 'Rahul',
  bookingId: 'bk-12345',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  createdAt: scheduledStart,
  updatedAt: scheduledStart,
};

const timingBefore = getSessionTiming(advanceSessionUpcoming, timeBeforeStart);
assert(timingBefore.elapsedSeconds === 0, 'Before 4:00 PM: elapsed is 0s (no deduction before scheduled start)');
assert(timingBefore.remainingSeconds === 120 * 60, `Before 4:00 PM: remaining is full booked duration (120 min = 7200s), got ${timingBefore.remainingSeconds}s`);
assert(timingBefore.isOverdue === false, 'Before 4:00 PM: not overdue');

// Case B: Admin manually starts late at 5:13 PM
const timeStartedLate = new Date('2026-09-20T17:13:00+05:30').getTime(); // 5:13 PM
const advanceSessionStartedLate = {
  ...advanceSessionUpcoming,
  actualStartTime: new Date('2026-09-20T17:13:00+05:30').toISOString(),
};

const timingLate = getSessionTiming(advanceSessionStartedLate, timeStartedLate);
// Elapsed = 5:13 PM - 4:00 PM = 73 minutes = 4380 seconds
assert(timingLate.elapsedSeconds === 73 * 60, `At 5:13 PM late start: Elapsed is 1h 13m (4380s), got ${timingLate.elapsedSeconds}s`);
// Remaining = 6:00 PM - 5:13 PM = 47 minutes = 2820 seconds
assert(timingLate.remainingSeconds === 47 * 60, `At 5:13 PM late start: Remaining is 47m (2820s), got ${timingLate.remainingSeconds}s`);
assert(timingLate.endMs === new Date(scheduledEnd).getTime(), 'End time strictly remains 6:00 PM');
assert(timingLate.isOverdue === false, 'Not overdue at 5:13 PM');

// Case C: At scheduled end 6:00 PM
const timeAtEnd = new Date('2026-09-20T18:00:00+05:30').getTime();
const timingAtEnd = getSessionTiming(advanceSessionStartedLate, timeAtEnd);
assert(timingAtEnd.elapsedSeconds === 120 * 60, 'At 6:00 PM: Elapsed is 2h 00m (7200s)');
assert(timingAtEnd.remainingSeconds === 0, 'At 6:00 PM: Remaining is 0s');
assert(timingAtEnd.isOverdue === false, 'At exactly 6:00 PM: boundary reached');

// Case D: Overtime +5 minutes (6:05 PM) -> TIME OVER
const timeOver5m = new Date('2026-09-20T18:05:00+05:30').getTime();
const timingOver5m = getSessionTiming(advanceSessionStartedLate, timeOver5m);
assert(timingOver5m.isOverdue === true, 'At 6:05 PM: session is overdue (TIME OVER)');
assert(timingOver5m.overdueSeconds === 300, `At 6:05 PM: overdue is 5m (300s), got ${timingOver5m.overdueSeconds}s`);
assert(timingOver5m.visibleOverdueSeconds === 300, 'Visible overdue displays +05:00');
assert(timingOver5m.isAutoEndDue === false, 'At 5m overdue: still within 10m grace period');

// Case E: Overtime +10 minutes (6:10 PM) -> Auto-end due
const timeOver10m = new Date('2026-09-20T18:10:00+05:30').getTime();
const timingOver10m = getSessionTiming(advanceSessionStartedLate, timeOver10m);
assert(timingOver10m.isOverdue === true, 'At 6:10 PM: session is overdue');
assert(timingOver10m.overdueSeconds === 600, 'At 6:10 PM: overdue is 10m (600s)');
assert(timingOver10m.visibleOverdueSeconds === 600, 'Visible overdue capped at +10:00');
assert(timingOver10m.isAutoEndDue === true, 'At +10:00 overdue: auto-end is triggered');

// Case F: Normal Walk-in Session (not advance booking)
console.log('\n--- 2. Walk-in / Regular Session Timing ---');
const walkInStart = new Date('2026-09-20T14:00:00+05:30').toISOString(); // 2:00 PM
const walkInEnd = new Date('2026-09-20T15:00:00+05:30').toISOString();   // 3:00 PM
const walkInSession = {
  ...advanceSessionUpcoming,
  bookingId: null,
  startTime: walkInStart,
  actualStartTime: walkInStart,
  endTime: walkInEnd,
  currentEndTime: walkInEnd,
  plannedDurationMinutes: 60,
  durationMinutes: 60,
};
const walkInNow = new Date('2026-09-20T14:25:00+05:30').getTime(); // 2:25 PM
const timingWalkIn = getSessionTiming(walkInSession, walkInNow);
assert(timingWalkIn.elapsedSeconds === 25 * 60, 'Walk-in at 2:25 PM: Elapsed is 25m');
assert(timingWalkIn.remainingSeconds === 35 * 60, 'Walk-in at 2:25 PM: Remaining is 35m');

// Case G: Open Timer Session
console.log('\n--- 3. Open Timer Session Timing ---');
const openSession = {
  ...walkInSession,
  mode: 'OPEN_TIMER',
  currentEndTime: '',
  endTime: '',
  plannedDurationMinutes: 0,
  durationMinutes: 0,
};
const timingOpen = getSessionTiming(openSession, walkInNow);
assert(timingOpen.isOpenTimer === true, 'Open timer mode recognized');
assert(timingOpen.elapsedSeconds === 25 * 60, 'Open timer elapsed is 25m');
assert(timingOpen.isOverdue === false, 'Open timer never overdue');

console.log('\n================================================================');
console.log(`  TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('================================================================\n');

if (failed > 0) process.exit(1);
