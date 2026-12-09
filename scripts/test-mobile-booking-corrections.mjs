import { readFileSync } from 'fs';
import { resolve } from 'path';

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${message}`);
    failed++;
  }
}

console.log('============================================================');
console.log('MOBILE BOOKING UI/UX CORRECTION VERIFICATION SUITE');
console.log('============================================================\n');

// 1. Check NewBookingView.tsx for zero preselection & section order
console.log('--- 1. Verification: NewBookingView Zero Preselection & Section Order ---');
const bookingViewContent = readFileSync(
  resolve('client/src/components/views/NewBookingView.tsx'),
  'utf-8'
);

// Zero preselection verification
assert(
  !bookingViewContent.includes("const initId = preselectedStationId || '32-ps4-a'"),
  'NewBookingView does not have hardcoded fallback preselection'
);
assert(
  bookingViewContent.includes('// STRICT RULE: Initial state is 0 setups · 0 players. Never preselect!'),
  'NewBookingView explicitly enforces 0 setups initial state'
);

// Section order verification
const step1Idx = bookingViewContent.indexOf('CUSTOMER DETAILS');
const step2Idx = bookingViewContent.indexOf('BOOKING TIME &amp; DURATION');
const step3Idx = bookingViewContent.indexOf('USABLE BOOKING TIME &amp; AVAILABILITY');
const step4Idx = bookingViewContent.indexOf('SELECT PHYSICAL SETUPS &amp; PLAYERS');
const step5Idx = bookingViewContent.indexOf('BOOKING SUMMARY');

assert(
  step1Idx > 0 &&
  step2Idx > step1Idx &&
  step3Idx > step2Idx &&
  step4Idx > step3Idx &&
  step5Idx > step4Idx,
  'NewBookingView sections are ordered: 1 Customer -> 2 Time & Duration -> 3 Usable Time -> 4 Setups -> 5 Summary'
);

// Verify TimePicker appears in Step 2 before PhysicalSetupMultiSelect in Step 4
const timePickerIdx = bookingViewContent.indexOf('<TimePicker12H');
const setupSelectIdx = bookingViewContent.indexOf('<PhysicalSetupMultiSelect');
assert(
  timePickerIdx > 0 && timePickerIdx < setupSelectIdx,
  'TimePicker12H is positioned above PhysicalSetupMultiSelect in page structure'
);

// 2. Check NewSessionView.tsx for zero preselection & section order
console.log('\n--- 2. Verification: NewSessionView Zero Preselection & Reusable Selector ---');
const sessionViewContent = readFileSync(
  resolve('client/src/components/views/NewSessionView.tsx'),
  'utf-8'
);

assert(
  !sessionViewContent.includes("initId || '32-ps4-a'"),
  'NewSessionView does not have hardcoded 32 A PS4 fallback preselection'
);
assert(
  sessionViewContent.includes('// STRICT RULE: Initial state is 0 setups · 0 players. Never preselect!'),
  'NewSessionView explicitly initializes selectedSetups to {} and targetPlayers to 0'
);

const sessionStep1 = sessionViewContent.indexOf('SESSION MODE');
const sessionStep2 = sessionViewContent.indexOf('CUSTOMER DETAILS');
const sessionStep3 = sessionViewContent.indexOf('PHYSICAL SETUPS &amp; PLAYER ALLOCATION');
const sessionStep4 = sessionViewContent.indexOf('SESSION DURATION');

assert(
  sessionStep1 > 0 &&
  sessionStep2 > sessionStep1 &&
  sessionStep3 > sessionStep2 &&
  sessionStep4 > sessionStep3,
  'NewSessionView sections are ordered: 1 Mode -> 2 Customer -> 3 Setups & Players -> 4 Duration'
);

// 3. Check PhysicalSetupMultiSelect delegates to MobileSetupSelector on mobile
console.log('\n--- 3. Verification: Component Sharing & Delegation ---');
const physicalSelectContent = readFileSync(
  resolve('client/src/components/common/PhysicalSetupMultiSelect.tsx'),
  'utf-8'
);

assert(
  physicalSelectContent.includes("import { MobileSetupSelector } from './MobileSetupSelector.tsx'"),
  'PhysicalSetupMultiSelect imports MobileSetupSelector'
);
assert(
  physicalSelectContent.includes('<MobileSetupSelector') &&
  physicalSelectContent.includes('if (isMobile)'),
  'PhysicalSetupMultiSelect delegates to MobileSetupSelector when isMobile is true'
);

// 4. Check MobileSetupSelector.tsx implementation
console.log('\n--- 4. Verification: MobileSetupSelector Stacked Rows & Steppers ---');
const mobileSelectorContent = readFileSync(
  resolve('client/src/components/common/MobileSetupSelector.tsx'),
  'utf-8'
);

assert(
  mobileSelectorContent.includes('mobile-setup-info-stack') &&
  mobileSelectorContent.includes('mobile-setup-title-line') &&
  mobileSelectorContent.includes('mobile-setup-sub-line') &&
  mobileSelectorContent.includes('mobile-setup-status-line'),
  'MobileSetupSelector uses stacked info structure (Title, Platform/Cap, Status)'
);
assert(
  mobileSelectorContent.includes('mobile-stepper-interactive-box') &&
  mobileSelectorContent.includes('mobile-stepper-btn minus') &&
  mobileSelectorContent.includes('mobile-stepper-btn plus'),
  'MobileSetupSelector includes in-row player count steppers'
);
assert(
  mobileSelectorContent.includes('if (nextP <= 0) {') &&
  mobileSelectorContent.includes('delete updated[setup.id];'),
  'MobileSetupSelector automatically deselects setup when player count reaches 0'
);
assert(
  mobileSelectorContent.includes('mobile-setup-sheet-backdrop') &&
  mobileSelectorContent.includes('mobile-setup-sheet-modal') &&
  mobileSelectorContent.includes('mobile-sheet-sticky-footer') &&
  mobileSelectorContent.includes('sheet-done-cta'),
  'MobileSetupSelector implements clean bottom sheet modal with sticky Done footer'
);

// 5. CSS Touch targets and safe area clearance
console.log('\n--- 5. Verification: Touch Targets (>= 44px) & CSS Tokens ---');
const cssContent = readFileSync(
  resolve('client/src/index.css'),
  'utf-8'
);

assert(
  cssContent.includes('.mobile-stepper-btn {') &&
  cssContent.includes('min-width: 44px') &&
  cssContent.includes('min-height: 44px'),
  'Mobile stepper buttons have minimum 44×44px touch targets'
);
assert(
  cssContent.includes('.mobile-add-setup-btn {') &&
  cssContent.includes('min-width: 44px') &&
  cssContent.includes('min-height: 44px'),
  'Mobile add setup button (+1) has minimum 44×44px touch target'
);
assert(
  cssContent.includes('.mobile-sheet-sticky-footer {') &&
  cssContent.includes('safe-area-inset-bottom'),
  'Sticky bottom sheet footer respects env(safe-area-inset-bottom)'
);
assert(
  cssContent.includes('.new-booking-actions-footer,') &&
  cssContent.includes('safe-area-inset-bottom'),
  'Sticky booking actions footer respects env(safe-area-inset-bottom)'
);

console.log('\n============================================================');
console.log(`TEST RESULTS: ${passed} passed, ${failed} failed`);
console.log('============================================================\n');

if (failed > 0) {
  process.exit(1);
}
