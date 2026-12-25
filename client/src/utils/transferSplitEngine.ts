import type {
  GameSession,
  SessionTransferDestinationInput,
} from '@rd-dashboard/shared';
import type { SetupTransferOption, TransferSetupGroupKey } from './transferEligibility.ts';
import { getSessionTiming } from './sessionTiming.ts';
import {
  readCurrentLiveGamingRates,
  resolveLiveHourlyRateInr,
  type GamingRateRuleRecord,
} from './gamingRatesModel.ts';
import { SETUP_CAPACITY_REGISTRY } from './availabilityEngine.ts';

export type TransferScenarioType =
  | 'NONE'
  | 'SOLO_TRANSFER'
  | 'COMPLETE_GROUP_TRANSFER'
  | 'ONE_TO_MANY_SPLIT'
  | 'SUBGROUP_SPLIT'
  | 'PARTIAL_GROUP_TRANSFER';

export interface TransferCategoryGroupMeta {
  readonly key: TransferSetupGroupKey;
  readonly filterLabel: string;
  readonly title: string;
  readonly subtitle: string;
}

export const TRANSFER_CATEGORY_GROUPS: readonly TransferCategoryGroupMeta[] = [
  {
    key: '65_ps5',
    filterLabel: '65" PS5',
    title: '65" PS5 Consoles',
    subtitle: '2 Setups · Max 4 Players each',
  },
  {
    key: '50_ps5',
    filterLabel: '50" PS5',
    title: '50" PS5 Consoles',
    subtitle: '2 Setups · Max 2 Players each',
  },
  {
    key: '50_ps4',
    filterLabel: '50" PS4',
    title: '50" PS4 Console',
    subtitle: '1 Setup · Max 2 Players',
  },
  {
    key: '32_ps4',
    filterLabel: '32" PS4',
    title: '32" PS4 Consoles',
    subtitle: '3 Setups · Max 1 Player each',
  },
  {
    key: 'pro_pc',
    filterLabel: 'Pro PC',
    title: 'Pro PC Stations',
    subtitle: '2 Setups · Max 1 Player each',
  },
  {
    key: 'reg_pc',
    filterLabel: 'Reg PC',
    title: 'Reg PC Stations',
    subtitle: '6 Setups · Max 1 Player each',
  },
];

export interface ResolvedTransferDestination extends SessionTransferDestinationInput {
  readonly stationName: string;
  readonly platform: 'PS4' | 'PS5' | 'PC';
  readonly specLabel: string;
  readonly maxPlayers: number;
  readonly playerSlots: string[];
  readonly hourlyRateInr: number;
}

export interface TransferPlanValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly scenario: TransferScenarioType;
  readonly sourceStationId: string;
  readonly sourcePlayerCount: number;
  readonly sourcePlayerSlots: readonly string[];
  readonly totalMovingPlayers: number;
  readonly remainingPlayersOnSource: number;
  readonly remainingSourceSlots: readonly string[];
  readonly destinations: readonly ResolvedTransferDestination[];
  readonly sourceHourlyRateBeforeInr: number;
  readonly sourceHourlyRateAfterInr: number;
  readonly totalDestinationHourlyRateInr: number;
}

export interface SegmentTimingSnapshot {
  readonly continuousElapsedSeconds: number;
  readonly segmentElapsedSeconds: number;
  readonly hasPriorTransferSegment: boolean;
  readonly segmentStartedIso: string;
}

export function normalizePlayerSlots(
  count: number,
  explicitSlots?: readonly string[] | null,
): string[] {
  const safeCount = Math.max(1, Math.trunc(count || 1));
  if (Array.isArray(explicitSlots) && explicitSlots.length === safeCount) {
    const cleaned = explicitSlots.map((s) => String(s || '').trim()).filter(Boolean);
    if (cleaned.length === safeCount && new Set(cleaned).size === safeCount) {
      return cleaned;
    }
  }
  return Array.from({ length: safeCount }, (_, idx) => `P${idx + 1}`);
}

export function getSessionPlayerSlots(session: Pick<GameSession, 'playerCount' | 'assignedPlayerSlots'>): string[] {
  return normalizePlayerSlots(session.playerCount, session.assignedPlayerSlots);
}

/**
 * Computes continuous total elapsed playtime AND current setup segment elapsed playtime.
 * Continuous playtime is NEVER reset by transfers or splits.
 */
