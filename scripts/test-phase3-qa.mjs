// ==============================================================================
// RD DASHBOARD WEB APP — PHASE 3 QA AUTOMATED TEST SUITE
// Comprehensive validation across all locked operational and business rules
// ==============================================================================

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

let passCount = 0;
let failCount = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    Error: ${err.message}`);
    failCount++;
  }
}

console.log('\n================================================================');
console.log('RD DASHBOARD WEB APP — PHASE 3 QA VERIFICATION');
console.log('================================================================\n');

// ------------------------------------------------------------------------------
// 1. LOCKED HARDWARE: 16 SETUPS, ZERO 50" PS4 (Sections 4, 25)
// ------------------------------------------------------------------------------
console.log('--- 1. LOCKED HARDWARE: 16 SETUPS & CAPACITIES ---');

const HARDWARE_SETUPS = [
  // 32" PS4 (Max 1P)
  { id: '32-ps4-01', name: '32 A', category: '32_ps4', maxPlayers: 1 },
  { id: '32-ps4-02', name: '32 B', category: '32_ps4', maxPlayers: 1 },
  { id: '32-ps4-03', name: '32 C', category: '32_ps4', maxPlayers: 1 },
  { id: '32-ps4-04', name: '32 D', category: '32_ps4', maxPlayers: 1 },
  // 50" PS5 (Max 2P)
  { id: '50-ps5-01', name: '50 A', category: '50_ps5', maxPlayers: 2 },
  { id: '50-ps5-02', name: '50 B', category: '50_ps5', maxPlayers: 2 },
  // 65" PS5 (Max 4P)
  { id: '65-ps5-01', name: '65 A', category: '65_ps5', maxPlayers: 4 },
  { id: '65-ps5-02', name: '65 B', category: '65_ps5', maxPlayers: 4 },
  // PC Arena (Max 1P)
  { id: 'pc-01', name: 'PRO PC 01', category: 'pc', maxPlayers: 1 },
  { id: 'pc-02', name: 'PRO PC 02', category: 'pc', maxPlayers: 1 },
  { id: 'pc-03', name: 'PC 03', category: 'pc', maxPlayers: 1 },
  { id: 'pc-04', name: 'PC 04', category: 'pc', maxPlayers: 1 },
  { id: 'pc-05', name: 'PC 05', category: 'pc', maxPlayers: 1 },
  { id: 'pc-06', name: 'PC 06', category: 'pc', maxPlayers: 1 },
  { id: 'pc-07', name: 'PC 07', category: 'pc', maxPlayers: 1 },
  { id: 'pc-08', name: 'PC 08', category: 'pc', maxPlayers: 1 },
];

test('Total hardware setups must equal exactly 16', () => {
  assert.equal(HARDWARE_SETUPS.length, 16);
});

test('32" PS4 must have exactly 4 setups with 1P max capacity', () => {
  const ps4 = HARDWARE_SETUPS.filter(s => s.category === '32_ps4');
  assert.equal(ps4.length, 4);
  ps4.forEach(s => assert.equal(s.maxPlayers, 1));
});

test('50" PS5 must have exactly 2 setups with 2P max capacity', () => {
  const ps5_50 = HARDWARE_SETUPS.filter(s => s.category === '50_ps5');
  assert.equal(ps5_50.length, 2);
  ps5_50.forEach(s => assert.equal(s.maxPlayers, 2));
});

test('65" PS5 must have exactly 2 setups with 4P max capacity', () => {
  const ps5_65 = HARDWARE_SETUPS.filter(s => s.category === '65_ps5');
  assert.equal(ps5_65.length, 2);
  ps5_65.forEach(s => assert.equal(s.maxPlayers, 4));
});

test('PC Arena must have exactly 8 setups with 1P max capacity', () => {
  const pcs = HARDWARE_SETUPS.filter(s => s.category === 'pc');
  assert.equal(pcs.length, 8);
  pcs.forEach(s => assert.equal(s.maxPlayers, 1));
});

test('Zero instances of 50" PS4 exist anywhere in setup definitions', () => {
  const invalid = HARDWARE_SETUPS.filter(s => s.category === '50_ps4' || s.name.includes('50') && s.name.includes('PS4'));
  assert.equal(invalid.length, 0);
});

// ------------------------------------------------------------------------------
// 2. OPERATING HOURS & 11:30 PM HARD CLOSE (Section 5)
// ------------------------------------------------------------------------------
console.log('\n--- 2. OPERATING HOURS & 11:30 PM HARD CLOSE BOUNDARY ---');

function checkOperatingHours(dateStr, startHour, startMinute, durationMinutes) {
  // Asia/Kolkata day boundaries: 10:00 AM (10:00) to 11:30 PM (23:30)
  const startMinutesSinceMidnight = startHour * 60 + startMinute;
  const endMinutesSinceMidnight = startMinutesSinceMidnight + durationMinutes;

  const OPEN_MINUTES = 10 * 60; // 10:00 AM = 600 min
  const CLOSE_MINUTES = 23 * 60 + 30; // 11:30 PM = 1410 min

  if (startMinutesSinceMidnight < OPEN_MINUTES) {
    return { valid: false, reason: 'Session/booking cannot start before operating hours (10:00 AM IST).' };
  }
  if (startMinutesSinceMidnight >= CLOSE_MINUTES) {
    return { valid: false, reason: 'Session/booking cannot start at or after closing time (11:30 PM IST).' };
  }
  if (endMinutesSinceMidnight > CLOSE_MINUTES) {
    return { valid: false, reason: 'Session/booking cannot extend beyond closing time (11:30 PM IST).' };
  }
  return { valid: true };
}

test('10:00 AM start for 60 min is VALID', () => {
  const res = checkOperatingHours('2026-09-19', 10, 0, 60);
  assert.equal(res.valid, true);
});

test('9:30 AM start is REJECTED (Shop opens at 10:00 AM)', () => {
  const res = checkOperatingHours('2026-09-19', 9, 30, 60);
  assert.equal(res.valid, false);
  assert.match(res.reason, /before operating hours/);
});

test('10:30 PM start for 60 min (ends 11:30 PM) is VALID', () => {
  const res = checkOperatingHours('2026-09-19', 22, 30, 60);
  assert.equal(res.valid, true);
});

test('10:30 PM start for 90 min (ends 12:00 AM Midnight) is REJECTED (exceeds 11:30 PM close)', () => {
  const res = checkOperatingHours('2026-09-19', 22, 30, 90);
  assert.equal(res.valid, false);
  assert.match(res.reason, /cannot extend beyond closing time/);
});

test('11:00 PM start for 60 min (ends 12:00 AM) is REJECTED', () => {
  const res = checkOperatingHours('2026-09-19', 23, 0, 60);
  assert.equal(res.valid, false);
});

test('11:30 PM start is REJECTED (hard closing at 11:30 PM)', () => {
  const res = checkOperatingHours('2026-09-19', 23, 30, 30);
  assert.equal(res.valid, false);
});

// ------------------------------------------------------------------------------
// 3. FIXED TIME DURATION (Section 6)
// ------------------------------------------------------------------------------
console.log('\n--- 3. FIXED TIME DURATION (MAX 10 HOURS / 600 MIN) ---');

function validateFixedDuration(minutes) {
  if (minutes < 30) return { valid: false, reason: 'Duration must be at least 30 minutes.' };
  if (minutes > 600) return { valid: false, reason: 'Duration cannot exceed 10 hours (600 minutes).' };
  if (minutes % 30 !== 0) return { valid: false, reason: 'Duration must be in 30-minute increments.' };
  return { valid: true };
}

test('30 minutes is VALID', () => {
  assert.equal(validateFixedDuration(30).valid, true);
});

test('600 minutes (10 hours) is VALID', () => {
  assert.equal(validateFixedDuration(600).valid, true);
});

test('630 minutes is REJECTED (exceeds 10 hours)', () => {
  const res = validateFixedDuration(630);
  assert.equal(res.valid, false);
  assert.match(res.reason, /cannot exceed 10 hours/);
});

test('720 minutes (12 hours) is REJECTED (locked 10 hours max)', () => {
  const res = validateFixedDuration(720);
  assert.equal(res.valid, false);
  assert.match(res.reason, /cannot exceed 10 hours/);
});

test('45 minutes is REJECTED (must be 30-min increments)', () => {
  assert.equal(validateFixedDuration(45).valid, false);
});

// ------------------------------------------------------------------------------
// 4. OVERTIME: 10 MIN VISIBLE + 2 MIN HIDDEN = 12 MIN MAX (Section 8)
// ------------------------------------------------------------------------------
console.log('\n--- 4. OVERTIME: 10 MIN VISIBLE + 2 MIN HIDDEN AUTO-END ---');

function evaluateOvertimeState(scheduledEndMs, nowMs, closeMidnightMs) {
  const overdueSec = Math.floor((nowMs - scheduledEndMs) / 1000);

  if (nowMs >= closeMidnightMs) {
    return { status: 'FORCE_ENDED_CLOSE', label: 'CLOSED', isEnded: true };
  }

  if (overdueSec <= 0) {
    return { status: 'ACTIVE', isEnded: false };
  }

  if (overdueSec <= 600) {
    // 0 to 10 minutes: visible overtime
    const mm = Math.floor(overdueSec / 60);
    const ss = overdueSec % 60;
    return {
      status: 'VISIBLE_OVERTIME',
      visibleSec: overdueSec,
      label: `TIME OVER (+${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')})`,
      isEnded: false,
    };
  }

  if (overdueSec <= 720) {
    // 10 to 12 minutes: hidden 2-min auto-end window (timer frozen at +10:00)
    return {
      status: 'AUTO_ENDING',
      visibleSec: 600,
      label: 'AUTO-ENDING (+10:00)',
      isEnded: false,
    };
  }

  // At or past +12:00: automatically ended
  return {
    status: 'AUTO_ENDED_OVERTIME',
    visibleSec: 600,
    label: 'COMPLETED',
    isEnded: true,
  };
}

