import assert from 'node:assert';
import {
  initDatabase,
  getDatabase,
  startSessionInDb,
  extendSessionInDb,
  createBookingGroupInDb,
  checkAndAutoStartDueBookingsInDb,
  autoEndMidnightSessionsInDb,
  getActiveSessionsFromDb,
} from '../database/dist/index.js';
import {
  isShopClosed,
  getOperatingMidnightMs,
} from '../shared/dist/index.js';

// Setup fresh test database in memory
process.env.SQLITE_DB_PATH = ':memory:';
const db = initDatabase();

function resetDb() {
  db.prepare('DELETE FROM session_pause_intervals').run();
  db.prepare('DELETE FROM session_extensions').run();
  db.prepare('DELETE FROM session_player_changes').run();
  db.prepare('DELETE FROM bookings').run();
  db.prepare('DELETE FROM sessions').run();
  db.prepare("UPDATE stations SET status = 'available'").run();
}

function makeIstTime(year, monthIndex, day, hour, minute, second = 0) {
  // Asia/Kolkata is UTC+5:30
  const utcMs = Date.UTC(year, monthIndex - 1, day, hour, minute, second) - (5.5 * 60 * 60 * 1000);
  return new Date(utcMs);
}

console.log('====================================================');
console.log('RUNNING SPEC TIMING REGRESSION TESTS (TESTS 1 to 6)');
console.log('====================================================\n');

// -------------------------------------------------------------
// TEST 1: Advanced Auto-Start
// Booking: 10:00 PM
// Expected:
// 10:00 -> scheduled
// 10:04:59 -> scheduled
// 10:05 -> auto-start
// -------------------------------------------------------------
console.log('TEST 1 — Advanced auto-start (Exactly 5 minutes)');
resetDb();

const bookingDate = '2026-09-20';
const schedStart10PM = makeIstTime(2026, 9, 20, 22, 0); // 10:00 PM
const schedEnd11PM = makeIstTime(2026, 9, 20, 23, 0);   // 11:00 PM

const createdBookings = createBookingGroupInDb({
  customerName: 'Aarav Patel',
  customerPhone: '9876543210',
  scheduledDate: bookingDate,
  scheduledStartTime: schedStart10PM.toISOString(),
  durationMinutes: 60,
  stations: [{ stationId: '50-ps5-a', playerCount: 1 }],
  allowConflict: true,
});
assert.strictEqual(createdBookings.length, 1);
const bId = createdBookings[0].id;

// At 10:00 PM -> Not started yet
const at1000PM = schedStart10PM;
const startedAt1000 = checkAndAutoStartDueBookingsInDb(at1000PM);
assert.strictEqual(startedAt1000.length, 0, '10:00 PM -> Still scheduled, not auto-started');

// At 10:04:59 PM (+4m59s) -> Still not started
const at100459PM = new Date(schedStart10PM.getTime() + 4 * 60 * 1000 + 59 * 1000);
const startedAt1004 = checkAndAutoStartDueBookingsInDb(at100459PM);
assert.strictEqual(startedAt1004.length, 0, '10:04:59 PM -> Still scheduled, not auto-started');

// At 10:05:00 PM (+5m00s) -> EXACTLY 5 MINUTES -> Auto-start!
const at1005PM = new Date(schedStart10PM.getTime() + 5 * 60 * 1000);
const startedAt1005 = checkAndAutoStartDueBookingsInDb(at1005PM);
assert.strictEqual(startedAt1005.length, 1, '10:05 PM -> Auto-start occurs at exactly 5 minutes');
assert.strictEqual(startedAt1005[0].booking.status, 'ACTIVE');
assert.strictEqual(startedAt1005[0].session.status, 'active');
assert.strictEqual(startedAt1005[0].session.stationId, '50-ps5-a');

