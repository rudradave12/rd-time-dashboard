import type { BookingRecord, GameSession, PhysicalStationInfo } from '@rd-dashboard/shared';
import {
  INTERNAL_SAFETY_BUFFER_MS,
  MIN_FIXED_DURATION_MINUTES,
  SETUP_CAPACITY_REGISTRY,
  sessionEffectiveEndMs,
} from './availabilityEngine.ts';
import {
  NEW_SESSION_CATEGORY_ORDER,
  resolveNewSessionCategoryId,
  formatCategoryGroupSubtitle,
  type NewSessionCategoryId,
} from './newSessionGroupsModel.ts';
import {
  AUTO_END_OVERTIME_SECONDS,
  getSessionTiming,
  isSessionActiveInOperatingDay,
} from './sessionTiming.ts';
import {
  formatClockTime12,
  formatDurationHuman,
  formatHHMMSS,
  formatMMSS,
  getOperatingDayLimits,
  isShopClosed,
} from './timeFormat.ts';

export type TicketStateKind =
  | 'available-free'
  | 'available-booking-valid'
  | 'available-booking-soon'
  | 'active-fixed'
  | 'active-overtime'
  | 'active-open'
  | 'reserved-upcoming'
  | 'maintenance'
  | 'closed';

export type TicketActionKind =
  | 'start-session'
  | 'view-session'
  | 'view-booking'
  | 'none';

export interface LiveAvailabilityTicketModel {
  stationId: string;
  codeLabel: string;
  name: string;
  categoryId: NewSessionCategoryId;
  categoryLabel: string;
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
  capacityText: string;
  stateKind: TicketStateKind;
  statusBadge: string;
  /** True when the ticket's middle panel uses the dark Reference A/B charcoal treatment. */
  isDarkInset: boolean;
  /** Primary route / start-end labels for Reference B & C inset layouts. */
  insetLeftLabel?: string;
  insetLeftValue?: string;
  insetLeftSub?: string;
  insetRightLabel?: string;
  insetRightValue?: string;
  insetRightSub?: string;
  insetPillLabel?: string;
  insetPillValue?: string;
  /** Big digital clock split into HH:MM + SS for Reference A display. */
  digitalMain?: string;
  digitalSub?: string;
  digitalCaption?: string;
  /** 0..100 progress bar value (omitted for open timers with unknown end). */
  progressPct?: number;
  progressRightLabel?: string;
  progressTone?: 'green' | 'orange' | 'amber' | 'red' | 'neutral';
  /** Compact Stitch-style gap string (e.g. "2h 00m", "1h 30m"). */
  compactGapLabel?: string;
  /** Secondary crisp note inside the inset panel (no rates, no customer PII on reserved). */
  insetNote?: string;
  /** True when there is an upcoming booking shown as a secondary alert on an active/open card. */
  nextBookingBadge?: string;
  /** Bottom ticket footer message (above/beside single contextual action). */
  footerHeadline: string;
  footerSubline?: string;
  footerTone: 'green' | 'orange' | 'amber' | 'red' | 'charcoal' | 'neutral';
  /** Single contextual action permitted by existing availability rules. */
  actionKind: TicketActionKind;
  actionLabel?: string;
  actionDisabled?: boolean;
  /** Entity identifiers for existing navigation routes (no invented flows). */
  activeSessionId?: string;
  upcomingBookingId?: string;
}

export interface LiveAvailabilityFloorSummary {
  total: number;
  available: number;
  active: number;
  reserved: number;
  maintenance: number;
  occupied: number;
  occupancyPct: number;
  isClosed: boolean;
}

export interface LiveAvailabilityCategoryGroup {
  categoryId: NewSessionCategoryId;
  heading: string;
  subtitle: string;
  platform: 'PS4' | 'PS5' | 'PC';
  freeCount: number;
  totalCount: number;
  tickets: LiveAvailabilityTicketModel[];
}

export const LIVE_AVAILABILITY_CATEGORY_TABS: readonly {
  id: 'ALL' | NewSessionCategoryId;
  label: string;
}[] = [
  { id: 'ALL', label: 'All 16' },
  ...NEW_SESSION_CATEGORY_ORDER.map((cat) => ({ id: cat.id, label: cat.tabLabel })),
];

function splitHHMMSS(hhmmss: string): { main: string; sub: string } {
  const parts = hhmmss.split(':');
  if (parts.length === 3) {
    return { main: `${parts[0]}:${parts[1]}`, sub: parts[2] };
  }
  return { main: hhmmss, sub: '' };
}

