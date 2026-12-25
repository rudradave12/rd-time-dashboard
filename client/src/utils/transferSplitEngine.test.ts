import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  evaluateMultiSetupTransferOptions,
  evaluateTransferEligibility,
} from './transferEligibility.ts';
import {
  allocatePlayerSlotsForDestinations,
  applyPureSessionGroupTransfer,
  getSegmentTimingSnapshot,
  getSessionPlayerSlots,
  validateTransferSplitPlan,
} from './transferSplitEngine.ts';
import type { StationSimple } from './transferEligibility.ts';

const ALL_STATIONS: StationSimple[] = [
  { id: '65-ps5-a', name: '65 A PS5', status: 'available', platform: 'PS5' },
  { id: '65-ps5-b', name: '65 B PS5', status: 'available', platform: 'PS5' },
  { id: '50-ps5-a', name: '50 A PS5', status: 'available', platform: 'PS5' },
  { id: '50-ps5-b', name: '50 B PS5', status: 'available', platform: 'PS5' },
  { id: '32-ps4-d', name: '50 C PS4', status: 'available', platform: 'PS4' },
  { id: '32-ps4-a', name: '32 A PS4', status: 'available', platform: 'PS4' },
  { id: '32-ps4-b', name: '32 B PS4', status: 'available', platform: 'PS4' },
  { id: '32-ps4-c', name: '32 C PS4', status: 'available', platform: 'PS4' },
  { id: 'pc-01', name: 'PRO PC 01', status: 'available', platform: 'PC' },
  { id: 'pc-02', name: 'PRO PC 02', status: 'available', platform: 'PC' },
  { id: 'pc-03', name: 'PC 03', status: 'available', platform: 'PC' },
  { id: 'pc-04', name: 'PC 04', status: 'available', platform: 'PC' },
  { id: 'pc-05', name: 'PC 05', status: 'available', platform: 'PC' },
  { id: 'pc-06', name: 'PC 06', status: 'available', platform: 'PC' },
  { id: 'pc-07', name: 'PC 07', status: 'available', platform: 'PC' },
  { id: 'pc-08', name: 'PC 08', status: 'available', platform: 'PC' },
];

const BASE_NOW_MS = new Date('2026-12-22T09:00:00.000Z').getTime(); // 02:30 PM IST

function makeSession(overrides: Partial<GameSession> = {}): GameSession {
  const startIso = new Date(BASE_NOW_MS - 30 * 60_000).toISOString();
  const endIso = new Date(BASE_NOW_MS + 90 * 60_000).toISOString();
  return {
    id: 'ses-source',
    stationId: '65-ps5-b',
    stationName: '65 B PS5',
    stationLabel: '65 B PS5',
    setupTypeId: 'tv65_ps5',
    setupTitle: '65" PS5',
    platform: 'PS5',
    playerCount: 4,
    initialPlayerCount: 4,
    actualStartTime: startIso,
    startTime: startIso,
    endTime: endIso,
    plannedDurationMinutes: 120,
    durationMinutes: 120,
    mode: 'FIXED',
    currentEndTime: endIso,
    finalEndTime: null,
    isPaused: false,
    currentPauseStart: null,
    totalPauseSeconds: 0,
    status: 'active',
    customerName: 'Arjun K.',
    tokenNumber: 104,
    tokenDisplay: '#T-104',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    transfers: [],
    version: 3,
    createdAt: startIso,
    updatedAt: startIso,
    ...overrides,
  };
}