// Check that timestamps are NOT restarted or extended:
// Scheduled start = 10:00 PM, Scheduled end = 11:00 PM
assert.strictEqual(
  new Date(startedAt1005[0].session.startTime).getTime(),
  schedStart10PM.getTime(),
  'Authoritative startTime matches 10:00 PM scheduled start'
);
assert.strictEqual(
  new Date(startedAt1005[0].session.currentEndTime).getTime(),
  schedEnd11PM.getTime(),
  'Authoritative currentEndTime matches 11:00 PM scheduled end (not 11:05 PM)'
);
console.log('✓ TEST 1 PASSED: Advanced booking auto-starts at exactly +5 min without extending duration.\n');

// -------------------------------------------------------------
// TEST 2: Fixed session auto-end
// End: 10:00 PM
// Expected:
// 10:00 -> TIME OVER
// 10:05 -> TIME OVER +5
// 10:09 -> TIME OVER +9
// 10:10 -> automatic END
// -------------------------------------------------------------
console.log('TEST 2 — Fixed session auto-end (10-minute free bonus -> auto-end)');
resetDb();

const start8PM = makeIstTime(2026, 9, 20, 20, 0); // 8:00 PM
const end10PM = makeIstTime(2026, 9, 20, 22, 0);   // 10:00 PM

const fixedSession = startSessionInDb({
  stationId: '32-ps4-a',
  customerName: 'Test Fixed User',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: start8PM.toISOString(),
  actualStartTime: start8PM.toISOString(),
  playerCount: 1,
});

// At 10:00 PM -> End reached (TIME OVER starts)
autoEndMidnightSessionsInDb(end10PM.getTime());
let actives = getActiveSessionsFromDb(end10PM.getTime());
assert(actives.some(s => s.id === fixedSession.id), '10:00 PM: Still active (entering TIME OVER)');

// At 10:05 PM -> TIME OVER +5 (still in 10-minute bonus)
const at1005 = new Date(end10PM.getTime() + 5 * 60 * 1000).getTime();
autoEndMidnightSessionsInDb(at1005);
actives = getActiveSessionsFromDb(at1005);
assert(actives.some(s => s.id === fixedSession.id), '10:05 PM: Still active in 10-min bonus (TIME OVER +5)');

// At 10:09 PM -> TIME OVER +9 (still in 10-minute bonus)
const at1009 = new Date(end10PM.getTime() + 9 * 60 * 1000).getTime();
autoEndMidnightSessionsInDb(at1009);
actives = getActiveSessionsFromDb(at1009);
assert(actives.some(s => s.id === fixedSession.id), '10:09 PM: Still active in 10-min bonus (TIME OVER +9)');

// At 10:10 PM (+10 minutes exactly) -> AUTOMATIC END
const at1010 = new Date(end10PM.getTime() + 10 * 60 * 1000).getTime();
const autoEnded2 = autoEndMidnightSessionsInDb(at1010);
assert(autoEnded2.some(s => s.id === fixedSession.id), '10:10 PM: Auto-ended at scheduled end + 10 minutes');
actives = getActiveSessionsFromDb(at1010);
assert(!actives.some(s => s.id === fixedSession.id), '10:10 PM: No longer active after auto-end');

const st32Row = db.prepare('SELECT * FROM stations WHERE id = ?').get('32-ps4-a');
assert.strictEqual(st32Row.status, 'available', 'Station freed to available');
console.log('✓ TEST 2 PASSED: Fixed session provides 10-min bonus and auto-ends at end + 10 min.\n');

// -------------------------------------------------------------
// TEST 3: Open Timer
// Start: 10:00 PM
// Expected:
// 10:10 -> still running
// 11:00 -> still running
// No automatic end.
// -------------------------------------------------------------
console.log('TEST 3 — Open Timer (No automatic 10-minute end, manual end only)');
resetDb();

const startOpen10PM = makeIstTime(2026, 9, 20, 22, 0); // 10:00 PM

