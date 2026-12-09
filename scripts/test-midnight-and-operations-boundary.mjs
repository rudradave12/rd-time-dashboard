import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const shared = await import(pathToFileURL(path.join(projectRoot, 'shared', 'dist', 'index.js')).href);
const dbModule = await import(pathToFileURL(path.join(projectRoot, 'database', 'dist', 'index.js')).href);

const {
  getOperatingDayLimits,
  isShopClosed,
  validateBookingOperatingHours,
  validateRegularDurationMinutes,
  STANDARD_BOOKING_SLOTS,
} = shared;

const {
  getDatabase,
  autoEndMidnightSessionsInDb,
  getActiveSessionsFromDb,
  startSessionInDb,
  pauseSessionInDb,
  getHistoryFromDb,
} = dbModule;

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
console.log('  RD DASHBOARD — 10:00 AM - 11:30 PM & +02:00 OVERTIME TESTS  ');
console.log('================================================================\n');

const db = getDatabase();
function resetDbState() {
  db.prepare('DELETE FROM session_pause_intervals').run();
  db.prepare('DELETE FROM session_player_changes').run();
  db.prepare('DELETE FROM sessions').run();
  db.prepare('DELETE FROM bookings').run();
  db.prepare("UPDATE stations SET status = 'available'").run();
}

// Helper to construct Asia/Kolkata timestamps
function makeIstTime(year, month, day, hour, minute, second = 0) {
  // IST is UTC+5:30 -> subtract 5.5 hours from Date.UTC
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - 5.5 * 3600 * 1000);
}

// ---------------------------------------------------------
// 1. Operating Hours Boundaries (10:00 AM Opening & 11:30 PM Closing)
// ---------------------------------------------------------
console.log('--- 1. Operating Hours Boundaries (10:00 AM -> 11:30 PM) ---');
const morning9AM = makeIstTime(2026, 9, 18, 9, 0);
const morning959AM = makeIstTime(2026, 9, 18, 9, 59);
const morning10AM = makeIstTime(2026, 9, 18, 10, 0);
const evening11PM = makeIstTime(2026, 9, 18, 23, 0);
const night1130PM = makeIstTime(2026, 9, 18, 23, 30);
const night1131PM = makeIstTime(2026, 9, 18, 23, 31);
const midnight = makeIstTime(2026, 9, 19, 0, 0);

assert(isShopClosed(morning9AM) === true, '09:00 AM: Shop is strictly CLOSED');
assert(isShopClosed(morning959AM) === true, '09:59 AM: Shop is strictly CLOSED');
assert(isShopClosed(morning10AM) === false, '10:00 AM: Shop is OPEN (first valid operating minute)');
assert(isShopClosed(evening11PM) === false, '11:00 PM: Shop is OPEN');
assert(isShopClosed(night1130PM) === true, '11:30 PM: Shop is CLOSED (closing boundary reached)');
assert(isShopClosed(night1131PM) === true, '11:31 PM: Shop is CLOSED');
assert(isShopClosed(midnight) === true, '12:00 AM Midnight: Shop is CLOSED');

const booking9AM = validateBookingOperatingHours(morning9AM, 120);
assert(booking9AM.valid === false, '09:00 AM booking rejected (opens at 10:00 AM)');

const booking10AM = validateBookingOperatingHours(morning10AM, 120);
assert(booking10AM.valid === true, '10:00 AM booking is valid');

const bookingLateExceeds = validateBookingOperatingHours(evening11PM, 120); // 11:00 PM + 2hr = 1:00 AM
assert(bookingLateExceeds.valid === false, '11:00 PM + 2hr booking rejected (exceeds 11:30 PM closing)');

const dayLimits = getOperatingDayLimits(morning10AM);
assert(dayLimits.closeMidnight.getHours() === 23 && dayLimits.closeMidnight.getMinutes() === 30, 'Day limits close boundary is strictly 23:30 (11:30 PM)');

// Standard booking slots
assert(STANDARD_BOOKING_SLOTS[0].label === '10:00 AM', 'First booking slot is 10:00 AM');
assert(STANDARD_BOOKING_SLOTS[STANDARD_BOOKING_SLOTS.length - 1].label === '11:00 PM', 'Last booking slot is 11:00 PM');
assert(STANDARD_BOOKING_SLOTS.length === 27, 'Total booking slots = 27 (10:00 AM to 11:00 PM in 30-min steps)');

