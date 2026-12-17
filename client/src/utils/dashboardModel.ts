import type { GameSession, PosFinancialsReport } from '@rd-dashboard/shared';
import { getSessionTiming } from './sessionTiming.ts';
import { formatDurationHuman, formatHHMMSS, formatMMSS } from './timeFormat.ts';

export type HomeSessionFilter = 'all' | 'running' | 'attention';

export interface HomeSessionFilterCounts {
  readonly all: number;
  readonly running: number;
  readonly attention: number;
}

export type SessionCardTone = 'active' | 'warning' | 'overdue' | 'paused' | 'open';

export interface HomeSessionCardPresentation {
  readonly stationCode: string;
  readonly platformLabel: string;
  readonly progressPercent: number;
  readonly statusLabel: string;
  readonly tone: SessionCardTone;
  readonly remainingClockText: string;
  readonly timerSubLabel: string;
  readonly remainingLabel: string;
  readonly elapsedLabel: string;
  readonly footerLeftLabel: string;
  readonly footerRightValue: string;
  readonly needsAttention: boolean;
  readonly isOpenTimer: boolean;
  readonly isPaused: boolean;
  readonly isOverdue: boolean;
}

export interface FloorZoneBreakdown {
  readonly id: '65_ps5' | '50_ps5' | '50_ps4' | '32_ps4' | 'pc';
  readonly label: string;
  readonly active: number;
  readonly total: number;
  readonly available: number;
  readonly utilizationPct: number;
}

export interface FloorAvailabilitySummary {
  readonly total: number;
  readonly occupied: number;
  readonly available: number;
  readonly utilizationPct: number;
  readonly zones: readonly FloorZoneBreakdown[];
}

export interface FoodOrdersSummary {
  readonly activeItemCount: number;
  readonly unbilledSessionsCount: number;
  readonly todayFoodSalesInr: number;
}

export interface OperationalBannerState {
  readonly tone: 'nominal' | 'warning' | 'danger' | 'closed';
  readonly title: string;
  readonly subtitle: string;
  readonly actionLabel: string;
  readonly targetRoute: 'availability' | 'sessions' | 'conflicts';
}

export function getTimeOfDayGreeting(nowMs: number, timeZone = 'Asia/Kolkata'): string {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const hourStr = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).format(new Date(safeMs));
  const hour = Number.parseInt(hourStr, 10) % 24;

  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export function extractGreetingFirstName(displayName?: string | null): string {
  const cleaned = (displayName || '').trim();
  if (!cleaned) return 'Staff';
  const firstToken = cleaned.split(/\s+/)[0] || 'Staff';
  return firstToken.slice(0, 24);
}

export function formatInrCompact(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}

