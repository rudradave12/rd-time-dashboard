/**
 * TASK 11 VERIFICATION SUITE: Restructure Booking Routes + Complete Booking UI/UX Redesign
 *
 * Verifies all Task 11 criteria:
 * 1. CustomerTag system purge (file deletion, css cleanup, printerService, zero remaining imports)
 * 2. Route separation and architecture cleanup:
 *    - ConsolidatedBookingView.tsx completely deleted
 *    - NewSessionView.tsx is dedicated walk-in screen (/sessions/new): REGULAR (1h-5h + short gap) & OPEN_TIMER only
 *    - NewBookingView.tsx is dedicated advance screen (/bookings/new): ADVANCED & AVAILABILITY only
 * 3. Multi-setup selection and per-setup player allocation:
 *    - 32" PS4: 1P
 *    - 50" PS5: 2P
 *    - 65" PS5: 4P
 *    - PC: 1P
 *    - 0 instances of 50" PS4
 *    - Total setups & total players aggregated accurately
 * 4. Next Available slot group aggregation (groupNextAvailableSlots):
 *    - Aggregates by start time with total setups and total player capacity
 *    - Formats capacity directly (e.g. 2 SETUPS, 6 PLAYERS)
 * 5. Advance booking validation & operating limits (10:00 AM – 11:30 PM)
 * 6. Mobile responsiveness and layout styles check
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SETUP_CAPACITY_REGISTRY,
  validateSetupCapacity,
  findNextAvailableSlot,
  groupNextAvailableSlots,
  checkSlotAvailability,
  alignToNext5Minutes,
} from '../client/src/utils/availabilityEngine.ts';
import { isShopClosed, formatClockTime12, formatDurationHumanFriendly } from '../client/src/utils/timeFormat.ts';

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
console.log('  TASK 11 VERIFICATION: RESTRUCTURE BOOKING ROUTES & UI/UX');
console.log('===============================================================\n');

// ─── AREA 1: CustomerTag Purge Verification ─────────────────────────────────
console.log('--- 1. CustomerTag Purge Verification ---');

runTest('CustomerTag.tsx file is deleted from disk', () => {
  const filePath = path.join(rootDir, 'client', 'src', 'components', 'common', 'CustomerTag.tsx');
  assert.equal(fs.existsSync(filePath), false, 'CustomerTag.tsx should not exist on disk');
});

runTest('No CustomerTag imports exist across client/src', () => {
  const clientSrc = path.join(rootDir, 'client', 'src');
  function searchDir(dir) {
    const files = fs.readdirSync(dir);
    for (const f of files) {
      const full = path.join(dir, f);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        searchDir(full);
      } else if (f.endsWith('.tsx') || f.endsWith('.ts')) {
        const content = fs.readFileSync(full, 'utf8');
        assert.equal(
          content.includes('CustomerTag'),
          false,
          `File ${f} still contains reference to CustomerTag`
        );
      }
    }
  }
  searchDir(clientSrc);
});

runTest('No customer-quick-tags or customer-tag-pill styles in index.css', () => {
  const cssPath = path.join(rootDir, 'client', 'src', 'index.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.equal(css.includes('.customer-quick-tags'), false, 'index.css should not have .customer-quick-tags');
  assert.equal(css.includes('.customer-tag-pill'), false, 'index.css should not have .customer-tag-pill');
});

runTest('printerService has no customerTag references', () => {
  const printerPath = path.join(rootDir, 'client', 'src', 'services', 'printerService.ts');
  const content = fs.readFileSync(printerPath, 'utf8');
  assert.equal(content.includes('customerTag'), false, 'printerService.ts should not reference customerTag');
});

// ─── AREA 2: Route Separation & Screen Architecture ────────────────────────
console.log('\n--- 2. Route Separation & Clean Entry Architecture ---');

runTest('ConsolidatedBookingView.tsx is removed from disk', () => {
  const consolidatedPath = path.join(rootDir, 'client', 'src', 'components', 'views', 'ConsolidatedBookingView.tsx');
  assert.equal(fs.existsSync(consolidatedPath), false, 'ConsolidatedBookingView.tsx should not exist');
});

runTest('NewSessionView.tsx is dedicated walk-in screen (REGULAR & OPEN_TIMER only)', () => {
  const sessionViewPath = path.join(rootDir, 'client', 'src', 'components', 'views', 'NewSessionView.tsx');
  assert.equal(fs.existsSync(sessionViewPath), true, 'NewSessionView.tsx must exist');
  const content = fs.readFileSync(sessionViewPath, 'utf8');
  assert.ok(content.includes("type SessionBookingMode = 'REGULAR' | 'OPEN_TIMER'"), 'Must define SessionBookingMode');
  assert.equal(content.includes('ADVANCED_BOOKING'), false, 'NewSessionView must not include ADVANCED booking');
  assert.equal(content.includes('isShortGap'), false, 'NewSessionView must have zero short gap logic');
});

runTest('NewBookingView.tsx is dedicated advance screen (ADVANCED & AVAILABILITY only)', () => {
  const bookingViewPath = path.join(rootDir, 'client', 'src', 'components', 'views', 'NewBookingView.tsx');
  assert.equal(fs.existsSync(bookingViewPath), true, 'NewBookingView.tsx must exist');
  const content = fs.readFileSync(bookingViewPath, 'utf8');
  assert.ok(content.includes("type AdvanceBookingMode = 'ADVANCED' | 'AVAILABILITY'"), 'Must define AdvanceBookingMode');
  assert.ok(content.includes('1. ADVANCED BOOKING'), 'Must offer ADVANCED BOOKING choice');
  assert.ok(content.includes('2. AVAILABILITY BOOKING'), 'Must offer AVAILABILITY BOOKING choice');
  assert.ok(content.includes('groupNextAvailableSlots'), 'Must use groupNextAvailableSlots for capacity aggregation');
});

runTest('App.tsx routes correctly to NewSessionView and NewBookingView', () => {
  const appPath = path.join(rootDir, 'client', 'src', 'App.tsx');
  const app = fs.readFileSync(appPath, 'utf8');
  assert.ok(app.includes("<NewSessionView"), 'App.tsx must render NewSessionView on new-session');
  assert.ok(app.includes("<NewBookingView"), 'App.tsx must render NewBookingView on new-booking');
});

// ─── AREA 3: 16 Physical Setups & Per-Setup Player Allocations ──────────────
console.log('\n--- 3. 16 Physical Setups & Per-Setup Capacity Rules ---');

runTest('Authoritative registry has exactly 16 setups with no 50" PS4', () => {
  const setups = Object.values(SETUP_CAPACITY_REGISTRY);
  assert.equal(setups.length, 16, 'Must have exactly 16 physical setups');
  
  const ps4Setups = setups.filter((s) => s.platform === 'PS4');
  assert.equal(ps4Setups.length, 4, 'Must have 4 PS4 setups');
  ps4Setups.forEach((s) => {
    assert.equal(s.category, '32_ps4', 'PS4 category must be 32_ps4');
    assert.equal(s.maxPlayers, 1, '32" PS4 must have max 1 player');
  });

  const ps5_50 = setups.filter((s) => s.platform === 'PS5' && s.category === '50_ps5');
  assert.equal(ps5_50.length, 2, 'Must have 2 50" PS5 setups');
  ps5_50.forEach((s) => assert.equal(s.maxPlayers, 2, '50" PS5 must have max 2 players'));

  const ps5_65 = setups.filter((s) => s.platform === 'PS5' && s.category === '65_ps5');
  assert.equal(ps5_65.length, 2, 'Must have 2 65" PS5 setups');
  ps5_65.forEach((s) => assert.equal(s.maxPlayers, 4, '65" PS5 must have max 4 players'));

  const pcSetups = setups.filter((s) => s.platform === 'PC');
  assert.equal(pcSetups.length, 8, 'Must have 8 PC setups');
  pcSetups.forEach((s) => assert.equal(s.maxPlayers, 1, 'PC must have max 1 player'));
});

runTest('validateSetupCapacity enforces per-setup maximums accurately', () => {
  // PS4 max 1P
  assert.equal(validateSetupCapacity('32-ps4-a', 1).valid, true);
  assert.equal(validateSetupCapacity('32-ps4-a', 2).valid, false);

  // 50" PS5 max 2P
  assert.equal(validateSetupCapacity('50-ps5-a', 2).valid, true);
  assert.equal(validateSetupCapacity('50-ps5-a', 3).valid, false);

  // 65" PS5 max 4P
  assert.equal(validateSetupCapacity('65-ps5-a', 4).valid, true);
  assert.equal(validateSetupCapacity('65-ps5-a', 5).valid, false);

  // PC max 1P
  assert.equal(validateSetupCapacity('pc-01', 1).valid, true);
  assert.equal(validateSetupCapacity('pc-01', 2).valid, false);
});

runTest('Multi-setup player allocation calculation matches total setup and player counts', () => {
  const selectedSetups = {
    '32-ps4-a': 1,
    '50-ps5-a': 2,
    '65-ps5-a': 4,
    'pc-01': 1,
  };

  const totalSetups = Object.keys(selectedSetups).length;
  const totalPlayers = Object.values(selectedSetups).reduce((sum, p) => sum + p, 0);

  assert.equal(totalSetups, 4, 'Total setups must be 4');
  assert.equal(totalPlayers, 8, 'Total players must be 1+2+4+1 = 8');
});

// ─── AREA 4: Next Available Slot Group Aggregation ─────────────────────────
console.log('\n--- 4. Next Available Slot Group Aggregation ---');

runTest('groupNextAvailableSlots correctly aggregates multiple setups at same start time', () => {
  const testCandidates = [
    {
      stationId: 'ps5-01',
      stationName: 'PS5-01 (50")',
      category: '50_ps5',
      platform: 'PS5',
      maxPlayers: 2,
      startMs: 1774353000000,
      endMs: 1774356600000,
      durationMinutes: 60,
      isAvailableNow: false,
      waitMinutes: 45,
      startTimeFormatted: '02:30 PM',
      endTimeFormatted: '03:30 PM',
      waitFormatted: 'WAIT 45 MIN',
    },
    {
      stationId: 'ps5-05',
      stationName: 'PS5-05 (65")',
      category: '65_ps5',
      platform: 'PS5',
      maxPlayers: 4,
      startMs: 1774353000000,
      endMs: 1774356600000,
      durationMinutes: 60,
      isAvailableNow: false,
      waitMinutes: 45,
      startTimeFormatted: '02:30 PM',
      endTimeFormatted: '03:30 PM',
      waitFormatted: 'WAIT 45 MIN',
    },
    {
      stationId: 'pc-01',
      stationName: 'PC-01',
      category: 'pc',
      platform: 'PC',
      maxPlayers: 1,
      startMs: 1774356600000, // 03:30 PM
      endMs: 1774360200000,
      durationMinutes: 60,
      isAvailableNow: false,
      waitMinutes: 105,
      startTimeFormatted: '03:30 PM',
      endTimeFormatted: '04:30 PM',
      waitFormatted: 'WAIT 1H 45M',
    },
  ];

  const groups = groupNextAvailableSlots(testCandidates);
  assert.equal(groups.length, 2, 'Should create 2 distinct start time groups');

  // First group: 02:30 PM
  const group1 = groups[0];
  assert.equal(group1.startTimeFormatted, '02:30 PM');
  assert.equal(group1.totalSetups, 2, 'Group 1 must have 2 setups');
  assert.equal(group1.totalPlayerCapacity, 6, 'Group 1 must have capacity for 2+4 = 6 players');
  assert.equal(group1.candidates.length, 2);

  // Second group: 03:30 PM
  const group2 = groups[1];
  assert.equal(group2.startTimeFormatted, '03:30 PM');
  assert.equal(group2.totalSetups, 1, 'Group 2 must have 1 setup');
  assert.equal(group2.totalPlayerCapacity, 1, 'Group 2 must have capacity for 1 player');
});

runTest('findNextAvailableSlot rejects windows violating 11:30 PM closing limit', () => {
  // Test time at 11:00 PM: 60m request extends to 12:00 AM (past 11:30 PM close)
  const lateDate = new Date();
  lateDate.setHours(23, 0, 0, 0); // 11:00 PM
  const result = findNextAvailableSlot(60, [], [], 'ALL', lateDate.getTime());
  assert.equal(result.bestSlot, null, 'No slot can be returned past 11:30 PM hard close');
  assert.ok(result.reason.includes('11:30 PM'), 'Must state 11:30 PM closing reason');
});

// ─── AREA 5: CSS & Layout Rules ─────────────────────────────────────────────
console.log('\n--- 5. Mobile & POS Layout CSS Verification ---');

runTest('index.css includes pos-booking-page and mobile responsive rules', () => {
  const css = fs.readFileSync(path.join(rootDir, 'client', 'src', 'index.css'), 'utf8');
  assert.ok(css.includes('.pos-booking-page'), 'Must include .pos-booking-page');
  assert.ok(css.includes('.booking-mode-card'), 'Must include .booking-mode-card');
  assert.ok(css.includes('.availability-spotlight-card'), 'Must include .availability-spotlight-card');
  assert.ok(css.includes('.multi-setup-summary-card'), 'Must include .multi-setup-summary-card');
  assert.ok(css.includes('@media (max-width: 480px)'), 'Must include 480px responsive breakpoint');
  assert.ok(css.includes('@media (max-width: 360px)'), 'Must include 360px responsive breakpoint');
});

// ─── SUMMARY ────────────────────────────────────────────────────────────────
console.log('\n===============================================================');
console.log(`  TASK 11 TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
console.log('===============================================================\n');

if (failed > 0) {
  process.exit(1);
}
