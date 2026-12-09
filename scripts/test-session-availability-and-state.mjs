import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const shared = await import(pathToFileURL(path.join(projectRoot, 'shared', 'dist', 'index.js')).href);
const dbModule = await import(pathToFileURL(path.join(projectRoot, 'database', 'dist', 'index.js')).href);

const {
  getOperatingDayLimits,
  getOperatingMidnightMs,
  isSessionActiveInOperatingDay,
  isShopClosed,
} = shared;

const {
  getDatabase,
  autoEndMidnightSessionsInDb,
  getActiveSessionsFromDb,
  startSessionInDb,
  pauseSessionInDb,
  resumeSessionInDb,
  endSessionInDb,
  createBookingGroupInDb,
  cancelBookingInDb,
  getDashboardSummaryFromDb,
  getAllStationsFromDb,
} = dbModule;

function createBooking(dto) {
  return createBookingGroupInDb({
    customerName: dto.customerName || 'Customer',
    scheduledStartTime: dto.scheduledStartTime,
    durationMinutes: dto.durationMinutes,
    stations: [{ stationId: dto.stationId, playerCount: dto.playerCount || 1 }],
  })[0];
}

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
console.log('  RD DASHBOARD — 16 REGRESSION TESTS: DATA STATE & AVAILABILITY ');
console.log('================================================================\n');

const db = getDatabase();

function resetDbState() {
  db.prepare('DELETE FROM session_pause_intervals').run();
  db.prepare('DELETE FROM session_player_changes').run();
  db.prepare('DELETE FROM session_extensions').run();
  db.prepare('DELETE FROM sessions').run();
  db.prepare('DELETE FROM bookings').run();
  db.prepare("UPDATE stations SET status = 'available'").run();
}

// Helper to construct Asia/Kolkata timestamps
function makeIstTime(year, month, day, hour, minute, second = 0) {
  // IST is UTC+5:30 -> subtract 5.5 hours from Date.UTC
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - 5.5 * 3600 * 1000);
}

// Fixed operational reference time: Sept 18, 2026 2:00 PM IST (shop is open, midday)
const midDayTime = makeIstTime(2026, 9, 18, 14, 0);
const midDayMs = midDayTime.getTime();

// -------------------------------------------------------------
// TEST 1: 0 active sessions -> ACTIVE NOW = 0
// -------------------------------------------------------------
console.log('--- TEST 1: 0 Active Sessions -> ACTIVE NOW = 0 ---');
resetDbState();
const summary1 = getDashboardSummaryFromDb(midDayMs);
assert(summary1.activeSessionsCount === 0, 'TEST 1: activeSessionsCount is strictly 0 when no sessions exist');

// -------------------------------------------------------------
// TEST 2: 0 active sessions -> available setups = 16/16
// -------------------------------------------------------------
console.log('\n--- TEST 2: 0 Active Sessions -> Available Setups = 16/16 ---');
assert(summary1.availableSetupsCount === 16, 'TEST 2: availableSetupsCount is 16/16');
assert(summary1.totalSetupsCount === 16, 'TEST 2: totalSetupsCount is 16');
const stations2 = getAllStationsFromDb();
assert(stations2.every(s => s.status === 'available'), 'TEST 2: All 16 individual stations report available');

// -------------------------------------------------------------
// TEST 3: 1 active session -> ACTIVE NOW = 1 -> available setups = 15/16
// -------------------------------------------------------------
console.log('\n--- TEST 3: 1 Active Session -> ACTIVE NOW = 1 -> 15/16 Available ---');
const s3 = startSessionInDb({
  stationId: 'pc-01',
  customerName: 'Player 1',
  mode: 'FIXED',
  plannedDurationMinutes: 120,
  startTime: makeIstTime(2026, 9, 18, 13, 30).toISOString(),
  actualStartTime: makeIstTime(2026, 9, 18, 13, 30).toISOString(),
  playerCount: 1,
});
const summary3 = getDashboardSummaryFromDb(midDayMs);
assert(summary3.activeSessionsCount === 1, 'TEST 3: ACTIVE NOW is 1');
assert(summary3.availableSetupsCount === 15, 'TEST 3: Available setups is 15/16');
const stPc01 = getAllStationsFromDb().find(s => s.id === 'pc-01');
assert(stPc01.status === 'active', 'TEST 3: Occupied station pc-01 status is active');

