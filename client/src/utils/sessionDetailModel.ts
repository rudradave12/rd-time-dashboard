import type { BookingRecord, GameSession } from '@rd-dashboard/shared';

export interface SetupDescriptor {
  readonly id: string;
  readonly name: string;
  readonly category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  readonly platform: 'PS4' | 'PS5' | 'PC';
  readonly maxPlayers: number;
}

export interface TimingSnapshot {
  readonly isOpenTimer: boolean;
  readonly isAdvanceBooking: boolean;
  readonly isPaused: boolean;
  readonly elapsedSeconds: number;
  readonly progressElapsedSeconds: number;
  readonly totalProgressSeconds: number;
  readonly remainingSeconds: number | null;
  readonly isOverdue: boolean;
  readonly visibleOverdueSeconds: number;
  readonly isInHiddenAutoEnd: boolean;
}

export type SetupDetailStatusKind =
  | 'running'
  | 'nearing-end'
  | 'paused'
  | 'overdue'
  | 'open'
  | 'available'
  | 'missing';

export interface ActiveFloorStats {
  readonly totalSetups: number;
  readonly occupiedCount: number;
  readonly availableCount: number;
  readonly runningCount: number;
  readonly pausedCount: number;
  readonly endingSoonCount: number;
  readonly overdueCount: number;
  readonly openTimerCount: number;
  readonly totalPlayers: number;
}

export interface SessionBillingSummary {
  readonly foodItemCount: number;
  readonly foodTotalQuantity: number;
  readonly foodSubtotalInr: number | null;
  readonly gameChargeInr: number | null;
  readonly estimatedTotalInr: number | null;
  readonly hasPricingData: boolean;
}

export interface ResolvedSetupSessionDetail {
  readonly kind: SetupDetailStatusKind;
  readonly setup: SetupDescriptor | null;
  readonly stationDisplayName: string;
  readonly platformLabel: string;
  readonly categoryLabel: string;
  readonly session: GameSession | null;
  readonly timing: TimingSnapshot | null;
  readonly upcomingBooking: BookingRecord | null;
  readonly progressPercent: number;
  readonly statusLabel: string;
  readonly dialSubLabel: string;
  readonly billing: SessionBillingSummary;
}