const openSession = startSessionInDb({
  stationId: '65-ps5-a',
  customerName: 'Open Player',
  mode: 'OPEN_TIMER',
  startTime: startOpen10PM.toISOString(),
  actualStartTime: startOpen10PM.toISOString(),
  playerCount: 1,
});

// At 10:10 PM -> Still running
const atOpen1010 = new Date(startOpen10PM.getTime() + 10 * 60 * 1000).getTime();
autoEndMidnightSessionsInDb(atOpen1010);
actives = getActiveSessionsFromDb(atOpen1010);
assert(actives.some(s => s.id === openSession.id), '10:10 PM: Open Timer still running');

// At 11:00 PM (1 hour elapsed) -> Still running!
const atOpen1100 = new Date(startOpen10PM.getTime() + 60 * 60 * 1000).getTime();
autoEndMidnightSessionsInDb(atOpen1100);
actives = getActiveSessionsFromDb(atOpen1100);
assert(actives.some(s => s.id === openSession.id), '11:00 PM: Open Timer still running, no auto-end');
console.log('✓ TEST 3 PASSED: Open timer never auto-ends after 10 min or elapsed time.\n');

// -------------------------------------------------------------
// TEST 4: Closing Time Hard Boundary
// Scheduled end: 11:25 PM
// Expected maximum: 11:30 PM (Never 11:35 PM)
// -------------------------------------------------------------
console.log('TEST 4 — Closing time hard boundary (11:30 PM overrides 10-min bonus)');
resetDb();

const start925PM = makeIstTime(2026, 9, 20, 21, 25);
const end1125PM = makeIstTime(2026, 9, 20, 23, 25);
const close1130PM = makeIstTime(2026, 9, 20, 23, 30);

const nightSession = startSessionInDb({
  stationId: 'pc-01',
  customerName: 'Late Night Gamer',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: start925PM.toISOString(),
  actualStartTime: start925PM.toISOString(),
  playerCount: 1,
});

// At 11:29 PM -> Still active (in TIME OVER bonus)
const at1129 = new Date(end1125PM.getTime() + 4 * 60 * 1000).getTime();
autoEndMidnightSessionsInDb(at1129);
actives = getActiveSessionsFromDb(at1129);
assert(actives.some(s => s.id === nightSession.id), '11:29 PM: Active in bonus before closing');

// At 11:30 PM -> Hard store close! Must terminate at 11:30 PM, NOT 11:35 PM!
const at1130 = close1130PM.getTime();
const autoEndedNight = autoEndMidnightSessionsInDb(at1130);
assert(autoEndedNight.some(s => s.id === nightSession.id), '11:30 PM: Auto-terminated at 11:30 PM closing boundary');
actives = getActiveSessionsFromDb(at1130);
assert(!actives.some(s => s.id === nightSession.id), 'Active sessions list empty at 11:30 PM');

const nightRow = db.prepare('SELECT * FROM sessions WHERE id = ?').get(nightSession.id);
assert.strictEqual(new Date(nightRow.final_end_time).getTime(), close1130PM.getTime(), 'Final end time is strictly clamped to 11:30 PM');
console.log('✓ TEST 4 PASSED: 11:30 PM hard closing strictly overrides 10-min bonus.\n');

// -------------------------------------------------------------
// TEST 5: Extension
// Original end: 10:00 PM
// Extended end: 10:30 PM
// Expected auto-end: 10:40 PM
// -------------------------------------------------------------
console.log('TEST 5 — Extension updates auto-end to new scheduled end + 10 min');
resetDb();

const origStart = makeIstTime(2026, 9, 20, 20, 0); // 8:00 PM
const origEnd = makeIstTime(2026, 9, 20, 22, 0);   // 10:00 PM

const sessionToExtend = startSessionInDb({
  stationId: '50-ps5-b',
  customerName: 'Extending User',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: origStart.toISOString(),
  actualStartTime: origStart.toISOString(),
  playerCount: 1,
});

