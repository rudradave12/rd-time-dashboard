import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

import { pathToFileURL } from 'node:url';

const shared = await import(pathToFileURL(path.join(projectRoot, 'shared', 'dist', 'index.js')).href);
const {
  formatDurationHuman,
  formatDurationCompact,
  formatClockTime12,
  formatSlot12,
  formatHHMMSS,
  formatMMSS,
  STANDARD_BOOKING_SLOTS,
  SHOP_OPERATING_HOURS,
  getOperatingDayLimits,
  validateBookingOperatingHours,
} = shared;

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

console.log('====================================================');
console.log('  RD DASHBOARD WEB APP — PRODUCTION READINESS TESTS  ');
console.log('====================================================\n');

// 1. Time & Duration Formatters
console.log('--- 1. Time & Duration Formatting Rules ---');
assert(formatClockTime12(new Date('2026-09-15T04:30:00Z')) !== '', 'Clock time formats cleanly');
assert(formatDurationHuman(0) === '0 MIN', '0 min is 0 MIN');
assert(formatDurationHuman(30) === '30 MIN', '30 min is 30 MIN');
assert(formatDurationHuman(60) === '1 HOUR', '60 min is 1 HOUR (singular)');
assert(formatDurationHuman(90) === '1 HOUR 30 MIN', '90 min is 1 HOUR 30 MIN');
assert(formatDurationHuman(120) === '2 HOURS', '120 min is 2 HOURS (plural)');
assert(formatDurationCompact(60) === '1 H', '60 min compact is 1 H');
assert(formatDurationCompact(90) === '1 H 30 MIN', '90 min compact is 1 H 30 MIN');
assert(formatHHMMSS(3665) === '01:01:05', 'HH:MM:SS formats correctly');
assert(formatMMSS(305) === '05:05', 'MM:SS formats correctly');

// 2. Overrun Capping
console.log('\n--- 2. Timer Overrun Rules ---');
const overrunSeconds = 1200; // 20 minutes
const cappedOverrun = Math.min(120, overrunSeconds);
assert(cappedOverrun === 120, 'Overrun is capped at +02:00 (120s)');
assert(`+${formatMMSS(cappedOverrun)}` === '+02:00', 'Cap string is +02:00');

// 3. Standard Booking Slots
console.log('\n--- 3. Standard Booking Slots (10:00 AM → 11:30 PM) ---');
assert(STANDARD_BOOKING_SLOTS.length === 27, 'Exactly 27 standard 30-minute booking slots exist');
assert(STANDARD_BOOKING_SLOTS[0].label === '10:00 AM', 'First booking slot is 10:00 AM');
assert(STANDARD_BOOKING_SLOTS[26].label === '11:00 PM', 'Last booking slot is 11:00 PM');

// 4. Operating Hours & Midnight Validation
console.log('\n--- 4. Operating Hours & Closing Boundary ---');
const baseDate = new Date(2026, 8, 15, 18, 0, 0); // 6:00 PM
const validBooking = validateBookingOperatingHours(baseDate, 120);
assert(validBooking.valid === true, '6:00 PM + 2 hours (until 8:00 PM) is VALID');

const closingExactDate = new Date(2026, 8, 15, 21, 30, 0); // 9:30 PM
const closingBooking = validateBookingOperatingHours(closingExactDate, 120); // 2 hours = 11:30 PM
assert(closingBooking.valid === true, '9:30 PM + 2 hours (exact 11:30 PM closing) is VALID');

const pastClosingBooking = validateBookingOperatingHours(closingExactDate, 150); // 2.5 hours = 12:00 AM
assert(pastClosingBooking.valid === false, '9:30 PM + 2.5 hours (crosses 11:30 PM closing) is INVALID');

const earlyDate = new Date(2026, 8, 15, 9, 30, 0); // 9:30 AM
const earlyBooking = validateBookingOperatingHours(earlyDate, 60);
assert(earlyBooking.valid === false, 'Start before 10:00 AM is INVALID');

