const path = require('node:path');
const sharedModulePath = path.join(__dirname, '..', 'shared', 'dist', 'index.js');

const { 
  formatClockTime12, 
  formatSlot12, 
  formatDurationHuman, 
  formatHHMMSS, 
  formatMMSS,
  getPublicSetupName,
  EXACT_16_PUBLIC_SETUPS,
  PUBLIC_SETUP_NAME_MAP
} = require(sharedModulePath);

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

console.log('====================================================');
console.log('  RD GAME ZONE - TIME PRESENTATION & RULES TESTS     ');
console.log('====================================================\n');

// 1. Clock Time 12-Hour AM/PM Formatting
console.log('--- 1. Clock Time 12-Hour AM/PM (2-digit hour padded) ---');
const baseDate = '2026-09-04';
assert(formatClockTime12(`${baseDate}T06:00:00`) === '06:00 AM', '06:00 AM formatted correctly');
assert(formatClockTime12(`${baseDate}T07:00:00`) === '07:00 AM', '07:00 AM formatted correctly');
assert(formatClockTime12(`${baseDate}T08:30:00`) === '08:30 AM', '08:30 AM formatted correctly');
assert(formatClockTime12(`${baseDate}T09:30:00`) === '09:30 AM', '09:30 AM formatted correctly');
assert(formatClockTime12(`${baseDate}T11:59:00`) === '11:59 AM', '11:59 AM formatted correctly');
assert(formatClockTime12(`${baseDate}T12:00:00`) === '12:00 PM', '12:00 PM (noon) formatted correctly');
assert(formatClockTime12(`${baseDate}T12:01:00`) === '12:01 PM', '12:01 PM formatted correctly');
assert(formatClockTime12(`${baseDate}T12:30:00`) === '12:30 PM', '12:30 PM formatted correctly');
assert(formatClockTime12(`${baseDate}T13:00:00`) === '01:00 PM', '01:00 PM (13:00) formatted correctly with leading zero');
assert(formatClockTime12(`${baseDate}T18:00:00`) === '06:00 PM', '06:00 PM (18:00) formatted correctly');
assert(formatClockTime12(`${baseDate}T18:30:00`) === '06:30 PM', '06:30 PM formatted correctly');
assert(formatClockTime12(`${baseDate}T20:00:00`) === '08:00 PM', '08:00 PM formatted correctly');
assert(formatClockTime12(`${baseDate}T21:30:00`) === '09:30 PM', '09:30 PM formatted correctly');
assert(formatClockTime12(`${baseDate}T23:59:00`) === '11:59 PM', '11:59 PM formatted correctly');
assert(formatClockTime12(`${baseDate}T00:00:00`) === '12:00 AM', '12:00 AM (midnight) formatted correctly');
assert(formatClockTime12(`${baseDate}T00:01:00`) === '12:01 AM', '12:01 AM formatted correctly');

// 2. Format Slot
console.log('\n--- 2. Slot Formatting ---');
assert(formatSlot12(`${baseDate}T18:00:00`, `${baseDate}T19:00:00`) === '06:00 PM → 07:00 PM',
       'Slot 18:00-19:00 formatted as 06:00 PM → 07:00 PM');
assert(formatSlot12(`${baseDate}T20:00:00`, `${baseDate}T21:30:00`) === '08:00 PM → 09:30 PM',
       'Slot 20:00-21:30 formatted as 08:00 PM → 09:30 PM');

// 3. Chronological Timestamp Sorting (Ascending)
console.log('\n--- 3. Chronological Timestamp Sorting (Ascending) ---');
const times = [
  `${baseDate}T22:00:00`,
  `${baseDate}T06:00:00`,
  `${baseDate}T12:30:00`,
  `${baseDate}T01:00:00`,
  `${baseDate}T12:00:00`,
  `${baseDate}T18:00:00`,
  `${baseDate}T11:59:00`,
  `${baseDate}T13:00:00`,
  `${baseDate}T08:30:00`,
  `${baseDate}T20:00:00`
];

