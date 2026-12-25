import {
  INITIAL_STATIONS,
  SETUP_TYPES,
  type GameSession,
} from '@rd-dashboard/shared';
import { findSetupDescriptorById } from './sessionDetailModel.ts';

export interface PlayerCapacityBounds {
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly allowedPlayerCounts: readonly number[];
}

export interface PlayerCapacityMetrics {
  readonly baselineCount: number;
  readonly selectedCount: number;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly openSlots: number;
  readonly capacityPercent: number;
  readonly isAtMax: boolean;
  readonly isAtMin: boolean;
  readonly isReducedBelowBaseline: boolean;
  readonly isIncreasedAboveBaseline: boolean;
  readonly hasChange: boolean;
  readonly isInactive: boolean;
  readonly isSinglePlayerSetup: boolean;
  readonly heroMetaText: string;
  readonly canAdd1: boolean;
  readonly canAdd2: boolean;
  readonly canRemove1: boolean;
  readonly canRemove2: boolean;
}

const SETUP_MAX_BY_ID: Readonly<Record<string, number>> = {
  tv32_ps4: 1,
  '32_ps4': 1,
  tv50_ps5: 2,
  '50_ps5': 2,
  tv50_ps4: 2,
  '50_ps4': 2,
  tv65_ps5: 4,
  '65_ps5': 4,
  pc_reg: 1,
  pc_pro: 1,
  pc: 1,
};

/**
 * Resolves authoritative minimum/maximum player bounds for any active session.
 * Priority: explicit allowedPlayerCounts -> canonical 16-station registry -> setupTypeId -> prefix fallback.
 * Correctly treats 50" PS4 (32-ps4-d / 50 C PS4 / tv50_ps4) as max 2 players.
 */
export function resolveSessionPlayerBounds(
  session: Pick<GameSession, 'stationId' | 'setupTypeId'> & { allowedPlayerCounts?: readonly number[] },
  explicitAllowedCounts?: readonly number[] | null,
): PlayerCapacityBounds {
  const fromExplicit =
    explicitAllowedCounts && explicitAllowedCounts.length > 0
      ? explicitAllowedCounts
      : session.allowedPlayerCounts && session.allowedPlayerCounts.length > 0
        ? session.allowedPlayerCounts
        : null;

  if (fromExplicit) {
    const sorted = Array.from(
      new Set(fromExplicit.filter((n) => Number.isInteger(n) && n >= 1)),
    ).sort((a, b) => a - b);
    if (sorted.length > 0) {
      return {
        minPlayers: sorted[0],
        maxPlayers: sorted[sorted.length - 1],
        allowedPlayerCounts: sorted,
      };
    }
  }

  const descriptor = findSetupDescriptorById(session.stationId);
  if (descriptor) {
    const allowed = Array.from({ length: descriptor.maxPlayers }, (_, i) => i + 1);
    return {
      minPlayers: 1,
      maxPlayers: descriptor.maxPlayers,
      allowedPlayerCounts: allowed,
    };
  }

  const stationDef = INITIAL_STATIONS.find(
    (s) => s.id.toLowerCase() === (session.stationId || '').trim().toLowerCase(),
  );
  if (stationDef?.allowedPlayerCounts?.length) {
    const sorted = [...stationDef.allowedPlayerCounts].sort((a, b) => a - b);
    return {
      minPlayers: sorted[0],
      maxPlayers: sorted[sorted.length - 1],
      allowedPlayerCounts: sorted,
    };
  }

  const setupType = SETUP_TYPES.find((st) => st.id === session.setupTypeId);
  if (setupType?.allowedPlayerCounts?.length) {
    const sorted = [...setupType.allowedPlayerCounts].sort((a, b) => a - b);
    return {
      minPlayers: sorted[0],
      maxPlayers: sorted[sorted.length - 1],
      allowedPlayerCounts: sorted,
    };
  }

  const normalizedType = (session.setupTypeId || '').trim().toLowerCase();
  if (normalizedType in SETUP_MAX_BY_ID) {
    const max = SETUP_MAX_BY_ID[normalizedType];
    return {
      minPlayers: 1,
      maxPlayers: max,
      allowedPlayerCounts: Array.from({ length: max }, (_, i) => i + 1),
    };
  }

  const stationIdLower = (session.stationId || '').trim().toLowerCase();
  let max = 1;
  if (stationIdLower.startsWith('65-ps5')) {
    max = 4;
  } else if (stationIdLower.startsWith('50-ps5') || stationIdLower === '32-ps4-d') {
    max = 2;
  }
  return {
    minPlayers: 1,
    maxPlayers: max,
    allowedPlayerCounts: Array.from({ length: max }, (_, i) => i + 1),
  };
}

