import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const shared = await import(pathToFileURL(path.join(projectRoot, 'shared', 'dist', 'index.js')).href);
const dbModule = await import(pathToFileURL(path.join(projectRoot, 'database', 'dist', 'index.js')).href);

const {
  isShopClosed,
  getOperatingDayLimits,
  validateBookingOperatingHours,
} = shared;

const {
  getDatabase,
  startSessionInDb,
  createBookingGroupInDb,
  extendSessionInDb,
} = dbModule;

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

function makeIstTime(year, month, day, hour, minute, second = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - 5.5 * 3600 * 1000);
}

console.log('================================================================');
console.log('  TEST SUITE: SHOP CLOSED OVERRIDE & ACCESS CONTROL TESTS       ');
console.log('================================================================\n');

// 1. Operating Window & isShopClosed Boundary Tests
console.log('--- TEST 1: Operating Hours Strict Boundary (10:00 AM – 11:30 PM IST) ---');
const t959AM = makeIstTime(2026, 9, 20, 9, 59, 59);
const t1000AM = makeIstTime(2026, 9, 20, 10, 0, 0);
const t1200PM = makeIstTime(2026, 9, 20, 12, 0, 0);
const t1129PM = makeIstTime(2026, 9, 20, 23, 29, 59);
const t1130PM = makeIstTime(2026, 9, 20, 23, 30, 0);
const t1131PM = makeIstTime(2026, 9, 20, 23, 31, 0);
const t145AM = makeIstTime(2026, 9, 20, 1, 45, 0);

assert(isShopClosed(t959AM) === true, '09:59 AM IST is strictly CLOSED');
assert(isShopClosed(t1000AM) === false, '10:00 AM IST is OPEN (first operating minute)');
assert(isShopClosed(t1200PM) === false, '12:00 PM IST is OPEN (midday operation)');
assert(isShopClosed(t1129PM) === false, '11:29:59 PM IST is OPEN');
assert(isShopClosed(t1130PM) === true, '11:30:00 PM IST is strictly CLOSED');
assert(isShopClosed(t1131PM) === true, '11:31:00 PM IST is strictly CLOSED');
assert(isShopClosed(t145AM) === true, '01:45:00 AM IST is strictly CLOSED');
const tClosedNight = makeIstTime(2026, 9, 20, 2, 0, 0);
assert(isShopClosed(tClosedNight) === true, 'Overnight closed time (02:00 AM IST) evaluates to SHOP CLOSED');

// 2. Database Rejection Outside Operating Hours
console.log('\n--- TEST 2: Database Rejection for Session / Booking When Closed ---');
const db = getDatabase();

// Attempt to start a session outside operating hours (e.g. 02:00 AM IST)
let sessionRejected = false;
let sessionRejectMsg = '';
try {
  startSessionInDb({
    stationId: 'pc-01',
    mode: 'FIXED',
    plannedDurationMinutes: 120,
    customerName: 'Test Player',
    playerCount: 1,
    startTime: tClosedNight.toISOString(),
  });
} catch (err) {
  sessionRejected = true;
  sessionRejectMsg = err.message;
}
assert(sessionRejected === true, 'startSessionInDb rejects creation when shop is closed', sessionRejectMsg);
assert(sessionRejectMsg.includes('closed'), 'Error message explicitly cites shop is closed');

// Attempt to create advance booking right now (outside operating hours)
let bookingRejected = false;
let bookingRejectMsg = '';
try {
  createBookingGroupInDb({
    customerName: 'Advance Customer',
    customerPhone: '9876543210',
    scheduledStartTime: makeIstTime(2026, 9, 20, 1, 45, 0).toISOString(),
    durationMinutes: 60,
    stations: [{ stationId: '50-ps5-a', playerCount: 1 }],
  });
} catch (err) {
  bookingRejected = true;
  bookingRejectMsg = err.message;
}
assert(bookingRejected === true, 'createBookingGroupInDb rejects creation when shop is closed', bookingRejectMsg);

// 3. Brand Assets & Logo Integration
console.log('\n--- TEST 3: Brand Assets & Vector Master Logo ---');
const iconSvgPath = path.join(projectRoot, 'client', 'public', 'icon.svg');
assert(fs.existsSync(iconSvgPath), 'client/public/icon.svg exists');
const iconSvgContent = fs.readFileSync(iconSvgPath, 'utf8');
assert(iconSvgContent.includes('#BAF77C'), 'icon.svg contains master lime accent (#BAF77C)');
assert(iconSvgContent.includes('RD'), 'icon.svg contains master RD typography');

const brandIconComponentPath = path.join(projectRoot, 'client', 'src', 'components', 'common', 'RdBrandIcon.tsx');
assert(fs.existsSync(brandIconComponentPath), 'RdBrandIcon.tsx component exists');
const brandIconContent = fs.readFileSync(brandIconComponentPath, 'utf8');
assert(brandIconContent.includes('#BAF77C'), 'RdBrandIcon renders master lime palette');

// 4. ShopClosedBanner & UI Component Verification
console.log('\n--- TEST 4: ShopClosedBanner & Availability Engine ---');
const bannerPath = path.join(projectRoot, 'client', 'src', 'components', 'common', 'ShopClosedBanner.tsx');
assert(fs.existsSync(bannerPath), 'ShopClosedBanner.tsx exists');
const bannerContent = fs.readFileSync(bannerPath, 'utf8');
assert(bannerContent.includes('SHOP CLOSED'), 'ShopClosedBanner renders SHOP CLOSED header');
assert(bannerContent.includes('10:00 AM – 11:30 PM'), 'ShopClosedBanner renders correct operating hours');

const availViewPath = path.join(projectRoot, 'client', 'src', 'components', 'views', 'LiveAvailabilityView.tsx');
const availViewContent = fs.readFileSync(availViewPath, 'utf8');
assert(availViewContent.includes('isShopClosed(nowMs)'), 'LiveAvailabilityView checks isShopClosed before evaluating cards');
assert(availViewContent.includes('statusKey: \'shop-closed\''), 'LiveAvailabilityView assigns statusKey shop-closed');

// 5. Customer Display Fullscreen API & Clean Data Separation
console.log('\n--- TEST 5: Customer Display Fullscreen & TV Separation ---');
const customerDisplayPath = path.join(projectRoot, 'client', 'src', 'components', 'display', 'CustomerDisplay.tsx');
const customerDisplayContent = fs.readFileSync(customerDisplayPath, 'utf8');
assert(customerDisplayContent.includes('requestFullscreen'), 'CustomerDisplay integrates Fullscreen API (requestFullscreen)');
assert(customerDisplayContent.includes('FULL SCREEN'), 'CustomerDisplay provides FULL SCREEN button');
assert(customerDisplayContent.includes('GAMING ZONE CLOSED'), 'CustomerDisplay displays closed state message');

const displaySettingsPath = path.join(projectRoot, 'client', 'src', 'components', 'views', 'DisplaySettingsView.tsx');
const displaySettingsContent = fs.readFileSync(displaySettingsPath, 'utf8');
assert(displaySettingsContent.includes('OPEN TV DISPLAY'), 'DisplaySettingsView has prominent [ OPEN TV DISPLAY ] action');

console.log('\n================================================================');
console.log(`  RESULTS: ${passed} PASSED, ${failed} FAILED`);
console.log('================================================================\n');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