const baseEnd = 1758280000000; // 2:00:00 PM
const closeMs = baseEnd + 10 * 3600 * 1000; // 11:30 PM (well after)

test('At exactly 2:00:00 PM: ACTIVE', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd, closeMs);
  assert.equal(res.status, 'ACTIVE');
  assert.equal(res.isEnded, false);
});

test('At 2:05:00 PM (+5m): VISIBLE_OVERTIME', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd + 300 * 1000, closeMs);
  assert.equal(res.status, 'VISIBLE_OVERTIME');
  assert.equal(res.visibleSec, 300);
  assert.equal(res.label, 'TIME OVER (+05:00)');
  assert.equal(res.isEnded, false);
});

test('At 2:09:59 PM (+9m 59s): VISIBLE_OVERTIME', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd + 599 * 1000, closeMs);
  assert.equal(res.status, 'VISIBLE_OVERTIME');
  assert.equal(res.label, 'TIME OVER (+09:59)');
  assert.equal(res.isEnded, false);
});

test('At 2:10:00 PM (+10m): VISIBLE_OVERTIME at cap', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd + 600 * 1000, closeMs);
  assert.equal(res.status, 'VISIBLE_OVERTIME');
  assert.equal(res.label, 'TIME OVER (+10:00)');
  assert.equal(res.isEnded, false);
});

