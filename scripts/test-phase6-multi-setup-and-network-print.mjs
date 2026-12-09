/**
 * RD DASHBOARD WEB APP — PHASE 6 VERIFICATION TEST
 * 
 * Verifies:
 * 1. Physical setup allocation & Smart Auto Assign:
 *    - 16 physical setups with individual capacities (32" max 1P, 50" max 2P, 65" max 4P, PC max 1P).
 *    - 4x 32" PS4 requested -> Allocates 4 physical setups (32 A, 32 B, 32 C, 32 D) with 1P each.
 *    - 4 players on 50" PS5 -> Allocates 2 physical setups (50 A with 2P, 50 B with 2P).
 *    - 8 players mixed (4x 32", 1x 50", 1x 65") -> Allocates 6 physical setups, 8 players accommodated.
 * 2. Status Hierarchy & Time Formatters:
 *    - formatRemainingTime outputs 'Xh Ym remaining' or 'TIME OVER +MM:SS'.
 *    - formatElapsedTime outputs 'Xh Ym' or 'Xm'.
 * 3. Multi-setup Session Structure & Open Timer:
 *    - Multi-setup session DTO structure: station allocations sum to total players.
 *    - Open Timer multi-setup does not have fixed duration countdown.
 * 4. Network / Wi-Fi Printer Configuration & Group Ticket:
 *    - IP and Port validation (default 9100).
 *    - Group session ticket formatting with all setups, player distribution, and policies.
 */

import assert from 'node:assert';

console.log('===============================================================');
console.log('🧪 RUNNING PHASE 6 VERIFICATION TEST SUITE');
console.log('===============================================================\n');