export function deriveStationCode(stationId?: string, stationName?: string): string {
  const rawId = (stationId || '').trim();
  const rawName = (stationName || '').trim();
  const hay = `${rawId} ${rawName}`;

  const extractSlotToken = (sizeToken?: string): string => {
    // Match explicit trailing letter/slot like "50 A PS5", "ps5_50_a", "65 B", "PS5-65-2"
    const letterMatch =
      rawId.match(/(?:^|[_-\s])([A-Za-z])$/i) ||
      rawName.match(/\b(?:65|50|32)["”]?\s*([A-Za-z])\b/i) ||
      rawName.match(/\b([A-Za-z])\s+(?:PS5|PS4)\b/i);
    if (letterMatch) return letterMatch[1].toUpperCase();

    const hashNum = rawName.match(/#\s*(\d+)/);
    if (hashNum) return hashNum[1];

    const idParts = rawId.split(/[_-\s]+/).filter(Boolean);
    const lastPart = idParts[idParts.length - 1];
    if (lastPart && lastPart !== sizeToken && /^[0-9]+$/.test(lastPart)) {
      return lastPart;
    }

    const trailingNum = rawName.match(/(?:^|\s)(\d{1,2})$/);
    if (trailingNum && trailingNum[1] !== sizeToken) return trailingNum[1];

    return '1';
  };

  if (/65/.test(hay) && /ps5/i.test(hay)) {
    return `PS5-65${extractSlotToken('65')}`;
  }
  if (rawId.toLowerCase() === '32-ps4-d' || (/50/.test(hay) && /ps4/i.test(hay))) {
    return `PS4-50${rawId.toLowerCase() === '32-ps4-d' ? 'C' : extractSlotToken('50')}`;
  }
  if (/50/.test(hay) && /ps5/i.test(hay)) {
    return `PS5-50${extractSlotToken('50')}`;
  }
  if (/ps4|32/.test(hay)) {
    return `PS4-32${extractSlotToken('32')}`;
  }
  if (/\bpc\b|pc[_-\s]?\d/i.test(hay)) {
    const numMatch = rawId.match(/(\d+)/) || rawName.match(/(\d+)/);
    return `PC-${String(numMatch ? numMatch[1] : '01').padStart(2, '0')}`;
  }
  return rawId.toUpperCase() || rawName.toUpperCase() || 'STATION';
}

export function derivePlatformLabel(session: Pick<GameSession, 'platform' | 'stationId' | 'stationName'>): string {
  if ((session.stationId || '').trim().toLowerCase() === '32-ps4-d') {
    return 'PS4';
  }
  const platform = (session.platform || '').trim();
  if (platform) return platform;
  const hay = `${session.stationId || ''} ${session.stationName || ''}`.toLowerCase();
  if (hay.includes('pc')) return 'PC Arena';
  if (hay.includes('ps4') || hay.includes('32')) return 'PlayStation 4';
  return 'PlayStation 5';
}

export function isSessionNeedsAttention(session: GameSession, nowMs: number): boolean {
  if (session.status === 'paused' || session.isPaused) return true;
  if (session.mode === 'OPEN_TIMER') return false;
  const timing = getSessionTiming(session, nowMs);
  return timing.isOverdue || (timing.remainingSeconds !== null && timing.remainingSeconds <= 600);
}

export function countHomeSessionFilters(
  sessions: readonly GameSession[],
  nowMs: number,
): HomeSessionFilterCounts {
  let running = 0;
  let attention = 0;

  for (const session of sessions) {
    if (isSessionNeedsAttention(session, nowMs)) {
      attention += 1;
    } else {
      running += 1;
    }
  }

  return {
    all: sessions.length,
    running,
    attention,
  };
}

export function filterHomeSessions(
  sessions: readonly GameSession[],
  nowMs: number,
  filter: HomeSessionFilter,
): GameSession[] {
  if (filter === 'all') return [...sessions];
  if (filter === 'attention') {
    return sessions.filter((s) => isSessionNeedsAttention(s, nowMs));
  }
  return sessions.filter((s) => !isSessionNeedsAttention(s, nowMs));
}

export function buildSessionCardPresentation(
  session: GameSession,
  nowMs: number,
): HomeSessionCardPresentation {
  const timing = getSessionTiming(session, nowMs);
  const elapsedLabel = formatHHMMSS(timing.elapsedSeconds);
  const stationCode = deriveStationCode(session.stationId, session.stationName);
  const platformLabel = derivePlatformLabel(session);

  if (timing.isOpenTimer) {
    const openMaxSec = 4 * 3600;
    const progressPercent = Math.min(96, Math.max(8, Math.round((timing.elapsedSeconds / openMaxSec) * 100)));
    return {
      stationCode,
      platformLabel,
      progressPercent,
      statusLabel: timing.isPaused ? 'Paused' : 'Open Timer',
      tone: timing.isPaused ? 'paused' : 'open',
      remainingClockText: elapsedLabel,
      timerSubLabel: timing.isPaused ? 'Paused · open timer' : 'Open timer elapsed',
      remainingLabel: timing.isPaused ? 'On Hold' : 'Open Play',
      elapsedLabel,
      footerLeftLabel: 'Elapsed Play',
      footerRightValue: elapsedLabel,
      needsAttention: timing.isPaused,
      isOpenTimer: true,
      isPaused: timing.isPaused,
      isOverdue: false,
    };
  }

  const totalSec = Math.max(1, timing.totalProgressSeconds);
  const remSec = timing.remainingSeconds ?? 0;

  if (timing.isOverdue || remSec < 0) {
    const overText = timing.isInHiddenAutoEnd
      ? 'AUTO-END'
      : `+${formatMMSS(timing.visibleOverdueSeconds)}`;
    return {
      stationCode,
      platformLabel,
      progressPercent: 100,
      statusLabel: 'Overdue',
      tone: 'overdue',
      remainingClockText: overText,
      timerSubLabel: timing.isInHiddenAutoEnd ? 'Closing shortly' : 'Overtime elapsed',
      remainingLabel: overText,
      elapsedLabel,
      footerLeftLabel: 'Session Overtime',
      footerRightValue: overText,
      needsAttention: true,
      isOpenTimer: false,
      isPaused: false,
      isOverdue: true,
    };
  }

  const progressPercent = Math.min(
    100,
    Math.max(4, Math.round((timing.progressElapsedSeconds / totalSec) * 100)),
  );
  const remMins = Math.ceil(remSec / 60);
  const remHuman = formatDurationHuman(remMins);
  const remainingClockText = formatHHMMSS(Math.max(0, Math.floor(remSec)));
  const endingSoon = remSec <= 600;

  if (timing.isPaused) {
    return {
      stationCode,
      platformLabel,
      progressPercent,
      statusLabel: 'Paused',
      tone: 'paused',
      remainingClockText,
      timerSubLabel: 'Paused · time remaining',
      remainingLabel: `${remHuman} left`,
      elapsedLabel,
      footerLeftLabel: 'Paused Progress',
      footerRightValue: `${remHuman} left`,
      needsAttention: true,
      isOpenTimer: false,
      isPaused: true,
      isOverdue: false,
    };
  }

  return {
    stationCode,
    platformLabel,
    progressPercent,
    statusLabel: endingSoon ? 'Ending Soon' : 'Running',
    tone: endingSoon ? 'warning' : 'active',
    remainingClockText,
    timerSubLabel: endingSoon ? 'Ending soon · time remaining' : 'Time remaining',
    remainingLabel: `${remHuman} left`,
    elapsedLabel,
    footerLeftLabel: 'Session Progress',
    footerRightValue: `${remHuman} left`,
    needsAttention: endingSoon,
    isOpenTimer: false,
    isPaused: false,
    isOverdue: false,
  };
}

export function classifyFloorZone(
  stationId?: string,
  stationName?: string,
): '65_ps5' | '50_ps5' | '50_ps4' | '32_ps4' | 'pc' {
  const cleanId = (stationId || '').trim().toLowerCase();
  const hay = `${cleanId} ${stationName || ''}`.toLowerCase();
  if (hay.includes('65')) return '65_ps5';
  if (hay.includes('pc')) return 'pc';
  if (cleanId === '32-ps4-d' || cleanId === '50-c' || (hay.includes('50') && hay.includes('ps4'))) {
    return '50_ps4';
  }
  if (hay.includes('50')) return '50_ps5';
  if (hay.includes('32') || hay.includes('ps4')) return '32_ps4';
  return '50_ps5';
}

export function computeFloorAvailabilitySummary(
  sessions: readonly GameSession[],
  totalSetupsCount = 16,
  summaryAvailableCount?: number,
): FloorAvailabilitySummary {
  const counts: Record<'65_ps5' | '50_ps5' | '50_ps4' | '32_ps4' | 'pc', number> = {
    '65_ps5': 0,
    '50_ps5': 0,
    '50_ps4': 0,
    '32_ps4': 0,
    pc: 0,
  };

  for (const session of sessions) {
    counts[classifyFloorZone(session.stationId, session.stationName)] += 1;
  }

  const total = Math.max(1, totalSetupsCount || 16);
  const occupied = Math.min(total, sessions.length);
  const derivedAvailable = Math.max(0, total - occupied);
  const available =
    typeof summaryAvailableCount === 'number' && Number.isFinite(summaryAvailableCount) && sessions.length === 0
      ? Math.min(total, Math.max(0, summaryAvailableCount))
      : derivedAvailable;
  const utilizationPct = Math.round((occupied / total) * 100);

  const specs: Array<{ id: '65_ps5' | '50_ps5' | '50_ps4' | '32_ps4' | 'pc'; label: string; total: number }> = [
    { id: '65_ps5', label: '65" PS5 VIP', total: 2 },
    { id: '50_ps5', label: '50" PS5', total: 2 },
    { id: '50_ps4', label: '50" PS4', total: 1 },
    { id: '32_ps4', label: '32" PS4', total: 3 },
    { id: 'pc', label: 'PC Arena', total: 8 },
  ];

  const zones: FloorZoneBreakdown[] = specs.map((spec) => {
    const active = Math.min(spec.total, counts[spec.id]);
    return {
      id: spec.id,
      label: spec.label,
      active,
      total: spec.total,
      available: Math.max(0, spec.total - active),
      utilizationPct: Math.round((active / spec.total) * 100),
    };
  });

  return {
    total,
    occupied,
    available,
    utilizationPct,
    zones,
  };
}

export function computeFoodOrdersSummary(
  sessions: readonly GameSession[],
  financials: PosFinancialsReport | null,
): FoodOrdersSummary {
  let activeItemCount = 0;
  let unbilledSessionsCount = 0;

  for (const session of sessions) {
    if (session.hasUnbilledFood || Boolean(session.pendingFoodBill)) {
      unbilledSessionsCount += 1;
    }
    if (Array.isArray(session.foodOrders)) {
      for (const order of session.foodOrders) {
        const qty = Number(order.quantity ?? 1);
        activeItemCount += Number.isFinite(qty) && qty > 0 ? Math.trunc(qty) : 1;
      }
    }
  }

  return {
    activeItemCount,
    unbilledSessionsCount,
    todayFoodSalesInr: Math.max(0, Math.round(financials?.totalFoodSalesInr ?? 0)),
  };
}

export function buildOperationalSubtitle(params: {
  activeCount: number;
  availableCount: number;
  upcomingCount: number;
  isClosed: boolean;
}): string {
  if (params.isClosed) {
    return 'Lounge is outside 10:00 AM – 11:30 PM hours. Review schedules and daily billing below.';
  }
  if (params.activeCount === 0 && params.upcomingCount === 0) {
    return `${params.availableCount} gaming setups are clear and ready for walk-ins or reservations.`;
  }
  const sessionWord = params.activeCount === 1 ? 'session' : 'sessions';
  const bookingPart =
    params.upcomingCount > 0
      ? ` · ${params.upcomingCount} upcoming ${params.upcomingCount === 1 ? 'booking' : 'bookings'}`
      : '';
  return `${params.activeCount} live ${sessionWord} running · ${params.availableCount} setups open${bookingPart}`;
}

export function buildOperationalBannerState(params: {
  conflictsCount: number;
  attentionCount: number;
  activeCount: number;
  availableCount: number;
  isClosed: boolean;
}): OperationalBannerState {
  if (params.conflictsCount > 0) {
    return {
      tone: 'danger',
      title: `${params.conflictsCount} booking ${params.conflictsCount === 1 ? 'conflict needs' : 'conflicts need'} attention`,
      subtitle: 'Overlapping station reservations or late start overruns detected.',
      actionLabel: 'Resolve',
      targetRoute: 'conflicts',
    };
  }

  if (params.isClosed) {
    return {
      tone: 'closed',
      title: 'Lounge closed until 10:00 AM',
      subtitle: 'Operating hours are 10:00 AM – 11:30 PM. Advance bookings and POS history stay available.',
      actionLabel: 'Floor',
      targetRoute: 'availability',
    };
  }

  if (params.attentionCount > 0) {
    return {
      tone: 'warning',
      title: `${params.attentionCount} ${params.attentionCount === 1 ? 'station needs' : 'stations need'} check-in soon`,
      subtitle: 'Ending within 10 minutes, paused, or in overtime — tap to extend or close.',
      actionLabel: 'Review',
      targetRoute: 'sessions',
    };
  }

  return {
    tone: 'nominal',
    title: 'All gaming stations running smoothly',
    subtitle:
      params.activeCount > 0
        ? `${params.activeCount} active on floor · ${params.availableCount} open for immediate seating.`
        : `${params.availableCount} gaming setups ready across PS5, PS4, and PC Arena.`,
    actionLabel: 'Floor',
    targetRoute: 'availability',
  };
}