export function getSegmentTimingSnapshot(
  session: GameSession,
  nowMs: number,
): SegmentTimingSnapshot {
  const timing = getSessionTiming(session, nowMs);
  const continuousElapsedSeconds = timing.elapsedSeconds;

  const hasPriorTransferSegment = Boolean(
    session.segmentStartTime &&
      session.segmentStartTime !== (session.actualStartTime || session.startTime),
  );

  if (!session.segmentStartTime) {
    return {
      continuousElapsedSeconds,
      segmentElapsedSeconds: continuousElapsedSeconds,
      hasPriorTransferSegment: false,
      segmentStartedIso: session.actualStartTime || session.startTime,
    };
  }

  const segStartMs = new Date(session.segmentStartTime).getTime();
  if (!Number.isFinite(segStartMs)) {
    return {
      continuousElapsedSeconds,
      segmentElapsedSeconds: continuousElapsedSeconds,
      hasPriorTransferSegment: false,
      segmentStartedIso: session.actualStartTime || session.startTime,
    };
  }

  const segPauseSec = Math.max(0, Math.trunc(session.segmentPauseSeconds ?? 0));
  const boundedEffectiveNow = Math.max(segStartMs, timing.effectiveNowMs);
  const segmentElapsedSeconds = Math.max(
    0,
    Math.floor((boundedEffectiveNow - segStartMs) / 1000) - segPauseSec,
  );

  return {
    continuousElapsedSeconds,
    segmentElapsedSeconds,
    hasPriorTransferSegment,
    segmentStartedIso: session.segmentStartTime,
  };
}

/**
 * Deterministically partitions source player slots across ordered destination counts
 * so every moving player has a distinct slot and remaining source players retain distinct slots.
 */
export function allocatePlayerSlotsForDestinations(
  sourceSlots: readonly string[],
  allocations: readonly { stationId: string; playerCount: number; playerSlots?: readonly string[] }[],
): {
  assignments: Record<string, string[]>;
  remainingSourceSlots: string[];
  errors: string[];
} {
  const errors: string[] = [];
  const sourceSet = new Set(sourceSlots);
  const usedSlots = new Set<string>();
  const assignments: Record<string, string[]> = {};

  // First honor valid non-conflicting explicit slot selections
  for (const item of allocations) {
    const requestedCount = Math.max(0, Math.trunc(item.playerCount || 0));
    if (requestedCount <= 0) continue;

    if (Array.isArray(item.playerSlots) && item.playerSlots.length > 0) {
      if (item.playerSlots.length !== requestedCount) {
        errors.push(`Assigned player slots count for ${item.stationId} must equal ${requestedCount}.`);
        continue;
      }
      const chosen: string[] = [];
      for (const rawSlot of item.playerSlots) {
        const slot = String(rawSlot || '').trim();
        if (!sourceSet.has(slot)) {
          errors.push(`Player slot ${slot} does not exist in active source session.`);
          continue;
        }
        if (usedSlots.has(slot)) {
          errors.push(`Player slot ${slot} cannot be assigned to multiple setups.`);
          continue;
        }
        usedSlots.add(slot);
        chosen.push(slot);
      }
      assignments[item.stationId] = chosen;
    }
  }

  // Fill any remaining allocations deterministically from unused source slots in order
  const availablePool = sourceSlots.filter((slot) => !usedSlots.has(slot));
  let poolCursor = 0;

  for (const item of allocations) {
    const requestedCount = Math.max(0, Math.trunc(item.playerCount || 0));
    if (requestedCount <= 0) continue;
    if (assignments[item.stationId]) continue;

    const assigned: string[] = [];
    for (let i = 0; i < requestedCount; i += 1) {
      if (poolCursor < availablePool.length) {
        const nextSlot = availablePool[poolCursor];
        poolCursor += 1;
        usedSlots.add(nextSlot);
        assigned.push(nextSlot);
      }
    }
    assignments[item.stationId] = assigned;
  }

  const remainingSourceSlots = sourceSlots.filter((slot) => !usedSlots.has(slot));
  return { assignments, remainingSourceSlots, errors };
}

export function classifyTransferScenario(input: {
  sourcePlayerCount: number;
  destinations: readonly { playerCount: number }[];
}): TransferScenarioType {
  const activeDests = input.destinations.filter((d) => d.playerCount > 0);
  if (activeDests.length === 0) return 'NONE';

  const totalMoved = activeDests.reduce((sum, d) => sum + d.playerCount, 0);
  if (totalMoved < input.sourcePlayerCount) {
    return 'PARTIAL_GROUP_TRANSFER';
  }
  if (activeDests.length === 1) {
    return input.sourcePlayerCount === 1 ? 'SOLO_TRANSFER' : 'COMPLETE_GROUP_TRANSFER';
  }
  const allSingle = activeDests.every((d) => d.playerCount === 1);
  return allSingle ? 'ONE_TO_MANY_SPLIT' : 'SUBGROUP_SPLIT';
}