describe('Multi-Setup Transfer & Group Split Domain Engine', () => {
  it('Scenario A: Complete Group Transfer (all 4P move 65 B PS5 -> 65 A PS5, continuous timer unchanged)', () => {
    const source = makeSession();
    const options = evaluateMultiSetupTransferOptions(source, ALL_STATIONS, [source], [], BASE_NOW_MS);
    const plan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: { '65-ps5-a': 4 },
    });

    assert.equal(plan.valid, true);
    assert.equal(plan.scenario, 'COMPLETE_GROUP_TRANSFER');
    assert.equal(plan.remainingPlayersOnSource, 0);
    assert.deepEqual(plan.destinations[0].playerSlots, ['P1', 'P2', 'P3', 'P4']);

    const nowIso = new Date(BASE_NOW_MS).toISOString();
    const exec = applyPureSessionGroupTransfer({
      sessions: [source],
      sourceSessionId: source.id,
      plan,
      reason: 'Display Upgrade',
      nowIso,
    });

    assert.equal(exec.nextSessions.length, 1);
    const moved = exec.nextSessions[0];
    assert.equal(moved.stationId, '65-ps5-a');
    assert.equal(moved.playerCount, 4);
    assert.equal(moved.actualStartTime, source.actualStartTime);
    assert.equal(moved.currentEndTime, source.currentEndTime);
    assert.equal(moved.segmentStartTime, nowIso);
    assert.equal(moved.tokenDisplay, '#T-104');
    assert.equal(moved.transfers?.length, 1);
  });

  it('Scenario B: Group Split 1-to-Many (4P on 65 B PS5 split to 4 separate 1P setups P1..P4)', () => {
    const source = makeSession();
    const options = evaluateMultiSetupTransferOptions(source, ALL_STATIONS, [source], [], BASE_NOW_MS);
    const plan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: {
        '32-ps4-a': 1,
        '32-ps4-b': 1,
        '32-ps4-c': 1,
        'pc-03': 1,
      },
    });

    assert.equal(plan.valid, true);
    assert.equal(plan.scenario, 'ONE_TO_MANY_SPLIT');
    assert.equal(plan.totalMovingPlayers, 4);
    assert.equal(plan.remainingPlayersOnSource, 0);
    assert.deepEqual(plan.destinations.map((d) => d.playerSlots), [['P1'], ['P2'], ['P3'], ['P4']]);

    const exec = applyPureSessionGroupTransfer({
      sessions: [source],
      sourceSessionId: source.id,
      plan,
      reason: 'Split Group',
      nowIso: new Date(BASE_NOW_MS).toISOString(),
    });

    assert.equal(exec.nextSessions.length, 4);
    const groupIds = new Set(exec.nextSessions.map((s) => s.groupId));
    assert.equal(groupIds.size, 1);
    assert.ok(exec.nextSessions.every((s) => s.actualStartTime === source.actualStartTime));
    assert.ok(exec.nextSessions.every((s) => s.tokenDisplay === '#T-104'));
  });

  it('Scenario C: Split Group into Smaller Sub-Groups (4P -> 2P on 65 A + 1P on 50 A + 1P on 32 A)', () => {
    const source = makeSession();
    const options = evaluateMultiSetupTransferOptions(source, ALL_STATIONS, [source], [], BASE_NOW_MS);
    const plan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: {
        '65-ps5-a': 2,
        '50-ps5-a': 1,
        '32-ps4-a': 1,
      },
    });

    assert.equal(plan.valid, true);
    assert.equal(plan.scenario, 'SUBGROUP_SPLIT');
    assert.equal(plan.totalMovingPlayers, 4);
    assert.deepEqual(plan.destinations[0].playerSlots, ['P1', 'P2']);
    assert.deepEqual(plan.destinations[1].playerSlots, ['P3']);
    assert.deepEqual(plan.destinations[2].playerSlots, ['P4']);
  });

  it('Scenario D: Solo Player Setup Assignment (1P -> PRO PC 01)', () => {
    const solo = makeSession({
      id: 'ses-solo',
      stationId: '32-ps4-a',
      stationName: '32 A PS4',
      playerCount: 1,
      initialPlayerCount: 1,
    });
    const options = evaluateMultiSetupTransferOptions(solo, ALL_STATIONS, [solo], [], BASE_NOW_MS);
    const plan = validateTransferSplitPlan({
      session: solo,
      options,
      allocations: { 'pc-01': 1 },
    });

    assert.equal(plan.valid, true);
    assert.equal(plan.scenario, 'SOLO_TRANSFER');
    assert.equal(plan.remainingPlayersOnSource, 0);
  });

  it('Scenario E: Partial Group Transfer (4P on 65 B: 2P move to 50 A & 32 A, 2P stay on 65 B)', () => {
    const source = makeSession();
    const options = evaluateMultiSetupTransferOptions(source, ALL_STATIONS, [source], [], BASE_NOW_MS);
    const plan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: {
        '50-ps5-a': 1,
        '32-ps4-a': 1,
      },
    });

    assert.equal(plan.valid, true);
    assert.equal(plan.scenario, 'PARTIAL_GROUP_TRANSFER');
    assert.equal(plan.totalMovingPlayers, 2);
    assert.equal(plan.remainingPlayersOnSource, 2);
    assert.deepEqual(plan.remainingSourceSlots, ['P3', 'P4']);

    const exec = applyPureSessionGroupTransfer({
      sessions: [source],
      sourceSessionId: source.id,
      plan,
      reason: 'Split Group',
      nowIso: new Date(BASE_NOW_MS).toISOString(),
    });

    assert.equal(exec.nextSessions.length, 3);
    const remainingSource = exec.nextSessions.find((s) => s.id === source.id)!;
    assert.equal(remainingSource.stationId, '65-ps5-b');
    assert.equal(remainingSource.playerCount, 2);
    assert.deepEqual(remainingSource.assignedPlayerSlots, ['P3', 'P4']);
  });

  it('rejects Partial Transfer if markSourceOutOfService is true', () => {
    const source = makeSession();
    const options = evaluateMultiSetupTransferOptions(source, ALL_STATIONS, [source], [], BASE_NOW_MS);
    const plan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: { '50-ps5-a': 2 },
      markSourceOutOfService: true,
    });

    assert.equal(plan.valid, false);
    assert.match(plan.errors[0], /Out of Service/i);
  });

  it('rejects occupied destinations, maintenance stations, capacity overflow, and over-allocation', () => {
    const occupying = makeSession({
      id: 'ses-busy',
      stationId: '50-ps5-a',
      stationName: '50 A PS5',
      playerCount: 1,
    });
    const source = makeSession();
    const stations = ALL_STATIONS.map((s) =>
      s.id === '32-ps4-b' ? { ...s, status: 'maintenance' } : s,
    );
    const options = evaluateMultiSetupTransferOptions(
      source,
      stations,
      [source, occupying],
      [],
      BASE_NOW_MS,
    );

    const occupiedPlan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: { '50-ps5-a': 1 },
    });
    assert.equal(occupiedPlan.valid, false);

    const maintPlan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: { '32-ps4-b': 1 },
    });
    assert.equal(maintPlan.valid, false);

    const overCapPlan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: { '32-ps4-a': 2 },
    });
    assert.equal(overCapPlan.valid, false);
    assert.match(overCapPlan.errors.join(' '), /supports 1–1 player/i);

    const overAssignPlan = validateTransferSplitPlan({
      session: source,
      options,
      allocations: { '65-ps5-a': 4, '50-ps5-b': 1 },
    });
    assert.equal(overAssignPlan.valid, false);
    assert.match(overAssignPlan.errors.join(' '), /exceed source player count/i);
  });

  it('rejects duplicate player slots or non-source player slots during split customization', () => {
    const dupCheck = allocatePlayerSlotsForDestinations(['P1', 'P2', 'P3'], [
      { stationId: '50-ps5-a', playerCount: 1, playerSlots: ['P1'] },
      { stationId: '32-ps4-a', playerCount: 1, playerSlots: ['P1'] },
    ]);
    assert.ok(dupCheck.errors.some((e) => /multiple setups/i.test(e)));

    const fakeCheck = allocatePlayerSlotsForDestinations(['P1', 'P2'], [
      { stationId: '50-ps5-a', playerCount: 1, playerSlots: ['P9'] },
    ]);
    assert.ok(fakeCheck.errors.some((e) => /does not exist/i.test(e)));
  });

  it('preserves paused state, totalPauseSeconds, Open Timer mode, and continuous vs segment elapsed seconds', () => {
    const pauseStart = new Date(BASE_NOW_MS - 120_000).toISOString(); // paused 2m ago
    const segStart = new Date(BASE_NOW_MS - 600_000).toISOString();   // transferred 10m ago
    const openPaused = makeSession({
      id: 'ses-open-paused',
      mode: 'OPEN_TIMER',
      endTime: '',
      currentEndTime: '',
      plannedDurationMinutes: 0,
      durationMinutes: 0,
      status: 'paused',
      isPaused: true,
      currentPauseStart: pauseStart,
      totalPauseSeconds: 180,
      segmentStartTime: segStart,
      segmentPauseSeconds: 0,
      playerCount: 2,
      initialPlayerCount: 2,
    });

    const timing = getSegmentTimingSnapshot(openPaused, BASE_NOW_MS);
    // Started 30m ago, frozen at pauseStart (28m since start), minus 3m prior pause = 25m = 1500s
    assert.equal(timing.continuousElapsedSeconds, 1500);
    // Segment started 10m ago, frozen at pauseStart (8m = 480s), 0 seg pauses = 480s
    assert.equal(timing.segmentElapsedSeconds, 480);
    assert.equal(timing.hasPriorTransferSegment, true);

    const options = evaluateMultiSetupTransferOptions(
      openPaused,
      ALL_STATIONS,
      [openPaused],
      [],
      BASE_NOW_MS,
    );
    const plan = validateTransferSplitPlan({
      session: openPaused,
      options,
      allocations: { '32-ps4-a': 1, 'pc-04': 1 },
    });
    assert.equal(plan.valid, true);

    const exec = applyPureSessionGroupTransfer({
      sessions: [openPaused],
      sourceSessionId: openPaused.id,
      plan,
      reason: 'Split Group',
      nowIso: new Date(BASE_NOW_MS).toISOString(),
    });
    assert.equal(exec.nextSessions.length, 2);
    for (const s of exec.nextSessions) {
      assert.equal(s.status, 'paused');
      assert.equal(s.isPaused, true);
      assert.equal(s.currentPauseStart, pauseStart);
      assert.equal(s.totalPauseSeconds, 180);
      assert.equal(s.mode, 'OPEN_TIMER');
    }
  });

  it('classifies 50 C PS4 (32-ps4-d) into 50_ps4 with max 2P and enforces booking conflicts on 1-to-1 bookings', () => {
    const source = makeSession();
    const bookingConflict: BookingRecord = {
      id: 'bk-soon',
      stationId: '50-ps5-b',
      stationName: '50 B PS5',
      stationLabel: '50 B PS5',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50" PS5',
      platform: 'PS5',
      playerCount: 2,
      customerName: 'Booked VIP',
      scheduledDate: '2026-12-22',
      scheduledStartTime: new Date(BASE_NOW_MS + 20 * 60_000).toISOString(),
      scheduledEndTime: new Date(BASE_NOW_MS + 80 * 60_000).toISOString(),
      durationMinutes: 60,
      status: 'SCHEDULED',
      mode: 'FIXED',
      createdAt: new Date(BASE_NOW_MS - 3600_000).toISOString(),
      updatedAt: new Date(BASE_NOW_MS - 3600_000).toISOString(),
    };

    const options = evaluateMultiSetupTransferOptions(
      source,
      ALL_STATIONS,
      [source],
      [bookingConflict],
      BASE_NOW_MS,
    );
    const fiftyC = options.find((o) => o.stationId === '32-ps4-d')!;
    assert.equal(fiftyC.groupKey, '50_ps4');
    assert.equal(fiftyC.stationName, '50 C PS4');
    assert.equal(fiftyC.maxPlayers, 2);
    assert.equal(fiftyC.isEligible, true);

    const conflictStation = options.find((o) => o.stationId === '50-ps5-b')!;
    assert.equal(conflictStation.status, 'BOOKED');
    assert.equal(conflictStation.isEligible, false);

    // Legacy 1-to-1 mode preserves CAPACITY_EXCEEDED/UNAVAILABLE behavior for 4P -> 2P
    const legacyOptions = evaluateTransferEligibility(source, ALL_STATIONS, [source], [], BASE_NOW_MS);
    const legacyFiftyA = legacyOptions.find((o) => o.stationId === '50-ps5-a')!;
    assert.equal(legacyFiftyA.isEligible, false);
    assert.equal(legacyFiftyA.status, 'UNAVAILABLE');
  });

  it('tracks originSessionId and accumulates transfer history across multiple consecutive transfers', () => {
    const startSession = makeSession({ id: 'ses-origin', playerCount: 2, initialPlayerCount: 2 });
    const t1Iso = new Date(BASE_NOW_MS - 600_000).toISOString();
    const opts1 = evaluateMultiSetupTransferOptions(startSession, ALL_STATIONS, [startSession], [], BASE_NOW_MS - 600_000);
    const plan1 = validateTransferSplitPlan({
      session: startSession,
      options: opts1,
      allocations: { '50-ps5-a': 2 },
    });
    const exec1 = applyPureSessionGroupTransfer({
      sessions: [startSession],
      sourceSessionId: startSession.id,
      plan: plan1,
      reason: 'Customer Requested Change',
      nowIso: t1Iso,
    });

    const after1 = exec1.nextSessions[0];
    assert.equal(after1.originSessionId, 'ses-origin');
    assert.equal(after1.segmentStartTime, t1Iso);
    assert.deepEqual(getSessionPlayerSlots(after1), ['P1', 'P2']);

    // Second consecutive transfer (split into two 1P stations)
    const t2Iso = new Date(BASE_NOW_MS).toISOString();
    const opts2 = evaluateMultiSetupTransferOptions(after1, ALL_STATIONS, [after1], [], BASE_NOW_MS);
    const plan2 = validateTransferSplitPlan({
      session: after1,
      options: opts2,
      allocations: { '32-ps4-a': 1, 'pc-01': 1 },
    });
    const exec2 = applyPureSessionGroupTransfer({
      sessions: [after1],
      sourceSessionId: after1.id,
      plan: plan2,
      reason: 'Split Group',
      nowIso: t2Iso,
    });
    assert.equal(exec2.nextSessions.length, 2);
    for (const s of exec2.nextSessions) {
      assert.equal(s.originSessionId, 'ses-origin');
      assert.equal(s.actualStartTime, startSession.actualStartTime);
      assert.equal(s.segmentStartTime, t2Iso);
    }
  });
});