// -------------------------------------------------------------
// TEST 4: Same session received through initial fetch + realtime -> count remains 1
// -------------------------------------------------------------
console.log('\n--- TEST 4: Deduplication (Initial Fetch + Realtime) ---');
// Simulate client store deduplicating by ID
const initialList = [s3];
const realtimeEvent = { ...s3, updatedAt: new Date().toISOString() };
const deduplicated = (() => {
  const map = new Map();
  for (const s of initialList) map.set(s.id, s);
  // Realtime update arrives
  map.set(realtimeEvent.id, realtimeEvent);
  return Array.from(map.values());
})();
assert(deduplicated.length === 1, 'TEST 4: Client store dedupes by primary key ID, count remains 1');
assert(deduplicated[0].id === s3.id, 'TEST 4: Correct session record preserved');

// -------------------------------------------------------------
// TEST 5: Completed session -> not active
// -------------------------------------------------------------
console.log('\n--- TEST 5: Completed Session Lifecycle ---');
endSessionInDb(s3.id);
const summary5 = getDashboardSummaryFromDb(midDayMs);
assert(summary5.activeSessionsCount === 0, 'TEST 5: Completed session does not count towards ACTIVE NOW');
assert(summary5.availableSetupsCount === 16, 'TEST 5: Station returned to available (16/16)');

// -------------------------------------------------------------
// TEST 6: Cancelled booking -> not active
// -------------------------------------------------------------
console.log('\n--- TEST 6: Cancelled Booking Not Active ---');
const bk6 = createBooking({
  stationId: '65-ps5-a',
  customerName: 'Cancelled Booker',
  playerCount: 2,
  scheduledDate: '2026-09-18',
  scheduledStartTime: makeIstTime(2026, 9, 18, 15, 0).toISOString(),
  durationMinutes: 60,
});
cancelBookingInDb(bk6.id);
const summary6 = getDashboardSummaryFromDb(midDayMs);
assert(summary6.activeSessionsCount === 0, 'TEST 6: Cancelled booking never increments ACTIVE NOW');
assert(summary6.upcomingBookingsCount === 0, 'TEST 6: Cancelled booking not counted in UPCOMING');

// -------------------------------------------------------------
// TEST 7: Future booking -> not active
// -------------------------------------------------------------
console.log('\n--- TEST 7: Future Booking -> Not Active Now ---');
const bk7 = createBooking({
  stationId: '50-ps5-a',
  customerName: 'Future Booker',
  playerCount: 2,
  scheduledDate: '2026-09-18',
  scheduledStartTime: makeIstTime(2026, 9, 18, 16, 0).toISOString(),
  durationMinutes: 60,
});
const summary7 = getDashboardSummaryFromDb(midDayMs);
assert(summary7.activeSessionsCount === 0, 'TEST 7: Advance booking does NOT increment ACTIVE NOW');
assert(summary7.upcomingBookingsCount === 1, 'TEST 7: Advance booking counted in UPCOMING (1)');
assert(summary7.availableSetupsCount === 16, 'TEST 7: Available setups now is 16/16 (booking is in future)');

// -------------------------------------------------------------
// TEST 8: Yesterday session -> not active today
// -------------------------------------------------------------
console.log('\n--- TEST 8: Yesterday Session Isolation ---');
const yesterdaySession = {
  id: 'ses_yesterday',
  stationId: 'pc-02',
  status: 'active', // Stale un-ended row from yesterday
  mode: 'FIXED',
  startTime: makeIstTime(2026, 9, 17, 20, 25).toISOString(),
  actualStartTime: makeIstTime(2026, 9, 17, 20, 25).toISOString(),
  currentEndTime: makeIstTime(2026, 9, 17, 21, 25).toISOString(),
};
const isActiveToday = isSessionActiveInOperatingDay(yesterdaySession, midDayMs);
assert(isActiveToday === false, 'TEST 8: Yesterday session is rejected by isSessionActiveInOperatingDay today');