export function validateTransferSplitPlan(input: {
  session: GameSession;
  options: readonly SetupTransferOption[];
  allocations: Readonly<Record<string, number>>;
  explicitSlotsByStation?: Readonly<Record<string, readonly string[]>>;
  markSourceOutOfService?: boolean;
  pricingRules?: readonly GamingRateRuleRecord[];
}): TransferPlanValidationResult {
  const {
    session,
    options,
    allocations,
    explicitSlotsByStation = {},
    markSourceOutOfService = false,
    pricingRules = readCurrentLiveGamingRates(),
  } = input;

  const errors: string[] = [];
  const warnings: string[] = [];

  if (session.status !== 'active' && session.status !== 'paused') {
    errors.push(`Cannot transfer session with status "${session.status}".`);
  }

  const sourcePlayerCount = Math.max(1, Math.trunc(session.playerCount || 1));
  const sourcePlayerSlots = getSessionPlayerSlots(session);
  const optionById = new Map(options.map((o) => [o.stationId, o]));

  const requestedEntries = Object.entries(allocations)
    .filter(([, count]) => typeof count === 'number' && count > 0)
    .map(([stationId, count]) => ({
      stationId,
      playerCount: Math.trunc(count),
      playerSlots: explicitSlotsByStation[stationId],
    }));

  if (requestedEntries.length === 0) {
    errors.push('Select at least 1 destination setup and player count.');
  }

  const seenStations = new Set<string>();
  let totalMovingPlayers = 0;

  for (const entry of requestedEntries) {
    if (seenStations.has(entry.stationId)) {
      errors.push(`Duplicate destination setup "${entry.stationId}" is not allowed.`);
      continue;
    }
    seenStations.add(entry.stationId);

    if (entry.stationId === session.stationId) {
      errors.push('Source setup cannot be added as a transfer destination.');
      continue;
    }

    const opt = optionById.get(entry.stationId);
    const capacityRule = SETUP_CAPACITY_REGISTRY[entry.stationId];
    if (!opt && !capacityRule) {
      errors.push(`Unknown setup "${entry.stationId}".`);
      continue;
    }

    const maxPlayers = opt?.maxPlayers ?? capacityRule?.maxPlayers ?? 1;
    const stationLabel = opt?.stationName ?? capacityRule?.name ?? entry.stationId;

    if (opt && !opt.isEligible) {
      errors.push(`${stationLabel} is unavailable (${opt.reason || opt.statusLabel}).`);
    }

    if (entry.playerCount < 1 || entry.playerCount > maxPlayers) {
      errors.push(`${stationLabel} supports 1–${maxPlayers} player(s); requested ${entry.playerCount}.`);
    }

    totalMovingPlayers += entry.playerCount;
  }

  if (totalMovingPlayers > sourcePlayerCount) {
    errors.push(`Assigned players (${totalMovingPlayers}) exceed source player count (${sourcePlayerCount}).`);
  }

  const remainingPlayersOnSource = Math.max(0, sourcePlayerCount - totalMovingPlayers);
  if (markSourceOutOfService && remainingPlayersOnSource > 0) {
    errors.push(
      `Cannot mark ${session.stationName} Out of Service while ${remainingPlayersOnSource} player(s) remain active on it.`,
    );
  }

  const slotPartition = allocatePlayerSlotsForDestinations(sourcePlayerSlots, requestedEntries);
  if (slotPartition.errors.length > 0) {
    errors.push(...slotPartition.errors);
  }

  const destinations: ResolvedTransferDestination[] = requestedEntries.map((entry) => {
    const opt = optionById.get(entry.stationId);
    const capacityRule = SETUP_CAPACITY_REGISTRY[entry.stationId];
    const stationName = opt?.stationName ?? capacityRule?.name ?? entry.stationId;
    const platform = opt?.platform ?? capacityRule?.platform ?? 'PC';
    const maxPlayers = opt?.maxPlayers ?? capacityRule?.maxPlayers ?? 1;
    const specLabel = opt?.specLabel ?? platform;
    return {
      stationId: entry.stationId,
      stationName,
      platform,
      specLabel,
      maxPlayers,
      playerCount: entry.playerCount,
      playerSlots: slotPartition.assignments[entry.stationId] ?? [],
      hourlyRateInr: resolveLiveHourlyRateInr(entry.stationId, entry.playerCount, pricingRules),
    };
  });

  const scenario = classifyTransferScenario({
    sourcePlayerCount,
    destinations,
  });

  if (scenario === 'PARTIAL_GROUP_TRANSFER' && remainingPlayersOnSource > 0) {
    warnings.push(
      `Partial split: ${totalMovingPlayers}P moving to new setup(s); ${remainingPlayersOnSource}P (${slotPartition.remainingSourceSlots.join(', ')}) continue on ${session.stationName}.`,
    );
  }

  const sourceHourlyRateBeforeInr = resolveLiveHourlyRateInr(
    session.stationId,
    sourcePlayerCount,
    pricingRules,
    session.setupTypeId,
  );
  const sourceHourlyRateAfterInr =
    remainingPlayersOnSource > 0
      ? resolveLiveHourlyRateInr(
          session.stationId,
          remainingPlayersOnSource,
          pricingRules,
          session.setupTypeId,
        )
      : 0;
  const totalDestinationHourlyRateInr = destinations.reduce(
    (sum, dest) => sum + dest.hourlyRateInr,
    0,
  );

  return {
    valid: errors.length === 0 && destinations.length > 0 && totalMovingPlayers > 0,
    errors,
    warnings,
    scenario,
    sourceStationId: session.stationId,
    sourcePlayerCount,
    sourcePlayerSlots,
    totalMovingPlayers,
    remainingPlayersOnSource,
    remainingSourceSlots: slotPartition.remainingSourceSlots,
    destinations,
    sourceHourlyRateBeforeInr,
    sourceHourlyRateAfterInr,
    totalDestinationHourlyRateInr,
  };
}

