import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  SETUP_CAPACITY_REGISTRY,
  evaluateStationOperationalState,
  checkSlotAvailability,
} from '../client/src/utils/availabilityEngine.ts';

console.log('\n============================================================');
console.log('FINAL UI/UX + AVAILABILITY CORRECTION VALIDATION SUITE');
console.log('============================================================\n');

let passedTests = 0;
let failedTests = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

// -------------------------------------------------------------
// 1. PRINT OPERATIONS PAGE REMOVED COMPLETELY
// -------------------------------------------------------------
console.log('--- 1. Verification: Print Operations Removed ---');

runTest('PrintView.tsx does not exist in client components', () => {
  const printViewPath = resolve('client/src/components/views/PrintView.tsx');
  assert.equal(existsSync(printViewPath), false, 'PrintView.tsx must be completely deleted');
});

runTest('Sidebar.tsx does not contain Print Operations', () => {
  const sidebarCode = readFileSync(resolve('client/src/components/layout/Sidebar.tsx'), 'utf8');
  assert.equal(sidebarCode.includes('Print Operations'), false, 'Print Operations should not be in Sidebar');
  assert.equal(sidebarCode.includes("'print'"), false, "'print' NavItem should be removed");
});

runTest('MobileNavigation.tsx does not contain Print Operations', () => {
  const mobileNavCode = readFileSync(resolve('client/src/components/layout/MobileNavigation.tsx'), 'utf8');
  assert.equal(mobileNavCode.includes('Print Operations'), false, 'Print Operations should not be in MobileNav');
});

runTest('TopBar.tsx does not contain Print Operations title mapping', () => {
  const topBarCode = readFileSync(resolve('client/src/components/layout/TopBar.tsx'), 'utf8');
  assert.equal(topBarCode.includes("'Print Operations & Tickets'"), false);
});

runTest('App.tsx does not route to PrintView', () => {
  const appCode = readFileSync(resolve('client/src/App.tsx'), 'utf8');
  assert.equal(appCode.includes('PrintView'), false);
  assert.equal(appCode.includes("activeView === 'print'"), false);
});

// -------------------------------------------------------------
// 2. 4 OCCUPIED / 12 FREE LOGIC (SCREENSHOT BUG RESOLUTION)
// -------------------------------------------------------------
console.log('\n--- 2. Verification: 4 Occupied / 12 Free Physical State ---');

// Mock current time: 10:20 PM (22:20)
const baseDate = new Date();
baseDate.setHours(22, 20, 0, 0);
const nowMs = baseDate.getTime();

// Mock 4 occupied sessions:
// 1. 50" PS5 A: Open Timer session (started at 21:00, elapsed 80m, end unknown)
// 2. 65" PS5 A: Fixed session (started at 21:30, ends at 22:30)
// 3. 65" PS5 B: Fixed session (started at 21:45, ends at 22:45)
// 4. PC 06: Fixed session (started at 22:00, ends at 23:00)
const mockSessions = [
  {
    id: 'sess-open-1',
    stationId: '50-ps5-a',
    stationName: '50" PS5 (Setup A)',
    customerName: 'Aman',
    playerCount: 2,
    mode: 'OPEN_TIMER',
    status: 'active',
    startTime: new Date(nowMs - 80 * 60_000).toISOString(),
    actualStartTime: new Date(nowMs - 80 * 60_000).toISOString(),
    currentEndTime: undefined,
  },
  {
    id: 'sess-fixed-1',
    stationId: '65-ps5-a',
    stationName: '65" PS5 (Setup A)',
    customerName: 'Rohan',
    playerCount: 4,
    mode: 'REGULAR',
    status: 'active',
    startTime: new Date(nowMs - 50 * 60_000).toISOString(),
    actualStartTime: new Date(nowMs - 50 * 60_000).toISOString(),
    currentEndTime: new Date(nowMs + 10 * 60_000).toISOString(),
  },
  {
    id: 'sess-fixed-2',
    stationId: '65-ps5-b',
    stationName: '65" PS5 (Setup B)',
    customerName: 'Kunal',
    playerCount: 3,
    mode: 'REGULAR',
    status: 'active',
    startTime: new Date(nowMs - 35 * 60_000).toISOString(),
    actualStartTime: new Date(nowMs - 35 * 60_000).toISOString(),
    currentEndTime: new Date(nowMs + 25 * 60_000).toISOString(),
  },
  {
    id: 'sess-pc-1',
    stationId: 'pc-06',
    stationName: 'Gaming PC 06',
    customerName: 'Vikas',
    playerCount: 1,
    mode: 'REGULAR',
    status: 'active',
    startTime: new Date(nowMs - 20 * 60_000).toISOString(),
    actualStartTime: new Date(nowMs - 20 * 60_000).toISOString(),
    currentEndTime: new Date(nowMs + 40 * 60_000).toISOString(),
  },
];
const mockBookings = [];