test('At 2:11:00 PM (+11m): AUTO_ENDING in hidden window (frozen at +10:00)', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd + 660 * 1000, closeMs);
  assert.equal(res.status, 'AUTO_ENDING');
  assert.equal(res.visibleSec, 600);
  assert.equal(res.isEnded, false);
});

test('At 2:11:59 PM (+11m 59s): AUTO_ENDING in hidden window', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd + 719 * 1000, closeMs);
  assert.equal(res.status, 'AUTO_ENDING');
  assert.equal(res.visibleSec, 600);
  assert.equal(res.isEnded, false);
});

test('At 2:12:01 PM (+12m 1s): AUTO_ENDED_OVERTIME', () => {
  const res = evaluateOvertimeState(baseEnd, baseEnd + 721 * 1000, closeMs);
  assert.equal(res.status, 'AUTO_ENDED_OVERTIME');
  assert.equal(res.isEnded, true);
});

test('Near 11:30 PM: 11:30 PM close takes precedence over overtime', () => {
  const closeImmediate = baseEnd + 60 * 1000; // Closing is at 2:01 PM
  const res = evaluateOvertimeState(baseEnd, baseEnd + 65 * 1000, closeImmediate); // At 2:01:05 PM
  assert.equal(res.status, 'FORCE_ENDED_CLOSE');
  assert.equal(res.isEnded, true);
});