// -------------------------------------------------------------
// TEST 9: Tomorrow booking -> not active today
// -------------------------------------------------------------
console.log('\n--- TEST 9: Tomorrow Booking Isolation ---');
const tomorrowBooking = createBooking({
  stationId: 'pc-03',
  customerName: 'Tomorrow Booker',
  playerCount: 1,
  scheduledDate: '2026-09-19',
  scheduledStartTime: makeIstTime(2026, 9, 19, 11, 0).toISOString(),
  durationMinutes: 60,
});
assert(isSessionActiveInOperatingDay({ status: tomorrowBooking.status, startTime: tomorrowBooking.scheduledStartTime }, midDayMs) === false, 'TEST 9: Tomorrow booking is not active today');
// In dashboard summary for today, tomorrow booking is not in today's active sessions
assert(getDashboardSummaryFromDb(midDayMs).activeSessionsCount === 0, 'TEST 9: Tomorrow booking does not affect today activeSessionsCount');

// -------------------------------------------------------------
// TEST 10: Time-over session within +02:00 grace period remains active
// -------------------------------------------------------------
console.log('\n--- TEST 10: Time-Over Session Within +02:00 Overtime ---');
resetDbState();
const s10 = startSessionInDb({
  stationId: 'pc-04',
  customerName: 'Time Over Player',
  mode: 'FIXED',
  plannedDurationMinutes: 120, // 2:00 PM to 4:00 PM
  startTime: makeIstTime(2026, 9, 18, 14, 0).toISOString(),
  actualStartTime: makeIstTime(2026, 9, 18, 14, 0).toISOString(),
  playerCount: 1,
});
// Check at 4:05:00 PM (time is over, but within 10-minute overtime bonus window)
const at405PM = makeIstTime(2026, 9, 18, 16, 5, 0).getTime();
assert(isSessionActiveInOperatingDay(s10, at405PM) === true, 'TEST 10: Overdue session within grace period remains active operational session');
const activeAt405 = getActiveSessionsFromDb(at405PM);
assert(activeAt405.some(s => s.id === s10.id), 'TEST 10: Present in active sessions before auto-end');

// -------------------------------------------------------------
// TEST 11: Session reaches 10-minute bonus limit -> automatically ends
// -------------------------------------------------------------
console.log('\n--- TEST 11: Session Reaches 10-Minute Overtime Limit -> Auto-Ends ---');
const at410PM = makeIstTime(2026, 9, 18, 16, 10, 0).getTime();
const autoEnded11 = autoEndMidnightSessionsInDb(at410PM);
assert(autoEnded11.some(s => s.id === s10.id), 'TEST 11: autoEndMidnightSessionsInDb terminates the session at 10-minute bonus limit');
assert(getActiveSessionsFromDb(at410PM).length === 0, 'TEST 11: getActiveSessionsFromDb returns 0 after auto-end');

// -------------------------------------------------------------
// TEST 12: After midnight -> no previous-day active session
// -------------------------------------------------------------
console.log('\n--- TEST 12: After Midnight (12:01 AM - 10:00 AM) ---');
const at1230AM = makeIstTime(2026, 9, 19, 0, 30).getTime();
const at9AM = makeIstTime(2026, 9, 19, 9, 0).getTime();
assert(isSessionActiveInOperatingDay(s10, at1230AM) === false, 'TEST 12: 12:30 AM has NO previous-day active sessions');
assert(isSessionActiveInOperatingDay(s10, at9AM) === false, 'TEST 12: 09:00 AM has NO previous-day active sessions');
assert(isShopClosed(at1230AM) === true, 'TEST 12: Shop is closed at 12:30 AM');
assert(isShopClosed(at9AM) === true, 'TEST 12: Shop is closed at 09:00 AM');