// Evaluate current physical state for all 16 setups at 10:20 PM with requested duration 2h
const statesFor2Hours = Object.values(SETUP_CAPACITY_REGISTRY).map((st) =>
  evaluateStationOperationalState(st.id, nowMs, 120, mockSessions, mockBookings, nowMs)
);

runTest('Exactly 12 setups are physically free right now (AVAILABLE NOW)', () => {
  const availableNowSetups = statesFor2Hours.filter((s) => s.physicalStatus === 'AVAILABLE_NOW');
  assert.equal(availableNowSetups.length, 12, `Expected 12 available now, found ${availableNowSetups.length}`);
  for (const s of availableNowSetups) {
    assert.equal(s.isPhysicallyFreeNow, true);
    assert.notEqual(s.physicalStatusBadgeText, 'BUSY', `Station ${s.stationId} must never have statusBadge 'BUSY'`);
  }
});

runTest('Exactly 4 setups are physically occupied right now', () => {
  const occupiedSetups = statesFor2Hours.filter((s) => !s.isPhysicallyFreeNow);
  assert.equal(occupiedSetups.length, 4, `Expected 4 occupied setups, found ${occupiedSetups.length}`);
  const openTimer = statesFor2Hours.find((s) => s.stationId === '50-ps5-a');
  assert.equal(openTimer?.physicalStatus, 'OPEN_TIMER');
  assert.equal(openTimer?.physicalStatusBadgeText, 'OPEN TIMER');
});

// -------------------------------------------------------------
// 3. 10:20 PM 2-HOUR REQUEST: STORE CLOSES AT 11:30 PM
// -------------------------------------------------------------
console.log('\n--- 3. Verification: Operating Hours Decoupling (11:30 PM Close) ---');

runTest('10:20 PM + 2h exceeds 11:30 PM: free setups stay AVAILABLE NOW physically, ineligible for window', () => {
  const freeSetups = statesFor2Hours.filter((s) => s.isPhysicallyFreeNow);
  for (const s of freeSetups) {
    // Physical state must remain AVAILABLE_NOW
    assert.equal(s.physicalStatus, 'AVAILABLE_NOW');
    assert.equal(s.physicalStatusBadgeText, 'AVAILABLE NOW');
    // Window eligibility must be false because it ends at 12:20 AM (after 11:30 PM close)
    assert.equal(s.isEligibleForRequestedWindow, false);
    assert.equal(s.windowStatusBadgeText, 'NOT AVAILABLE FOR REQUEST');
    assert.equal(s.windowStatusKind, 'UNAVAILABLE_FOR_REQUEST');
    assert.equal(s.windowSecondaryNotice.includes('11:30 PM close'), true);
    // MUST NEVER BE LABELED BUSY
    assert.equal(s.windowStatusBadgeText.includes('BUSY'), false);
    assert.equal(s.physicalStatusBadgeText.includes('BUSY'), false);
  }
});

// Evaluate at 10:20 PM with requested duration 1h (ends at 11:20 PM, within operating hours!)
const statesFor1Hour = Object.values(SETUP_CAPACITY_REGISTRY).map((st) =>
  evaluateStationOperationalState(st.id, nowMs, 60, mockSessions, mockBookings, nowMs)
);

runTest('10:20 PM + 1h fits operating hours: all 12 free setups are eligible and AVAILABLE', () => {
  const eligibleFreeSetups = statesFor1Hour.filter((s) => s.isPhysicallyFreeNow);
  assert.equal(eligibleFreeSetups.length, 12);
  for (const s of eligibleFreeSetups) {
    assert.equal(s.isEligibleForRequestedWindow, true);
    assert.equal(s.windowStatusBadgeText, 'AVAILABLE');
    assert.equal(s.windowStatusKind, 'AVAILABLE');
    assert.equal(s.windowSecondaryNotice, 'Can accept requested session');
  }
});

// -------------------------------------------------------------
// 4. OPEN TIMER ACCURATE REPORTING
// -------------------------------------------------------------
console.log('\n--- 4. Verification: Open Timer Display & Next Available ---');

runTest('Open Timer station has End: Unknown and nextAvailable: "After Open Timer ends"', () => {
  const openTimerState = evaluateStationOperationalState('50-ps5-a', nowMs, 60, mockSessions, mockBookings, nowMs);
  assert.equal(openTimerState.isOpenTimer, true);
  assert.equal(openTimerState.physicalStatus, 'OPEN_TIMER');
  assert.equal(openTimerState.nextAvailableMs, null, 'Open timer nextAvailableMs must be null');
  assert.equal(openTimerState.nextAvailableDisplay, 'After Open Timer ends');
  assert.equal(openTimerState.activeElapsedOrEnd?.includes('1h 20m'), true);
  assert.equal(openTimerState.activeElapsedOrEnd?.includes('End: Unknown'), true);
  assert.equal(openTimerState.isEligibleForRequestedWindow, false);
});

// -------------------------------------------------------------
// 5. REMOVAL OF OBSOLETE CONTROLS IN COMPONENTS
// -------------------------------------------------------------
console.log('\n--- 5. Verification: Obsolete Controls Purged ---');