/** Canonical 16 physical RD Game Zone setups (mirroring SETUP_CAPACITY_REGISTRY). */
export const RD_PHYSICAL_SETUPS: readonly SetupDescriptor[] = [
  { id: '32-ps4-a', name: '32 A PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '32-ps4-b', name: '32 B PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '32-ps4-c', name: '32 C PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '50-ps5-a', name: '50 A PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  { id: '50-ps5-b', name: '50 B PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  { id: '32-ps4-d', name: '50 C PS4', category: '50_ps4', platform: 'PS4', maxPlayers: 2 },
  { id: '65-ps5-a', name: '65 A PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  { id: '65-ps5-b', name: '65 B PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  { id: 'pc-01', name: 'PRO PC 01', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-02', name: 'PRO PC 02', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-03', name: 'PC 03', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-04', name: 'PC 04', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-05', name: 'PC 05', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-06', name: 'PC 06', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-07', name: 'PC 07', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-08', name: 'PC 08', category: 'pc', platform: 'PC', maxPlayers: 1 },
];

export const NEARING_END_THRESHOLD_SECONDS = 600; // 10 minutes

export function getSetupCategoryLabel(category: SetupDescriptor['category'] | string | undefined): string {
  switch (category) {
    case '32_ps4':
      return '32" PS4 Console';
    case '50_ps5':
      return '50" PS5 Console';
    case '50_ps4':
      return '50" PS4 Console';
    case '65_ps5':
      return '65" PS5 Lounge';
    case 'pc':
      return 'PC Arena Station';
    default:
      return 'Gaming Setup';
  }
}

export function findSetupDescriptorById(
  stationId?: string | null,
  setups: readonly SetupDescriptor[] = RD_PHYSICAL_SETUPS,
): SetupDescriptor | null {
  if (!stationId) return null;
  const normalized = stationId.trim().toLowerCase();
  return (
    setups.find(
      (s) =>
        s.id.toLowerCase() === normalized ||
        s.name.toLowerCase() === normalized,
    ) ?? null
  );
}

/** Fallback pure timing calculator used in unit tests; UI passes authoritative `getSessionTiming`. */
export function computeFallbackTiming(session: GameSession, nowMs: number): TimingSnapshot {
  const isOpenTimer = session.mode === 'OPEN_TIMER';
  const isAdvanceBooking = Boolean(session.bookingId);
  const isPaused = Boolean(session.isPaused || session.status === 'paused');
  const startMs = new Date(session.actualStartTime || session.startTime).getTime();
  const pauseStartMs = session.currentPauseStart ? new Date(session.currentPauseStart).getTime() : nowMs;
  const effectiveNow = isPaused && Number.isFinite(pauseStartMs) ? pauseStartMs : nowMs;
  const totalPauseSec = Math.max(0, session.totalPauseSeconds || 0);
  const endMs = new Date(session.currentEndTime || session.endTime).getTime();

  const elapsedSeconds = Math.max(0, Math.floor((effectiveNow - startMs) / 1000) - totalPauseSec);
  const totalProgressSeconds = isOpenTimer
    ? 6 * 3600
    : Math.max(1, Math.floor((endMs - startMs) / 1000) - totalPauseSec);
  const remainingSeconds = isOpenTimer ? null : Math.floor((endMs - effectiveNow) / 1000);
  const isOverdue = !isOpenTimer && remainingSeconds !== null && remainingSeconds < 0;
  const visibleOverdueSeconds = isOverdue ? Math.min(600, Math.abs(remainingSeconds || 0)) : 0;

  return {
    isOpenTimer,
    isAdvanceBooking,
    isPaused,
    elapsedSeconds,
    progressElapsedSeconds: elapsedSeconds,
    totalProgressSeconds,
    remainingSeconds,
    isOverdue,
    visibleOverdueSeconds,
    isInHiddenAutoEnd: false,
  };
}

/**
 * Computes real-time floor statistics from active sessions and the 16-setup registry.
 * Never fabricates values — every metric is derived directly from live session state.
 */
export function computeActiveFloorStats(
  sessions: GameSession[],
  nowMs: number,
  getTiming: (session: GameSession, now: number) => TimingSnapshot = computeFallbackTiming,
  totalSetupsCount: number = RD_PHYSICAL_SETUPS.length,
): ActiveFloorStats {
  const occupiedStationIds = new Set<string>();
  let runningCount = 0;
  let pausedCount = 0;
  let endingSoonCount = 0;
  let overdueCount = 0;
  let openTimerCount = 0;
  let totalPlayers = 0;

  for (const session of sessions) {
    if (!session) continue;
    if (session.stationId) {
      occupiedStationIds.add(session.stationId);
    }
    totalPlayers += Math.max(1, Number(session.playerCount) || 1);

    const timing = getTiming(session, nowMs);
    if (timing.isPaused) {
      pausedCount += 1;
    } else {
      runningCount += 1;
    }

    if (timing.isOpenTimer) {
      openTimerCount += 1;
    } else if (timing.isOverdue) {
      overdueCount += 1;
    } else if (
      timing.remainingSeconds !== null &&
      timing.remainingSeconds >= 0 &&
      timing.remainingSeconds <= NEARING_END_THRESHOLD_SECONDS
    ) {
      endingSoonCount += 1;
    }
  }

  const occupiedCount = Math.min(totalSetupsCount, Math.max(occupiedStationIds.size, sessions.length));
  const availableCount = Math.max(0, totalSetupsCount - occupiedCount);

  return {
    totalSetups: totalSetupsCount,
    occupiedCount,
    availableCount,
    runningCount,
    pausedCount,
    endingSoonCount,
    overdueCount,
    openTimerCount,
    totalPlayers,
  };
}

/**
 * Extracts real billing & food telemetry attached to a session without inventing rates.
 */
export function buildSessionBillingSummary(session: GameSession | null): SessionBillingSummary {
  if (!session) {
    return {
      foodItemCount: 0,
      foodTotalQuantity: 0,
      foodSubtotalInr: null,
      gameChargeInr: null,
      estimatedTotalInr: null,
      hasPricingData: false,
    };
  }

  const orders = Array.isArray(session.foodOrders) ? session.foodOrders : [];
  const foodItemCount = orders.length;
  const foodTotalQuantity = orders.reduce(
    (sum, item) => sum + Math.max(0, Number(item.quantity) || 0),
    0,
  );

  const draft = session.billingDraft;
  const rawGameCharge =
    typeof draft?.gameChargeInr === 'number' && Number.isFinite(draft.gameChargeInr)
      ? draft.gameChargeInr
      : null;

  let foodSubtotalInr: number | null = null;
  if (orders.length > 0) {
    let computedFood = 0;
    let hasAllPrices = true;
    for (const order of orders) {
      const unitPrice = (order as unknown as { unitPriceInr?: number }).unitPriceInr;
      const lineTotal = (order as unknown as { lineTotalInr?: number }).lineTotalInr;
      if (typeof lineTotal === 'number' && Number.isFinite(lineTotal)) {
        computedFood += lineTotal;
      } else if (typeof unitPrice === 'number' && Number.isFinite(unitPrice)) {
        computedFood += unitPrice * Math.max(0, Number(order.quantity) || 0);
      } else {
        hasAllPrices = false;
      }
    }
    if (hasAllPrices && computedFood > 0) {
      foodSubtotalInr = computedFood;
    }
  }

  const estimatedTotalInr =
    rawGameCharge !== null
      ? rawGameCharge + (foodSubtotalInr ?? 0)
      : foodSubtotalInr !== null
        ? foodSubtotalInr
        : null;

  return {
    foodItemCount,
    foodTotalQuantity,
    foodSubtotalInr,
    gameChargeInr: rawGameCharge,
    estimatedTotalInr,
    hasPricingData: rawGameCharge !== null || foodSubtotalInr !== null,
  };
}

export function findNextUpcomingBookingForStation(
  stationId: string | undefined,
  bookings: BookingRecord[],
  nowMs: number,
  excludeBookingId?: string | null,
): BookingRecord | null {
  if (!stationId) return null;
  const matching = bookings
    .filter(
      (b) =>
        b.stationId === stationId &&
        (!excludeBookingId || b.id !== excludeBookingId) &&
        ['SCHEDULED', 'READY'].includes(b.status) &&
        new Date(b.scheduledEndTime).getTime() > nowMs,
    )
    .sort(
      (a, b) =>
        new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime(),
    );
  return matching[0] ?? null;
}

/**
 * Dynamically resolves any session ID OR physical setup ID into a complete detail model
 * supporting Running, Nearing End, Paused, Overdue, Open Timer, Available, and Missing states.
 */
export function resolveSetupOrSessionDetail(params: {
  identifier: string;
  sessions: GameSession[];
  bookings: BookingRecord[];
  nowMs: number;
  getTiming?: (session: GameSession, now: number) => TimingSnapshot;
  resolveDisplayName?: (stationId: string, stationName?: string) => string;
  setups?: readonly SetupDescriptor[];
}): ResolvedSetupSessionDetail {
  const {
    identifier,
    sessions,
    bookings,
    nowMs,
    getTiming = computeFallbackTiming,
    resolveDisplayName,
    setups = RD_PHYSICAL_SETUPS,
  } = params;

  const matchedSession =
    sessions.find((s) => s.id === identifier) ??
    sessions.find((s) => s.stationId === identifier) ??
    null;

  if (matchedSession) {
    const setup = findSetupDescriptorById(matchedSession.stationId, setups);
    const timing = getTiming(matchedSession, nowMs);
    const upcomingBooking = findNextUpcomingBookingForStation(
      matchedSession.stationId,
      bookings,
      nowMs,
      matchedSession.bookingId,
    );

    const progressPercent = timing.isOpenTimer
      ? Math.min(100, Math.max(0, (timing.elapsedSeconds / (6 * 3600)) * 100))
      : timing.isOverdue
        ? 100
        : Math.min(
            100,
            Math.max(0, (timing.progressElapsedSeconds / timing.totalProgressSeconds) * 100),
          );

    let kind: SetupDetailStatusKind = 'running';
    let statusLabel = 'Running';
    let dialSubLabel = 'REMAINING';

    if (timing.isOverdue) {
      kind = 'overdue';
      statusLabel = 'Time Over';
      dialSubLabel = 'OVERTIME';
    } else if (timing.isPaused) {
      kind = 'paused';
      statusLabel = 'Paused';
      dialSubLabel = timing.isOpenTimer ? 'OPEN · PAUSED' : 'PAUSED';
    } else if (timing.isOpenTimer) {
      kind = 'open';
      statusLabel = 'Open Timer';
      dialSubLabel = 'OPEN RUNNING';
    } else if (
      timing.remainingSeconds !== null &&
      timing.remainingSeconds <= NEARING_END_THRESHOLD_SECONDS
    ) {
      kind = 'nearing-end';
      statusLabel = 'Ending Soon';
      dialSubLabel = 'ENDING SOON';
    }

    const stationDisplayName = resolveDisplayName
      ? resolveDisplayName(matchedSession.stationId || '', matchedSession.stationName)
      : setup?.name || matchedSession.stationName || matchedSession.stationId;

    return {
      kind,
      setup,
      stationDisplayName,
      platformLabel: setup?.platform || matchedSession.platform || 'Console',
      categoryLabel: getSetupCategoryLabel(setup?.category || matchedSession.platform),
      session: matchedSession,
      timing,
      upcomingBooking,
      progressPercent,
      statusLabel,
      dialSubLabel,
      billing: buildSessionBillingSummary(matchedSession),
    };
  }

  // No active session — check if identifier matches one of the 16 physical gaming setups
  const setup = findSetupDescriptorById(identifier, setups);
  if (setup) {
    const upcomingBooking = findNextUpcomingBookingForStation(setup.id, bookings, nowMs);
    return {
      kind: 'available',
      setup,
      stationDisplayName: setup.name,
      platformLabel: setup.platform,
      categoryLabel: getSetupCategoryLabel(setup.category),
      session: null,
      timing: null,
      upcomingBooking,
      progressPercent: 0,
      statusLabel: 'Available Now',
      dialSubLabel: 'READY FOR PLAY',
      billing: buildSessionBillingSummary(null),
    };
  }

  return {
    kind: 'missing',
    setup: null,
    stationDisplayName: 'Gaming Setup',
    platformLabel: 'RD Lounge',
    categoryLabel: 'Session Ended',
    session: null,
    timing: null,
    upcomingBooking: null,
    progressPercent: 0,
    statusLabel: 'Session Ended',
    dialSubLabel: 'COMPLETED',
    billing: buildSessionBillingSummary(null),
  };
}

export interface SessionOrderDisplayRow {
  readonly id: string;
  readonly foodName: string;
  readonly quantity: number;
  readonly sourceTag: 'Pre-order' | 'Food Order' | 'POS';
  readonly createdAt: string;
  readonly amountInr: number | null;
  readonly paymentStatus: 'PAID' | 'UNPAID' | 'PARTIALLY_PAID';
  readonly amountDueInr: number | null;
}

export interface PartitionedSessionOrders {
  readonly preOrders: readonly SessionOrderDisplayRow[];
  readonly foodOrders: readonly SessionOrderDisplayRow[];
}

/**
 * Separates attached session orders into Pre-orders (added before/at timer start)
 * and Food Orders (added after timer start), computing real payment state and amount due.
 */
export function partitionSessionOrders(session: GameSession | null): PartitionedSessionOrders {
  if (!session || !Array.isArray(session.foodOrders) || session.foodOrders.length === 0) {
    return { preOrders: [], foodOrders: [] };
  }

  const startMs = Date.parse(session.actualStartTime || session.startTime || '');
  const hasFinalBill = Boolean(session.sessionBill);
  const preOrders: SessionOrderDisplayRow[] = [];
  const foodOrders: SessionOrderDisplayRow[] = [];

  for (const order of session.foodOrders) {
    const qty = Math.max(0, Number(order.quantity) || 0);
    const createdMs = Date.parse(order.createdAt || '');
    const explicitKind = order.orderKind;

    const isPreOrder =
      explicitKind === 'PRE_ORDER'
      || (!explicitKind && Number.isFinite(startMs) && Number.isFinite(createdMs) && createdMs <= startMs + 5000);

    const sourceTag: 'Pre-order' | 'Food Order' | 'POS' =
      explicitKind === 'POS' ? 'POS' : isPreOrder ? 'Pre-order' : 'Food Order';

    const rawUnit = typeof order.unitPriceInr === 'number' && Number.isFinite(order.unitPriceInr)
      ? order.unitPriceInr
      : null;
    const rawLine = typeof order.lineTotalInr === 'number' && Number.isFinite(order.lineTotalInr)
      ? order.lineTotalInr
      : rawUnit !== null
        ? rawUnit * qty
        : null;

    const paymentStatus: 'PAID' | 'UNPAID' | 'PARTIALLY_PAID' = hasFinalBill
      ? 'PAID'
      : order.paymentStatus ?? 'UNPAID';

    const paidAmt =
      paymentStatus === 'PAID' && rawLine !== null
        ? rawLine
        : typeof order.paidAmountInr === 'number' && Number.isFinite(order.paidAmountInr)
          ? Math.max(0, order.paidAmountInr)
          : 0;

    const amountDueInr =
      rawLine === null ? null : Math.max(0, Math.round(rawLine - paidAmt));

    const row: SessionOrderDisplayRow = {
      id: order.id,
      foodName: order.foodName,
      quantity: qty,
      sourceTag,
      createdAt: order.createdAt || '',
      amountInr: rawLine !== null ? Math.round(rawLine) : null,
      paymentStatus,
      amountDueInr,
    };

    if (isPreOrder) {
      preOrders.push(row);
    } else {
      foodOrders.push(row);
    }
  }

  return { preOrders, foodOrders };
}
