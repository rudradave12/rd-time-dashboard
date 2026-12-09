const assert = require('assert');
const {
  formatClockTime12,
  formatDurationHuman,
  formatSlot12,
  getOperatingDayLimits,
  validateBookingOperatingHours,
} = require('../shared/dist/index.js');
const {
  initDatabase,
  getDatabase,
  createBookingGroupInDb,
  startScheduledBookingInDb,
  checkAndAutoStartDueBookingsInDb,
  startSessionInDb,
  endSessionInDb,
  cancelBookingInDb,
  getHistoryFromDb,
} = require('../database/dist/index.js');

console.log('====================================================');
console.log('  TESTING RD GAME ZONE MASTER ARCHITECTURE          ');
console.log('====================================================\n');

initDatabase();
const db = getDatabase();

let passCount = 0;
function pass(msg) {
  passCount++;
  console.log(`[PASS] ${msg}`);
}

// 1. Time & Duration Formatters
console.log('--- 1. Verification of Time & Duration Formatters ---');
const testLocalD = new Date(2026, 8, 4, 18, 0, 0);
assert.strictEqual(formatClockTime12(testLocalD.toISOString()), '06:00 PM');
assert.strictEqual(formatDurationHuman(90), '1 HOUR 30 MIN');
assert.strictEqual(formatDurationHuman(80), '1 HOUR 20 MIN');
assert.strictEqual(formatDurationHuman(120), '2 HOURS');
assert.strictEqual(formatDurationHuman(30), '30 MIN');
pass('Clock times formatted as 12-hour AM/PM and durations human-readable (never raw minutes)');

// 2. Midnight Boundary Enforcement
console.log('\n--- 2. Verification of Midnight Operating Limits ---');
const today = new Date();
const y = today.getFullYear(), m = today.getMonth(), d = today.getDate();

// 10:00 PM start + 120 min duration -> ends at 12:00 AM (VALID)
const start10pm = new Date(y, m, d, 22, 0, 0, 0);
const v1 = validateBookingOperatingHours(start10pm, 120);
assert.strictEqual(v1.valid, true);
pass('10:00 PM + 2 HOURS (ends 12:00 AM Midnight) is VALID');

// 10:00 PM start + 150 min duration -> ends at 12:30 AM (INVALID)
const v2 = validateBookingOperatingHours(start10pm, 150);
assert.strictEqual(v2.valid, false);
pass('10:00 PM + 2 HOURS 30 MIN (extends past Midnight) is INVALID and rejected');

// 3. Booked Slot vs Actual Start Separation
console.log('\n--- 3. Verification of Booked Slot vs Actual Start ---');
// Clean up any test booking
db.prepare("DELETE FROM bookings WHERE customer_name = 'Master Arch Test'").run();
db.prepare("DELETE FROM sessions WHERE customer_name = 'Master Arch Test'").run();

const startIso = new Date(y, m, d, 18, 0, 0, 0).toISOString();
const bookingDto = {
  customerName: 'Master Arch Test',
  scheduledDate: startIso.split('T')[0],
  scheduledStartTime: startIso,
  durationMinutes: 90,
  stations: [{ stationId: 'pc-03', playerCount: 1 }]
};

const [created] = createBookingGroupInDb(bookingDto);
assert.strictEqual(created.status, 'SCHEDULED');
assert.strictEqual(created.durationMinutes, 90);
pass('Advance Booking created with 90 min locked slot');

// Manual Start at a later timestamp (e.g. 06:08 PM)
const manualStart = startScheduledBookingInDb(created.id, { startMethod: 'MANUAL' });
assert.strictEqual(manualStart.session.mode, 'FIXED');
assert.strictEqual(manualStart.session.startMethod, 'MANUAL');
assert.strictEqual(manualStart.booking.status, 'ACTIVE');
assert.strictEqual(manualStart.booking.startMethod, 'MANUAL');
assert.notStrictEqual(manualStart.session.actualStartTime, null);
pass('Manual start records both booked start (18:00) and actualStartTime, with startMethod = MANUAL');

// End session
endSessionInDb(manualStart.session.id);
pass('Cleaned up manual start test session');

// 4. Six-Minute Auto Start System (Part C & Part AJ)
console.log('\n--- 4. Verification of 6-Minute Auto Start Engine ---');
// Create a booking scheduled 8 minutes ago on pc-04
const eightMinAgoIso = new Date(Date.now() - 8 * 60 * 1000).toISOString();
const autoDto = {
  customerName: 'Auto Start Customer',
  scheduledDate: eightMinAgoIso.split('T')[0],
  scheduledStartTime: eightMinAgoIso,
  durationMinutes: 60,
  stations: [{ stationId: 'pc-04', playerCount: 1 }]
};

const [autoBooking] = createBookingGroupInDb(autoDto);
pass('Created Advance Booking scheduled 8 minutes in the past');

// Run auto-start checker
const autoStarted = checkAndAutoStartDueBookingsInDb();
const matching = autoStarted.find(s => s.booking.id === autoBooking.id);
assert(matching, 'Booking scheduled > 6 minutes ago was auto-started');
assert.strictEqual(matching.session.startMethod, 'AUTO');
assert.strictEqual(matching.booking.startMethod, 'AUTO');
assert.strictEqual(matching.session.status, 'active');
pass('Auto Start engine auto-started booking after 6-minute window with startMethod = AUTO');

// Verify recorded in history with startMethod
endSessionInDb(matching.session.id);
const history = getHistoryFromDb({ page: 1, limit: 10 });
const historyRecord = history.records.find(r => r.id === matching.session.id);
assert(historyRecord, 'Session found in history');
assert.strictEqual(historyRecord.startMethod, 'AUTO');
pass('History record preserved startMethod = AUTO');

// 5. Open Timer Mode Properties (Part D & Part F)
console.log('\n--- 5. Verification of Open Timer Mode Rules ---');
const openSession = startSessionInDb({
  stationId: 'pc-05',
  setupTypeId: 'pc_reg',
  playerCount: 1,
  mode: 'OPEN_TIMER',
  customerName: 'Open Customer'
});
assert.strictEqual(openSession.mode, 'OPEN_TIMER');
assert(!openSession.endTime, 'Open Timer session has no fixed end time');
pass('Open Timer session created with no fixed end time');

endSessionInDb(openSession.id);
pass('Cleaned up open timer test session');

// Clean up test data
db.prepare("DELETE FROM bookings WHERE customer_name IN ('Master Arch Test', 'Auto Start Customer')").run();
db.prepare("DELETE FROM sessions WHERE customer_name IN ('Master Arch Test', 'Auto Start Customer', 'Open Customer')").run();

console.log('\n====================================================');
console.log(`  ALL ${passCount} MASTER ARCHITECTURE TESTS PASSED!`);
console.log('====================================================\n');