function formatCompactRemaining(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  if (safe < 60) return `${safe}m`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function formatStitchGapDuration(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  if (safe < 60) return `${safe}m`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** Exact card-group display order from the approved Stitch design. */
export const STITCH_CATEGORY_GROUP_ORDER: readonly NewSessionCategoryId[] = [
  '65_ps5',
  '50_ps5',
  '50_ps4',
  '32_ps4',
  'pc_reg',
  'pc_pro',
];

/** Formats PC IDs in Stitch hyphenated monospace style (PC-01..PC-08) while preserving exact console names. */
export function formatStitchStationName(stationId: string, fallbackName: string): string {
  const pcMatch = /^pc-(\d+)$/i.exec(stationId);
  if (pcMatch) {
    return `PC-${pcMatch[1].padStart(2, '0')}`;
  }
  return fallbackName;
}

/** Formats Stitch group header right badge (e.g. "2 STATIONS · 4P MAX"). */
export function formatStitchGroupMeta(stationCount: number, maxPlayers: number): string {
  const noun = stationCount === 1 ? 'STATION' : 'STATIONS';
  return `${stationCount} ${noun} · ${maxPlayers}P MAX`;
}

function formatCapacityText(maxPlayers: number): string {
  return maxPlayers <= 1 ? '1 Player' : `Up to ${maxPlayers} Players`;
}

function getCategoryHeading(categoryId: NewSessionCategoryId): string {
  return (
    NEW_SESSION_CATEGORY_ORDER.find((c) => c.id === categoryId)?.heading || 'Gaming Setup'
  );
}

/**
 * Formats the displayed physical code label cleanly while ensuring
 * 32-ps4-d is always clearly mapped as 50 C PS4 (never "32 D PS4").
 */
function resolveCodeLabel(stationId: string): string {
  if (stationId === '32-ps4-d') return '32-ps4-d · 50 C PS4';
  return stationId;
}

/**
 * Builds the authoritative ticket-card view model for a single physical setup.
 * Strictly reuses existing availability, session timing, and operating-day helpers.
 */
export function buildLiveAvailabilityTicket(
  stationId: string,
  sessions: GameSession[],
  bookings: BookingRecord[],
  nowMs: number = Date.now(),
  stationMeta?: PhysicalStationInfo,
): LiveAvailabilityTicketModel {
  const reg = SETUP_CAPACITY_REGISTRY[stationId];
  const name = reg?.name || stationMeta?.name || stationId;
  const platform: 'PS4' | 'PS5' | 'PC' = reg?.platform || 'PC';
  const maxPlayers = reg?.maxPlayers || 1;
  const categoryId = resolveNewSessionCategoryId(
    { id: stationId, name, category: reg?.category || 'pc' },
    stationMeta,
  );
  const categoryLabel = getCategoryHeading(categoryId);
  const codeLabel = resolveCodeLabel(stationId);
  const capacityText = formatCapacityText(maxPlayers);

  // Explicit maintenance / unavailable state from physical station metadata
  if (stationMeta?.status === 'maintenance') {
    return {
      stationId,
      codeLabel,
      name,
      categoryId,
      categoryLabel,
      platform,
      maxPlayers,
      capacityText,
      stateKind: 'maintenance',
      statusBadge: 'UNAVAILABLE',
      isDarkInset: false,
      insetLeftLabel: 'STATUS',
      insetLeftValue: 'Maintenance',
      insetRightLabel: 'SETUP',
      insetRightValue: 'Offline',
      insetNote: 'Temporarily out of service. Cannot start a new session.',
      footerHeadline: 'UNAVAILABLE',
      footerSubline: 'Maintenance in progress',
      footerTone: 'red',
      actionKind: 'none',
    };
  }

  // Operating day closed boundary (10:00 AM – 11:30 PM IST)
  const { closeTime } = getOperatingDayLimits(nowMs);
  const closeMs = closeTime.getTime();
  const closeLabel = formatClockTime12(closeMs);

  if (isShopClosed(nowMs)) {
    return {
      stationId,
      codeLabel,
      name,
      categoryId,
      categoryLabel,
      platform,
      maxPlayers,
      capacityText,
      stateKind: 'closed',
      statusBadge: 'CLOSED',
      isDarkInset: false,
      insetLeftLabel: 'STATUS',
      insetLeftValue: 'Lounge Closed',
      insetRightLabel: 'OPENS AT',
      insetRightValue: '10:00 AM',
      insetNote: 'Operating hours: 10:00 AM – 11:30 PM IST.',
      footerHeadline: 'OPENS AT 10:00 AM',
      footerSubline: 'Lounge closed for today',
      footerTone: 'neutral',
      actionKind: 'none',
    };
  }

  // 1. Live active session on this station (reusing operating-day validity)
  const activeSession = sessions.find(
    (s) => s.stationId === stationId && isSessionActiveInOperatingDay(s, nowMs),
  );

  // 2. Relevant today bookings sorted chronologically
  const stationBookings = bookings
    .filter(
      (b) =>
        b.stationId === stationId &&
        ['SCHEDULED', 'READY', 'ACTIVE'].includes(b.status) &&
        new Date(b.scheduledEndTime).getTime() > nowMs,
    )
    .sort(
      (a, b) =>
        new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime(),
    );

  const ongoingBooking = stationBookings.find(
    (b) =>
      new Date(b.scheduledStartTime).getTime() <= nowMs &&
      new Date(b.scheduledEndTime).getTime() > nowMs,
  );
  const nextBooking = stationBookings.find(
    (b) => new Date(b.scheduledStartTime).getTime() > nowMs,
  );
  const nextBookingBadge = nextBooking
    ? `Next booking ${formatClockTime12(nextBooking.scheduledStartTime)}`
    : undefined;

  // ── STATE C & D: Active Session (Fixed / Overtime / Open Timer) ───────────
  if (activeSession) {
    const timing = getSessionTiming(activeSession, nowMs);

    if (activeSession.mode === 'OPEN_TIMER' || timing.isOpenTimer) {
      const elapsedClock = formatHHMMSS(timing.elapsedSeconds);
      const split = splitHHMMSS(elapsedClock);
      const startStr = formatClockTime12(timing.actualStartMs);

      return {
        stationId,
        codeLabel,
        name,
        categoryId,
        categoryLabel,
        platform,
        maxPlayers,
        capacityText,
        stateKind: 'active-open',
        statusBadge: 'OPEN TIMER',
        isDarkInset: true,
        insetLeftLabel: 'STARTED AT',
        insetLeftValue: startStr,
        insetLeftSub: timing.isPaused ? 'Paused' : 'Running live',
        digitalMain: split.main,
        digitalSub: split.sub,
        digitalCaption: 'ELAPSED TIME',
        progressTone: 'amber',
        progressRightLabel: 'NO FIXED END',
        insetNote: timing.isPaused
          ? 'Timer is paused. Resume or end manually.'
          : `Occupied until manually ended or ${closeLabel} close.`,
        nextBookingBadge,
        footerHeadline: 'OPEN TIMER RUNNING',
        footerSubline: `Started ${startStr} · Manual end`,
        footerTone: 'charcoal',
        actionKind: 'view-session',
        actionLabel: 'View Session',
        activeSessionId: activeSession.id,
      };
    }

    // Active Fixed Session (on-time or overtime grace)
    const startStr = formatClockTime12(timing.actualStartMs);
    const effEndMs =
      timing.endMs ??
      sessionEffectiveEndMs(activeSession) ??
      timing.actualStartMs + (activeSession.durationMinutes || 60) * 60_000;
    const effEndStr = formatClockTime12(effEndMs);
    const autoEndMs = Math.min(effEndMs + AUTO_END_OVERTIME_SECONDS * 1000, closeMs);
    const nextAvailMs = autoEndMs + INTERNAL_SAFETY_BUFFER_MS;
    const nextAvailStr = formatClockTime12(nextAvailMs);

    if (timing.isOverdue) {
      const graceRemainingSec = Math.max(
        0,
        Math.ceil((autoEndMs - nowMs) / 1000),
      );
      const overdueSec = Math.max(0, timing.visibleOverdueSeconds);
      const gracePct = Math.min(
        100,
        Math.max(4, Math.round((overdueSec / AUTO_END_OVERTIME_SECONDS) * 100)),
      );

      return {
        stationId,
        codeLabel,
        name,
        categoryId,
        categoryLabel,
        platform,
        maxPlayers,
        capacityText,
        stateKind: 'active-overtime',
        statusBadge: 'OVERTIME',
        isDarkInset: true,
        insetLeftLabel: 'ENDED AT',
        insetLeftValue: effEndStr,
        insetLeftSub: `Avail. after ${nextAvailStr}`,
        digitalMain: `+${formatMMSS(overdueSec)}`,
        digitalSub: '',
        digitalCaption: 'OVERTIME ELAPSED',
        progressPct: gracePct,
        progressRightLabel: `${formatMMSS(graceRemainingSec)} grace left`,
        progressTone: 'red',
        insetNote: `Auto-ends after grace period · ${formatMMSS(graceRemainingSec)} left.`,
        nextBookingBadge,
        footerHeadline: `GRACE LEFT · ${formatMMSS(graceRemainingSec)}`,
        footerSubline: `Available after ${nextAvailStr}`,
        footerTone: 'red',
        actionKind: 'view-session',
        actionLabel: 'View Session',
        activeSessionId: activeSession.id,
      };
    }

    // Active Fixed Session counting down
    const remSec = Math.max(0, timing.remainingSeconds ?? Math.ceil((effEndMs - nowMs) / 1000));
    const remClock = formatHHMMSS(remSec);
    const split = splitHHMMSS(remClock);
    const totalSec = Math.max(1, timing.totalProgressSeconds);
    const elapsedSec = Math.max(0, timing.progressElapsedSeconds);
    const progressPct = Math.min(100, Math.max(3, Math.round((elapsedSec / totalSec) * 100)));
    const remMins = Math.max(1, Math.ceil(remSec / 60));

    return {
      stationId,
      codeLabel,
      name,
      categoryId,
      categoryLabel,
      platform,
      maxPlayers,
      capacityText,
      stateKind: 'active-fixed',
      statusBadge: timing.isPaused ? 'PAUSED' : 'ACTIVE',
      isDarkInset: true,
      insetLeftLabel: 'STARTED',
      insetLeftValue: startStr,
      insetRightLabel: 'ENDS AT',
      insetRightValue: effEndStr,
      digitalMain: split.main,
      digitalSub: split.sub,
      digitalCaption: 'TIME REMAINING',
      progressPct,
      progressRightLabel: `-${formatCompactRemaining(remMins)}`,
      progressTone: remMins <= 10 ? 'amber' : 'orange',
      nextBookingBadge,
      footerHeadline: `ENDS AT ${effEndStr}`,
      footerSubline: `${formatDurationHuman(remMins)} remaining`,
      footerTone: remMins <= 10 ? 'amber' : 'orange',
      actionKind: 'view-session',
      actionLabel: 'View Session',
      activeSessionId: activeSession.id,
    };
  }

  // ── STATE E: Reserved / Upcoming Booking Currently Holding the Slot ───────
  if (ongoingBooking) {
    const bStartMs = new Date(ongoingBooking.scheduledStartTime).getTime();
    const bEndMs = new Date(ongoingBooking.scheduledEndTime).getTime();
    const bStartStr = formatClockTime12(bStartMs);
    const bEndStr = formatClockTime12(bEndMs);
    const remMins = Math.max(1, Math.ceil((bEndMs - nowMs) / 60_000));
    const totalMins = Math.max(1, Math.round((bEndMs - bStartMs) / 60_000));
    const elapsedMins = Math.max(0, Math.min(totalMins, Math.round((nowMs - bStartMs) / 60_000)));
    const progressPct = Math.min(100, Math.max(4, Math.round((elapsedMins / totalMins) * 100)));
    const nextAvailStr = formatClockTime12(bEndMs + INTERNAL_SAFETY_BUFFER_MS);
    const bookingStatusLabel =
      ongoingBooking.status === 'READY'
        ? 'Ready'
        : ongoingBooking.status === 'ACTIVE'
        ? 'Reserved Active'
        : 'Scheduled';

    return {
      stationId,
      codeLabel,
      name,
      categoryId,
      categoryLabel,
      platform,
      maxPlayers,
      capacityText,
      stateKind: 'reserved-upcoming',
      statusBadge: 'RESERVED',
      isDarkInset: false,
      insetLeftLabel: 'BOOKED FROM',
      insetLeftValue: bStartStr,
      insetRightLabel: 'UNTIL',
      insetRightValue: bEndStr,
      insetPillLabel: bookingStatusLabel,
      insetPillValue: formatCompactRemaining(totalMins),
      progressPct,
      progressRightLabel: `${formatCompactRemaining(remMins)} left`,
      progressTone: 'amber',
      insetNote: `Reservation slot active · Free after ${nextAvailStr}.`,
      footerHeadline: `UPCOMING BOOKING · ${bStartStr}`,
      footerSubline: `Status: ${bookingStatusLabel} · Ends ${bEndStr}`,
      footerTone: 'amber',
      actionKind: 'view-booking',
      actionLabel: 'View Booking',
      upcomingBookingId: ongoingBooking.id,
    };
  }

  // ── STATE B: Available Now With Upcoming Advanced Booking ─────────────────
  if (nextBooking) {
    const bStartMs = new Date(nextBooking.scheduledStartTime).getTime();
    const bEndMs = new Date(nextBooking.scheduledEndTime).getTime();
    const bStartStr = formatClockTime12(bStartMs);
    const bEndStr = formatClockTime12(bEndMs);
    const usableEndMs = Math.min(bStartMs - INTERNAL_SAFETY_BUFFER_MS, closeMs);
    const usableGapMins = Math.max(0, Math.floor((usableEndMs - nowMs) / 60_000));
    const humanGap = formatDurationHuman(usableGapMins);
    const canStartFixed = usableGapMins >= MIN_FIXED_DURATION_MINUTES;

    if (canStartFixed) {
      const capScaleMins = Math.max(usableGapMins, 180);
      const progressPct = Math.min(100, Math.max(12, Math.round((usableGapMins / capScaleMins) * 100)));

      return {
        stationId,
        codeLabel,
        name,
        categoryId,
        categoryLabel,
        platform,
        maxPlayers,
        capacityText,
        stateKind: 'available-booking-valid',
        statusBadge: 'AVAILABLE NOW',
        isDarkInset: false,
        insetLeftLabel: 'FREE UNTIL',
        insetLeftValue: bStartStr,
        insetLeftSub: 'Starts immediately',
        insetPillLabel: 'PLAY TIME',
        insetPillValue: humanGap,
        insetRightLabel: 'NEXT BOOKING',
        insetRightValue: bStartStr,
        insetRightSub: `Until ${bEndStr}`,
        compactGapLabel: formatStitchGapDuration(usableGapMins),
        progressPct,
        progressRightLabel: `${humanGap} open`,
        progressTone: 'green',
        footerHeadline: `FREE TO PLAY UNTIL ${bStartStr}`,
        footerSubline: `Available play time: ${humanGap}`,
        footerTone: 'green',
        actionKind: 'start-session',
        actionLabel: 'Start Session',
        upcomingBookingId: nextBooking.id,
      };
    }

    // Gap is shorter than the 60-min minimum fixed session duration (or closing limit)
    const minNeededLabel = formatDurationHuman(MIN_FIXED_DURATION_MINUTES);
    const timeUntilPct = Math.min(
      100,
      Math.max(8, Math.round((usableGapMins / MIN_FIXED_DURATION_MINUTES) * 100)),
    );

    return {
      stationId,
      codeLabel,
      name,
      categoryId,
      categoryLabel,
      platform,
      maxPlayers,
      capacityText,
      stateKind: 'available-booking-soon',
      statusBadge: 'STARTING SOON',
      isDarkInset: false,
      insetLeftLabel: 'NEXT BOOKING',
      insetLeftValue: bStartStr,
      insetLeftSub: `Slot until ${bEndStr}`,
      insetPillLabel: 'GAP LEFT',
      insetPillValue: humanGap,
      insetRightLabel: 'MINIMUM',
      insetRightValue: minNeededLabel,
      insetRightSub: 'Buffer applied',
      progressPct: timeUntilPct,
      progressRightLabel: `${humanGap} left`,
      progressTone: 'amber',
      insetNote: 'Insufficient time for a new fixed session before the upcoming booking.',
      footerHeadline: 'BOOKING STARTING SOON',
      footerSubline: `Next booking at ${bStartStr} · View only`,
      footerTone: 'amber',
      actionKind: 'view-booking',
      actionLabel: 'View Booking',
      upcomingBookingId: nextBooking.id,
    };
  }

  // ── STATE A: Available With No Upcoming Booking Today ─────────────────────
  const minsUntilClose = Math.max(0, Math.floor((closeMs - nowMs) / 60_000));
  const canStartBeforeClose = minsUntilClose >= MIN_FIXED_DURATION_MINUTES;

  if (!canStartBeforeClose) {
    return {
      stationId,
      codeLabel,
      name,
      categoryId,
      categoryLabel,
      platform,
      maxPlayers,
      capacityText,
      stateKind: 'available-booking-soon',
      statusBadge: 'CLOSING SOON',
      isDarkInset: false,
      insetLeftLabel: 'TIME LEFT TODAY',
      insetLeftValue: formatDurationHuman(minsUntilClose),
      insetRightLabel: 'CLOSES AT',
      insetRightValue: closeLabel,
      insetNote: 'Insufficient time left before 11:30 PM closing for a fixed session.',
      footerHeadline: `CLOSES AT ${closeLabel}`,
      footerSubline: 'Insufficient time for new fixed session',
      footerTone: 'amber',
      actionKind: 'none',
    };
  }

  return {
    stationId,
    codeLabel,
    name,
    categoryId,
    categoryLabel,
    platform,
    maxPlayers,
    capacityText,
    stateKind: 'available-free',
    statusBadge: 'AVAILABLE NOW',
    isDarkInset: false,
    insetLeftLabel: 'NOW',
    insetLeftValue: formatClockTime12(nowMs),
    insetPillLabel: 'OPEN',
    insetPillValue: formatCompactRemaining(minsUntilClose),
    insetRightLabel: 'UNTIL CLOSE',
    insetRightValue: closeLabel,
    insetNote: 'Free to play · Ready for a new session.',
    footerHeadline: 'FREE TO PLAY',
    footerSubline: 'Ready for a new session',
    footerTone: 'green',
    actionKind: 'start-session',
    actionLabel: 'Start Session',
  };
}

/**
 * Computes exact live floor summary counts from unique physical stations (never double-counted).
 */
export function computeLiveAvailabilitySummary(
  tickets: readonly LiveAvailabilityTicketModel[],
  closed: boolean,
): LiveAvailabilityFloorSummary {
  const total = tickets.length;
  if (closed) {
    return {
      total,
      available: 0,
      active: 0,
      reserved: 0,
      maintenance: 0,
      occupied: total,
      occupancyPct: total > 0 ? 100 : 0,
      isClosed: true,
    };
  }

  let available = 0;
  let active = 0;
  let reserved = 0;
  let maintenance = 0;

  for (const t of tickets) {
    if (
      t.stateKind === 'available-free' ||
      t.stateKind === 'available-booking-valid' ||
      t.stateKind === 'available-booking-soon'
    ) {
      available++;
    } else if (
      t.stateKind === 'active-fixed' ||
      t.stateKind === 'active-overtime' ||
      t.stateKind === 'active-open'
    ) {
      active++;
    } else if (t.stateKind === 'reserved-upcoming') {
      reserved++;
    } else if (t.stateKind === 'maintenance') {
      maintenance++;
    }
  }

  const occupied = Math.max(0, total - available);
  const occupancyPct = total > 0 ? Math.round((occupied / total) * 100) : 0;

  return {
    total,
    available,
    active,
    reserved,
    maintenance,
    occupied,
    occupancyPct,
    isClosed: false,
  };
}

/**
 * Groups evaluated station tickets into the 6 authoritative ordered categories:
 * 32-inch PS4, 50-inch PS4 (50 C PS4), 50-inch PS5, 65-inch PS5, Regular PC, Pro PC.
 */
export function groupTicketsByCategory(
  tickets: readonly LiveAvailabilityTicketModel[],
): LiveAvailabilityCategoryGroup[] {
  const buckets = new Map<NewSessionCategoryId, LiveAvailabilityTicketModel[]>();
  const seen = new Set<string>();

  for (const ticket of tickets) {
    if (seen.has(ticket.stationId)) continue;
    seen.add(ticket.stationId);
    const list = buckets.get(ticket.categoryId) || [];
    list.push(ticket);
    buckets.set(ticket.categoryId, list);
  }

  const groups: LiveAvailabilityCategoryGroup[] = [];
  for (const def of NEW_SESSION_CATEGORY_ORDER) {
    const list = buckets.get(def.id);
    if (!list || list.length === 0) continue;

    // Sort PCs naturally (PC-03..PC-08, PC-01..PC-02) and consoles consistently by ID
    const sorted = [...list].sort((a, b) => a.stationId.localeCompare(b.stationId));
    const freeCount = sorted.filter(
      (t) =>
        t.stateKind === 'available-free' ||
        t.stateKind === 'available-booking-valid' ||
        t.stateKind === 'available-booking-soon',
    ).length;

    groups.push({
      categoryId: def.id,
      heading: def.heading,
      subtitle: formatCategoryGroupSubtitle(sorted[0].maxPlayers, sorted.length),
      platform: def.platform,
      freeCount,
      totalCount: sorted.length,
      tickets: sorted,
    });
  }

  return groups;
}