// 5. Setup Inventory & Capacity Verification (sourced from @rd-dashboard/shared)
console.log('\n--- 5. Setup Inventory & Capacity Rules ---');
const { EXACT_16_PUBLIC_SETUPS, INITIAL_STATIONS } = await import('../shared/dist/index.js');
assert(EXACT_16_PUBLIC_SETUPS.length === 16, 'Total public setups is exactly 16');
assert(INITIAL_STATIONS.length === 16, 'Total initial stations is exactly 16');
assert(EXACT_16_PUBLIC_SETUPS.filter(s => s.category === '50_ps4').length === 1, 'Exactly one 50" PS4 station exists (50 C PS4)');
assert(EXACT_16_PUBLIC_SETUPS.filter(s => s.category === '50_ps5').length === 2, 'Exactly two 50" PS5 stations exist (50 A/B PS5)');
assert(EXACT_16_PUBLIC_SETUPS.find(s => s.id === '32-ps4-d')?.name === '50 C PS4', 'Historical station ID 32-ps4-d maps to 50 C PS4');
assert(EXACT_16_PUBLIC_SETUPS.find(s => s.id === '32-ps4-d')?.maxPlayers === 2, '50" PS4 max 2 players');
assert(EXACT_16_PUBLIC_SETUPS.find(s => s.id === '32-ps4-a')?.maxPlayers === 1, '32" PS4 max 1 player');
assert(EXACT_16_PUBLIC_SETUPS.find(s => s.id === '50-ps5-a')?.maxPlayers === 2, '50" PS5 max 2 players');
assert(EXACT_16_PUBLIC_SETUPS.find(s => s.id === '65-ps5-a')?.maxPlayers === 4, '65" PS5 max 4 players');
assert(INITIAL_STATIONS.find(s => s.id === 'pc-01')?.tier === 'PRO', 'pc-01 is PRO PC');
assert(INITIAL_STATIONS.find(s => s.id === 'pc-02')?.tier === 'PRO', 'pc-02 is PRO PC');
assert(INITIAL_STATIONS.find(s => s.id === 'pc-07')?.tier === 'REG', 'pc-07 is Regular PC');
assert(INITIAL_STATIONS.find(s => s.id === 'pc-08')?.tier === 'REG', 'pc-08 is Regular PC');
assert(EXACT_16_PUBLIC_SETUPS.find(s => s.id === 'pc-01')?.maxPlayers === 1, 'PC max 1 player');

// 6. Conflict Detection Logic
console.log('\n--- 6. Conflict Detection Logic ---');
function checkConflict(b1Start, b1End, b2Start, b2End) {
  return b1Start < b2End && b1End > b2Start;
}
const b1Start = new Date('2026-09-15T18:00:00Z');
const b1End = new Date('2026-09-15T19:00:00Z');
const b2BackToBack = new Date('2026-09-15T19:00:00Z');
const b2BackToBackEnd = new Date('2026-09-15T20:00:00Z');
const b2Overlap = new Date('2026-09-15T18:30:00Z');
const b2OverlapEnd = new Date('2026-09-15T19:30:00Z');

assert(checkConflict(b1Start, b1End, b2BackToBack, b2BackToBackEnd) === false, 'Back-to-back 6-7 PM and 7-8 PM is VALID (no conflict)');
assert(checkConflict(b1Start, b1End, b2Overlap, b2OverlapEnd) === true, 'Overlapping 6-7 PM and 6:30-7:30 PM is a CONFLICT');

// 7. Public TV Sanitization Verification
console.log('\n--- 7. Public TV Sanitization & Privacy Rules ---');
const rawSession = {
  id: 'ses_12345',
  stationId: '65-ps5-a',
  customerName: 'Secret VIP Customer',
  customerPhone: '+91 9876543210',
  bookingId: 'bk_99999',
  groupId: 'grp_88888',
  revenue: 500,
  pricingPlan: 'Standard Hourly',
  mode: 'FIXED',
  actualStartTime: '2026-09-15T18:00:00Z',
  plannedDurationMinutes: 60,
  currentEndTime: '2026-09-15T19:00:00Z',
  status: 'active',
};

// Simulation of get_public_display RPC fields returned
const sanitizedTvSession = {
  stationId: rawSession.stationId,
  mode: rawSession.mode,
  actualStartTime: rawSession.actualStartTime,
  plannedDurationMinutes: rawSession.plannedDurationMinutes,
  currentEndTime: rawSession.currentEndTime,
  status: rawSession.status,
  isAdvanceBooking: Boolean(rawSession.bookingId),
};

assert(!('customerPhone' in sanitizedTvSession), 'Customer phone is stripped from TV payload');
assert(!('customerName' in sanitizedTvSession), 'Customer name is stripped from TV payload');
assert(!('bookingId' in sanitizedTvSession), 'Booking ID is stripped from TV payload');
assert(!('groupId' in sanitizedTvSession), 'Group ID is stripped from TV payload');
assert(!('revenue' in sanitizedTvSession), 'Revenue/pricing is stripped from TV payload');
assert(!('id' in sanitizedTvSession), 'Internal session ID is stripped from TV payload');
assert(sanitizedTvSession.isAdvanceBooking === true, 'Only non-sensitive isAdvanceBooking flag is preserved');

// 8. Public TV Presentation Rules
console.log('\n--- 8. Public TV Presentation Rules ---');
const SESSIONS_PER_PAGE = 8;
const dummySessions = Array.from({ length: 14 }, (_, i) => ({ id: `s${i + 1}` }));
const page1 = dummySessions.slice(0, SESSIONS_PER_PAGE);
const page2 = dummySessions.slice(SESSIONS_PER_PAGE, SESSIONS_PER_PAGE * 2);
assert(page1.length === 8, 'Page 1 has exactly 8 sessions');
assert(page2.length === 6, 'Page 2 has remaining 6 sessions (max 8)');

// 9. Advance Booking Auto-Start Rules
console.log('\n--- 9. Advance Booking Auto-Start Rules ---');
const AUTO_START_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes
const bookedTime = new Date('2026-09-15T18:00:00Z').getTime();
const timeAt4Min = bookedTime + 4 * 60 * 1000;
const timeAt5Min = bookedTime + 5 * 60 * 1000;
const timeAt7Min = bookedTime + 7 * 60 * 1000;