export interface PreviewTransferExecutionResult {
  readonly nextSessions: GameSession[];
  readonly movedPrimarySessionId: string;
  readonly createdSessionIds: readonly string[];
  readonly summaryText: string;
}

/**
 * Pure immutable state transition used both by offline optimistic cache (`api.ts`)
 * and `/prototype` live preview (`LiveWorkspacePreview.tsx`).
 * Guarantees identical timer, pause, token, slot, and segment continuity semantics to PostgreSQL RPC.
 */
export function applyPureSessionGroupTransfer(params: {
  sessions: readonly GameSession[];
  sourceSessionId: string;
  plan: TransferPlanValidationResult;
  reason: string;
  markSourceOutOfService?: boolean;
  nowIso: string;
  idPrefix?: string;
}): PreviewTransferExecutionResult {
  const {
    sessions,
    sourceSessionId,
    plan,
    reason,
    markSourceOutOfService = false,
    nowIso,
    idPrefix = 'tx',
  } = params;

  const source = sessions.find((s) => s.id === sourceSessionId);
  if (!source) {
    throw new Error('Active source session not found.');
  }
  if (!plan.valid) {
    throw new Error(plan.errors[0] || 'Transfer plan is invalid.');
  }

  const originId = source.originSessionId || source.id;
  const sharedGroupId =
    source.groupId ||
    (plan.destinations.length > 1 || plan.remainingPlayersOnSource > 0
      ? `grp-${idPrefix}-${source.id.slice(-8)}`
      : null);

  const isPartial = plan.remainingPlayersOnSource > 0;
  const createdSessionIds: string[] = [];
  const nextList: GameSession[] = [];

  for (const current of sessions) {
    if (current.id !== sourceSessionId) {
      nextList.push(current);
      continue;
    }

    if (isPartial) {
      // Source stays active/paused with remaining players
      const remainingCount = plan.remainingPlayersOnSource;
      const prevCount = current.playerCount;
      const delta = remainingCount - prevCount;
      const transferLogs = plan.destinations.map((dest, idx) => ({
        id: `${idPrefix}-log-${idx}-${dest.stationId}`,
        sessionId: current.id,
        sourceSessionId: current.id,
        targetSessionId: `${idPrefix}-child-${idx}-${dest.stationId}`,
        fromStationId: current.stationId,
        fromStationName: current.stationName,
        toStationId: dest.stationId,
        toStationName: dest.stationName,
        transferredPlayerCount: dest.playerCount,
        transferredPlayerSlots: [...dest.playerSlots],
        reason,
        markSourceOutOfService: false,
        transferredAt: nowIso,
        createdAt: nowIso,
      }));

      nextList.push({
        ...current,
        groupId: sharedGroupId,
        originSessionId: originId,
        playerCount: remainingCount,
        assignedPlayerSlots: [...plan.remainingSourceSlots],
        version: (current.version ?? 1) + 1,
        updatedAt: nowIso,
        transfers: [...(current.transfers || []), ...transferLogs],
        playerChanges: [
          ...(current.playerChanges || []),
          ...(delta !== 0
            ? [
                {
                  id: `${idPrefix}-spc-${Date.now()}`,
                  sessionId: current.id,
                  delta,
                  newPlayerCount: remainingCount,
                  timestamp: nowIso,
                  createdAt: nowIso,
                },
              ]
            : []),
        ],
      });
    } else {
      // Full move or Full split: primary destination reuses source session ID in-place
      const primaryDest = plan.destinations[0];
      const primaryCap = SETUP_CAPACITY_REGISTRY[primaryDest.stationId];
      const transferLog = {
        id: `${idPrefix}-log-0-${primaryDest.stationId}`,
        sessionId: current.id,
        sourceSessionId: current.id,
        targetSessionId: current.id,
        fromStationId: current.stationId,
        fromStationName: current.stationName,
        toStationId: primaryDest.stationId,
        toStationName: primaryDest.stationName,
        transferredPlayerCount: primaryDest.playerCount,
        transferredPlayerSlots: [...primaryDest.playerSlots],
        reason,
        markSourceOutOfService: Boolean(markSourceOutOfService),
        transferredAt: nowIso,
        createdAt: nowIso,
      };

      nextList.push({
        ...current,
        stationId: primaryDest.stationId,
        stationName: primaryDest.stationName,
        stationLabel: primaryDest.stationName,
        setupTypeId: primaryDest.specLabel || current.setupTypeId,
        setupTitle: primaryCap?.name || primaryDest.stationName,
        platform: primaryDest.platform,
        playerCount: primaryDest.playerCount,
        assignedPlayerSlots: [...primaryDest.playerSlots],
        groupId: sharedGroupId,
        originSessionId: originId,
        parentSessionId: current.parentSessionId ?? null,
        segmentStartTime: nowIso,
        segmentPauseSeconds: 0,
        version: (current.version ?? 1) + 1,
        updatedAt: nowIso,
        transfers: [...(current.transfers || []), transferLog],
      });
    }
  }

  // Spawn sibling child sessions for every split destination (or all destinations in partial transfer)
  const spawnDestinations = isPartial ? plan.destinations : plan.destinations.slice(1);
  spawnDestinations.forEach((dest, idx) => {
    const childId = `${idPrefix}-child-${isPartial ? idx : idx + 1}-${dest.stationId}`;
    createdSessionIds.push(childId);
    const cap = SETUP_CAPACITY_REGISTRY[dest.stationId];

    nextList.push({
      ...source,
      id: childId,
      stationId: dest.stationId,
      stationName: dest.stationName,
      stationLabel: dest.stationName,
      setupTypeId: dest.specLabel || source.setupTypeId,
      setupTitle: cap?.name || dest.stationName,
      platform: dest.platform,
      playerCount: dest.playerCount,
      initialPlayerCount: dest.playerCount,
      assignedPlayerSlots: [...dest.playerSlots],
      originSessionId: originId,
      parentSessionId: source.id,
      groupId: sharedGroupId,
      bookingId: null, // keep 1-to-1 booking link on source/primary session only
      segmentStartTime: nowIso,
      segmentPauseSeconds: 0,
      // Clone history arrays cleanly with child sessionId
      extensions: (source.extensions || []).map((ext) => ({ ...ext, sessionId: childId })),
      pauseIntervals: (source.pauseIntervals || []).map((pi) => ({ ...pi, sessionId: childId })),
      playerChanges: [],
      foodOrders: [],
      billingDraft: null,
      sessionBill: null,
      pendingFoodBill: null,
      hasUnbilledFood: false,
      transfers: [
        {
          id: `${idPrefix}-child-tx-${idx}-${dest.stationId}`,
          sessionId: childId,
          sourceSessionId: source.id,
          targetSessionId: childId,
          fromStationId: source.stationId,
          fromStationName: source.stationName,
          toStationId: dest.stationId,
          toStationName: dest.stationName,
          transferredPlayerCount: dest.playerCount,
          transferredPlayerSlots: [...dest.playerSlots],
          reason,
          markSourceOutOfService: false,
          transferredAt: nowIso,
          createdAt: nowIso,
        },
      ],
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  });

  const destSummary = plan.destinations
    .map((d) => `${d.stationName} (${d.playerCount}P)`)
    .join(', ');
  const summaryText = isPartial
    ? `Moved ${plan.totalMovingPlayers}P from ${source.stationName} to ${destSummary} · ${plan.remainingPlayersOnSource}P remain on ${source.stationName}.`
    : `Transferred ${source.stationName} (${plan.totalMovingPlayers}P) → ${destSummary}.`;

  return {
    nextSessions: nextList,
    movedPrimarySessionId: isPartial ? createdSessionIds[0] : sourceSessionId,
    createdSessionIds,
    summaryText,
  };
}