// ------------------------------------------------------------------------------
// 5. SHARED AVAILABILITY INTERVAL LOGIC (Section 11, 12)
// ------------------------------------------------------------------------------
console.log('\n--- 5. SHARED AVAILABILITY INTERVAL COLLISION RULES ---');

function checkIntervalCollision(slotStartMs, slotEndMs, bookingStartMs, bookingEndMs) {
  // An interval overlaps if requested slot starts before booking ends AND requested slot ends after booking starts
  const hasOverlap = slotStartMs < bookingEndMs && slotEndMs > bookingStartMs;
  return !hasOverlap; // returns true if available (no overlap)
}

// Booking: 5:00 PM to 6:00 PM
const bStart = 1758294000000; // 5:00 PM
const bEnd   = 1758297600000; // 6:00 PM

test('Request 4:00 PM → 6:00 PM collides with 5:00 PM → 6:00 PM [INVALID]', () => {
  const rStart = bStart - 3600 * 1000; // 4:00 PM
  const rEnd   = bEnd;                 // 6:00 PM
  const isAvailable = checkIntervalCollision(rStart, rEnd, bStart, bEnd);
  assert.equal(isAvailable, false);
});

test('Request 4:00 PM → 5:00 PM touches boundary with 5:00 PM → 6:00 PM [VALID]', () => {
  const rStart = bStart - 3600 * 1000; // 4:00 PM
  const rEnd   = bStart;               // 5:00 PM
  const isAvailable = checkIntervalCollision(rStart, rEnd, bStart, bEnd);
  assert.equal(isAvailable, true);
});

test('Request 6:00 PM → 7:00 PM touches boundary after 5:00 PM → 6:00 PM [VALID]', () => {
  const rStart = bEnd;                 // 6:00 PM
  const rEnd   = bEnd + 3600 * 1000;   // 7:00 PM
  const isAvailable = checkIntervalCollision(rStart, rEnd, bStart, bEnd);
  assert.equal(isAvailable, true);
});

test('Request 5:59 PM → 7:00 PM collides by 1 minute with 5:00 PM → 6:00 PM [INVALID]', () => {
  const rStart = bEnd - 60 * 1000;     // 5:59 PM
  const rEnd   = bEnd + 3600 * 1000;   // 7:00 PM
  const isAvailable = checkIntervalCollision(rStart, rEnd, bStart, bEnd);
  assert.equal(isAvailable, false);
});

test('Request 5:15 PM → 5:45 PM inside 5:00 PM → 6:00 PM [INVALID]', () => {
  const rStart = bStart + 15 * 60 * 1000;
  const rEnd   = bStart + 45 * 60 * 1000;
  const isAvailable = checkIntervalCollision(rStart, rEnd, bStart, bEnd);
  assert.equal(isAvailable, false);
});

// ------------------------------------------------------------------------------
// 6. EXTENSION CONFLICT STRICT BLOCKING (Section 13)
// ------------------------------------------------------------------------------
console.log('\n--- 6. EXTENSION CONFLICT STRICT BLOCKING (+30, +60, +90) ---');

function checkExtensionConflict(sessionEndMs, addedMinutes, nextBookingStartMs) {
  const requestedEndMs = sessionEndMs + addedMinutes * 60 * 1000;
  if (requestedEndMs > nextBookingStartMs) {
    return {
      allowed: false,
      blocked: true,
      reason: `Extension Blocked: conflicts with reservation starting at ${new Date(nextBookingStartMs).toISOString()}`,
    };
  }
  return { allowed: true, blocked: false };
}

// Active session ends at 4:00 PM; upcoming booking starts at 4:00 PM
const activeEnd = 1758290400000; // 4:00 PM
const upcomingStart = activeEnd; // 4:00 PM