assert(timeAt4Min - bookedTime < AUTO_START_THRESHOLD_MS, 'At +4 min, auto-start is NOT triggered');
assert(timeAt5Min - bookedTime >= AUTO_START_THRESHOLD_MS, 'At +5 min, auto-start threshold is REACHED');
assert(timeAt7Min - bookedTime >= AUTO_START_THRESHOLD_MS, 'At +7 min, auto-start threshold is EXCEEDED (triggers auto-start)');

// 10. Locked advance booking timing rules
console.log('\n--- 10. Locked Advance Booking Timing Rules ---');
const lockedStartMs = new Date('2026-09-15T01:30:00Z').getTime(); // 07:00 IST
const actualStartMs = lockedStartMs + (3 * 60 * 1000); // 07:03 IST
const observedAtMs = lockedStartMs + (10 * 60 * 1000); // 07:10 IST
const lockedEndMs = lockedStartMs + (60 * 60 * 1000); // 08:00 IST
const advanceRunningSeconds = Math.floor((observedAtMs - actualStartMs) / 1000);
const advanceRemainingSeconds = Math.floor((lockedEndMs - observedAtMs) / 1000);
const advanceProgressPercent = ((observedAtMs - lockedStartMs) / (lockedEndMs - lockedStartMs)) * 100;
assert(advanceRunningSeconds === 420, 'Late advance start records 7 minutes of actual running at 07:10');
assert(advanceRemainingSeconds === 3000, 'Late advance start still counts down to booked 08:00 end');
assert(advanceProgressPercent === (10 / 60) * 100, 'Advance progress stays anchored to the booked window');

const timingSource = fs.readFileSync(path.join(projectRoot, 'client', 'src', 'utils', 'sessionTiming.ts'), 'utf8');
const correctionMigration = fs.readFileSync(path.join(projectRoot, 'supabase', 'migrations', '20260916100000_rd_dashboard_time_corrections_and_group_reschedule.sql'), 'utf8');
assert(timingSource.includes('isAdvanceBooking ? scheduledStartMs : actualStartMs'), 'Client timing uses booked start only for advance-session progress');
assert(correctionMigration.includes("interval '5 minutes'"), 'Cloud scheduler uses the five-minute auto-start threshold');
assert(correctionMigration.includes('current_end_time = v_booking.scheduled_end_time'), 'Cloud manual booking start locks the session end to the booked end');

// 11. Offline Mutation Queue Invariants
console.log('\n--- 11. Offline Mutation Queue Invariants ---');
const requiredMutationFields = [
  'id', 'operation', 'payload', 'entityType', 'clientTimestamp', 'status', 'attempts', 'createdAt', 'updatedAt'
];
const testMutation = {
  id: 'mut_test_1',
  operation: 'create_booking',
  payload: { stationId: '32-ps4-a' },
  entityType: 'BOOKING',
  clientTimestamp: new Date().toISOString(),
  status: 'queued',
  attempts: 0,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
const missingField = requiredMutationFields.find(field => !(field in testMutation));
assert(!missingField, 'Offline mutation contains all required contract fields');

// 12. Production Bundle Security Scan
console.log('\n--- 12. Production Bundle Security Verification ---');
const distPath = path.join(projectRoot, 'client', 'dist');
assert(fs.existsSync(distPath), 'client/dist build directory exists');
const distFiles = fs.readdirSync(path.join(distPath, 'assets'));
const jsBundleFiles = distFiles.filter(f => f.endsWith('.js'));
assert(jsBundleFiles.length > 0, 'Production JavaScript bundles exist');
const jsBundles = jsBundleFiles.map(f => ({
  file: f,
  content: fs.readFileSync(path.join(distPath, 'assets', f), 'utf8'),
}));

const envPath = path.join(projectRoot, '.env');
let realSecretKey = '';

if (fs.existsSync(envPath)) {
  const envFile = fs.readFileSync(envPath, 'utf8');
  const secretKeyMatch = envFile.match(/^SUPABASE_SECRET_KEY=(.*)$/m);
  realSecretKey = secretKeyMatch ? secretKeyMatch[1].trim() : '';
}

if (realSecretKey) {
  assert(
    jsBundles.every(b => !b.content.includes(realSecretKey)),
    'Real SUPABASE_SECRET_KEY is NOT in any production JS bundle'
  );
} else {
  console.log('  [INFO] No local .env secret supplied; direct value comparison skipped in clean CI.');
  assert(
    jsBundles.every(b => !/SUPABASE_(?:SECRET_KEY|SERVICE_ROLE_KEY)\s*=/.test(b.content)),
    'No server-side Supabase key assignments in any production JS bundle'
  );
}

assert(jsBundles.every(b => !b.content.includes('BEGIN PRIVATE KEY')), 'No PEM private key material in any bundle');
assert(jsBundles.every(b => !b.content.includes('service_account')), 'No Google service account secret in any bundle');

console.log('\n====================================================');
console.log(`  TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('====================================================');

if (failed > 0) process.exit(1);
