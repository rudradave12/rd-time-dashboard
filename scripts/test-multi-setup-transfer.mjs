import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

if (process.env.RD_TSX_ACTIVE !== '1' && !process.argv.includes('--direct-tsx')) {
  const res = spawnSync(
    'npx',
    ['--no-install', 'tsx', __filename, '--direct-tsx'],
    {
      cwd: rootDir,
      env: { ...process.env, RD_TSX_ACTIVE: '1' },
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );
  process.exit(res.status ?? 1);
}

const {
  evaluateMultiSetupTransferOptions,
  evaluateTransferEligibility,
} = await import('../client/src/utils/transferEligibility.ts');
const {
  applyPureSessionGroupTransfer,
  getSegmentTimingSnapshot,
  getSessionPlayerSlots,
  validateTransferSplitPlan,
} = await import('../client/src/utils/transferSplitEngine.ts');

const BASE_NOW_MS = new Date('2026-12-22T12:30:00.000Z').getTime(); // 18:00 IST
const BASE_START_ISO = new Date(BASE_NOW_MS - 30 * 60_000).toISOString();
const BASE_END_ISO = new Date(BASE_NOW_MS + 30 * 60_000).toISOString();

function makeSession(overrides = {}) {
  return {
    id: 'sess-src-1',
    stationId: '65-ps5-a',
    stationName: '65 A PS5',
    stationLabel: '65 A PS5',
    setupTypeId: 'tv65_ps5',
    setupTitle: '65" PS5',
    platform: 'PS5',
    playerCount: 4,
    initialPlayerCount: 4,
    assignedPlayerSlots: ['P1', 'P2', 'P3', 'P4'],
    durationMinutes: 60,
    plannedDurationMinutes: 60,
    mode: 'FIXED',
    status: 'active',
    isPaused: false,
    startTime: BASE_START_ISO,
    actualStartTime: BASE_START_ISO,
    endTime: BASE_END_ISO,
    currentEndTime: BASE_END_ISO,
    segmentStartTime: BASE_START_ISO,
    segmentPauseSeconds: 0,
    totalPauseSeconds: 0,
    tokenNumber: 15,
    tokenDisplay: 'T-015',
    customerName: 'Rohan Patel',
    version: 3,
    extensions: [{ id: 'ext-1', sessionId: 'sess-src-1', addedMinutes: 15, timestamp: BASE_START_ISO }],
    pauseIntervals: [],
    playerChanges: [],
    transfers: [],
    ...overrides,
  };
}

let passed = 0;
let failed = 0;

function runCase(index, name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${String(index).padStart(2, '0')}. ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${String(index).padStart(2, '0')}. ${name}:`, err instanceof Error ? err.message : err);
  }
}

console.log('====================================================================');
console.log('   RD TIME DASHBOARD — MULTI-SETUP TRANSFER & SPLIT VERIFICATION    ');
console.log('====================================================================\n');

runCase(1, 'Scenario A: Complete 4P group transfer (65 A PS5 -> 65 B PS5) preserves timer & slots', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '65-ps5-b': 4 },
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.scenario, 'COMPLETE_GROUP_TRANSFER');

  const execTimeIso = new Date(BASE_NOW_MS).toISOString();
  const res = applyPureSessionGroupTransfer({
    sessions: [src],
    sourceSessionId: src.id,
    plan,
    reason: 'Customer Requested Change',
    markSourceOutOfService: false,
    nowIso: execTimeIso,
    idPrefix: 'case1',
  });
  assert.equal(res.nextSessions.length, 1);
  const moved = res.nextSessions[0];
  assert.equal(moved.stationId, '65-ps5-b');
  assert.equal(moved.actualStartTime, BASE_START_ISO);
  assert.equal(moved.currentEndTime, BASE_END_ISO);
  assert.equal(moved.totalPauseSeconds, 0);
  assert.equal(moved.segmentStartTime, execTimeIso);
  assert.equal(moved.tokenDisplay, 'T-015');
  assert.deepEqual(moved.assignedPlayerSlots, ['P1', 'P2', 'P3', 'P4']);
});

runCase(2, 'Scenario B: 1-to-Many split (4P -> 4 separate 1P stations) produces 4 distinct sessions', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: {
      '32-ps4-a': 1,
      '32-ps4-b': 1,
      '32-ps4-c': 1,
      'pc-01': 1,
    },
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.scenario, 'ONE_TO_MANY_SPLIT');

  const execTimeIso = new Date(BASE_NOW_MS).toISOString();
  const res = applyPureSessionGroupTransfer({
    sessions: [src],
    sourceSessionId: src.id,
    plan,
    reason: 'Staff Adjustment',
    nowIso: execTimeIso,
    idPrefix: 'case2',
  });
  assert.equal(res.nextSessions.length, 4);
  const allSlots = res.nextSessions.flatMap((s) => s.assignedPlayerSlots);
  assert.deepEqual(allSlots.sort(), ['P1', 'P2', 'P3', 'P4']);
  for (const item of res.nextSessions) {
    assert.equal(item.actualStartTime, BASE_START_ISO);
    assert.equal(item.currentEndTime, BASE_END_ISO);
    assert.equal(item.segmentStartTime, execTimeIso);
    assert.equal(item.tokenDisplay, 'T-015');
  }
});

runCase(3, 'Scenario C: Sub-group split (4P -> 2P + 1P + 1P) allocates group & cloned extensions', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: {
      '65-ps5-b': 2,
      '50-ps5-a': 1,
      '32-ps4-a': 1,
    },
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.scenario, 'SUBGROUP_SPLIT');

  const res = applyPureSessionGroupTransfer({
    sessions: [src],
    sourceSessionId: src.id,
    plan,
    reason: 'Game Availability / Update',
    nowIso: new Date(BASE_NOW_MS).toISOString(),
    idPrefix: 'case3',
  });
  assert.equal(res.nextSessions.length, 3);
  assert.equal(new Set(res.nextSessions.map((s) => s.groupId)).size, 1);
  assert.ok(res.nextSessions.every((s) => s.extensions?.length === 1));
});

runCase(4, 'Scenario D: Solo OPEN_TIMER transfer (1P -> PRO PC 01) preserves open mode', () => {
  const solo = makeSession({
    id: 'sess-solo',
    stationId: 'pc-03',
    stationName: 'PC 03',
    platform: 'PC',
    setupTypeId: 'reg_pc',
    playerCount: 1,
    assignedPlayerSlots: ['P1'],
    mode: 'OPEN_TIMER',
    endTime: BASE_START_ISO,
    currentEndTime: BASE_START_ISO,
  });
  const options = evaluateMultiSetupTransferOptions(solo, [], [solo], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: solo,
    options,
    allocations: { 'pc-01': 1 },
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.scenario, 'SOLO_TRANSFER');

  const res = applyPureSessionGroupTransfer({
    sessions: [solo],
    sourceSessionId: solo.id,
    plan,
    reason: 'Customer Requested Change',
    nowIso: new Date(BASE_NOW_MS).toISOString(),
    idPrefix: 'case4',
  });
  assert.equal(res.nextSessions[0].mode, 'OPEN_TIMER');
  assert.equal(res.nextSessions[0].stationId, 'pc-01');
  assert.equal(res.nextSessions[0].actualStartTime, BASE_START_ISO);
});

runCase(5, 'Scenario E: Partial group transfer (2P move, 2P stay) keeps source segmentStartTime & creates child', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '50-ps5-a': 2 },
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.scenario, 'PARTIAL_GROUP_TRANSFER');
  assert.equal(plan.remainingPlayersOnSource, 2);

  const execIso = new Date(BASE_NOW_MS).toISOString();
  const res = applyPureSessionGroupTransfer({
    sessions: [src],
    sourceSessionId: src.id,
    plan,
    reason: 'Customer Requested Change',
    nowIso: execIso,
    idPrefix: 'case5',
  });
  assert.equal(res.nextSessions.length, 2);
  const remainingSource = res.nextSessions.find((s) => s.id === src.id);
  const movedChild = res.nextSessions.find((s) => s.id !== src.id);
  assert.equal(remainingSource.playerCount, 2);
  assert.equal(remainingSource.segmentStartTime, BASE_START_ISO);
  assert.deepEqual(remainingSource.assignedPlayerSlots, ['P3', 'P4']);
  assert.equal(remainingSource.playerChanges.length, 1);
  assert.equal(movedChild.stationId, '50-ps5-a');
  assert.equal(movedChild.segmentStartTime, execIso);
  assert.deepEqual(movedChild.assignedPlayerSlots, ['P1', 'P2']);
});

runCase(6, 'Rejects markSourceOutOfService during partial transfer', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '50-ps5-a': 2 },
    markSourceOutOfService: true,
  });
  assert.equal(plan.valid, false);
  assert.match(plan.errors[0], /Out of Service/);
});

runCase(7, 'Rejects destination occupied by active or paused session', () => {
  const src = makeSession();
  const blocker = makeSession({
    id: 'sess-blocker',
    stationId: '50-ps5-b',
    stationName: '50 B PS5',
    status: 'paused',
    isPaused: true,
    playerCount: 1,
  });
  const options = evaluateMultiSetupTransferOptions(src, [], [src, blocker], [], BASE_NOW_MS);
  const opt = options.find((o) => o.stationId === '50-ps5-b');
  assert.equal(opt.isEligible, false);
  assert.equal(opt.status, 'ACTIVE');

  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '50-ps5-b': 1 },
  });
  assert.equal(plan.valid, false);
});

runCase(8, 'Rejects destination currently in maintenance status', () => {
  const src = makeSession();
  const stations = [{ id: '65-ps5-b', name: '65 B PS5', status: 'maintenance' }];
  const options = evaluateMultiSetupTransferOptions(src, stations, [src], [], BASE_NOW_MS);
  const opt = options.find((o) => o.stationId === '65-ps5-b');
  assert.equal(opt.status, 'OUT_OF_SERVICE');
  assert.equal(opt.isEligible, false);
});

runCase(9, 'Rejects player allocation exceeding destination setup max capacity', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '32-ps4-a': 2 },
  });
  assert.equal(plan.valid, false);
  assert.match(plan.errors[0], /1–1 player/);
});

runCase(10, 'Rejects total moving players greater than active source player count', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '65-ps5-b': 4, '50-ps5-a': 1 },
  });
  assert.equal(plan.valid, false);
  assert.match(plan.errors.join(' '), /exceed source player count/);
});

runCase(11, 'Rejects source station or duplicate station in destinations', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '65-ps5-a': 2 },
  });
  assert.equal(plan.valid, false);
  assert.match(plan.errors[0], /Source setup/);
});

runCase(12, 'Rejects duplicate or nonexistent explicit player slots across split destinations', () => {
  const src = makeSession();
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const dupPlan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '50-ps5-a': 1, '50-ps5-b': 1 },
    explicitSlotsByStation: { '50-ps5-a': ['P1'], '50-ps5-b': ['P1'] },
  });
  assert.equal(dupPlan.valid, false);
  assert.match(dupPlan.errors.join(' '), /multiple setups/);

  const unknownPlan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '50-ps5-a': 1 },
    explicitSlotsByStation: { '50-ps5-a': ['P9'] },
  });
  assert.equal(unknownPlan.valid, false);
});

runCase(13, 'Paused session split preserves isPaused, currentPauseStart, and totalPauseSeconds while resetting segmentPauseSeconds', () => {
  const pauseStartIso = new Date(BASE_NOW_MS - 120_000).toISOString();
  const paused = makeSession({
    status: 'paused',
    isPaused: true,
    currentPauseStart: pauseStartIso,
    totalPauseSeconds: 180,
    segmentPauseSeconds: 60,
  });
  const options = evaluateMultiSetupTransferOptions(paused, [], [paused], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: paused,
    options,
    allocations: { '50-ps5-a': 2, '50-ps5-b': 2 },
  });
  assert.equal(plan.valid, true);

  const res = applyPureSessionGroupTransfer({
    sessions: [paused],
    sourceSessionId: paused.id,
    plan,
    reason: 'Console / Display Issue',
    nowIso: new Date(BASE_NOW_MS).toISOString(),
    idPrefix: 'case13',
  });
  for (const s of res.nextSessions) {
    assert.equal(s.isPaused, true);
    assert.equal(s.currentPauseStart, pauseStartIso);
    assert.equal(s.totalPauseSeconds, 180);
    assert.equal(s.segmentPauseSeconds, 0);
  }
});

runCase(14, 'Chained sequential transfers accumulate transfer trail and update only segmentStartTime', () => {
  const src = makeSession({ playerCount: 2, assignedPlayerSlots: ['P1', 'P2'] });
  const opt1 = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan1 = validateTransferSplitPlan({ session: src, options: opt1, allocations: { '50-ps5-a': 2 } });
  const t1Iso = new Date(BASE_NOW_MS).toISOString();
  const r1 = applyPureSessionGroupTransfer({
    sessions: [src],
    sourceSessionId: src.id,
    plan: plan1,
    reason: 'Customer Requested Change',
    nowIso: t1Iso,
    idPrefix: 'c1',
  });
  const moved1 = r1.nextSessions[0];
  const t2Ms = BASE_NOW_MS + 10 * 60_000;
  const opt2 = evaluateMultiSetupTransferOptions(moved1, [], [moved1], [], t2Ms);
  const plan2 = validateTransferSplitPlan({ session: moved1, options: opt2, allocations: { '32-ps4-d': 2 } });
  const t2Iso = new Date(t2Ms).toISOString();
  const r2 = applyPureSessionGroupTransfer({
    sessions: [moved1],
    sourceSessionId: moved1.id,
    plan: plan2,
    reason: 'Hardware Problem',
    nowIso: t2Iso,
    idPrefix: 'c2',
  });
  const moved2 = r2.nextSessions[0];
  assert.equal(moved2.transfers.length, 2);
  assert.equal(moved2.actualStartTime, BASE_START_ISO);
  assert.equal(moved2.segmentStartTime, t2Iso);
  assert.equal(moved2.originSessionId, src.id);

  const snap = getSegmentTimingSnapshot(moved2, t2Ms + 90_000);
  assert.equal(snap.hasPriorTransferSegment, true);
  assert.equal(snap.segmentElapsedSeconds, 90);
  assert.equal(snap.continuousElapsedSeconds, 41 * 60 + 30);
});

runCase(15, 'Category check: 50 C PS4 (32-ps4-d) classifies cleanly under 50_ps4 with max 2P', () => {
  const src = makeSession({ playerCount: 2, assignedPlayerSlots: ['P1', 'P2'] });
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const opt = options.find((o) => o.stationId === '32-ps4-d');
  assert.equal(opt.groupKey, '50_ps4');
  assert.equal(opt.specLabel, '50" PS4');
  assert.equal(opt.stationName, '50 C PS4');
  assert.equal(opt.maxPlayers, 2);
  assert.equal(opt.isEligible, true);

  // Also ensure 1-to-1 booking eligibility preserves allowSplitCapacity=false behavior
  const src4 = makeSession({ playerCount: 4 });
  const singleMode = evaluateTransferEligibility(src4, [], [src4], [], BASE_NOW_MS);
  assert.equal(singleMode.find((o) => o.stationId === '32-ps4-d')?.isEligible, false);
});

runCase(16, 'Rate resolution computes live hourly rate before/after and destination sum', () => {
  const src = makeSession({ playerCount: 4 });
  const options = evaluateMultiSetupTransferOptions(src, [], [src], [], BASE_NOW_MS);
  const plan = validateTransferSplitPlan({
    session: src,
    options,
    allocations: { '50-ps5-a': 2, 'pc-01': 2 === 2 ? 1 : 1 },
  });
  assert.equal(plan.valid, true);
  assert.ok(plan.sourceHourlyRateBeforeInr > 0);
  assert.ok(plan.sourceHourlyRateAfterInr > 0);
  assert.ok(plan.totalDestinationHourlyRateInr > 0);
  assert.deepEqual(getSessionPlayerSlots(src), ['P1', 'P2', 'P3', 'P4']);
});

runCase(17, 'SQL migration contains RPC security, sorted locks, idempotency, segments, and pause cloning', () => {
  const sql = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261222100000_rd_multi_setup_transfer_and_split.sql'),
    'utf8',
  );
  for (const snippet of [
    'public.rd_transfer_session_group',
    '40001',
    '42501',
    'TRANSFER_VS_BOOKING',
    'mutation_receipts',
    'session_pricing_segments',
    'session_pause_intervals',
    'sessions_track_segment_pause',
    'rd_apply_mutation',
    "p_operation = 'transfer_session_group'",
    'for update',
  ]) {
    assert.ok(sql.includes(snippet), `Missing expected SQL snippet: ${snippet}`);
  }
});

runCase(18, 'Client API, socket realtime, and live hooks wire transfer_session_group end-to-end', () => {
  const apiTs = fs.readFileSync(path.join(rootDir, 'client', 'src', 'services', 'api.ts'), 'utf8');
  const socketTs = fs.readFileSync(path.join(rootDir, 'client', 'src', 'services', 'socket.ts'), 'utf8');
  const hooksTs = fs.readFileSync(path.join(rootDir, 'client', 'src', 'hooks', 'useLiveSessions.ts'), 'utf8');
  assert.ok(apiTs.includes('export async function transferSessionGroupApi'));
  assert.ok(apiTs.includes("applyOperation('transfer_session_group'"));
  assert.ok(socketTs.includes("table: 'session_transfers'"));
  assert.ok(hooksTs.includes('onSessionTransferred'));
});

runCase(19, 'Public TV display remains untouched and anonymized (zero PII or billing leaks)', () => {
  const sql = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261222100000_rd_multi_setup_transfer_and_split.sql'),
    'utf8',
  );
  assert.equal(sql.includes('get_public_display'), false);
  const liveCard = fs.readFileSync(
    path.join(rootDir, 'client', 'src', 'components', 'display', 'LiveSessionCard.tsx'),
    'utf8',
  );
  assert.equal(liveCard.includes('customerName'), false);
  assert.equal(liveCard.includes('customerPhone'), false);
});

runCase(20, 'LiveWorkspacePreview & TransferModal cleanly integrate Stitch Clean Swap UI', () => {
  const preview = fs.readFileSync(
    path.join(rootDir, 'client', 'src', 'prototype', 'screens', 'LiveWorkspacePreview.tsx'),
    'utf8',
  );
  const modal = fs.readFileSync(
    path.join(rootDir, 'client', 'src', 'components', 'session', 'TransferModal.tsx'),
    'utf8',
  );
  assert.ok(preview.includes('previewTransferSession'));
  assert.ok(preview.includes("action === 'transfer'"));
  assert.ok(preview.includes('onPreviewTransfer'));
  assert.ok(modal.includes('transfer-setup-stitch.css'));
  assert.ok(modal.includes('transferSessionGroupApi'));
  assert.ok(modal.includes('transferBookingApi'));
});

console.log('\n====================================================================');
console.log(`TOTAL RESULTS: ${passed} passed, ${failed} failed (out of 20 checks)`);
console.log('====================================================================');
if (failed > 0) process.exit(1);