export function clampPlayerCount(count: number, bounds: PlayerCapacityBounds): number {
  const safe = Number.isFinite(count) ? Math.round(count) : bounds.minPlayers;
  const clamped = Math.max(bounds.minPlayers, Math.min(bounds.maxPlayers, safe));
  if (bounds.allowedPlayerCounts.includes(clamped)) {
    return clamped;
  }
  // Pick nearest allowed count
  let best = bounds.allowedPlayerCounts[0] ?? 1;
  let bestDist = Math.abs(best - clamped);
  for (const candidate of bounds.allowedPlayerCounts) {
    const dist = Math.abs(candidate - clamped);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

export function applyPlayerDelta(
  currentCount: number,
  delta: number,
  bounds: PlayerCapacityBounds,
): number {
  const target = currentCount + delta;
  if (target < bounds.minPlayers || target > bounds.maxPlayers) {
    return currentCount;
  }
  if (!bounds.allowedPlayerCounts.includes(target)) {
    return currentCount;
  }
  return target;
}

export function canApplyPlayerDelta(
  currentCount: number,
  delta: number,
  bounds: PlayerCapacityBounds,
): boolean {
  const target = currentCount + delta;
  return (
    target >= bounds.minPlayers &&
    target <= bounds.maxPlayers &&
    bounds.allowedPlayerCounts.includes(target)
  );
}

export function computePlayerCapacityMetrics(params: {
  session: Pick<GameSession, 'stationId' | 'setupTypeId' | 'playerCount' | 'status'>;
  selectedCount: number;
  bounds?: PlayerCapacityBounds;
}): PlayerCapacityMetrics {
  const bounds = params.bounds ?? resolveSessionPlayerBounds(params.session);
  const baselineCount = Math.max(bounds.minPlayers, Math.round(params.session.playerCount || 1));
  const selectedCount = clampPlayerCount(params.selectedCount, bounds);
  const openSlots = Math.max(0, bounds.maxPlayers - selectedCount);
  const capacityPercent =
    bounds.maxPlayers > 0
      ? Math.max(0, Math.min(100, Math.round((selectedCount / bounds.maxPlayers) * 100)))
      : 100;
  const isAtMax = selectedCount >= bounds.maxPlayers;
  const isAtMin = selectedCount <= bounds.minPlayers;
  const isInactive =
    params.session.status === 'completed' || params.session.status === 'cancelled';

  const heroMetaText = isInactive
    ? 'SESSION INACTIVE · READ ONLY'
    : bounds.maxPlayers <= 1
      ? 'SINGLE PLAYER SETUP · MAX 1 PLAYER'
      : isAtMax
        ? `AT MAX CAPACITY (${bounds.maxPlayers}P) · STATION FULL`
        : `${selectedCount} ${selectedCount === 1 ? 'PLAYER' : 'PLAYERS'} ACTIVE · ${openSlots} ${openSlots === 1 ? 'SLOT' : 'SLOTS'} OPEN`;

  return {
    baselineCount,
    selectedCount,
    minPlayers: bounds.minPlayers,
    maxPlayers: bounds.maxPlayers,
    openSlots,
    capacityPercent,
    isAtMax,
    isAtMin,
    isReducedBelowBaseline: selectedCount < baselineCount,
    isIncreasedAboveBaseline: selectedCount > baselineCount,
    hasChange: selectedCount !== params.session.playerCount,
    isInactive,
    isSinglePlayerSetup: bounds.maxPlayers <= 1,
    heroMetaText,
    canAdd1: !isInactive && canApplyPlayerDelta(selectedCount, 1, bounds),
    canAdd2: !isInactive && canApplyPlayerDelta(selectedCount, 2, bounds),
    canRemove1: !isInactive && canApplyPlayerDelta(selectedCount, -1, bounds),
    canRemove2: !isInactive && canApplyPlayerDelta(selectedCount, -2, bounds),
  };
}