// ---------------------------------------------------------
// 2. Regular Session Duration Constraints (60m to 300m in 30m steps)
// ---------------------------------------------------------
console.log('\n--- 2. Regular Session Duration Constraints (60m -> 300m in 30m steps) ---');
assert(validateRegularDurationMinutes(30).valid === false, '30 min (0.5h) is rejected (below 1h minimum per Sec 2)');
assert(validateRegularDurationMinutes(60).valid === true, '60 min (1h) is VALID (minimum)');
assert(validateRegularDurationMinutes(90).valid === true, '90 min (1.5h) is VALID');
assert(validateRegularDurationMinutes(120).valid === true, '120 min (2h) is VALID');
assert(validateRegularDurationMinutes(150).valid === true, '150 min (2.5h) is VALID');
assert(validateRegularDurationMinutes(180).valid === true, '180 min (3h) is VALID');
assert(validateRegularDurationMinutes(240).valid === true, '240 min (4h) is VALID');
assert(validateRegularDurationMinutes(300).valid === true, '300 min (5h) is VALID (maximum)');
assert(validateRegularDurationMinutes(360).valid === false, '360 min (6h) is rejected (exceeds 5h maximum)');
assert(validateRegularDurationMinutes(600).valid === false, '600 min (10h) is rejected (exceeds 5h maximum)');

assert(validateRegularDurationMinutes(15).valid === false, '15 min rejected (below 60m minimum)');
assert(validateRegularDurationMinutes(20).valid === false, '20 min rejected (below 60m minimum)');
assert(validateRegularDurationMinutes(630).valid === false, '630 min (10.5h) rejected (above 5h maximum)');
assert(validateRegularDurationMinutes(145).valid === false, '145 min rejected (not 30-min multiple)');

// Database session creation validation
resetDbState();
let caughtInvalidDuration = false;
try {
  startSessionInDb({
    stationId: '65-ps5-a',
    customerName: 'Short Gamer',
    mode: 'FIXED',
    plannedDurationMinutes: 30, // 30m not allowed (< 60m per Section 2)
    startTime: morning10AM.toISOString(),
    playerCount: 1,
  });
} catch (e) {
  caughtInvalidDuration = true;
}
assert(caughtInvalidDuration, 'Database rejects session creation under 30 minutes');

// Valid 60-min session creation
const sessionValid = startSessionInDb({
  stationId: '65-ps5-a',
  customerName: 'Valid Gamer',
  mode: 'FIXED',
  plannedDurationMinutes: 60,
  startTime: morning10AM.toISOString(),
  actualStartTime: morning10AM.toISOString(),
  playerCount: 1,
});
assert(Boolean(sessionValid), 'Session created successfully with valid 60-min duration');
assert(sessionValid.durationMinutes === 60, 'Duration is 60 minutes');

// ---------------------------------------------------------
// 3. Overtime & Hard Auto-End Rule (+02:00 / 120s max cap)
// ---------------------------------------------------------
console.log('\n--- 3. Overtime & Hard Auto-End Rule (+02:00 Cap) ---');
resetDbState();
// Start session from 2:00 PM for 2 hours (ends at 4:00 PM)
const start2PM = makeIstTime(2026, 9, 18, 14, 0);
const end4PM = makeIstTime(2026, 9, 18, 16, 0);
const sessionOvertime = startSessionInDb({
  stationId: '50-ps5-a',
  customerName: 'Overtime Gamer',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: start2PM.toISOString(),
  actualStartTime: start2PM.toISOString(),
  playerCount: 1,
});

// At 3:59 PM (1 minute before end) -> session active
const at359PM = makeIstTime(2026, 9, 18, 15, 59).getTime();
autoEndMidnightSessionsInDb(at359PM);
assert(getActiveSessionsFromDb(at359PM).some(s => s.id === sessionOvertime.id), 'At 3:59 PM session is active');

// At 4:05:00 PM (5 min past end) -> within 10-minute TIME OVER free bonus window
const at405PM = makeIstTime(2026, 9, 18, 16, 5, 0).getTime();
autoEndMidnightSessionsInDb(at405PM);
assert(getActiveSessionsFromDb(at405PM).some(s => s.id === sessionOvertime.id), 'At +05:00 overtime session is still in TIME OVER free bonus window');

// At 4:09:50 PM (9m50s past end) -> still within 10-minute bonus window
const at40950PM = makeIstTime(2026, 9, 18, 16, 9, 50).getTime();
autoEndMidnightSessionsInDb(at40950PM);
assert(getActiveSessionsFromDb(at40950PM).some(s => s.id === sessionOvertime.id), 'At +09:50 overtime session is still within grace period');