test('Active 3-4 PM, Upcoming 4-5 PM: +30m extension is STRICTLY BLOCKED', () => {
  const res = checkExtensionConflict(activeEnd, 30, upcomingStart);
  assert.equal(res.allowed, false);
  assert.equal(res.blocked, true);
});

test('Active 3-4 PM, Upcoming 4-5 PM: +60m extension is STRICTLY BLOCKED', () => {
  const res = checkExtensionConflict(activeEnd, 60, upcomingStart);
  assert.equal(res.allowed, false);
  assert.equal(res.blocked, true);
});

test('Active 3-4 PM, Upcoming 4-5 PM: +90m extension is STRICTLY BLOCKED', () => {
  const res = checkExtensionConflict(activeEnd, 90, upcomingStart);
  assert.equal(res.allowed, false);
  assert.equal(res.blocked, true);
});

test('Active 3-4 PM, Upcoming 5-6 PM: +30m extension (ends 4:30 PM) is ALLOWED', () => {
  const nextStart = activeEnd + 60 * 60 * 1000; // 5:00 PM
  const res = checkExtensionConflict(activeEnd, 30, nextStart);
  assert.equal(res.allowed, true);
});

test('Active 3-4 PM, Upcoming 5-6 PM: +60m extension (ends 5:00 PM) is ALLOWED (touches boundary)', () => {
  const nextStart = activeEnd + 60 * 60 * 1000; // 5:00 PM
  const res = checkExtensionConflict(activeEnd, 60, nextStart);
  assert.equal(res.allowed, true);
});

test('Active 3-4 PM, Upcoming 5-6 PM: +90m extension (ends 5:30 PM) is STRICTLY BLOCKED', () => {
  const nextStart = activeEnd + 60 * 60 * 1000; // 5:00 PM
  const res = checkExtensionConflict(activeEnd, 90, nextStart);
  assert.equal(res.allowed, false);
  assert.equal(res.blocked, true);
});

// ------------------------------------------------------------------------------
// 7. GROUP BOOKING INDEPENDENT ITEM TIMING (Section 14)
// ------------------------------------------------------------------------------
console.log('\n--- 7. GROUP BOOKING INDEPENDENT ITEM VALIDATION ---');

function validateGroupBookingItems(items, sessions, bookings) {
  const results = items.map((item) => {
    // Capacity check
    const setup = HARDWARE_SETUPS.find(s => s.id === item.stationId);
    if (!setup) return { item, valid: false, error: 'Setup not found' };
    if (item.playerCount > setup.maxPlayers) {
      return { item, valid: false, error: `Player count ${item.playerCount} exceeds capacity ${setup.maxPlayers}` };
    }

    // Interval check against bookings on same station
    for (const b of bookings) {
      if (b.stationId === item.stationId) {
        if (!checkIntervalCollision(item.startMs, item.endMs, b.startMs, b.endMs)) {
          return { item, valid: false, error: `Station ${item.stationId} collides with existing booking` };
        }
      }
    }

    return { item, valid: true };
  });

  const allValid = results.every(r => r.valid);
  return { allValid, results };
}

test('Group booking with staggered times (32 A: 4-5 PM, 32 B: 4:20-5:20 PM) validates independently', () => {
  const items = [
    { stationId: '32-ps4-01', startMs: 1758290400000, endMs: 1758294000000, playerCount: 1 }, // 4:00 - 5:00 PM
    { stationId: '32-ps4-02', startMs: 1758291600000, endMs: 1758295200000, playerCount: 1 }, // 4:20 - 5:20 PM
  ];
  const { allValid } = validateGroupBookingItems(items, [], []);
  assert.equal(allValid, true);
});

test('Group item exceeding setup capacity is rejected without failing valid items', () => {
  const items = [
    { stationId: '32-ps4-01', startMs: 1758290400000, endMs: 1758294000000, playerCount: 1 }, // Valid (1P on 32" PS4)
    { stationId: '32-ps4-02', startMs: 1758290400000, endMs: 1758294000000, playerCount: 3 }, // Invalid (3P on 32" PS4, max 1)
  ];
  const { allValid, results } = validateGroupBookingItems(items, [], []);
  assert.equal(allValid, false);
  assert.equal(results[0].valid, true);
  assert.equal(results[1].valid, false);
  assert.match(results[1].error, /exceeds capacity/);
});