// Extend +30 MIN -> New end 10:30 PM
const extended = extendSessionInDb(sessionToExtend.id, 30);
const extendedEndMs = new Date(extended.currentEndTime).getTime();
const expectedEndMs = origEnd.getTime() + 30 * 60 * 1000; // 10:30 PM
assert.strictEqual(extendedEndMs, expectedEndMs, 'Extended end time is 10:30 PM');

// At 10:30 PM -> In bonus
autoEndMidnightSessionsInDb(extendedEndMs);
actives = getActiveSessionsFromDb(extendedEndMs);
assert(actives.some(s => s.id === sessionToExtend.id), '10:30 PM: Still active at extended end');

// At 10:39 PM -> Still in bonus (+9)
const at1039 = extendedEndMs + 9 * 60 * 1000;
autoEndMidnightSessionsInDb(at1039);
actives = getActiveSessionsFromDb(at1039);
assert(actives.some(s => s.id === sessionToExtend.id), '10:39 PM: Still active at extended +9 min');

// At 10:40 PM -> Auto-end! (New end 10:30 + 10 min = 10:40)
const at1040 = extendedEndMs + 10 * 60 * 1000;
const autoEndedExt = autoEndMidnightSessionsInDb(at1040);
assert(autoEndedExt.some(s => s.id === sessionToExtend.id), '10:40 PM: Auto-ended at new extended end + 10 min');
console.log('✓ TEST 5 PASSED: Extension recalculates auto-end relative to new scheduled end.\n');

// -------------------------------------------------------------
// TEST 6: Edit Time
// Change end: 10:00 -> 10:45 PM
// Expected auto-end: 10:55 PM
// -------------------------------------------------------------
console.log('TEST 6 — Edit Time recalculates auto-end relative to new end time');
resetDb();

const editStart = makeIstTime(2026, 9, 20, 20, 0); // 8:00 PM
const editOrigEnd = makeIstTime(2026, 9, 20, 22, 0); // 10:00 PM

const sessionToEdit = startSessionInDb({
  stationId: 'pc-02',
  customerName: 'Editing User',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: editStart.toISOString(),
  actualStartTime: editStart.toISOString(),
  playerCount: 1,
});

// Edit current_end_time to 10:45 PM (45 minutes more)
const newEnd1045 = makeIstTime(2026, 9, 20, 22, 45);
db.prepare('UPDATE sessions SET current_end_time = ?, end_time = ? WHERE id = ?')
  .run(newEnd1045.toISOString(), newEnd1045.toISOString(), sessionToEdit.id);

// At 10:45 PM -> In bonus
autoEndMidnightSessionsInDb(newEnd1045.getTime());
actives = getActiveSessionsFromDb(newEnd1045.getTime());
assert(actives.some(s => s.id === sessionToEdit.id), '10:45 PM: Active at newly edited end');

// At 10:54 PM -> In bonus (+9)
const at1054 = newEnd1045.getTime() + 9 * 60 * 1000;
autoEndMidnightSessionsInDb(at1054);
actives = getActiveSessionsFromDb(at1054);
assert(actives.some(s => s.id === sessionToEdit.id), '10:54 PM: Active at edited end + 9 min');

// At 10:55 PM -> Auto-ended! (10:45 PM + 10 min = 10:55 PM)
const at1055 = newEnd1045.getTime() + 10 * 60 * 1000;
const autoEndedEdit = autoEndMidnightSessionsInDb(at1055);
assert(autoEndedEdit.some(s => s.id === sessionToEdit.id), '10:55 PM: Auto-ended at edited end + 10 min');
console.log('✓ TEST 6 PASSED: Edit time recalculates auto-end timestamp to new end + 10 min.\n');

console.log('====================================================');
console.log('ALL 6 SPEC TIMING REGRESSION TESTS PASSED 100%!');
console.log('====================================================\n');
