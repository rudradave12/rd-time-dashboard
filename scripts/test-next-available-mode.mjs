import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import {
  findNextAvailableSlot,
  getStationNextAvailable,
  checkSlotAvailability,
  formatWaitTimeHuman,
  SETUP_CAPACITY_REGISTRY,
} from '../client/src/utils/availabilityEngine.ts';
import { getOperatingDayLimits } from '../client/src/utils/timeFormat.ts';
import { assertSyntheticTestBusinessDate, resolveStagingMutationTarget } from './test-mutation-safety.mjs';

if (fs.existsSync('.env')) {
  process.loadEnvFile?.('.env');
}

function normalizeSupabaseUrl(value) {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

const unitOnly = process.argv.includes('--unit-only');
let supabase = null;
if (!unitOnly) {
  const { supabaseUrl, supabaseKey: SUPABASE_KEY } = resolveStagingMutationTarget();
  const SUPABASE_URL = normalizeSupabaseUrl(supabaseUrl);
  supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false },
  });
}

console.log('================================================================');
console.log('   TASK 3: FINAL "NEXT AVAILABLE" MODE VERIFICATION SUITE       ');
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

async function runAsyncTest(testId, name, fn) {
  try {
    await fn();
    console.log(`  [PASS] Test ${testId}: ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] Test ${testId}: ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

// Fixed anchor day for deterministic calculations: 2026-09-22 (Tuesday)
// Operating window: 10:00 AM to 11:30 PM IST (Asia/Kolkata)
const baseDate = new Date('2026-09-22T00:00:00+05:30');
function timeMs(hours, minutes = 0) {
  const d = new Date(baseDate.getTime());
  d.setHours(hours, minutes, 0, 0);
  return d.getTime();
}

// -------------------------------------------------------------
// Helper mock session & booking generators
// -------------------------------------------------------------
function makeSession(stationId, startHours, startMins, endHours, endMins, mode = 'FIXED', status = 'active') {
  const startMs = timeMs(startHours, startMins);
  const endMs = mode === 'OPEN_TIMER' ? null : timeMs(endHours, endMins);
  return {
    id: `sess_${Math.random().toString(36).substring(2, 8)}`,
    stationId,
    stationName: SETUP_CAPACITY_REGISTRY[stationId]?.name || stationId,
    customerName: 'Test Player',
    playerCount: 1,
    mode,
    status,
    startTime: new Date(startMs).toISOString(),
    actualStartTime: new Date(startMs).toISOString(),
    endTime: endMs ? new Date(endMs).toISOString() : undefined,
    currentEndTime: endMs ? new Date(endMs).toISOString() : undefined,
    plannedDurationMinutes: endMs ? Math.round((endMs - startMs) / 60000) : 0,
  };
}

function makeBooking(stationId, startHours, startMins, endHours, endMins, status = 'SCHEDULED') {
  const startMs = timeMs(startHours, startMins);
  const endMs = timeMs(endHours, endMins);
  return {
    id: `bk_${Math.random().toString(36).substring(2, 8)}`,
    stationId,
    stationName: SETUP_CAPACITY_REGISTRY[stationId]?.name || stationId,
    customerName: 'Advance Guest',
    playerCount: 1,
    status,
    scheduledStartTime: new Date(startMs).toISOString(),
    scheduledEndTime: new Date(endMs).toISOString(),
    durationMinutes: Math.round((endMs - startMs) / 60000),
  };
}

// -------------------------------------------------------------
// Test A: Setup free now → Next Available = NOW
// -------------------------------------------------------------
runTest('A', 'Setup free now → Next Available = NOW', () => {
  const now = timeMs(13, 0); // 1:00 PM
  const sessions = [];
  const bookings = [];

  const res = findNextAvailableSlot(60, sessions, bookings, '50_ps5', now);
  assert.ok(res.bestSlot, 'Must find a slot');
  assert.equal(res.bestSlot.isAvailableNow, true, 'Slot should be AVAILABLE NOW');
  assert.equal(res.bestSlot.startMs, now, 'Slot start must match current aligned time');
  assert.equal(res.bestSlot.endMs, timeMs(14, 0), 'Slot end must be 2:00 PM');
});

// -------------------------------------------------------------
// Test B: Setup has 55-minute gap → Do NOT use the gap
// -------------------------------------------------------------
runTest('B', 'Setup has 55-minute gap (1:05 PM -> 2:00 PM) → Do NOT use gap for 1-hour request', () => {
  const now = timeMs(13, 5); // 1:05 PM
  const stationId = '50-ps5-a';
  // Booking at 2:00 PM -> 4:00 PM
  const b = makeBooking(stationId, 14, 0, 16, 0);

  const nextStart = getStationNextAvailable(stationId, now, 60, [], [b]);
  // 55m gap cannot fit 60m. Earliest valid complete slot starts at 4:00 PM!
  assert.equal(nextStart, timeMs(16, 0), `Must skip 55m gap and begin at 4:00 PM (got ${nextStart})`);
  assert.notEqual(nextStart, now, 'Must NEVER use 55-minute gap');
});

// -------------------------------------------------------------
// Test C: Setup has exactly 1-hour valid window → Can use complete 1-hour slot
// -------------------------------------------------------------
runTest('C', 'Setup has exactly 1-hour valid window (1:00 PM -> 2:00 PM) → Accepted for 1h request', () => {
  const now = timeMs(13, 0); // 1:00 PM
  const stationId = '50-ps5-a';
  // Future booking starts at 2:00 PM
  const b = makeBooking(stationId, 14, 0, 16, 0);

  const nextStart = getStationNextAvailable(stationId, now, 60, [], [b]);
  assert.equal(nextStart, timeMs(13, 0), 'Exact 1-hour window 1:00 PM -> 2:00 PM must be valid');
});

// -------------------------------------------------------------
// Test D: Setup has 1h30 valid window → 1h request = valid
// -------------------------------------------------------------
runTest('D', 'Setup has 1h30 valid window (1:00 PM -> 2:30 PM) → 1h request is valid', () => {
  const now = timeMs(13, 0); // 1:00 PM
  const stationId = '50-ps5-a';
  const b = makeBooking(stationId, 14, 30, 16, 0); // Booking at 2:30 PM

  const nextStart = getStationNextAvailable(stationId, now, 60, [], [b]);
  assert.equal(nextStart, timeMs(13, 0), '1h request inside 1h30 gap must be valid starting now');
});

// -------------------------------------------------------------
// Test E: Setup has 1h30 valid window → 1h30 request = valid
// -------------------------------------------------------------
runTest('E', 'Setup has 1h30 valid window (1:00 PM -> 2:30 PM) → 1h30 request is valid', () => {
  const now = timeMs(13, 0); // 1:00 PM
  const stationId = '50-ps5-a';
  const b = makeBooking(stationId, 14, 30, 16, 0); // Booking at 2:30 PM

  const nextStart = getStationNextAvailable(stationId, now, 90, [], [b]);
  assert.equal(nextStart, timeMs(13, 0), '1h30 request inside 1h30 gap must be valid starting now');
});

// -------------------------------------------------------------
// Test F: Setup has 1h29 valid window → 1h30 request = invalid
// -------------------------------------------------------------
runTest('F', 'Setup has 1h29 valid window (1:00 PM -> 2:29 PM) → 1h30 request is invalid & skips', () => {
  const now = timeMs(13, 0); // 1:00 PM
  const stationId = '50-ps5-a';
  // Booking starts at 2:29 PM (89 minutes from now)
  const bStart = timeMs(14, 29);
  const bEnd = timeMs(16, 0);
  const b = {
    id: 'bk_test_89m',
    stationId,
    stationName: '50 A PS5',
    customerName: 'Early Guest',
    playerCount: 1,
    status: 'SCHEDULED',
    scheduledStartTime: new Date(bStart).toISOString(),
    scheduledEndTime: new Date(bEnd).toISOString(),
    durationMinutes: 91,
  };

  const nextStart = getStationNextAvailable(stationId, now, 90, [], [b]);
  // 89m window cannot fit 90m. Must skip past 4:00 PM
  assert.equal(nextStart, timeMs(16, 0), `Must skip 1h29 gap and start at 4:00 PM (got ${nextStart})`);
  assert.notEqual(nextStart, now, 'Must NEVER fit 90m in 89m gap');
});

// -------------------------------------------------------------
// Test G: Active fixed session → find next complete valid slot
// -------------------------------------------------------------
runTest('G', 'Active fixed session (1:00 PM -> 2:00 PM) → respect 10m grace + 1m safety buffer', () => {
  const now = timeMs(13, 30); // 1:30 PM
  const stationId = '50-ps5-a';
  // Active session ends at 2:00 PM. Grace buffer occupies until 2:11 PM.
  const s = makeSession(stationId, 13, 0, 14, 0);

  const nextStart = getStationNextAvailable(stationId, now, 60, [s], []);
  // Aligned 5-minute step after 2:11 PM is 2:15 PM!
  assert.equal(nextStart, timeMs(14, 15), `Next valid start must be 2:15 PM (got ${nextStart})`);
});

// -------------------------------------------------------------
// Test H: TIME OVER → use existing availability result
// -------------------------------------------------------------
runTest('H', 'TIME OVER session (ended 2:00 PM, now 2:05 PM) → occupied through grace, available at 2:15 PM', () => {
  const now = timeMs(14, 5); // 2:05 PM
  const stationId = '50-ps5-a';
  // Session ended 5 minutes ago, currently in overtime grace
  const s = makeSession(stationId, 13, 0, 14, 0);

  const nextStart = getStationNextAvailable(stationId, now, 60, [s], []);
  assert.equal(nextStart, timeMs(14, 15), `Must be available at 2:15 PM after TIME OVER grace (got ${nextStart})`);
});

// -------------------------------------------------------------
// Test I: Open Timer → no fake end estimate
// -------------------------------------------------------------
runTest('I', 'Open Timer running on Setup A → Setup A returns null; selects free Setup B', () => {
  const now = timeMs(13, 0);
  const openTimer = makeSession('50-ps5-a', 12, 0, 0, 0, 'OPEN_TIMER');

  // Direct check on station A
  const nextA = getStationNextAvailable('50-ps5-a', now, 60, [openTimer], []);
  assert.equal(nextA, null, 'Station running Open Timer must return null (no fake end estimate)');

  // Global Next Available search should select Setup B
  const res = findNextAvailableSlot(60, [openTimer], [], '50_ps5', now);
  assert.ok(res.bestSlot, 'Should find slot on another setup');
  assert.equal(res.bestSlot.stationId, '50-ps5-b', 'Must select 50-ps5-b since 50-ps5-a has Open Timer');
  assert.equal(res.bestSlot.isAvailableNow, true, 'Setup B is available now');
});

// -------------------------------------------------------------
// Test J: Future Advanced Booking → search after conflict
// -------------------------------------------------------------
runTest('J', 'Future Advanced Booking (2:00 PM -> 4:00 PM) → search after conflict', () => {
  const now = timeMs(13, 30); // 1:30 PM (only 30m before booking)
  const stationId = '65-ps5-a';
  const b = makeBooking(stationId, 14, 0, 16, 0);

  const nextStart = getStationNextAvailable(stationId, now, 60, [], [b]);
  assert.equal(nextStart, timeMs(16, 0), 'Must search and return slot after booking at 4:00 PM');
});

// -------------------------------------------------------------
// Test K: Multiple setups → choose earliest valid setup/slot
// -------------------------------------------------------------
runTest('K', 'Multiple setups → pick earliest valid start time', () => {
  const now = timeMs(13, 5); // 1:05 PM
  // Setup A: occupied until 4:00 PM
  const bA = makeBooking('50-ps5-a', 14, 0, 16, 0);
  // Setup B: occupied until 2:00 PM
  const bB = makeBooking('50-ps5-b', 13, 0, 14, 0);
  // Setup C (50 C PS4 / 32-ps4-d): independent 50_ps4 unit (not part of 50_ps5)
  const bC = makeBooking('32-ps4-d', 13, 0, 17, 0);

  const res = findNextAvailableSlot(60, [], [bA, bB, bC], '50_ps5', now);
  assert.ok(res.bestSlot);
  // Setup B becomes free at 2:00 PM, Setup A at 4:00 PM, Setup C at 5:00 PM -> chooses Setup B
  assert.equal(res.bestSlot.stationId, '50-ps5-b', 'Must choose earliest setup (50-ps5-b)');
  assert.equal(res.bestSlot.startMs, timeMs(14, 0), 'Earliest start time must be 2:00 PM');
  assert.equal(res.bestSlot.isAvailableNow, false, 'Future slot, not available now');
});

// -------------------------------------------------------------
// Test L: Multiple future bookings → find earliest complete valid slot
// -------------------------------------------------------------
runTest('L', 'Multiple future bookings (1:00-2:00 and 2:30-3:30) → skip 30m gap, find 3:30 PM', () => {
  const now = timeMs(12, 30); // 12:30 PM
  const stationId = '32-ps4-a';
  const b1 = makeBooking(stationId, 13, 0, 14, 0);
  const b2 = makeBooking(stationId, 14, 30, 15, 30);

  // 12:30 -> 1:00 is 30m (cannot fit 60m)
  // 2:00 -> 2:30 is 30m (cannot fit 60m)
  // 3:30 onwards is free
  const nextStart = getStationNextAvailable(stationId, now, 60, [], [b1, b2]);
  assert.equal(nextStart, timeMs(15, 30), `Must skip both 30m gaps and return 3:30 PM (got ${nextStart})`);
});

// -------------------------------------------------------------
// Test M: Near 11:30 PM → never cross hard close
// -------------------------------------------------------------
runTest('M', 'Near 11:30 PM → never cross 11:30 PM hard close', () => {
  const now = timeMs(21, 30); // 9:30 PM
  // Requesting 2.5 hours (150m) -> 9:30 PM + 2.5h = 12:00 AM (midnight), crosses 11:30 PM
  const res = findNextAvailableSlot(150, [], [], 'ALL', now);
  assert.equal(res.bestSlot, null, 'Must return null if session would cross 11:30 PM');
  assert.ok(res.reason?.includes('11:30 PM'), 'Reason must mention 11:30 PM hard close');
});

// -------------------------------------------------------------
// Test N: Multi-setup Advanced Booking → preserve 50_ps5 (A & B) vs 50_ps4 (C) separation
// -------------------------------------------------------------
runTest('N', 'Multi-setup Advanced Booking (50 A & 50 B booked) → marks 50_ps5 occupied while 50 C PS4 stays free', () => {
  const now = timeMs(13, 0);
  const b1 = makeBooking('50-ps5-a', 13, 0, 15, 0);
  const b2 = makeBooking('50-ps5-b', 13, 0, 15, 0);
  const resPs5Full = findNextAvailableSlot(60, [], [b1, b2], '50_ps5', now);
  assert.ok(resPs5Full.bestSlot);
  assert.equal(resPs5Full.bestSlot.startMs, timeMs(15, 0), 'Both 50_ps5 setups (50 A & 50 B) occupied, earliest slot is 3:00 PM');

  const resPs4Free = findNextAvailableSlot(60, [], [b1, b2], '50_ps4', now);
  assert.equal(resPs4Free.bestSlot?.stationId, '32-ps4-d', '50 C PS4 must remain free when only 50 A & 50 B PS5 are booked');
  assert.equal(resPs4Free.bestSlot?.isAvailableNow, true, '50 C PS4 must be available NOW');

  const b3 = makeBooking('32-ps4-d', 13, 0, 15, 0);
  const resPs4Booked = findNextAvailableSlot(60, [], [b1, b2, b3], '50_ps4', now);
  assert.equal(resPs4Booked.bestSlot?.startMs, timeMs(15, 0), '50 C PS4 booked until 3:00 PM');
});

// -------------------------------------------------------------
// Test O: Daily Token System receives normal token on booking creation
// -------------------------------------------------------------
if (!unitOnly) {
await runAsyncTest('O', 'Confirmed Next Available booking receives daily token (TOKEN #XXX)', async () => {
  const testDate = '2099-01-03';
  assertSyntheticTestBusinessDate(testDate);
  // Clean up
  await supabase.from('daily_token_sequences').delete().eq('business_date', testDate);

  const mutationId = `mut_test_${Date.now()}`;
  const payload = {
    stationId: '50-ps5-a',
    setupTypeId: '50_ps5',
    playerCount: 1,
    customerName: 'NextAvail Guest',
    customerPhone: '9876543210',
    scheduledStartTime: '2099-01-03T10:00:00.000Z',
    durationMinutes: 60,
    businessDate: testDate,
  };

  const { data, error } = await supabase.rpc('rd_apply_mutation_core', {
    p_operation: 'create_booking',
    p_payload: payload,
    p_mutation_id: mutationId,
    p_client_timestamp: new Date().toISOString(),
  });

  assert.equal(error, null, `RPC must not error: ${error?.message}`);
  assert.ok(data?.booking, 'Booking must be returned');
  assert.equal(data.booking.tokenNumber, 1, 'First token on date must be 1');
  assert.equal(data.booking.tokenDisplay, 'TOKEN #001', `Token display must be TOKEN #001 (got ${data.booking.tokenDisplay})`);

  // Clean up test record
  await supabase.from('operational_events').delete().eq('mutation_id', mutationId);
  await supabase.from('mutation_receipts').delete().eq('mutation_id', mutationId);
  await supabase.from('bookings').delete().eq('id', data.booking.id);
  await supabase.from('daily_token_sequences').delete().eq('business_date', testDate);
});
}

// -------------------------------------------------------------
// Test P: Offline queue integration & formatWaitTimeHuman helper
// -------------------------------------------------------------
runTest('P', 'formatWaitTimeHuman helper formats wait time cleanly', () => {
  assert.equal(formatWaitTimeHuman(115), '1H 55M');
  assert.equal(formatWaitTimeHuman(60), '1H');
  assert.equal(formatWaitTimeHuman(45), '45M');
  assert.equal(formatWaitTimeHuman(120), '2H');
  assert.equal(formatWaitTimeHuman(0), '');
  assert.equal(formatWaitTimeHuman(-10), '');
});

console.log('\n================================================================');
console.log(`TOTAL TESTS: ${passedTests + failedTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
console.log('================================================================\n');

if (failedTests > 0) {
  process.exit(1);
}