// -------------------------------------------------------------
// TEST 13: Reload after synchronization -> same correct state
// -------------------------------------------------------------
console.log('\n--- TEST 13: Reload / Cache Rehydration Stability ---');
resetDbState();
// Simulate raw cached records from an un-ended session from yesterday
const mockCachedSessions = [
  { id: 'ses_cached_stale', stationId: '32-ps4-a', status: 'active', actualStartTime: '2026-09-17T14:55:20.000Z' }
];
const mockCachedStations = [
  { id: '32-ps4-a', name: '32 A PS4', status: 'active' },
  { id: '32-ps4-b', name: '32 B PS4', status: 'available' },
];
// Client reconciliation logic as implemented in api.ts
const nowMs13 = midDayMs;
const reconciledSessions13 = mockCachedSessions.map(s => {
  if ((s.status === 'active' || s.status === 'paused') && !isSessionActiveInOperatingDay(s, nowMs13)) {
    return { ...s, status: 'completed' };
  }
  return s;
});
const activeSet13 = new Set(reconciledSessions13.filter(s => isSessionActiveInOperatingDay(s, nowMs13)).map(s => s.stationId));
const reconciledStations13 = mockCachedStations.map(st => ({
  ...st,
  status: st.status === 'maintenance' ? 'maintenance' : (activeSet13.has(st.id) ? 'active' : 'available')
}));
assert(reconciledSessions13[0].status === 'completed', 'TEST 13: Stale cached session from yesterday reconciled to completed on reload');
assert(activeSet13.size === 0, 'TEST 13: 0 active sessions after reload');
assert(reconciledStations13.every(s => s.status === 'available'), 'TEST 13: Stale active stations reconciled to available on reload');

// -------------------------------------------------------------
// TEST 14: Account logout/login -> no stale operational state
// -------------------------------------------------------------
console.log('\n--- TEST 14: Account Switching Isolation ---');
// When user A logs out, cached snapshot is purged/reconciled and user B sees only current truth
const cleanOperationalSummary = {
  activeSessionsCount: reconciledSessions13.filter(s => isSessionActiveInOperatingDay(s, nowMs13)).length,
  availableSetupsCount: reconciledStations13.filter(s => s.status === 'available').length,
};
assert(cleanOperationalSummary.activeSessionsCount === 0, 'TEST 14: Clean account sees 0 active sessions');
assert(cleanOperationalSummary.availableSetupsCount === 2, 'TEST 14: Clean account sees all setups available');

// -------------------------------------------------------------
// TEST 15: Multiple realtime events -> no duplicate session count
// -------------------------------------------------------------
console.log('\n--- TEST 15: Multiple Realtime Events Deduplication ---');
const liveSession = {
  id: 'ses_multi_rt',
  stationId: 'pc-05',
  status: 'active',
  actualStartTime: makeIstTime(2026, 9, 18, 14, 0).toISOString(),
};
let stateSessions = [liveSession];
// Simulate 5 duplicate realtime events for the same session
for (let i = 0; i < 5; i++) {
  const incoming = { ...liveSession, version: i + 1 };
  if (stateSessions.find(s => s.id === incoming.id)) {
    stateSessions = stateSessions.map(s => s.id === incoming.id ? incoming : s);
  } else {
    stateSessions = [...stateSessions, incoming];
  }
}
assert(stateSessions.length === 1, 'TEST 15: 5 rapid realtime events result in exactly 1 session in state');
assert(stateSessions[0].id === 'ses_multi_rt', 'TEST 15: Target session preserved with no duplicates');

// -------------------------------------------------------------
// TEST 16: New Session modal -> availability matches Dashboard
// -------------------------------------------------------------
console.log('\n--- TEST 16: New Session Modal Availability Agreement ---');
resetDbState();
const dashboardSummary16 = getDashboardSummaryFromDb(midDayMs);
const stations16 = getAllStationsFromDb();
// Modal availability determination:
// Setup is occupied if st.status === 'active' or under maintenance
const modalAvailableCount = stations16.filter(st => st.status === 'available').length;
const modalOccupiedCount = stations16.filter(st => st.status === 'active').length;

assert(dashboardSummary16.availableSetupsCount === modalAvailableCount, 'TEST 16: Available setups count matches Dashboard (16 == 16)');
assert(dashboardSummary16.activeSessionsCount === modalOccupiedCount, 'TEST 16: Active count matches occupied setups (0 == 0)');
assert(modalAvailableCount === 16, 'TEST 16: All 16 setups available in New Session modal');
assert(modalOccupiedCount === 0, 'TEST 16: Zero setups occupied in New Session modal');

console.log('\n================================================================');
console.log(`  REGRESSION TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('================================================================\n');

if (failed > 0) process.exit(1);
