/**
 * TASK 12 VERIFICATION SUITE: Complete Booking UI/UX Redesign + Remove Short-Gap Logic + Multi-Setup Availability
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SETUP_CAPACITY_REGISTRY,
  validateSetupCapacity,
  evaluateStationOperationalState,
  checkSlotAvailability,
} from '../client/src/utils/availabilityEngine.ts';
import {
  validateRegularDurationMinutes,
  REGULAR_SESSION_DURATION,
  isShopClosed,
  formatClockTime12,
} from '../client/src/utils/timeFormat.ts';
import { evaluateLiveSetupCard } from '../client/src/utils/liveSetupCard.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failed++;
  }
}

console.log('\n===============================================================');
console.log('  TASK 12 VERIFICATION: BOOKING REDESIGN & SHORT-GAP PURGE');
console.log('===============================================================\n');

// ─── 1. Strict 1-Hour Regular Duration Rule ──────────────────────────────────
console.log('--- 1. Strict 1-Hour Regular Duration Rule ---');

runTest('REGULAR_SESSION_DURATION specifies stepMinutes: 60 and [60, 120, 180, 240, 300]', () => {
  assert.equal(REGULAR_SESSION_DURATION.stepMinutes, 60);
  assert.deepEqual(REGULAR_SESSION_DURATION.allowedDurations, [60, 120, 180, 240, 300]);
});

runTest('validateRegularDurationMinutes accepts only clean 1-hour increments (60, 120, 180, 240, 300)', () => {
  const validDurations = [60, 120, 180, 240, 300];
  for (const d of validDurations) {
    const res = validateRegularDurationMinutes(d);
    assert.equal(res.valid, true, `Duration ${d} should be valid`);
  }
});

runTest('validateRegularDurationMinutes rejects all 30m steps and partial minutes', () => {
  const invalidDurations = [30, 45, 50, 55, 90, 150, 210, 270, 330, 360, 0, -60];
  for (const d of invalidDurations) {
    const res = validateRegularDurationMinutes(d);
    assert.equal(res.valid, false, `Duration ${d} should be rejected`);
    assert.match(res.error, /1, 2, 3, 4, or 5 hours/i);
  }
});

// ─── 2. Complete Short-Gap Logic Removal ─────────────────────────────────────
console.log('\n--- 2. Complete Short-Gap Logic Removal ---');

runTest('availabilityEngine.ts contains zero ShortGapInfo or calculateStationShortGap exports', () => {
  const content = fs.readFileSync(path.join(rootDir, 'client', 'src', 'utils', 'availabilityEngine.ts'), 'utf-8');
  assert.equal(content.includes('calculateStationShortGap'), false, 'calculateStationShortGap should be removed');
  assert.equal(content.includes('ShortGapInfo'), false, 'ShortGapInfo should be removed');
});

runTest('When setup has upcoming booking that conflicts with requested 1H, it is marked UNAVAILABLE (never short gap)', () => {
  // Setup: 10:30 AM now, booking at 11:00 AM (only 30 min free)
  const now = new Date();
  now.setHours(10, 30, 0, 0);
  const nowMs = now.getTime();

  const bookingStart = new Date(now);
  bookingStart.setHours(11, 0, 0, 0);
  const bookingEnd = new Date(now);
  bookingEnd.setHours(12, 0, 0, 0);

  const bookings = [{
    id: 'b_test_1',
    stationId: '50-ps5-a',
    customerName: 'Upcoming VIP',
    scheduledStartTime: bookingStart.toISOString(),
    scheduledEndTime: bookingEnd.toISOString(),
    status: 'SCHEDULED',
  }];

  const state = evaluateStationOperationalState(
    '50-ps5-a',
    nowMs,
    60, // requested 1 hour
    [],
    bookings,
    undefined,
    nowMs,
    { bookingMode: 'REGULAR' }
  );

  assert.equal(state.isEligibleForRequestedWindow, false, 'Setup must be ineligible when 1H cannot fit');
  assert.equal(state.windowStatusBadgeText, 'UNAVAILABLE');
  assert.equal(state.windowStatusKind, 'BOOKED');
  assert.match(state.windowSecondaryNotice, /Next booking/i);
  assert.equal(state.shortGapInfo, undefined, 'shortGapInfo must not exist on state');
});

runTest('Components have zero remaining short-gap imports or handlers', () => {
  const filesToCheck = [
    path.join(rootDir, 'client', 'src', 'components', 'common', 'SetupCard.tsx'),
    path.join(rootDir, 'client', 'src', 'components', 'common', 'PhysicalSetupMultiSelect.tsx'),
    path.join(rootDir, 'client', 'src', 'components', 'common', 'MobileSetupSelector.tsx'),
    path.join(rootDir, 'client', 'src', 'components', 'views', 'NewSessionView.tsx'),
  ];

  for (const f of filesToCheck) {
    const content = fs.readFileSync(f, 'utf-8');
    assert.equal(content.includes('ShortGapInfo'), false, `${path.basename(f)} should not import ShortGapInfo`);
    assert.equal(content.includes('onSelectShortGap'), false, `${path.basename(f)} should not have onSelectShortGap`);
    assert.equal(content.includes('short-gap-cta-btn'), false, `${path.basename(f)} should not render short-gap-cta-btn`);
  }
});

// ─── 3. Multi-Setup Selection in Regular Booking ─────────────────────────────
console.log('\n--- 3. Multi-Setup Selection in Regular Booking ---');

runTest('NewSessionView supports multi-setup selection state Record<string, number>', () => {
  const content = fs.readFileSync(path.join(rootDir, 'client', 'src', 'components', 'views', 'NewSessionView.tsx'), 'utf-8');
  assert.match(content, /selectedSetups.*Record<string,\s*number>/);
  assert.match(content, /handleToggleSelect/);
  assert.match(content, /handlePlayerChange/);
  assert.match(content, /createSessionApi/);
  assert.match(content, /stations:\s*selectedEntries\.map/);
});

runTest('Physical setup player limits are strictly enforced (32" PS4: 1P, 50" PS5: 2P, 65" PS5: 4P, PC: 1P)', () => {
  assert.equal(SETUP_CAPACITY_REGISTRY['32-ps4-a'].maxPlayers, 1);
  assert.equal(SETUP_CAPACITY_REGISTRY['32-ps4-d'].name, '50 C PS5');
  assert.equal(SETUP_CAPACITY_REGISTRY['32-ps4-d'].category, '50_ps5');
  assert.equal(SETUP_CAPACITY_REGISTRY['32-ps4-d'].maxPlayers, 2);
  assert.equal(SETUP_CAPACITY_REGISTRY['50-ps5-a'].maxPlayers, 2);
  assert.equal(SETUP_CAPACITY_REGISTRY['50-ps5-b'].maxPlayers, 2);
  assert.equal(SETUP_CAPACITY_REGISTRY['65-ps5-a'].maxPlayers, 4);
  assert.equal(SETUP_CAPACITY_REGISTRY['65-ps5-b'].maxPlayers, 4);
  assert.equal(SETUP_CAPACITY_REGISTRY['pc-01'].maxPlayers, 1);
  assert.equal(SETUP_CAPACITY_REGISTRY['pc-08'].maxPlayers, 1);

  // Validate helper
  assert.equal(validateSetupCapacity('50-ps5-a', 2).valid, true);
  assert.equal(validateSetupCapacity('50-ps5-a', 3).valid, false);
  assert.equal(validateSetupCapacity('65-ps5-a', 4).valid, true);
  assert.equal(validateSetupCapacity('65-ps5-a', 5).valid, false);
});

// ─── 4. Experience A & Experience B Duration Presets ─────────────────────────
console.log('\n--- 4. Experience A & B Duration Presets ---');

runTest('NewBookingView enforces clean 1H-5H presets without 30m steps', () => {
  const content = fs.readFileSync(path.join(rootDir, 'client', 'src', 'components', 'views', 'NewBookingView.tsx'), 'utf-8');
  assert.match(content, /\{\s*minutes:\s*60,\s*label:\s*'1 HOUR'\s*\}/);
  assert.match(content, /\{\s*minutes:\s*120,\s*label:\s*'2 HOURS'\s*\}/);
  assert.match(content, /\{\s*minutes:\s*180,\s*label:\s*'3 HOURS'\s*\}/);
  assert.match(content, /\{\s*minutes:\s*240,\s*label:\s*'4 HOURS'\s*\}/);
  assert.match(content, /\{\s*minutes:\s*300,\s*label:\s*'5 HOURS'\s*\}/);
  assert.equal(content.includes('1H30'), false, 'NewBookingView should not have 1H30 preset');
  assert.equal(content.includes('2H30'), false, 'NewBookingView should not have 2H30 preset');
});

runTest('NextAvailableModal enforces clean 1H-5H presets without 30m steps', () => {
  const content = fs.readFileSync(path.join(rootDir, 'client', 'src', 'components', 'booking', 'NextAvailableModal.tsx'), 'utf-8');
  assert.match(content, /\{\s*label:\s*'1 HOUR',\s*minutes:\s*60\s*\}/);
  assert.match(content, /\{\s*label:\s*'2 HOURS',\s*minutes:\s*120\s*\}/);
  assert.match(content, /\{\s*label:\s*'3 HOURS',\s*minutes:\s*180\s*\}/);
  assert.match(content, /\{\s*label:\s*'4 HOURS',\s*minutes:\s*240\s*\}/);
  assert.match(content, /\{\s*label:\s*'5 HOURS',\s*minutes:\s*300\s*\}/);
  assert.equal(content.includes("'1.5h'"), false, 'NextAvailableModal should not have 1.5h preset');
  assert.equal(content.includes("'2.5h'"), false, 'NextAvailableModal should not have 2.5h preset');
});

// ─── 5. Live Setup Card Timing Cleanup ───────────────────────────────────────
console.log('\n--- 5. Live Setup Card Timing Cleanup ---');

runTest('evaluateLiveSetupCard outputs "FREE UNTIL HH:MM" instead of "XX MIN"', () => {
  const now = new Date();
  now.setHours(14, 0, 0, 0);
  const nowMs = now.getTime();

  const bookingStart = new Date(now);
  bookingStart.setHours(14, 46, 0, 0);
  const bookingEnd = new Date(now);
  bookingEnd.setHours(15, 46, 0, 0);

  const bookings = [{
    id: 'b_live_1',
    stationId: 'pc-01',
    customerName: 'Gamer',
    scheduledStartTime: bookingStart.toISOString(),
    scheduledEndTime: bookingEnd.toISOString(),
    status: 'SCHEDULED',
  }];

  const card = evaluateLiveSetupCard('pc-01', [], bookings, nowMs);
  assert.equal(card.statusKey, 'available');
  assert.equal(card.statusLabel, 'AVAILABLE NOW');
  assert.match(card.timingText, /^FREE UNTIL/i, 'timingText should state FREE UNTIL {time}');
  assert.equal(card.timingText.includes('46 MIN'), false, 'timingText must not display short gap minutes');
});

// ─── 6. Locked Hardware Registry Verification ────────────────────────────────
console.log('\n--- 6. Locked Hardware Registry Verification ---');

runTest('Exactly 16 physical setups with 0 instances of 50" PS4', () => {
  const setups = Object.values(SETUP_CAPACITY_REGISTRY);
  assert.equal(setups.length, 16);

  const ps450 = setups.filter((s) => s.category === '50_ps4');
  assert.equal(ps450.length, 0, 'Zero 50" PS4 setups must exist');

  const ps432 = setups.filter((s) => s.category === '32_ps4');
  assert.equal(ps432.length, 3);

  const ps550 = setups.filter((s) => s.category === '50_ps5');
  assert.equal(ps550.length, 3);

  const ps565 = setups.filter((s) => s.category === '65_ps5');
  assert.equal(ps565.length, 2);

  const pcs = setups.filter((s) => s.category === 'pc');
  assert.equal(pcs.length, 8);
});

// ─── Summary ────────────────────────────────────────────────────────────────
console.log('\n===============================================================');
console.log(`  TASK 12 RESULTS: ${passed} PASSED, ${failed} FAILED`);
console.log('===============================================================\n');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