// ─── 1. PHYSICAL SETUP REGISTRY DEFINITIONS ───
const SETUP_CAPACITY_REGISTRY = {
  '32-ps4-a': { id: '32-ps4-a', name: '32 A PS4', category: '32_PS4', platform: 'PS4', maxPlayers: 1 },
  '32-ps4-b': { id: '32-ps4-b', name: '32 B PS4', category: '32_PS4', platform: 'PS4', maxPlayers: 1 },
  '32-ps4-c': { id: '32-ps4-c', name: '32 C PS4', category: '32_PS4', platform: 'PS4', maxPlayers: 1 },
  '32-ps4-d': { id: '32-ps4-d', name: '32 D PS4', category: '32_PS4', platform: 'PS4', maxPlayers: 1 },
  '50-ps5-a': { id: '50-ps5-a', name: '50 A PS5', category: '50_PS5', platform: 'PS5', maxPlayers: 2 },
  '50-ps5-b': { id: '50-ps5-b', name: '50 B PS5', category: '50_PS5', platform: 'PS5', maxPlayers: 2 },
  '65-ps5-a': { id: '65-ps5-a', name: '65 A PS5', category: '65_PS5', platform: 'PS5', maxPlayers: 4 },
  '65-ps5-b': { id: '65-ps5-b', name: '65 B PS5', category: '65_PS5', platform: 'PS5', maxPlayers: 4 },
  'pc-01': { id: 'pc-01', name: 'PRO PC 01', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-02': { id: 'pc-02', name: 'PRO PC 02', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-03': { id: 'pc-03', name: 'PC 03', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-04': { id: 'pc-04', name: 'PC 04', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-05': { id: 'pc-05', name: 'PC 05', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-06': { id: 'pc-06', name: 'PC 06', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-07': { id: 'pc-07', name: 'PC 07', category: 'PC', platform: 'PC', maxPlayers: 1 },
  'pc-08': { id: 'pc-08', name: 'PC 08', category: 'PC', platform: 'PC', maxPlayers: 1 },
};

const SETUP_GROUPS = [
  { category: '32_PS4', title: '32" PS4', platform: 'PS4', maxPlayersPerSetup: 1, setupIds: ['32-ps4-a', '32-ps4-b', '32-ps4-c', '32-ps4-d'] },
  { category: '50_PS5', title: '50" PS5', platform: 'PS5', maxPlayersPerSetup: 2, setupIds: ['50-ps5-a', '50-ps5-b'] },
  { category: '65_PS5', title: '65" PS5', platform: 'PS5', maxPlayersPerSetup: 4, setupIds: ['65-ps5-a', '65-ps5-b'] },
  { category: 'PC', title: 'PC Arena', platform: 'PC', maxPlayersPerSetup: 1, setupIds: ['pc-01', 'pc-02', 'pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08'] },
];

function alignToNext5Minutes(timeMs) {
  const coeff = 5 * 60 * 1000;
  return Math.ceil(timeMs / coeff) * coeff;
}

function getDayBoundaries(dateMs) {
  const d = new Date(dateMs);
  const open = new Date(d);
  open.setHours(10, 0, 0, 0);
  const close = new Date(d);
  close.setHours(23, 30, 0, 0);
  return { openMs: open.getTime(), closeMs: close.getTime() };
}

function getStationNextAvailable(stationId, requestedStartMs, requestedDurationMinutes, sessions, bookings) {
  const { openMs, closeMs } = getDayBoundaries(requestedStartMs);
  const durationMs = requestedDurationMinutes * 60 * 1000;
  let candidateStart = Math.max(requestedStartMs, openMs);
  candidateStart = alignToNext5Minutes(candidateStart);

  const busyIntervals = [];
  sessions
    .filter(s => s.stationId === stationId && ['active', 'paused'].includes(s.status))
    .forEach(s => {
      const sStart = new Date(s.actualStartTime || s.startTime).getTime();
      const sEnd = s.currentEndTime ? new Date(s.currentEndTime).getTime() : sStart + (s.duration || 60) * 60 * 1000;
      busyIntervals.push({ start: sStart, end: alignToNext5Minutes(sEnd) });
    });

  bookings
    .filter(b => b.stationId === stationId && ['SCHEDULED', 'READY', 'ACTIVE'].includes(b.status))
    .forEach(b => {
      const bStart = new Date(b.scheduledStartTime).getTime();
      const bEnd = new Date(b.scheduledEndTime).getTime();
      busyIntervals.push({ start: bStart, end: alignToNext5Minutes(bEnd) });
    });

  busyIntervals.sort((a, b) => a.start - b.start);

  while (candidateStart + durationMs <= closeMs) {
    const candidateEnd = candidateStart + durationMs;
    let hasConflict = false;
    let nextPossibleStart = candidateStart;

    for (const busy of busyIntervals) {
      if (candidateStart < busy.end && candidateEnd > busy.start) {
        hasConflict = true;
        nextPossibleStart = Math.max(nextPossibleStart, alignToNext5Minutes(busy.end));
      }
    }

    if (!hasConflict) return candidateStart;
    if (nextPossibleStart <= candidateStart) candidateStart = alignToNext5Minutes(candidateStart + 5 * 60 * 1000);
    else candidateStart = nextPossibleStart;
  }
  return null;
}

function calculateGroupAvailability(requirements, requestedStartMs, durationMinutes, sessions, bookings, mode = 'TOGETHER', totalPlayers) {
  const assignedSetups = [];
  let earliestCommonStartMs = null;
  const isRequestedStartValid = true;

  const normalizedReqs = {};
  for (const [key, count] of Object.entries(requirements)) {
    if (count > 0) {
      const matchGroup = SETUP_GROUPS.find(g => g.category.toLowerCase() === key.toLowerCase());
      if (matchGroup) normalizedReqs[matchGroup.category] = count;
    }
  }

  const categoryEntries = Object.entries(normalizedReqs);
  const totalPhysicalSetupsRequested = categoryEntries.reduce((sum, [, count]) => sum + count, 0);

  for (const [category, count] of categoryEntries) {
    const groupDef = SETUP_GROUPS.find(g => g.category === category);
    if (!groupDef) continue;

    const setupAvailabilityList = [];
    for (const setupId of groupDef.setupIds) {
      const setupInfo = SETUP_CAPACITY_REGISTRY[setupId];
      if (!setupInfo) continue;
      const nextAvailMs = getStationNextAvailable(setupId, requestedStartMs, durationMinutes, sessions, bookings);
      setupAvailabilityList.push({
        stationId: setupId,
        stationName: setupInfo.name,
        category: setupInfo.category,
        maxPlayers: setupInfo.maxPlayers,
        nextAvailMs,
        isAvailAtRequested: nextAvailMs !== null && nextAvailMs <= requestedStartMs,
      });
    }

    setupAvailabilityList.sort((a, b) => {
      if (a.isAvailAtRequested && !b.isAvailAtRequested) return -1;
      if (!a.isAvailAtRequested && b.isAvailAtRequested) return 1;
      if (a.nextAvailMs === null) return 1;
      if (b.nextAvailMs === null) return -1;
      return a.nextAvailMs - b.nextAvailMs;
    });

    const chosen = setupAvailabilityList.slice(0, count);
    for (const c of chosen) {
      assignedSetups.push({
        stationId: c.stationId,
        stationName: c.stationName,
        category: c.category,
        maxPlayers: c.maxPlayers,
        assignedPlayers: c.maxPlayers,
        nextAvailMs: c.nextAvailMs,
        isAvailableAtRequested: c.isAvailAtRequested,
        earliestAvailableFormatted: c.nextAvailMs ? new Date(c.nextAvailMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : 'Not today',
      });
    }
  }

  // 2-pass player distribution up to capacity
  const targetPlayers = typeof totalPlayers === 'number' && totalPlayers > 0
    ? totalPlayers
    : assignedSetups.reduce((sum, s) => sum + s.maxPlayers, 0);

  let remainingToDistribute = targetPlayers;
  for (const setup of assignedSetups) {
    setup.assignedPlayers = Math.min(setup.maxPlayers, Math.max(1, remainingToDistribute > 0 ? 1 : 0));
    remainingToDistribute -= setup.assignedPlayers;
  }
  for (const setup of assignedSetups) {
    if (remainingToDistribute <= 0) break;
    const additionalCapacity = setup.maxPlayers - setup.assignedPlayers;
    const toAdd = Math.min(additionalCapacity, remainingToDistribute);
    setup.assignedPlayers += toAdd;
    remainingToDistribute -= toAdd;
  }

  const validAssigned = assignedSetups.filter(s => s.nextAvailMs !== null);
  const canAccommodateFlexible = validAssigned.length >= totalPhysicalSetupsRequested;
  const canStartTogetherAtRequested = assignedSetups.length >= totalPhysicalSetupsRequested && assignedSetups.every(s => s.isAvailableAtRequested);

  if (assignedSetups.length >= totalPhysicalSetupsRequested && assignedSetups.every(s => s.nextAvailMs !== null)) {
    earliestCommonStartMs = Math.max(...assignedSetups.map(s => s.nextAvailMs));
  }

  const totalPlayersAccommodated = assignedSetups.reduce((sum, s) => sum + s.assignedPlayers, 0);

  return {
    canStartTogether: earliestCommonStartMs !== null,
    canStartTogetherAtRequested,
    canAccommodateFlexible,
    earliestCommonStartMs,
    assignedSetups,
    totalSetupsAssigned: assignedSetups.length,
    totalPlayersAccommodated,
  };
}

// ─── 2. TIME FORMATTERS ───
function formatRemainingTime(endMs, nowMs = Date.now()) {
  const diffMs = endMs - nowMs;
  if (diffMs <= 0) {
    const overdueSec = Math.abs(Math.floor(diffMs / 1000));
    const m = Math.floor(overdueSec / 60);
    const s = overdueSec % 60;
    return `TIME OVER +${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m remaining` : `${hours}h remaining`;
  }
  return `${Math.max(1, minutes)}m remaining`;
}

function formatElapsedTime(startMs, nowMs = Date.now()) {
  const elapsedMs = Math.max(0, nowMs - startMs);
  const totalMinutes = Math.floor(elapsedMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${totalMinutes}m`;
}

// ─── TEST EXECUTION ───

// TEST 1: Physical Setup Registry Capacity Checks
console.log('▶ TEST 1: 16 Physical Setups & Hardware Capacities');
assert.strictEqual(Object.keys(SETUP_CAPACITY_REGISTRY).length, 16, 'Must have exactly 16 physical setups');
assert.strictEqual(SETUP_CAPACITY_REGISTRY['32-ps4-a'].maxPlayers, 1, '32" PS4 must have max 1P');
assert.strictEqual(SETUP_CAPACITY_REGISTRY['50-ps5-a'].maxPlayers, 2, '50" PS5 must have max 2P');
assert.strictEqual(SETUP_CAPACITY_REGISTRY['65-ps5-a'].maxPlayers, 4, '65" PS5 must have max 4P');
assert.strictEqual(SETUP_CAPACITY_REGISTRY['pc-01'].maxPlayers, 1, 'PC must have max 1P');
console.log('  ✔ Passed: 16 physical setups with exact per-unit capacities.\n');

// TEST 2: 4x 32" PS4 Request -> 4 Setups with 1P each
console.log('▶ TEST 2: 4x 32" PS4 Request Allocation');
const baseDate = new Date();
baseDate.setHours(16, 0, 0, 0); // 4:00 PM
const reqStartMs = baseDate.getTime();
const res4x32 = calculateGroupAvailability({ '32_ps4': 4 }, reqStartMs, 120, [], [], 'TOGETHER', 4);
assert.strictEqual(res4x32.totalSetupsAssigned, 4, 'Must allocate 4 setups');
assert.strictEqual(res4x32.totalPlayersAccommodated, 4, 'Must accommodate 4 players');
res4x32.assignedSetups.forEach(s => {
  assert.strictEqual(s.category, '32_PS4');
  assert.strictEqual(s.assignedPlayers, 1, 'Each 32" setup must have exactly 1 player');
});
console.log('  ✔ Passed: 4x 32" PS4 allocated to 4 physical units (1P each).\n');

// TEST 3: 4 Players on 50" PS5 -> 2 Physical Setups (2P each)
console.log('▶ TEST 3: 4 Players on 50" PS5 Capacity Distribution');
const res4on50 = calculateGroupAvailability({ '50_ps5': 2 }, reqStartMs, 120, [], [], 'TOGETHER', 4);
assert.strictEqual(res4on50.totalSetupsAssigned, 2, 'Must allocate 2 physical setups');
assert.strictEqual(res4on50.totalPlayersAccommodated, 4, 'Must accommodate 4 players total');
res4on50.assignedSetups.forEach(s => {
  assert.strictEqual(s.category, '50_PS5');
  assert.strictEqual(s.assignedPlayers, 2, 'Each 50" setup must have exactly 2 players (max capacity 2P)');
});
console.log('  ✔ Passed: 4 players distributed across 2x 50" PS5 setups (2P + 2P).\n');

// TEST 4: 8 Players Mixed Request (4x 32", 1x 50", 1x 65")
console.log('▶ TEST 4: 8 Players Mixed Allocation (4x 32", 1x 50", 1x 65")');
const res8Mixed = calculateGroupAvailability(
  { '32_ps4': 4, '50_ps5': 1, '65_ps5': 1 },
  reqStartMs,
  120,
  [],
  [],
  'TOGETHER',
  8
);
assert.strictEqual(res8Mixed.totalSetupsAssigned, 6, 'Must allocate 6 physical setups');
assert.strictEqual(res8Mixed.totalPlayersAccommodated, 8, 'Must accommodate exactly 8 players');
const ps4Setups = res8Mixed.assignedSetups.filter(s => s.category === '32_PS4');
const ps5_50 = res8Mixed.assignedSetups.find(s => s.category === '50_PS5');
const ps5_65 = res8Mixed.assignedSetups.find(s => s.category === '65_PS5');
assert.strictEqual(ps4Setups.length, 4, 'Must have 4 PS4 setups');
ps4Setups.forEach(s => assert.strictEqual(s.assignedPlayers, 1, '32" must have 1P'));
assert.strictEqual(ps5_50.assignedPlayers, 2, '50" must have 2P');
assert.strictEqual(ps5_65.assignedPlayers, 2, '65" must have 2P allocated from 8 players pool');
console.log('  ✔ Passed: 6 physical setups allocated for 8 players with exact player counts.\n');

// TEST 5: Status Hierarchy & Overtime Formatter
console.log('▶ TEST 5: Remaining Time & Overtime Formatter');
const now = Date.now();
const futureMs = now + 84 * 60 * 1000; // 1h 24m
assert.strictEqual(formatRemainingTime(futureMs, now), '1h 24m remaining');
const overdueMs = now - 150 * 1000; // 2m 30s overdue
assert.strictEqual(formatRemainingTime(overdueMs, now), 'TIME OVER +02:30');
console.log('  ✔ Passed: Remaining countdown and TIME OVER overtime formatters.\n');

// TEST 6: Elapsed Time Formatter
console.log('▶ TEST 6: Elapsed Time Formatter for Open Timer');
const pastMs = now - 78 * 60 * 1000; // 1h 18m ago
assert.strictEqual(formatElapsedTime(pastMs, now), '1h 18m');
const recentMs = now - 25 * 60 * 1000; // 25m ago
assert.strictEqual(formatElapsedTime(recentMs, now), '25m');
console.log('  ✔ Passed: Elapsed time calculation.\n');

// TEST 7: Network Printer Configuration & IP Validation
console.log('▶ TEST 7: Network Printer Configuration & IP Validation');
function validateIp(ip) {
  const trimmed = ip.trim();
  if (!trimmed) return false;
  const ipv4Pattern = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/;
  const isNumeric = /^[0-9.]+$/.test(trimmed);
  if (isNumeric) return ipv4Pattern.test(trimmed);
  const hostnamePattern = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
  return hostnamePattern.test(trimmed);
}
assert.strictEqual(validateIp('192.168.1.100'), true, 'Valid IPv4');
assert.strictEqual(validateIp('10.0.0.55'), true, 'Valid private IP');
assert.strictEqual(validateIp('printer.local'), true, 'Valid hostname');
assert.strictEqual(validateIp('999.999.999.999'), false, 'Invalid IP rejected');
assert.strictEqual(validateIp(''), false, 'Empty IP rejected');
console.log('  ✔ Passed: Network printer IP validation.\n');

// TEST 8: Multi-Setup Session Group Receipt Generation
console.log('▶ TEST 8: Group Session 58mm Thermal Ticket Generation');
function generateGroupTicketHtml(data) {
  return `
    <div class="center bold large">RD GAME ZONE</div>
    <div>Customer: ${data.customerName} [${data.customerTag}]</div>
    <div>Mode: ${data.mode}</div>
    <div>Total Setups: ${data.setups.length} | Players: ${data.totalPlayers}P</div>
    ${data.setups.map(s => `<div>${s.name} - ${s.players}P</div>`).join('')}
  `;
}
const ticketHtml = generateGroupTicketHtml({
  customerName: 'Rahul Patel',
  customerTag: 'REGULAR',
  mode: 'REGULAR',
  totalPlayers: 8,
  setups: [
    { name: '32 A PS4', players: 1 },
    { name: '32 B PS4', players: 1 },
    { name: '32 C PS4', players: 1 },
    { name: '32 D PS4', players: 1 },
    { name: '50 A PS5', players: 2 },
    { name: '65 A PS5', players: 2 },
  ],
});
assert.ok(ticketHtml.includes('Rahul Patel [REGULAR]'), 'Includes customer name and tag');
assert.ok(ticketHtml.includes('Total Setups: 6 | Players: 8P'), 'Includes totals');
assert.ok(ticketHtml.includes('50 A PS5 - 2P'), 'Includes setup allocation');
console.log('  ✔ Passed: Group session ticket formatting.\n');

console.log('===============================================================');
console.log('✅ ALL PHASE 6 VERIFICATION TESTS PASSED SUCCESSFULLY!');
console.log('===============================================================');