const sorted = [...times].sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
const sortedDisplay = sorted.map(t => formatClockTime12(t));
const expectedSequence = [
  '01:00 AM',
  '06:00 AM',
  '08:30 AM',
  '11:59 AM',
  '12:00 PM',
  '12:30 PM',
  '01:00 PM',
  '06:00 PM',
  '08:00 PM',
  '10:00 PM'
];
assert(JSON.stringify(sortedDisplay) === JSON.stringify(expectedSequence), 'Ascending chronological order strictly preserved');

// 4. Smart Duration / Gap Formatter
console.log('\n--- 4. Smart Duration / Gap Formatter (formatDurationHuman) ---');
assert(formatDurationHuman(0) === '0 MIN', '0m -> 0 MIN');
assert(formatDurationHuman(1) === '1 MIN', '1m -> 1 MIN');
assert(formatDurationHuman(15) === '15 MIN', '15m -> 15 MIN');
assert(formatDurationHuman(30) === '30 MIN', '30m -> 30 MIN');
assert(formatDurationHuman(45) === '45 MIN', '45m -> 45 MIN');
assert(formatDurationHuman(60) === '1 HOUR', '60m -> 1 HOUR (singular, not 1 HOURS)');
assert(formatDurationHuman(80) === '1 HOUR 20 MIN', '80m -> 1 HOUR 20 MIN (never 80 MIN)');
assert(formatDurationHuman(90) === '1 HOUR 30 MIN', '90m -> 1 HOUR 30 MIN (never 90 MIN)');
assert(formatDurationHuman(120) === '2 HOURS', '120m -> 2 HOURS (plural, not 2 HOUR)');
assert(formatDurationHuman(150) === '2 HOURS 30 MIN', '150m -> 2 HOURS 30 MIN (never 150 MIN)');
assert(formatDurationHuman(190) === '3 HOURS 10 MIN', '190m -> 3 HOURS 10 MIN');

// 5. Timer Durations (Not Clock Times)
console.log('\n--- 5. Timer Durations (HH:MM:SS & MM:SS) ---');
assert(formatHHMMSS(54) === '00:00:54', '54s -> 00:00:54');
assert(formatHHMMSS(3278) === '00:54:38', '3278s -> 00:54:38');
assert(formatHHMMSS(4830) === '01:20:30', '4830s -> 01:20:30');
assert(formatMMSS(321) === '05:21', '321s -> 05:21');
assert(formatMMSS(600) === '10:00', '600s -> 10:00 (capped +10:00)');

// 6. 16 Physical Setups & Renamed PC 01 / PC 02
console.log('\n--- 6. Fixed 16 Physical Setups ---');
assert(EXACT_16_PUBLIC_SETUPS.length === 16, 'Exactly 16 stations defined');
assert(getPublicSetupName('pc-01', 'PC 01') === 'PRO PC 01', 'pc-01 renamed to PRO PC 01');
assert(getPublicSetupName('pc-02', 'PC 02') === 'PRO PC 02', 'pc-02 renamed to PRO PC 02');
assert(getPublicSetupName('pc-03', 'PC 03') === 'PC 03', 'pc-03 remains PC 03');
assert(getPublicSetupName('pc-08', 'PC 08') === 'PC 08', 'pc-08 remains PC 08');
assert(PUBLIC_SETUP_NAME_MAP['50-ps5-a'] === '50 A PS5', '50 A PS5 exists');
assert(PUBLIC_SETUP_NAME_MAP['50-ps5-b'] === '50 B PS5', '50 B PS5 exists');
const fiftyPs4Setups = EXACT_16_PUBLIC_SETUPS.filter(setup => setup.category === '50_ps4');
const fiftyPs5Setups = EXACT_16_PUBLIC_SETUPS.filter(setup => setup.category === '50_ps5');
assert(fiftyPs4Setups.length === 1, 'Exactly one 50-inch PS4 station exists');
assert(fiftyPs4Setups[0]?.name === '50 C PS4', '50-inch PS4 station is named 50 C PS4');
assert(fiftyPs5Setups.length === 2, 'Exactly two 50-inch PS5 stations exist');
assert(PUBLIC_SETUP_NAME_MAP['32-ps4-d'] === '50 C PS4', 'Historical station ID resolves to 50 C PS4');

console.log('\n====================================================');
console.log(`  SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('====================================================');

if (failed > 0) process.exit(1);
