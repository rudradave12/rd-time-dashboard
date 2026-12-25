import test from 'node:test';
import assert from 'node:assert/strict';
import type { GameSession } from '@rd-dashboard/shared';
import {
  applyPlayerDelta,
  canApplyPlayerDelta,
  clampPlayerCount,
  computePlayerCapacityMetrics,
  resolveSessionPlayerBounds,
} from './playerAdjustment';

function makeSession(overrides: Partial<GameSession> = {}): GameSession {
  return {
    id: 'sess_test_1',
    stationId: '65-ps5-a',
    stationName: '65 A PS5',
    stationLabel: '65 A PS5',
    setupTypeId: 'tv65_ps5',
    setupTitle: '65" TV • PS5',
    platform: 'PS5',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-21T08:30:00.000Z',
    startTime: '2026-12-21T08:30:00.000Z',
    endTime: '2026-12-21T10:30:00.000Z',
    plannedDurationMinutes: 120,
    durationMinutes: 120,
    mode: 'FIXED',
    currentEndTime: '2026-12-21T10:30:00.000Z',
    finalEndTime: null,
    isPaused: false,
    currentPauseStart: null,
    totalPauseSeconds: 0,
    status: 'active',
    customerName: 'Arjun K.',
    tokenDisplay: '#T-104',
    version: 3,
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    createdAt: '2026-12-21T08:30:00.000Z',
    updatedAt: '2026-12-21T08:30:00.000Z',
    ...overrides,
  };
}

test('resolves exact capacity bounds for every physical station type including 50 C PS4 (2P)', () => {
  assert.deepEqual(
    resolveSessionPlayerBounds({ stationId: '65-ps5-b', setupTypeId: 'tv65_ps5' }),
    { minPlayers: 1, maxPlayers: 4, allowedPlayerCounts: [1, 2, 3, 4] },
  );
  assert.deepEqual(
    resolveSessionPlayerBounds({ stationId: '50-ps5-a', setupTypeId: 'tv50_ps5' }),
    { minPlayers: 1, maxPlayers: 2, allowedPlayerCounts: [1, 2] },
  );
  // Regression test: 32-ps4-d ("50 C PS4") must allow 2 players, not 1!
  assert.deepEqual(
    resolveSessionPlayerBounds({ stationId: '32-ps4-d', setupTypeId: 'tv50_ps4' }),
    { minPlayers: 1, maxPlayers: 2, allowedPlayerCounts: [1, 2] },
  );
  assert.deepEqual(
    resolveSessionPlayerBounds({ stationId: '32-ps4-a', setupTypeId: 'tv32_ps4' }),
    { minPlayers: 1, maxPlayers: 1, allowedPlayerCounts: [1] },
  );
  assert.deepEqual(
    resolveSessionPlayerBounds({ stationId: 'pc-01', setupTypeId: 'pc_pro' }),
    { minPlayers: 1, maxPlayers: 1, allowedPlayerCounts: [1] },
  );
});

test('supports explicit allowedPlayerCounts override when provided by live station config', () => {
  const custom = resolveSessionPlayerBounds(
    { stationId: '65-ps5-a', setupTypeId: 'tv65_ps5' },
    [1, 2, 3],
  );
  assert.equal(custom.maxPlayers, 3);
  assert.equal(clampPlayerCount(4, custom), 3);
});

test('applies +1/+2/-1/-2 deltas strictly within min/max bounds without over-stepping', () => {
  const bounds4 = resolveSessionPlayerBounds({ stationId: '65-ps5-a', setupTypeId: 'tv65_ps5' });
  assert.equal(applyPlayerDelta(2, 1, bounds4), 3);
  assert.equal(applyPlayerDelta(2, 2, bounds4), 4);
  assert.equal(applyPlayerDelta(3, 2, bounds4), 3); // +2 blocked above 4
  assert.equal(applyPlayerDelta(2, -1, bounds4), 1);
  assert.equal(applyPlayerDelta(2, -2, bounds4), 2); // -2 blocked below 1
  assert.equal(canApplyPlayerDelta(4, 1, bounds4), false);
  assert.equal(canApplyPlayerDelta(1, -1, bounds4), false);
});

test('computes baseline reduction red-state, capacity percent, and paused vs inactive permissions', () => {
  const session = makeSession({ playerCount: 3, status: 'paused', isPaused: true });

  const reduced = computePlayerCapacityMetrics({ session, selectedCount: 2 });
  assert.equal(reduced.isReducedBelowBaseline, true);
  assert.equal(reduced.isIncreasedAboveBaseline, false);
  assert.equal(reduced.hasChange, true);
  assert.equal(reduced.capacityPercent, 50);
  assert.equal(reduced.heroMetaText, '2 PLAYERS ACTIVE · 2 SLOTS OPEN');
  // Paused sessions MUST allow player adjustments (only completed/cancelled disallow)
  assert.equal(reduced.isInactive, false);
  assert.equal(reduced.canAdd1, true);
  assert.equal(reduced.canRemove1, true);

  const maxed = computePlayerCapacityMetrics({ session, selectedCount: 4 });
  assert.equal(maxed.isAtMax, true);
  assert.equal(maxed.isIncreasedAboveBaseline, true);
  assert.equal(maxed.capacityPercent, 100);
  assert.equal(maxed.heroMetaText, 'AT MAX CAPACITY (4P) · STATION FULL');
  assert.equal(maxed.canAdd1, false);
  assert.equal(maxed.canAdd2, false);

  const completed = makeSession({ playerCount: 2, status: 'completed' });
  const completedMetrics = computePlayerCapacityMetrics({ session: completed, selectedCount: 2 });
  assert.equal(completedMetrics.isInactive, true);
  assert.equal(completedMetrics.canAdd1, false);
  assert.equal(completedMetrics.canRemove1, false);
  assert.equal(completedMetrics.heroMetaText, 'SESSION INACTIVE · READ ONLY');
});

test('flags single-player setups accurately and keeps controls disabled', () => {
  const pcSession = makeSession({
    stationId: 'pc-01',
    stationName: 'PRO PC 01',
    setupTypeId: 'pc_pro',
    playerCount: 1,
  });
  const metrics = computePlayerCapacityMetrics({ session: pcSession, selectedCount: 1 });
  assert.equal(metrics.maxPlayers, 1);
  assert.equal(metrics.isSinglePlayerSetup, true);
  assert.equal(metrics.isAtMax, true);
  assert.equal(metrics.isAtMin, true);
  assert.equal(metrics.canAdd1, false);
  assert.equal(metrics.canRemove1, false);
  assert.equal(metrics.heroMetaText, 'SINGLE PLAYER SETUP · MAX 1 PLAYER');
});
