import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

import {
  SETUP_CAPACITY_REGISTRY,
  validateSetupCapacity,
  checkSlotAvailability,
  checkExtensionAvailability,
  getStationNextAvailable,
  MAX_FIXED_DURATION_MINUTES,
} from '../client/src/utils/availabilityEngine.ts';

import {
  getSessionTiming,
  AUTO_END_OVERTIME_SECONDS,
  VISIBLE_OVERTIME_SECONDS,
} from '../client/src/utils/sessionTiming.ts';

import {
  formatDurationHuman,
  formatClockTime12,
  STANDARD_BOOKING_SLOTS,
  getOperatingDayLimits,
} from '../shared/src/index.ts';

import type { GameSession, BookingRecord } from '../shared/src/index.ts';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string, details = '') {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${testName}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${testName} - ${details}`);
  }
}

console.log('================================================================');
console.log('  RD DASHBOARD — LOCKED SPEC 46 BUSINESS SCENARIOS TEST SUITE   ');
console.log('================================================================\n');

// Helper to construct Asia/Kolkata timestamps
function makeIstTime(year: number, month: number, day: number, hour: number, minute: number, second = 0): Date {
  // IST is UTC+5:30 -> subtract 5.5 hours from Date.UTC
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - 5.5 * 3600 * 1000);
}

const testDay = { year: 2026, month: 9, day: 19 };

// ─── 1. PHYSICAL SETUP INVENTORY VERIFICATION (Spec 1) ───────────────────────
console.log('--- 1. Physical Setup Inventory & Capacities (Spec 1) ---');
const setups = Object.values(SETUP_CAPACITY_REGISTRY);
assert(setups.length === 16, 'Exactly 16 physical setups configured');

const ps4Setups = setups.filter((s) => s.platform === 'PS4');
assert(ps4Setups.length === 3, 'Exactly 3 PS4 setups');
assert(ps4Setups.every((s) => s.category === '32_ps4' && s.maxPlayers === 1), 'All PS4 setups are 32" with max 1 player');
assert(!setups.some((s) => s.name.includes('50') && s.platform === 'PS4'), 'Strictly NO 50" PS4 exists');

const ps5_50 = setups.filter((s) => s.category === '50_ps5');
assert(ps5_50.length === 3, 'Exactly 3 50" PS5 setups (50 A, 50 B, 50 C)');
assert(ps5_50.every((s) => s.maxPlayers === 2), '50" PS5 has max 2 players');

const ps5_65 = setups.filter((s) => s.category === '65_ps5');
assert(ps5_65.length === 2, 'Exactly 2 65" PS5 setups (65 A, 65 B)');
assert(ps5_65.every((s) => s.maxPlayers === 4), '65" PS5 has max 4 players');

const pcSetups = setups.filter((s) => s.category === 'pc');
assert(pcSetups.length === 8, 'Exactly 8 PC setups');
assert(pcSetups.every((s) => s.maxPlayers === 1), 'All PC setups have max 1 player');
assert(SETUP_CAPACITY_REGISTRY['pc-01']?.name === 'PRO PC 01', 'pc-01 is named PRO PC 01');
assert(SETUP_CAPACITY_REGISTRY['pc-02']?.name === 'PRO PC 02', 'pc-02 is named PRO PC 02');

// Capacity validation tests
assert(validateSetupCapacity('32-ps4-a', 1).valid === true, '32" PS4 allows 1 player');
assert(validateSetupCapacity('32-ps4-a', 2).valid === false, '32" PS4 rejects 2 players');
assert(validateSetupCapacity('50-ps5-a', 2).valid === true, '50" PS5 allows 2 players');
assert(validateSetupCapacity('50-ps5-a', 3).valid === false, '50" PS5 rejects 3 players');
assert(validateSetupCapacity('65-ps5-a', 4).valid === true, '65" PS5 allows 4 players');
assert(validateSetupCapacity('65-ps5-a', 5).valid === false, '65" PS5 rejects 5 players');
assert(validateSetupCapacity('pc-01', 1).valid === true, 'PRO PC 01 allows 1 player');
assert(validateSetupCapacity('pc-01', 2).valid === false, 'PRO PC 01 rejects 2 players');

// ─── 2. SCENARIO A & B: Fixed Session + Advanced Booking Conflict (Spec 46 A/B)
console.log('\n--- 2. Scenario A & B: Fixed Session + Advanced Booking Overlap ---');
// Station: 32-ps4-a
// Fixed session A: 5:00 PM → 7:00 PM (17:00 → 19:00)
// Advanced booking B: 7:00 PM → 9:00 PM (19:00 → 21:00)
const sessionA: GameSession = {
  id: 'ses-a',
  stationId: '32-ps4-a',
  stationName: '32 A PS4',
  stationLabel: 'A',
  setupTypeId: '32_ps4',
  setupTitle: '32" PS4',
  platform: 'PS4',
  customerName: 'Player A',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 0).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 0).toISOString(),
  endTime: makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).toISOString(),
  currentEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).toISOString(),
  plannedDurationMinutes: 120,
  durationMinutes: 120,
  playerCount: 1,
  initialPlayerCount: 1,
  mode: 'FIXED',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const bookingB: BookingRecord = {
  id: 'bk-b',
  stationId: '32-ps4-a',
  stationName: '32 A PS4',
  stationLabel: 'A',
  setupTypeId: '32_ps4',
  setupTitle: '32" PS4',
  platform: 'PS4',
  customerName: 'Booking Customer B',
  scheduledDate: '2026-09-19',
  scheduledStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).toISOString(),
  scheduledEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 21, 0).toISOString(),
  durationMinutes: 120,
  playerCount: 1,
  status: 'SCHEDULED',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// Check 1: A new regular session attempting to run 6:30 PM → 7:30 PM must conflict with booking B
const overlapStartMs1 = makeIstTime(testDay.year, testDay.month, testDay.day, 18, 30).getTime();
const overlapEndMs1 = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 30).getTime();
const slotRes1 = checkSlotAvailability('32-ps4-a', overlapStartMs1, overlapEndMs1, [sessionA], [bookingB]);
assert(slotRes1.available === false, 'Regular session 6:30 → 7:30 PM is BLOCKED due to overlap with Booking B (7:00-9:00)');
assert(slotRes1.conflicts.some((c) => c.type === 'BOOKING_OVERLAP'), 'Conflict explicitly identifies BOOKING_OVERLAP');

// Check 2: A regular session attempting to start at 7:00 PM → 8:00 PM must conflict with booking B
const overlapStartMs2 = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).getTime();
const overlapEndMs2 = makeIstTime(testDay.year, testDay.month, testDay.day, 20, 0).getTime();
const slotRes2 = checkSlotAvailability('32-ps4-a', overlapStartMs2, overlapEndMs2, [sessionA], [bookingB]);
assert(slotRes2.available === false, 'Regular session 7:00 → 8:00 PM is BLOCKED by Booking B');

// Check 3: After booking B ends at 9:00 PM (21:00), 9:00 PM → 10:00 PM must be available
const afterBookingStartMs = makeIstTime(testDay.year, testDay.month, testDay.day, 21, 0).getTime();
const afterBookingEndMs = makeIstTime(testDay.year, testDay.month, testDay.day, 22, 0).getTime();
const slotRes3 = checkSlotAvailability('32-ps4-a', afterBookingStartMs, afterBookingEndMs, [sessionA], [bookingB]);
assert(slotRes3.available === true, 'Time slot after Booking B (9:00 PM → 10:00 PM) is AVAILABLE');

// ─── 3. SCENARIO C: Open Timer Blocks Regular and Advanced Booking (Spec 46 C) 
console.log('\n--- 3. Scenario C: Open Timer Blocks Regular and Advanced Booking ---');
// Station: 50-ps5-a
// Open Timer started at 5:00 PM
const sessionC: GameSession = {
  id: 'ses-c',
  stationId: '50-ps5-a',
  stationName: '50 A PS5',
  stationLabel: 'A',
  setupTypeId: '50_ps5',
  setupTitle: '50" PS5',
  platform: 'PS5',
  customerName: 'Open Gamer C',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 0).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 0).toISOString(),
  endTime: '',
  currentEndTime: '',
  plannedDurationMinutes: 0,
  durationMinutes: 0,
  playerCount: 2,
  initialPlayerCount: 2,
  mode: 'OPEN_TIMER',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// Check 1: Regular session requested 6:00 → 7:00 PM is blocked
const regStartC = makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).getTime();
const regEndC = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).getTime();
const slotResC1 = checkSlotAvailability('50-ps5-a', regStartC, regEndC, [sessionC], []);
assert(slotResC1.available === false, 'Regular session is BLOCKED when Open Timer is running');
assert(slotResC1.conflicts.some((c) => c.type === 'OPEN_TIMER'), 'Conflict explicitly identifies OPEN_TIMER with no fixed end');

// Check 2: Advanced booking requested later at 8:00 → 10:00 PM is ALSO blocked
const advStartC = makeIstTime(testDay.year, testDay.month, testDay.day, 20, 0).getTime();
const advEndC = makeIstTime(testDay.year, testDay.month, testDay.day, 22, 0).getTime();
const slotResC2 = checkSlotAvailability('50-ps5-a', advStartC, advEndC, [sessionC], []);
assert(slotResC2.available === false, 'Advanced booking is BLOCKED when Open Timer is running');
assert(slotResC2.conflicts.some((c) => c.type === 'OPEN_TIMER'), 'Open timer blocks future advanced booking as end is unknown');

// Check 3: Next available calculator returns null (Spec 4 & Spec 46 H)
const nextAvailC = getStationNextAvailable('50-ps5-a', regStartC, 60, [sessionC], []);
assert(nextAvailC === null, 'Scenario H: getStationNextAvailable strictly returns null ("After Open Timer ends")');

// ─── 4. SCENARIO D: Active Session + Future Booking Blocks Extension (Spec 46 D)
console.log('\n--- 4. Scenario D: Active Session + Future Booking Blocks Extension ---');
// Station: 65-ps5-a
// Active session: 5:00 → 6:00 PM (17:00 → 18:00)
// Future booking: 6:30 → 8:30 PM (18:30 → 20:30)
const sessionD: GameSession = {
  id: 'ses-d',
  stationId: '65-ps5-a',
  stationName: '65 A PS5',
  stationLabel: 'A',
  setupTypeId: '65_ps5',
  setupTitle: '65" PS5',
  platform: 'PS5',
  customerName: 'Active Gamer D',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 0).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 0).toISOString(),
  endTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  currentEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  plannedDurationMinutes: 60,
  durationMinutes: 60,
  playerCount: 3,
  initialPlayerCount: 3,
  mode: 'FIXED',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const bookingD: BookingRecord = {
  id: 'bk-d',
  stationId: '65-ps5-a',
  stationName: '65 A PS5',
  stationLabel: 'A',
  setupTypeId: '65_ps5',
  setupTitle: '65" PS5',
  platform: 'PS5',
  customerName: 'Reserved Group D',
  scheduledDate: '2026-09-19',
  scheduledStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 30).toISOString(),
  scheduledEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 20, 30).toISOString(),
  durationMinutes: 120,
  playerCount: 4,
  status: 'SCHEDULED',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// Check: +30 min extension on sessionD (even though 6:00-6:30 is technically a gap,
// Spec 10 & 15 state: If an upcoming scheduled booking exists on that setup, EXTENSION IS UNAVAILABLE)
const extResD30 = checkExtensionAvailability(sessionD, 30, [sessionD], [bookingD]);
assert(extResD30.canExtend === false, 'Extension is UNAVAILABLE when upcoming booking exists on the setup');
assert(extResD30.reason?.includes('EXTENSION UNAVAILABLE') === true, 'Reason explicitly states EXTENSION UNAVAILABLE');
assert(extResD30.reason?.includes('UPCOMING BOOKING') === true, 'Reason mentions upcoming booking window');

// ─── 5. SCENARIO E: Active Session Ends 5:15, Booking at 5:30 is Allowed (Spec 46 E)
console.log('\n--- 5. Scenario E: Active Session Ends 5:15, Booking at 5:30 is Allowed ---');
// Station: pc-03
// Active session ends 5:15 PM (17:15)
const sessionE: GameSession = {
  id: 'ses-e',
  stationId: 'pc-03',
  stationName: 'PC 03',
  stationLabel: '03',
  setupTypeId: 'pc_reg',
  setupTitle: 'Regular PC',
  platform: 'PC',
  customerName: 'PC Gamer E',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 16, 15).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 16, 15).toISOString(),
  endTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 15).toISOString(),
  currentEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 17, 15).toISOString(),
  plannedDurationMinutes: 60,
  durationMinutes: 60,
  playerCount: 1,
  initialPlayerCount: 1,
  mode: 'FIXED',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// Requested booking: 5:30 PM → 7:30 PM (17:30 → 19:30)
const reqStartE = makeIstTime(testDay.year, testDay.month, testDay.day, 17, 30).getTime();
const reqEndE = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 30).getTime();
const slotResE = checkSlotAvailability('pc-03', reqStartE, reqEndE, [sessionE], []);
assert(slotResE.available === true, 'Session ending at 5:15 PM allows requested booking at 5:30 PM (setup selectable)');

// ─── 6. SCENARIO F: Future Booking Conflict Rejects Overlapping Booking (Spec 46 F)
console.log('\n--- 6. Scenario F: Future Booking Conflict Rejects Overlap ---');
// Station: 50-ps5-b
// Future booking: 6:00 PM → 8:00 PM (18:00 → 20:00)
const bookingF: BookingRecord = {
  id: 'bk-f',
  stationId: '50-ps5-b',
  stationName: '50 B PS5',
  stationLabel: 'B',
  setupTypeId: '50_ps5',
  setupTitle: '50" PS5',
  platform: 'PS5',
  customerName: 'Customer F1',
  scheduledDate: '2026-09-19',
  scheduledStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  scheduledEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 20, 0).toISOString(),
  durationMinutes: 120,
  playerCount: 2,
  status: 'SCHEDULED',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// Requested booking: 7:00 PM → 9:00 PM (19:00 → 21:00) overlaps 7:00-8:00
const reqStartF = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).getTime();
const reqEndF = makeIstTime(testDay.year, testDay.month, testDay.day, 21, 0).getTime();
const slotResF = checkSlotAvailability('50-ps5-b', reqStartF, reqEndF, [], [bookingF]);
assert(slotResF.available === false, 'Requested booking 7:00 → 9:00 PM is REJECTED due to conflict with 6:00 → 8:00 PM booking');
assert(slotResF.conflicts[0]?.type === 'BOOKING_OVERLAP', 'Conflict type is BOOKING_OVERLAP');

// ─── 7. SCENARIO G: Past-Start Booking Elapsed & Remaining Calculation (Spec 46 G)
console.log('\n--- 7. Scenario G: Past-Start Booking Elapsed & Remaining Calculation ---');
// Current time: 5:13 PM (17:13)
const nowG = makeIstTime(testDay.year, testDay.month, testDay.day, 17, 13).getTime();

// Booking requested/started: 4:00 PM → 6:00 PM (16:00 → 18:00, 120 minutes)
const bookingSessionG: GameSession = {
  id: 'ses-g',
  stationId: '32-ps4-b',
  stationName: '32 B PS4',
  stationLabel: 'B',
  setupTypeId: '32_ps4',
  setupTitle: '32" PS4',
  platform: 'PS4',
  bookingId: 'bk-g',
  customerName: 'Late Arriving Customer G',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 16, 0).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 16, 0).toISOString(),
  endTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  currentEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  plannedDurationMinutes: 120,
  durationMinutes: 120,
  playerCount: 1,
  initialPlayerCount: 1,
  mode: 'FIXED',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const timingG = getSessionTiming(bookingSessionG, nowG);
// Elapsed from 4:00 PM (16:00) to 5:13 PM (17:13) is exactly 73 minutes (1h 13m = 4380 seconds)
const expectedElapsedSeconds = 73 * 60; // 4380s
// Remaining from 5:13 PM (17:13) to 6:00 PM (18:00) is exactly 47 minutes (2820 seconds)
const expectedRemainingSeconds = 47 * 60; // 2820s

assert(timingG.elapsedSeconds === expectedElapsedSeconds, 'Scenario G: Elapsed time is exactly 1h 13m (73 minutes = 4380s)');
assert(timingG.remainingSeconds === expectedRemainingSeconds, 'Scenario G: Remaining time is exactly 47m (2820s)');
assert(timingG.remainingSeconds !== 120 * 60, 'Scenario G: Timer did NOT restart a fresh 2-hour duration');

// ─── 8. SCENARIO H: Open Timer Has No Fake Next-Available Time (Spec 46 H) ─────
console.log('\n--- 8. Scenario H: Open Timer Has No Fake Next-Available Time ---');
// Station: pc-05 with active Open Timer
const sessionH: GameSession = {
  id: 'ses-h',
  stationId: 'pc-05',
  stationName: 'PC 05',
  stationLabel: '05',
  setupTypeId: 'pc_reg',
  setupTitle: 'Regular PC',
  platform: 'PC',
  customerName: 'Continuous PC User',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 14, 0).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 14, 0).toISOString(),
  endTime: '',
  currentEndTime: '',
  plannedDurationMinutes: 0,
  durationMinutes: 0,
  playerCount: 1,
  initialPlayerCount: 1,
  mode: 'OPEN_TIMER',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const fromTimeH = makeIstTime(testDay.year, testDay.month, testDay.day, 16, 0).getTime();
const nextAvailH = getStationNextAvailable('pc-05', fromTimeH, 60, [sessionH], []);
assert(nextAvailH === null, 'Open Timer station nextAvailable is strictly null (no fake time invented)');

// Timing on Open Timer
const timingH = getSessionTiming(sessionH, makeIstTime(testDay.year, testDay.month, testDay.day, 15, 20).getTime());
assert(timingH.isOpenTimer === true, 'Timing identifies as Open Timer');
assert(timingH.elapsedSeconds === 80 * 60, 'Open Timer elapsed calculates upward: 1h 20m = 80 min');
assert(timingH.isOverdue === false, 'Open Timer never triggers TIME OVER');

// ─── 9. LIFECYCLE: 10-Min TIME OVER & 2-Min Hidden Auto-End (Spec 14) ──────────
console.log('\n--- 9. Lifecycle: 10-Min Visible TIME OVER & 2-Min Hidden Auto-End ---');
// End time = 7:00 PM (19:00)
const endSessionI: GameSession = {
  id: 'ses-i',
  stationId: '32-ps4-c',
  stationName: '32 C PS4',
  stationLabel: 'C',
  setupTypeId: '32_ps4',
  setupTitle: '32" PS4',
  platform: 'PS4',
  customerName: 'Customer I',
  startTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  actualStartTime: makeIstTime(testDay.year, testDay.month, testDay.day, 18, 0).toISOString(),
  endTime: makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).toISOString(),
  currentEndTime: makeIstTime(testDay.year, testDay.month, testDay.day, 19, 0).toISOString(),
  plannedDurationMinutes: 60,
  durationMinutes: 60,
  playerCount: 1,
  initialPlayerCount: 1,
  mode: 'FIXED',
  isPaused: false,
  totalPauseSeconds: 0,
  status: 'active',
  extensions: [],
  playerChanges: [],
  pauseIntervals: [],
  transfers: [],
  foodOrders: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// At 7:05 PM (5 mins overdue): Visible TIME OVER +05:00
const timeAt1905 = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 5).getTime();
const timing1905 = getSessionTiming(endSessionI, timeAt1905);
assert(timing1905.isOverdue === true, 'At 7:05 PM: session is overdue');
assert(timing1905.visibleOverdueSeconds === 300, 'At 7:05 PM: visible overdue is +05:00 (300s)');
assert(timing1905.isInHiddenAutoEnd === false, 'At 7:05 PM: not in hidden auto-end');
assert(timing1905.isAutoEndDue === false, 'At 7:05 PM: auto-end is not yet due');

// At 7:11 PM (11 mins overdue): Visible overdue is capped at 10m (600s), in hidden auto-end
const timeAt1911 = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 11).getTime();
const timing1911 = getSessionTiming(endSessionI, timeAt1911);
assert(timing1911.visibleOverdueSeconds === VISIBLE_OVERTIME_SECONDS, 'At 7:11 PM: visible overdue is capped at 10 min (600s)');
assert(timing1911.isInHiddenAutoEnd === true, 'At 7:11 PM: inside hidden 2-min auto-end window (10m-12m)');
assert(timing1911.isAutoEndDue === false, 'At 7:11 PM: auto-end not yet due before 12m');

// At 7:12 PM (12 mins overdue): Auto-end is strictly DUE (720s)
const timeAt1912 = makeIstTime(testDay.year, testDay.month, testDay.day, 19, 12).getTime();
const timing1912 = getSessionTiming(endSessionI, timeAt1912);
assert(timing1912.isAutoEndDue === true, 'At 7:12 PM (+12:00 / 720s): isAutoEndDue is TRUE for automatic end');

// ─── 10. HARD CLOSING AT 11:30 PM (Spec 14 & Spec 15) ─────────────────────────
console.log('\n--- 10. Hard Closing at 11:30 PM (Spec 14 & 15) ---');
const lateStart = makeIstTime(testDay.year, testDay.month, testDay.day, 22, 0).getTime(); // 10:00 PM
// Slot for 2 hours (until 12:00 AM) must cross 11:30 PM closing
const slotCrossClosing = checkSlotAvailability('pc-01', lateStart, lateStart + 120 * 60_000, [], []);
assert(slotCrossClosing.available === false, 'Session extending past 11:30 PM is BLOCKED');
assert(slotCrossClosing.conflicts.some((c) => c.type === 'OUTSIDE_HOURS'), 'Conflict states outside operating hours');

console.log('\n================================================================');
console.log(`  TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('================================================================');

if (failed > 0) {
  process.exit(1);
} else {
  console.log('\nALL 8 LOCKED SPEC 46 SCENARIOS AND INVENTORY RULES PASSED PERFECTLY!\n');
}