// At 4:10:00 PM (+10:00 / 600s past end) -> Exact 10-minute Auto-End triggered!
const at41000PM = makeIstTime(2026, 9, 18, 16, 10, 0).getTime();
const autoEnded = autoEndMidnightSessionsInDb(at41000PM);
assert(autoEnded.some(s => s.id === sessionOvertime.id), 'At +10:00 overtime: Session authoritatively auto-ended');

// Station is freed
const stationState = db.prepare('SELECT * FROM stations WHERE id = ?').get('50-ps5-a');
assert(stationState.status === 'available', 'Station status is freed back to available');

// Active sessions list no longer includes it
assert(!getActiveSessionsFromDb(at41000PM).some(s => s.id === sessionOvertime.id), 'Session no longer appears in active sessions');

// Database record is marked completed
const completedRecord = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionOvertime.id);
assert(completedRecord.status === 'completed', 'Session record status is completed');
assert(Boolean(completedRecord.final_end_time), 'final_end_time is persisted in database');

// ---------------------------------------------------------
// 4. Closing Time Auto-End at 11:30 PM (Asia/Kolkata)
// ---------------------------------------------------------
console.log('\n--- 4. Closing Time Auto-End at 11:30 PM ---');
resetDbState();
// Start a session at 10:00 PM for 2 hours (would naturally end at 12:00 AM)
const start10PM = makeIstTime(2026, 9, 18, 22, 0);
const sessionClosing = startSessionInDb({
  stationId: '32-ps4-a',
  customerName: 'Night Gamer',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: start10PM.toISOString(),
  actualStartTime: start10PM.toISOString(),
  playerCount: 1,
});

// End time was clamped to 11:30 PM closing
const endMs = new Date(sessionClosing.currentEndTime).getTime();
assert(endMs === night1130PM.getTime(), 'Session scheduled end time strictly clamped to 11:30 PM closing');

// At 11:29 PM: session is still active
const at1129PM = makeIstTime(2026, 9, 18, 23, 29).getTime();
autoEndMidnightSessionsInDb(at1129PM);
assert(getActiveSessionsFromDb(at1129PM).some(s => s.id === sessionClosing.id), 'At 11:29 PM: session is active');

// At 11:30 PM: session is auto-ended at closing boundary
const at1130PM = night1130PM.getTime();
const autoEndedClosing = autoEndMidnightSessionsInDb(at1130PM);
assert(autoEndedClosing.some(s => s.id === sessionClosing.id), 'At 11:30 PM: Session auto-terminated immediately at closing boundary');
assert(!getActiveSessionsFromDb(at1130PM).some(s => s.id === sessionClosing.id), 'Active sessions list empty after 11:30 PM closing');

// Station freed
const st32 = db.prepare('SELECT * FROM stations WHERE id = ?').get('32-ps4-a');
assert(st32.status === 'available', 'Station 32-ps4-a freed to available at closing');

// ---------------------------------------------------------
// 5. Operating Day History Isolation (10:00 AM to 11:30 PM)
// ---------------------------------------------------------
console.log('\n--- 5. Daily History Separation ---');
// Session on Sept 18 (from Edge Case above)
// Add a session on Sept 19
const sept19Start = makeIstTime(2026, 9, 19, 11, 0);
const sessionSept19 = startSessionInDb({
  stationId: 'pc-01',
  customerName: 'Sept19 Gamer',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: sept19Start.toISOString(),
  actualStartTime: sept19Start.toISOString(),
  playerCount: 1,
});
// End session Sept 19 on Sept 19
db.prepare("UPDATE sessions SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(
  makeIstTime(2026, 9, 19, 13, 0).toISOString(),
  makeIstTime(2026, 9, 19, 13, 0).toISOString(),
  sessionSept19.id
);

const sept18History = getHistoryFromDb({ dateRange: 'custom', startDate: '2026-09-18', endDate: '2026-09-18' });
const sept19History = getHistoryFromDb({ dateRange: 'custom', startDate: '2026-09-19', endDate: '2026-09-19' });

assert(sept18History.records.length >= 1, 'September 18 records are preserved');
assert(sept18History.records.every(r => (r.actualStartTime || r.startTime).includes('2026-09-18')), 'September 18 does not leak into September 19');
assert(sept19History.records.length >= 1, 'September 19 records are preserved');
assert(sept19History.records.every(r => (r.actualStartTime || r.startTime).includes('2026-09-19')), 'September 19 records belong strictly to September 19');

console.log('\n================================================================');
console.log(`  TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('================================================================');

if (failed > 0) process.exit(1);