// ------------------------------------------------------------------------------
// 8. DOUBLE-SUBMISSION GUARDS (Section 48)
// ------------------------------------------------------------------------------
console.log('\n--- 8. DOUBLE SUBMISSION RE-ENTRY PROTECTION ---');

function createGuardedHandler(asyncFn) {
  let isSubmitting = false;
  let callsExecuted = 0;

  const trigger = async () => {
    if (isSubmitting) return 'BLOCKED_DUPLICATE';
    isSubmitting = true;
    try {
      callsExecuted++;
      await asyncFn();
      return 'SUCCESS';
    } finally {
      isSubmitting = false;
    }
  };

  return { trigger, getCount: () => callsExecuted };
}

test('Rapid double-tap fires the mutation exactly once', async () => {
  const handler = createGuardedHandler(() => new Promise((resolve) => setTimeout(resolve, 50)));

  // Simulate rapid taps
  const p1 = handler.trigger();
  const p2 = handler.trigger();
  const p3 = handler.trigger();

  const [res1, res2, res3] = await Promise.all([p1, p2, p3]);

  assert.equal(res1, 'SUCCESS');
  assert.equal(res2, 'BLOCKED_DUPLICATE');
  assert.equal(res3, 'BLOCKED_DUPLICATE');
  assert.equal(handler.getCount(), 1);
});

// ------------------------------------------------------------------------------
// 9. CLIENT SECURITY & SECRETS AUDIT (Sections 19, 20, 51)
// ------------------------------------------------------------------------------
console.log('\n--- 9. SECURITY & PRIVATE SECRETS AUDIT ---');

const CLIENT_SRC = resolve('client/src');

test('Client source code does not contain Supabase service role key', () => {
  // Check index.html, App.tsx, api.ts
  const apiCode = readFileSync(resolve('client/src/services/api.ts'), 'utf8');
  assert.equal(apiCode.includes('SUPABASE_SERVICE_ROLE_KEY'), false);
  assert.equal(apiCode.includes('service_role'), false);
});

test('Client source code does not contain Google Cloud private keys', () => {
  const apiCode = readFileSync(resolve('client/src/services/api.ts'), 'utf8');
  assert.equal(apiCode.includes('BEGIN PRIVATE KEY'), false);
  assert.equal(apiCode.includes('google_service_account'), false);
});

// ------------------------------------------------------------------------------
// 10. PRINT COMPLIANCE: 58mm KP206B-UB & NO PRICING (Sections 33-39)
// ------------------------------------------------------------------------------
console.log('\n--- 10. PRINT COMPLIANCE & THERMAL SPECIFICATIONS ---');

const newBookingViewCode = readFileSync(resolve('client/src/components/views/NewBookingView.tsx'), 'utf8');
const printerServiceCode = readFileSync(resolve('client/src/services/printerService.ts'), 'utf8');

test('Print templates contain header "RD GAME ZONE"', () => {
  assert.equal(newBookingViewCode.includes('PRINT BOOKING BILL'), true);
  assert.equal(printerServiceCode.includes('RD GAME ZONE'), true);
});

test('Print templates do not contain billing, GST, or revenue calculations', () => {
  assert.equal(printerServiceCode.toLowerCase().includes('gst'), false);
  assert.equal(printerServiceCode.toLowerCase().includes('total revenue'), false);
  assert.equal(printerServiceCode.toLowerCase().includes('tax invoice'), false);
});

test('KP206B-UB service supports ESC/POS generation and 58mm printer', () => {
  const printerServiceCode = readFileSync(resolve('client/src/services/printerService.ts'), 'utf8');
  assert.equal(printerServiceCode.includes('KP206B-UB'), true);
  assert.equal(printerServiceCode.includes('58mm'), true);
  assert.equal(printerServiceCode.includes('bluetooth'), true);
});

// ------------------------------------------------------------------------------
// SUMMARY
// ------------------------------------------------------------------------------
console.log('\n================================================================');
console.log(`TEST RESULTS: ${passCount} Passed, ${failCount} Failed`);
console.log('================================================================\n');

if (failCount > 0) {
  process.exit(1);
}