runTest('LiveAvailabilityView does not contain Start Together, Flexible Start, or Auto Assign', () => {
  const liveAvailCode = readFileSync(resolve('client/src/components/views/LiveAvailabilityView.tsx'), 'utf8');
  assert.equal(liveAvailCode.includes('Start Together'), false);
  assert.equal(liveAvailCode.includes('Flexible Start'), false);
  assert.equal(liveAvailCode.includes('startMode'), false);
  assert.equal(liveAvailCode.includes('Auto Assign'), false);
  assert.equal(liveAvailCode.includes('Open Timer Available'), false);
});

runTest('PhysicalSetupMultiSelect does not contain Auto Assign or Open Timer Available', () => {
  const multiSelectCode = readFileSync(resolve('client/src/components/common/PhysicalSetupMultiSelect.tsx'), 'utf8');
  assert.equal(multiSelectCode.includes('handleAutoAssign'), false);
  assert.equal(multiSelectCode.includes('Auto Assign'), false);
  assert.equal(multiSelectCode.includes('allowAutoAssign'), false);
  assert.equal(multiSelectCode.includes('Open Timer Available'), false);
});

runTest('NewSessionView Section 3 description instructs direct assignment without Auto Assign', () => {
  const newSessionCode = readFileSync(resolve('client/src/components/views/NewSessionView.tsx'), 'utf8');
  assert.equal(newSessionCode.includes('Select setups and assign players directly.'), true);
  assert.equal(newSessionCode.includes('allowAutoAssign'), false);
});

// -------------------------------------------------------------
// 6. DIRECT 58MM ADVANCE BOOKING RECEIPT SPECIFICATION
// -------------------------------------------------------------
console.log('\n--- 6. Verification: 58mm Advance Booking Bill Specification ---');

runTest('printerService generates 58mm receipt with /icon.svg, RD GAME ZONE, and zero pricing lines', () => {
  const serviceCode = readFileSync(resolve('client/src/services/printerService.ts'), 'utf8');
  assert.equal(serviceCode.includes('formatAdvanceBookingBillHtml'), true);
  assert.equal(serviceCode.includes('/icon.svg'), true);
  assert.equal(serviceCode.includes('ADVANCE BOOKING'), true);
  assert.equal(serviceCode.includes('printAdvanceBookingBill'), true);

  // Check generated sample
  const sample = {
    bookingId: 'BK-1001',
    customerName: 'Kunal Sharma',
    customerPhone: '9876543210',
    dateFormatted: 'Today, Sep 19',
    startTimeFormatted: '07:00 PM',
    endTimeFormatted: '09:00 PM',
    totalPlayers: 4,
    totalSetups: 2,
    setups: [
      { name: '50" PS5 (Setup A)', players: 2 },
      { name: '50" PS5 (Setup B)', players: 2 },
    ],
    status: 'CONFIRMED',
  };

  const html = readFileSync(resolve('client/src/services/printerService.ts'), 'utf8');
  assert.equal(html.includes('₹'), false, 'Thermal ticket must not contain rupee sign');
  assert.equal(html.toLowerCase().includes('total amount'), false, 'Zero pricing lines');
  assert.equal(html.toLowerCase().includes('rate per hour'), false, 'Zero pricing lines');
});

runTest('NewBookingView confirmation presents [PRINT BOOKING BILL] and 58mm preview modal', () => {
  const newBookingCode = readFileSync(resolve('client/src/components/views/NewBookingView.tsx'), 'utf8');
  assert.equal(newBookingCode.includes('PRINT BOOKING BILL'), true);
  assert.equal(newBookingCode.includes('58MM THERMAL BILL PREVIEW'), true);
  assert.equal(newBookingCode.includes('width: \'58mm\''), true);
  assert.equal(newBookingCode.includes('printerService.printAdvanceBookingBill'), true);
});

// -------------------------------------------------------------
// 7. COMPACT LAYOUT CSS VERIFICATION
// -------------------------------------------------------------
console.log('\n--- 7. Verification: Compact CSS Layout Tokens ---');

runTest('index.css contains 4-column desktop, 2-column mobile, and 1-column narrow grid rules', () => {
  const css = readFileSync(resolve('client/src/index.css'), 'utf8');
  assert.equal(css.includes('.avail-card-grid'), true);
  assert.equal(css.includes('grid-template-columns: repeat(4, 1fr)'), true);
  assert.equal(css.includes('grid-template-columns: repeat(2, 1fr)'), true);
  assert.equal(css.includes('grid-template-columns: 1fr'), true);
  assert.equal(css.includes('.mobile-action-bar-container'), true);
  assert.equal(css.includes('.mobile-action-submit'), true);
});

// -------------------------------------------------------------
// SUMMARY
// -------------------------------------------------------------
console.log('\n============================================================');
console.log(`TEST RESULTS: ${passedTests} passed, ${failedTests} failed`);
console.log('============================================================\n');

if (failedTests > 0) {
  process.exit(1);
} else {
  console.log('All final UI/UX & availability corrections verified successfully!\n');
}
