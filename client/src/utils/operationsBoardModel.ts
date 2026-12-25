import {
  getPublicSetupName,
  type BookingRecord,
  type GameSession,
  type PhysicalStationInfo,
} from '@rd-dashboard/shared';
import {
  MIN_FIXED_DURATION_MINUTES,
  SETUP_CAPACITY_REGISTRY,
  SHORT_GAP_MIN_MINUTES,
  SHORT_GAP_PREP_BUFFER_MINUTES,
  SHORT_GAP_PREP_BUFFER_MS,
  sessionEffectiveEndMs,
  type SetupCapacityRule,
} from './availabilityEngine.ts';
import {
  NEW_SESSION_CATEGORY_ORDER,
  resolveNewSessionCategoryId,
  type NewSessionCategoryId,
} from './newSessionGroupsModel.ts';
import {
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

const INDIA_TIME_ZONE = 'Asia/Kolkata';

export type OperationsBoardMode = 'live' | 'before-open';

export type OperationsStationState =
  | 'live'
  | 'paused'
  | 'overdue'
  | 'booked'
  | 'open'
  | 'maintenance'
  | 'closed';

export type OperationsCardThemeKey = 'live' | 'open' | 'booked' | 'closed';

export type OperationsSpineNodeState =
  | 'past'
  | 'now'
  | 'gap-tiny'
  | 'gap-short'
  | 'booked'
  | 'free'
  | 'maintenance'
  | 'end';

export interface OperationsBookingPrefill {
  stationId: string;
  dateStr: string;
  startIso: string;
  durationMinutes: number;
}

export interface OperationsBookableSlot {
  id: string;
  label: string;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  isShortGap: boolean;
  prefill: OperationsBookingPrefill;
}

export interface OperationsSpineNode {
  id: string;
  time: string;
  dur: string;
  title: string;
  sub: string;
  state: OperationsSpineNodeState;
  badge?: string;
  startMs?: number;
  endMs?: number;
  durationMinutes?: number;
  bookingId?: string;
  sessionId?: string;
  prefill?: OperationsBookingPrefill;
}

export interface OperationsQuickAction {
  kind: 'view-session' | 'start-session' | 'book-slot' | 'none';
  label: string;
  stationId: string;
  sessionId?: string;
  bookingId?: string;
  prefill?: OperationsBookingPrefill;
}

export interface OperationsTimelineScreenModel {
  headerKicker: string;
  stationDisplayName: string;
  stationSpec: string;
  heroTitle: string;
  heroSub: string;
  heroTimerValue: string;
  heroTimerLabel: string;
  heroTone: OperationsStationState;
  statNextGap: string;
  statFreeLeft: string;
  statBookings: string;
  windowBadge: string;
  spineNodes: OperationsSpineNode[];
  bookableSlots: OperationsBookableSlot[];
  primaryAction: OperationsQuickAction;
  hasLiveSession: boolean;
  isOpenTimer: boolean;
  canExtend: boolean;
  canTogglePause: boolean;
  canEditFood: boolean;
  canEditPlayers: boolean;
  canTransfer: boolean;
  canEditStartTime: boolean;
  canEndSession: boolean;
  canStartSession: boolean;
  canBookSlot: boolean;
  isPaused: boolean;
  foodCount: number;
  playerCount?: number;
  sessionId?: string;
  nextBookingId?: string;
}

export interface OperationsStationCardModel {
  stationId: string;
  displayName: string;
  shortPillLabel: string;
  categoryId: NewSessionCategoryId;
  categoryHeading: string;
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
  state: OperationsStationState;
  themeKey: OperationsCardThemeKey;
  statusCode: string;
  startValue: string;
  endValue: string;
  startLabel: string;
  endLabel: string;
  insetTop: string;
  insetMid: string;
  insetBot: string;
  progressPercent: number;
  durationBadge: string;
  isMaintenance: boolean;
  isBeforeOpening: boolean;
  activeSession?: GameSession;
  nextBooking: BookingRecord | null;
  todayBookings: BookingRecord[];
  timelineScreen: OperationsTimelineScreenModel;
}

export interface OperationsCategoryGroupModel {
  categoryId: NewSessionCategoryId;
  heading: string;
  subtitle: string;
  countLabel: string;
  stations: OperationsStationCardModel[];
}

export interface OperationsFloorSummary {
  weekdayLabel: string;
  dateNumeric: string;
  monthUpper: string;
  currentTimeLabel: string;
  todayDateIso: string;
  totalCount: number;
  freeCount: number;
  liveCount: number;
  bookedCount: number;
  maintenanceCount: number;
  isActuallyClosed: boolean;
  effectiveMode: OperationsBoardMode;
}

export interface OperationsCategoryTabOption {
  id: 'ALL' | NewSessionCategoryId;
  label: string;
  count: number;
}

export interface OperationsBoardSnapshot {
  summary: OperationsFloorSummary;
  categoryTabs: OperationsCategoryTabOption[];
  groups: OperationsCategoryGroupModel[];
  stations: OperationsStationCardModel[];
}

export const OPERATIONS_CATEGORY_META: Record<
  NewSessionCategoryId,
  { tabName: string; sectionLabel: string }
> = {
  '32_ps4': { tabName: '32" PS4', sectionLabel: '32" PS4 · Max 1P' },
  '50_ps4': { tabName: '50" PS4', sectionLabel: '50" PS4 · Max 2P' },
  '50_ps5': { tabName: '50" PS5', sectionLabel: '50" PS5 · Max 2P' },
  '65_ps5': { tabName: '65" PS5', sectionLabel: '65" PS5 · Max 4P' },
  pc_pro: { tabName: 'Pro PC', sectionLabel: 'Pro PC · Max 1P' },
  pc_reg: { tabName: 'Reg PC', sectionLabel: 'Reg PC · Max 1P' },
};

// Preserve existing 6-category Stitch tabs order from OperationsBoard.html
export const OPERATIONS_CATEGORY_ORDER: readonly NewSessionCategoryId[] = [
  '32_ps4',
  '50_ps4',
  '50_ps5',
  '65_ps5',
  'pc_pro',
  'pc_reg',
];

function formatCompactDurationUpper(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h <= 0) return `${m}M`;
  if (m === 0) return `${h}H 00M`;
  return `${h}H ${String(m).padStart(2, '0')}M`;
}

function formatCompactDurationLower(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h <= 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function formatHeroTimerDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}

export function getIndiaDateParts(nowMs: number): {
  todayDateIso: string;
  weekdayLabel: string;
  dateNumeric: string;
  monthUpper: string;
} {
  const date = new Date(nowMs);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
  }).formatToParts(date);
  const read = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const day = read('day');
  const month = read('month');
  const year = read('year');
  const weekdayLabel = read('weekday') || 'Today';
  const monthShort = new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    month: 'short',
  })
    .format(date)
    .toUpperCase();

  return {
    todayDateIso: `${year}-${month}-${day}`,
    weekdayLabel,
    dateNumeric: `${day}.${month}`,
    monthUpper: monthShort,
  };
}

export function formatShortPillLabel(setup: Pick<SetupCapacityRule, 'id' | 'name'>): string {
  const upper = setup.name.trim().toUpperCase();
  if (upper.startsWith('PRO PC ')) {
    return `PRO ${upper.slice('PRO PC '.length).trim()}`;
  }
  if (upper.startsWith('PC ')) {
    return `PC ${upper.slice('PC '.length).trim()}`;
  }
  return upper.replace(/\s+(PS4|PS5)$/i, '').trim();
}

function formatSessionModeLabel(session: GameSession): string {
  if (session.mode === 'OPEN_TIMER') return 'Open Timer';
  if (session.bookingId) return 'Adv. Booking';
  return 'Fixed Timer';
}

function clampDurationForBooking(minutes: number): number {
  const floored = Math.floor(Math.max(0, minutes));
  if (floored < SHORT_GAP_MIN_MINUTES) return 0;
  if (floored >= MIN_FIXED_DURATION_MINUTES) {
    // Prefer largest standard 30-min block up to 300m when >= 60m, or exact gap if non-standard short gap
    const clamped = Math.min(300, floored);
    const std30 = Math.floor(clamped / 30) * 30;
    return std30 >= MIN_FIXED_DURATION_MINUTES ? std30 : clamped;
  }
  return floored;
}

function buildBookingPrefill(
  stationId: string,
  todayDateIso: string,
  startMs: number,
  maxMinutes: number,
): OperationsBookingPrefill | undefined {
  const durationMinutes = clampDurationForBooking(maxMinutes);
  if (durationMinutes < SHORT_GAP_MIN_MINUTES) return undefined;
  return {
    stationId,
    dateStr: todayDateIso,
    startIso: new Date(startMs).toISOString(),
    durationMinutes,
  };
}

function buildSegmentedTimeWindows(
  startMs: number,
  endMs: number,
  segmentMinutes = 120,
): Array<{ startMs: number; endMs: number }> {
  const result: Array<{ startMs: number; endMs: number }> = [];
  if (endMs <= startMs) return result;

  const totalMins = Math.floor((endMs - startMs) / 60_000);
  if (totalMins <= segmentMinutes + 30) {
    return [{ startMs, endMs }];
  }

  let cursor = startMs;
  const stepMs = segmentMinutes * 60_000;
  // Align first split to a clean half-hour / 2-hour visual rhythm from 10:00 AM
  while (cursor < endMs) {
    const remainingMins = Math.floor((endMs - cursor) / 60_000);
    if (remainingMins <= segmentMinutes + 30) {
      result.push({ startMs: cursor, endMs });
      break;
    }
    const nextHourBoundary = Math.ceil((cursor + 1) / (60 * 60_000)) * (60 * 60_000);
    const candidate =
      nextHourBoundary > cursor && (nextHourBoundary - cursor) / 60_000 >= 45
        ? Math.min(endMs, nextHourBoundary + 60 * 60_000)
        : Math.min(endMs, cursor + stepMs);
    const nextEnd = Math.min(endMs, candidate);
    if (Math.floor((endMs - nextEnd) / 60_000) < 30) {
      result.push({ startMs: cursor, endMs });
      break;
    }
    result.push({ startMs: cursor, endMs: nextEnd });
    cursor = nextEnd;
  }

  return result;
}

function getDayPeriodLabel(startMs: number): string {
  const hourStr = new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    hour: 'numeric',
    hour12: false,
  }).format(new Date(startMs));
  const hour = Number(hourStr);
  if (hour < 12) return 'Morning Hours';
  if (hour < 16) return 'Afternoon Hours';
  if (hour < 20) return 'Evening Hours';
  return 'Late Evening Hours';
}

function buildStationTimelineAndSlots(params: {
  station: SetupCapacityRule;
  todayDateIso: string;
  openMs: number;
  closeMs: number;
  nowMs: number;
  isMaintenance: boolean;
  isBeforeOpening: boolean;
  activeSession?: GameSession;
  todayBookings: BookingRecord[];
}): {
  spineNodes: OperationsSpineNode[];
  bookableSlots: OperationsBookableSlot[];
  freeMinutesLeft: number;
  nextGapText: string;
} {
  const {
    station,
    todayDateIso,
    openMs,
    closeMs,
    nowMs,
    isMaintenance,
    isBeforeOpening,
    activeSession,
    todayBookings,
  } = params;

  const nodes: OperationsSpineNode[] = [];
  const bookableSlots: OperationsBookableSlot[] = [];

  // Always anchor top of schedule at Shop Open (10:00 AM)
  nodes.push({
    id: `${station.id}-open-anchor`,
    time: 'From 10:00 AM',
    dur: 'Open',
    title: 'Shop Opens',
    sub: isBeforeOpening
      ? 'From 10:00 AM · Setup opens for morning walk-ins & bookings'
      : 'From 10:00 AM · Daily floor schedule starts',
    state: 'past',
    startMs: openMs,
  });

  if (isMaintenance) {
    const maintFrom = isBeforeOpening ? '10:00 AM' : formatClockTime12(nowMs);
    nodes.push({
      id: `${station.id}-maint`,
      time: `From ${maintFrom}`,
      dur: 'Hold',
      title: 'Under Maintenance',
      sub: `From ${maintFrom} to 11:30 PM · Temporarily unavailable for play`,
      state: 'maintenance',
      badge: 'Offline',
    });
    nodes.push({
      id: `${station.id}-end`,
      time: 'Until 11:30 PM',
      dur: 'Close',
      title: 'Shop Closes',
      sub: 'From 10:00 AM to 11:30 PM · End of daily hours',
      state: 'end',
      endMs: closeMs,
    });
    return {
      spineNodes: nodes,
      bookableSlots: [],
      freeMinutesLeft: 0,
      nextGapText: 'Offline',
    };
  }

  if (isBeforeOpening) {
    nodes.push({
      id: `${station.id}-preopen`,
      time: 'Before 10:00 AM',
      dur: 'Closed',
      title: 'Currently Closed',
      sub: 'Lounge opens from 10:00 AM to 11:30 PM',
      state: 'past',
      badge: 'Pre-Open',
    });
  }

  let cursorMs = isBeforeOpening ? openMs : Math.max(openMs, Math.min(closeMs, nowMs));

  if (!isBeforeOpening && nowMs > openMs) {
    const morningStart = openMs;
    const activeStartMs = activeSession
      ? Math.max(openMs, new Date(activeSession.actualStartTime || activeSession.startTime).getTime())
      : null;
    const pastEndMs = activeStartMs !== null ? Math.min(nowMs, activeStartMs) : Math.min(nowMs, closeMs);
    const pastMins = Math.floor((pastEndMs - morningStart) / 60_000);
    if (pastMins > 0) {
      const pastWindows = buildSegmentedTimeWindows(morningStart, pastEndMs, 120);
      for (const seg of pastWindows) {
        const segMins = Math.max(1, Math.floor((seg.endMs - seg.startMs) / 60_000));
        const fromStr = formatClockTime12(seg.startMs);
        const toStr = formatClockTime12(seg.endMs);
        nodes.push({
          id: `${station.id}-past-${seg.startMs}`,
          time: `From ${fromStr}`,
          dur: formatCompactDurationLower(segMins),
          title: getDayPeriodLabel(seg.startMs),
          sub: `From ${fromStr} to ${toStr} · Completed earlier today`,
          state: 'past',
          startMs: seg.startMs,
          endMs: seg.endMs,
          durationMinutes: segMins,
        });
      }
    }
  }

  let activeEndMs: number | null = null;
  if (activeSession) {
    const timing = getSessionTiming(activeSession, nowMs);
    const startMs = Math.max(openMs, new Date(activeSession.actualStartTime || activeSession.startTime).getTime());
    const rawPlannedEnd = sessionEffectiveEndMs(activeSession);
    const sessionRangeEnd = timing.isOpenTimer
      ? closeMs
      : Math.min(closeMs, Math.max(nowMs, rawPlannedEnd ?? nowMs));
    const totalMins = timing.isOpenTimer
      ? Math.max(1, Math.round(timing.elapsedSeconds / 60))
      : Math.max(1, Math.round((sessionRangeEnd - startMs) / 60_000));
    const fromStr = formatClockTime12(startMs);
    const toStr = timing.isOpenTimer ? 'Open Ended' : formatClockTime12(sessionRangeEnd);

    const badge = timing.isOverdue
      ? 'Overtime'
      : timing.isPaused
        ? 'Paused'
        : 'Live';

    nodes.push({
      id: `${station.id}-now-session`,
      time: `From ${fromStr}`,
      dur: timing.isOpenTimer ? 'Open' : formatCompactDurationLower(totalMins),
      title: `${activeSession.customerName || 'Walk-in Guest'} · ${activeSession.playerCount}P`,
      sub: timing.isOpenTimer
        ? `From ${fromStr} · Running ${formatHHMMSS(timing.elapsedSeconds)}`
        : `From ${fromStr} to ${toStr} · ${
            timing.isOverdue
              ? `+${formatMMSS(timing.visibleOverdueSeconds)} over`
              : `${formatDurationHuman(Math.ceil((timing.remainingSeconds ?? 0) / 60))} left`
          }`,
      state: 'now',
      badge,
      startMs,
      endMs: timing.isOpenTimer ? undefined : sessionRangeEnd,
      sessionId: activeSession.id,
    });

    activeEndMs = timing.isOpenTimer ? closeMs : sessionRangeEnd;
    cursorMs = Math.max(cursorMs, activeEndMs);
  }

  // Filter future / remaining bookings starting or ending after cursor
  const futureBookings = todayBookings.filter((b) => {
    const bEnd = new Date(b.scheduledEndTime).getTime();
    return bEnd > cursorMs && new Date(b.scheduledStartTime).getTime() < closeMs;
  });

  let freeMinutesLeft = 0;
  let firstNextGapMs: number | null = null;

  const pushFreeOrGap = (gapStartMs: number, gapEndMs: number, precedesBooking: boolean) => {
    const rawGapMins = Math.floor((gapEndMs - gapStartMs) / 60_000);
    if (rawGapMins <= 0) return;

    if (precedesBooking) {
      // Reserve 5-min preparation buffer strictly before upcoming booking
      const prepStartMs = Math.max(gapStartMs, gapEndMs - SHORT_GAP_PREP_BUFFER_MS);
      const bookableEndMs = prepStartMs;
      const bookableMins = Math.floor((bookableEndMs - gapStartMs) / 60_000);

      if (bookableMins >= SHORT_GAP_MIN_MINUTES) {
        freeMinutesLeft += bookableMins;
        if (firstNextGapMs === null) firstNextGapMs = gapStartMs;
        const isShortGap = bookableMins < 30;
        const prefill = buildBookingPrefill(station.id, todayDateIso, gapStartMs, bookableMins);
        if (prefill) {
          bookableSlots.push({
            id: `${station.id}-slot-${gapStartMs}`,
            label: `${formatClockTime12(gapStartMs)} – ${formatClockTime12(bookableEndMs)}`,
            startMs: gapStartMs,
            endMs: bookableEndMs,
            durationMinutes: bookableMins,
            isShortGap,
            prefill,
          });
        }

        const windows = isShortGap
          ? [{ startMs: gapStartMs, endMs: bookableEndMs }]
          : buildSegmentedTimeWindows(gapStartMs, bookableEndMs, 120);

        windows.forEach((seg, idx) => {
          const segMins = Math.max(1, Math.floor((seg.endMs - seg.startMs) / 60_000));
          const segRemainingMins = Math.max(1, Math.floor((bookableEndMs - seg.startMs) / 60_000));
          const segPrefill = buildBookingPrefill(station.id, todayDateIso, seg.startMs, segRemainingMins) ?? prefill;
          const isCurrentOpen =
            idx === 0 &&
            !activeSession &&
            !isBeforeOpening &&
            seg.startMs <= nowMs + 60_000 &&
            nodes.every((n) => n.state !== 'now');
          const fromStr = formatClockTime12(seg.startMs);
          const toStr = formatClockTime12(seg.endMs);

          nodes.push({
            id: `${station.id}-open-${seg.startMs}`,
            time: `From ${fromStr}`,
            dur: formatCompactDurationLower(segMins),
            title: isShortGap
              ? 'Short Open Slot'
              : isCurrentOpen
                ? 'Available Now'
                : 'Open Window',
            sub: `From ${fromStr} to ${toStr} · ${
              isShortGap ? 'Quick slot before next booking' : 'Ready for walk-ins or booking'
            }`,
            state: isShortGap ? 'gap-short' : isCurrentOpen ? 'now' : 'free',
            badge: isShortGap ? `${bookableMins}m Gap` : isCurrentOpen ? 'Available' : 'Open',
            startMs: seg.startMs,
            endMs: seg.endMs,
            durationMinutes: segMins,
            prefill: segPrefill,
          });
        });
      }

      const prepMins = Math.floor((gapEndMs - prepStartMs) / 60_000);
      if (prepMins > 0) {
        const fromStr = formatClockTime12(prepStartMs);
        const toStr = formatClockTime12(gapEndMs);
        nodes.push({
          id: `${station.id}-prep-${prepStartMs}`,
          time: `From ${fromStr}`,
          dur: `${prepMins}m`,
          title: '5-Min Setup Break',
          sub: `From ${fromStr} to ${toStr} · Prep & controller reset`,
          state: 'gap-tiny',
          badge: `${prepMins}m Break`,
          startMs: prepStartMs,
          endMs: gapEndMs,
          durationMinutes: prepMins,
        });
      }
      return;
    }

    // Trailing free window until closing (keep single full prefill + expand visual windows down to 11:30 PM)
    freeMinutesLeft += rawGapMins;
    if (firstNextGapMs === null) firstNextGapMs = gapStartMs;
    const prefill = buildBookingPrefill(station.id, todayDateIso, gapStartMs, rawGapMins);
    if (prefill) {
      bookableSlots.push({
        id: `${station.id}-slot-${gapStartMs}`,
        label: `${formatClockTime12(gapStartMs)} – ${formatClockTime12(gapEndMs)}`,
        startMs: gapStartMs,
        endMs: gapEndMs,
        durationMinutes: rawGapMins,
        isShortGap: false,
        prefill,
      });
    }

    const freeWindows = buildSegmentedTimeWindows(gapStartMs, gapEndMs, 120);
    freeWindows.forEach((seg, idx) => {
      const segMins = Math.max(1, Math.floor((seg.endMs - seg.startMs) / 60_000));
      const remainingToCloseMins = Math.max(1, Math.floor((gapEndMs - seg.startMs) / 60_000));
      const segPrefill = buildBookingPrefill(station.id, todayDateIso, seg.startMs, remainingToCloseMins) ?? prefill;
      const isCurrentFreeAnchor =
        idx === 0 &&
        !activeSession &&
        !isBeforeOpening &&
        seg.startMs <= nowMs + 60_000 &&
        nodes.every((n) => n.state !== 'now');
      const isFinalUntilClose = idx === freeWindows.length - 1;
      const fromStr = formatClockTime12(seg.startMs);
      const toStr = formatClockTime12(seg.endMs);

      nodes.push({
        id: `${station.id}-open-${seg.startMs}`,
        time: `From ${fromStr}`,
        dur: formatCompactDurationLower(segMins),
        title: isCurrentFreeAnchor
          ? 'Available Now'
          : isFinalUntilClose
            ? 'Open Until Closing'
            : getDayPeriodLabel(seg.startMs),
        sub: `From ${fromStr} to ${toStr} · Available to play or book`,
        state: isCurrentFreeAnchor ? 'now' : 'free',
        badge: isCurrentFreeAnchor ? 'Available' : 'Open',
        startMs: seg.startMs,
        endMs: seg.endMs,
        durationMinutes: segMins,
        prefill: segPrefill,
      });
    });
  };

  for (const booking of futureBookings) {
    const bStart = Math.max(openMs, new Date(booking.scheduledStartTime).getTime());
    const bEnd = Math.min(closeMs, new Date(booking.scheduledEndTime).getTime());
    if (bStart > cursorMs) {
      pushFreeOrGap(cursorMs, bStart, true);
    }
    const effectiveStart = Math.max(cursorMs, bStart);
    const bMins = Math.max(1, Math.round((bEnd - effectiveStart) / 60_000));
    const fromStr = formatClockTime12(bStart);
    const toStr = formatClockTime12(bEnd);
    nodes.push({
      id: `${station.id}-bk-${booking.id}`,
      time: `From ${fromStr}`,
      dur: formatCompactDurationLower(bMins),
      title: `${booking.customerName || 'Reserved Booking'}`,
      sub: `From ${fromStr} to ${toStr} · ${booking.playerCount} Players · Booked`,
      state: 'booked',
      badge: `${booking.playerCount}P Booked`,
      startMs: bStart,
      endMs: bEnd,
      bookingId: booking.id,
    });
    if (bEnd > cursorMs) cursorMs = bEnd;
  }

  if (closeMs > cursorMs) {
    pushFreeOrGap(cursorMs, closeMs, false);
  }

  nodes.push({
    id: `${station.id}-close`,
    time: 'Until 11:30 PM',
    dur: 'Close',
    title: 'Shop Closes',
    sub: 'From 10:00 AM to 11:30 PM · 13h 30m full day',
    state: 'end',
    endMs: closeMs,
  });

  const nextGapText =
    firstNextGapMs === null
      ? 'Full'
      : isBeforeOpening
        ? formatClockTime12(firstNextGapMs)
        : !activeSession && firstNextGapMs <= nowMs + 60_000
          ? 'Right Now'
          : formatClockTime12(firstNextGapMs);

  return {
    spineNodes: nodes,
    bookableSlots,
    freeMinutesLeft,
    nextGapText,
  };
}

export function buildOperationsStationModel(params: {
  station: SetupCapacityRule;
  stationMeta?: PhysicalStationInfo;
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  nowMs: number;
  boardMode: OperationsBoardMode;
}): OperationsStationCardModel {
  const { station, stationMeta, sessions, bookings, nowMs, boardMode } = params;
  const displayName = getPublicSetupName(station.id, station.name);
  const categoryId = resolveNewSessionCategoryId(station, stationMeta);
  const categoryDef = NEW_SESSION_CATEGORY_ORDER.find((c) => c.id === categoryId);
  const categoryHeading = categoryDef?.heading || station.category;

  const { openTime, closeTime } = getOperatingDayLimits(nowMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();
  const { todayDateIso } = getIndiaDateParts(nowMs);
  const isBeforeOpening = boardMode === 'before-open' || nowMs < openMs;
  const isMaintenance = stationMeta?.status === 'maintenance';

  const activeSession =
    isBeforeOpening
      ? undefined
      : sessions.find(
          (s) =>
            s.stationId === station.id &&
            (s.status === 'active' || s.status === 'paused') &&
            isSessionActiveInOperatingDay(s, nowMs),
        );

  const todayBookings = bookings
    .filter((b) => {
      if (b.stationId !== station.id) return false;
      if (b.status !== 'SCHEDULED' && b.status !== 'READY') return false;
      const bStart = new Date(b.scheduledStartTime).getTime();
      const bEnd = new Date(b.scheduledEndTime).getTime();
      return Number.isFinite(bStart) && Number.isFinite(bEnd) && bStart >= openMs && bStart < closeMs && bEnd > openMs;
    })
    .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime());

  const nextBooking =
    todayBookings.find((b) => new Date(b.scheduledEndTime).getTime() > (isBeforeOpening ? openMs : nowMs)) ?? null;

  const timelineInfo = buildStationTimelineAndSlots({
    station,
    todayDateIso,
    openMs,
    closeMs,
    nowMs,
    isMaintenance,
    isBeforeOpening,
    activeSession,
    todayBookings,
  });

  const maxPStr = `${station.maxPlayers}P Max`;
  const stationSpec = `${OPERATIONS_CATEGORY_META[categoryId].tabName} · ${maxPStr}`;
  const shortPillLabel = formatShortPillLabel(station);

  // Derive board state, card fields (with setup name shown ONLY ONCE on card!), popup model, and Screen 2 hero
  let state: OperationsStationState = 'open';
  let themeKey: OperationsCardThemeKey = 'open';
  let statusCode = 'FREE';
  let startValue = formatClockTime12(isBeforeOpening ? openMs : nowMs);
  let endValue = '11:30 PM';
  let insetTop = 'FREE NOW';
  let insetMid = 'Walk-In Ready';
  let insetBot = 'READY TO PLAY';
  let progressPercent = 66;
  let durationBadge = formatCompactDurationUpper(Math.max(0, (closeMs - (isBeforeOpening ? openMs : nowMs)) / 60_000));

  let heroTitle = '';
  let heroSub = '';
  let heroTimerValue = '';
  let heroTimerLabel = '';
  let primaryAction: OperationsQuickAction;
  let canStartSession = false;

  if (isMaintenance) {
    state = 'maintenance';
    themeKey = 'closed';
    statusCode = 'MAINT';
    startValue = 'HOLD';
    endValue = 'OFFLINE';
    insetTop = 'OUT OF SERVICE';
    insetMid = 'Maintenance Mode';
    insetBot = 'UNAVAILABLE';
    progressPercent = 32;
    durationBadge = 'HOLD';

    heroTitle = 'Maintenance Hold';
    heroSub = 'Station out of service on floor';
    heroTimerValue = 'HOLD';
    heroTimerLabel = 'OFFLINE';
    primaryAction = { kind: 'none', label: 'Out of Service', stationId: station.id };
  } else if (isBeforeOpening) {
    state = 'closed';
    themeKey = 'closed';
    statusCode = '10A';
    startValue = '10:00 AM';
    endValue = nextBooking ? formatClockTime12(nextBooking.scheduledStartTime) : '11:30 PM';
    const openWindowMins = Math.max(0, Math.round(((nextBooking ? new Date(nextBooking.scheduledStartTime).getTime() : closeMs) - openMs) / 60_000));
    insetTop = 'OPENS 10:00 AM';
    insetMid = nextBooking
      ? `${nextBooking.customerName || 'Booked'} · ${nextBooking.playerCount}P`
      : 'Pre-Opening Floor';
    insetBot = nextBooking ? `FIRST BOOKING ${formatClockTime12(nextBooking.scheduledStartTime)}` : '13H 30M WINDOW';
    progressPercent = 42;
    durationBadge = formatCompactDurationUpper(openWindowMins);

    const openPrefill = buildBookingPrefill(station.id, todayDateIso, openMs, Math.max(60, openWindowMins - (nextBooking ? SHORT_GAP_PREP_BUFFER_MINUTES : 0)));
    primaryAction = {
      kind: 'book-slot',
      label: 'Pre-Book Opening (10:00 AM)',
      stationId: station.id,
      prefill: openPrefill,
    };
    heroTitle = 'Shop Closed · Opens 10 AM';
    heroSub = nextBooking
      ? `First booking ${formatClockTime12(nextBooking.scheduledStartTime)}`
      : '10:00 AM – 11:30 PM Window';
    heroTimerValue = formatHeroTimerDuration(timelineInfo.freeMinutesLeft);
    heroTimerLabel = 'FREE ON OPEN';
  } else if (activeSession) {
    const timing = getSessionTiming(activeSession, nowMs);
    const startIso = activeSession.actualStartTime || activeSession.startTime;
    const endIso = activeSession.currentEndTime || activeSession.endTime;
    const startMs = new Date(startIso).getTime();
    const plannedEndMs = sessionEffectiveEndMs(activeSession);
    const modeLabel = formatSessionModeLabel(activeSession);
    const customerLabel = `${activeSession.playerCount}P · ${activeSession.customerName || 'Walk-in Guest'}`;

    if (timing.isOverdue) {
      state = 'overdue';
      themeKey = 'booked';
      statusCode = 'OVER';
    } else if (timing.isPaused) {
      state = 'paused';
      themeKey = 'booked';
      statusCode = 'PAUSE';
    } else {
      state = 'live';
      themeKey = 'live';
      statusCode = 'LIVE';
    }

    startValue = formatClockTime12(startIso);
    endValue = timing.isOpenTimer ? 'OPEN' : formatClockTime12(endIso);
    progressPercent = timing.isOpenTimer
      ? Math.min(92, Math.max(18, (timing.elapsedSeconds / 14400) * 100))
      : Math.min(100, Math.max(8, (timing.progressElapsedSeconds / Math.max(1, timing.totalProgressSeconds)) * 100));

    const remainingMins = timing.isOpenTimer
      ? null
      : Math.max(0, Math.ceil((timing.remainingSeconds ?? 0) / 60));
    durationBadge = timing.isOpenTimer
      ? formatHHMMSS(timing.elapsedSeconds)
      : timing.isOverdue
        ? `+${formatMMSS(timing.visibleOverdueSeconds)}`
        : formatCompactDurationUpper(Math.max(1, Math.round(((plannedEndMs ?? nowMs) - startMs) / 60_000)));

    insetTop = timing.isOpenTimer
      ? 'OPEN TIMER'
      : timing.isOverdue
        ? 'TIME OVER'
        : `FREE ${endValue}`;
    insetMid = customerLabel;
    insetBot = timing.isOpenTimer
      ? `ELAPSED ${formatHHMMSS(timing.elapsedSeconds)}`
      : timing.isPaused
        ? `PAUSED · ${formatCompactDurationUpper(remainingMins ?? 0)} LEFT`
        : timing.isOverdue
          ? `+${formatMMSS(timing.visibleOverdueSeconds)} OVERTIME`
          : `${formatCompactDurationUpper(remainingMins ?? 0)} LEFT`;

    primaryAction = {
      kind: 'view-session',
      label: 'Manage Session',
      stationId: station.id,
      sessionId: activeSession.id,
    };

    heroTitle = `${activeSession.playerCount}P ${timing.isPaused ? 'Paused' : timing.isOverdue ? 'Overdue' : 'Active'} · ${modeLabel}`;
    heroSub = `${activeSession.customerName || 'Walk-in Guest'} · ${startValue} – ${endValue}`;
    heroTimerValue = timing.isOpenTimer
      ? formatHHMMSS(timing.elapsedSeconds)
      : timing.isOverdue
        ? `+${formatMMSS(timing.visibleOverdueSeconds)}`
        : formatHeroTimerDuration(remainingMins ?? 0);
    heroTimerLabel = timing.isOpenTimer
      ? 'ELAPSED'
      : timing.isOverdue
        ? 'OVERTIME'
        : timing.isPaused
          ? 'PAUSED'
          : 'REMAINING';
  } else if (nextBooking) {
    // Free right now, with an upcoming booking today
    const bStartMs = new Date(nextBooking.scheduledStartTime).getTime();
    const bEndMs = new Date(nextBooking.scheduledEndTime).getTime();
    const untilStartMins = Math.max(0, Math.floor((bStartMs - nowMs) / 60_000));
    const safeGapBeforeBooking = Math.max(0, untilStartMins - SHORT_GAP_PREP_BUFFER_MINUTES);
    const isDueSoon = untilStartMins <= 30;

    state = 'booked';
    themeKey = 'booked';
    statusCode = untilStartMins <= 0 ? 'DUE' : 'NEXT';
    startValue = formatClockTime12(bStartMs);
    endValue = formatClockTime12(bEndMs);
    const bookingDurMins = Math.max(30, Math.round((bEndMs - bStartMs) / 60_000));
    durationBadge = formatCompactDurationUpper(bookingDurMins);
    progressPercent = Math.min(82, Math.max(24, isDueSoon ? 72 : 46));

    insetTop = untilStartMins <= 0 ? 'BOOKING DUE' : `FREE ${formatCompactDurationUpper(safeGapBeforeBooking)}`;
    insetMid = `${nextBooking.customerName || 'Booked'} · ${nextBooking.playerCount}P`;
    insetBot = untilStartMins <= 0 ? 'READY TO CHECK IN' : `BOOKED ${startValue}`;

    const preGapPrefill =
      safeGapBeforeBooking >= SHORT_GAP_MIN_MINUTES
        ? buildBookingPrefill(station.id, todayDateIso, nowMs, safeGapBeforeBooking)
        : timelineInfo.bookableSlots[0]?.prefill;

    canStartSession = safeGapBeforeBooking >= SHORT_GAP_MIN_MINUTES;
    primaryAction = canStartSession
      ? {
          kind: 'start-session',
          label: `Start Session (${safeGapBeforeBooking}m)`,
          stationId: station.id,
        }
      : {
          kind: 'book-slot',
          label: `Book Slot (${formatClockTime12(timelineInfo.bookableSlots[0]?.startMs ?? bEndMs)})`,
          stationId: station.id,
          bookingId: nextBooking.id,
          prefill: preGapPrefill,
        };

    heroTitle =
      safeGapBeforeBooking >= SHORT_GAP_MIN_MINUTES
        ? `${formatDurationHuman(safeGapBeforeBooking)} Window Before Booking`
        : untilStartMins <= 0
          ? 'Booking Due · Check In Now'
          : `Next Booking in ${untilStartMins}m`;
    heroSub = `Free until ${formatClockTime12(Math.max(nowMs, bStartMs - SHORT_GAP_PREP_BUFFER_MS))} · ${nextBooking.customerName || 'Reservation'} at ${startValue}`;
    heroTimerValue = formatHeroTimerDuration(safeGapBeforeBooking);
    heroTimerLabel = untilStartMins <= 0 ? 'BOOKING DUE' : 'FREE NOW';
  } else {
    // Completely Open until 11:30 PM
    const openMins = Math.max(0, Math.floor((closeMs - nowMs) / 60_000));
    state = 'open';
    themeKey = 'open';
    statusCode = 'FREE';
    startValue = formatClockTime12(nowMs);
    endValue = '11:30 PM';
    durationBadge = formatCompactDurationUpper(openMins);
    progressPercent = 68;
    insetTop = 'FREE NOW';
    insetMid = 'Walk-In Ready';
    insetBot = `${maxPStr.toUpperCase()} · UNTIL 11:30 PM`;

    canStartSession = true;
    primaryAction = {
      kind: 'start-session',
      label: 'Start Session',
      stationId: station.id,
    };

    heroTitle = 'Available Now · Ready to Play';
    heroSub = `Open until 11:30 PM · ${maxPStr}`;
    heroTimerValue = formatHeroTimerDuration(openMins);
    heroTimerLabel = 'Free Until Close';
  }

  const hasLiveSession = Boolean(activeSession);
  const isOpenTimer = Boolean(activeSession && activeSession.mode === 'OPEN_TIMER');
  const foodCount = Array.isArray(activeSession?.foodOrders)
    ? activeSession.foodOrders.reduce((acc, item) => acc + Math.max(1, item.quantity || 1), 0)
    : 0;

  const timelineScreen: OperationsTimelineScreenModel = {
    headerKicker: 'RD Game Zone · Setup Details',
    stationDisplayName: displayName,
    stationSpec,
    heroTitle,
    heroSub,
    heroTimerValue,
    heroTimerLabel,
    heroTone: state,
    statNextGap: timelineInfo.nextGapText,
    statFreeLeft: formatHeroTimerDuration(timelineInfo.freeMinutesLeft),
    statBookings: `${String(todayBookings.length).padStart(2, '0')} ${todayBookings.length === 1 ? 'Slot' : 'Slots'}`,
    windowBadge: '13h 30m Full Day',
    spineNodes: timelineInfo.spineNodes,
    bookableSlots: timelineInfo.bookableSlots,
    primaryAction,
    hasLiveSession,
    isOpenTimer,
    canExtend: hasLiveSession && !isOpenTimer,
    canTogglePause: hasLiveSession,
    canEditFood: hasLiveSession,
    canEditPlayers: hasLiveSession,
    canTransfer: hasLiveSession,
    canEditStartTime: hasLiveSession,
    canEndSession: hasLiveSession,
    canStartSession,
    canBookSlot: !isMaintenance && timelineInfo.bookableSlots.length > 0,
    isPaused: Boolean(activeSession && activeSession.status === 'paused'),
    foodCount,
    playerCount: activeSession?.playerCount,
    sessionId: activeSession?.id,
    nextBookingId: !hasLiveSession && nextBooking ? nextBooking.id : undefined,
  };

  return {
    stationId: station.id,
    displayName,
    shortPillLabel,
    categoryId,
    categoryHeading,
    platform: station.platform,
    maxPlayers: station.maxPlayers,
    state,
    themeKey,
    statusCode,
    startValue,
    endValue,
    startLabel: activeSession ? 'Actual' : nextBooking && !isBeforeOpening ? 'Booked' : 'Start',
    endLabel: activeSession?.mode === 'OPEN_TIMER' ? 'Mode' : 'End',
    insetTop,
    insetMid,
    insetBot,
    progressPercent,
    durationBadge,
    isMaintenance,
    isBeforeOpening,
    activeSession,
    nextBooking,
    todayBookings,
    timelineScreen,
  };
}

export function buildOperationsBoardSnapshot(params: {
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  stationMetaById?: Readonly<Record<string, PhysicalStationInfo | undefined>>;
  nowMs: number;
  boardMode?: OperationsBoardMode;
  activeCategory?: 'ALL' | NewSessionCategoryId;
}): OperationsBoardSnapshot {
  const {
    sessions,
    bookings,
    stationMetaById,
    nowMs,
    boardMode,
    activeCategory = 'ALL',
  } = params;

  const isActuallyClosed = isShopClosed(nowMs);
  const effectiveMode: OperationsBoardMode =
    boardMode ?? (isActuallyClosed ? 'before-open' : 'live');

  const allSetups = Object.values(SETUP_CAPACITY_REGISTRY);
  const stationModels = allSetups.map((station) =>
    buildOperationsStationModel({
      station,
      stationMeta: stationMetaById?.[station.id],
      sessions,
      bookings,
      nowMs,
      boardMode: effectiveMode,
    }),
  );

  // Category counts (across all 16 stations)
  const buckets = new Map<NewSessionCategoryId, OperationsStationCardModel[]>();
  for (const model of stationModels) {
    const list = buckets.get(model.categoryId);
    if (list) list.push(model);
    else buckets.set(model.categoryId, [model]);
  }

  for (const list of buckets.values()) {
    list.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { numeric: true }));
  }

  const categoryTabs: OperationsCategoryTabOption[] = [
    { id: 'ALL', label: `All · ${stationModels.length}`, count: stationModels.length },
    ...OPERATIONS_CATEGORY_ORDER.map((catId) => {
      const count = buckets.get(catId)?.length ?? 0;
      return {
        id: catId,
        label: `${OPERATIONS_CATEGORY_META[catId].tabName} · ${count}`,
        count,
      };
    }),
  ];

  const groups: OperationsCategoryGroupModel[] = OPERATIONS_CATEGORY_ORDER
    .filter((catId) => activeCategory === 'ALL' || catId === activeCategory)
    .map((catId) => {
      const list = buckets.get(catId) ?? [];
      return {
        categoryId: catId,
        heading: OPERATIONS_CATEGORY_META[catId].sectionLabel,
        subtitle: list.length === 1 ? '1 Setup' : `${list.length} Setups`,
        countLabel: list.length === 1 ? '1 Setup' : `${list.length} Setups`,
        stations: list,
      };
    })
    .filter((g) => g.stations.length > 0);

  const dateParts = getIndiaDateParts(nowMs);
  const freeCount = stationModels.filter(
    (s) => s.state === 'open' || s.state === 'booked' || s.state === 'closed',
  ).length;
  const liveCount = stationModels.filter(
    (s) => s.state === 'live' || s.state === 'paused' || s.state === 'overdue',
  ).length;
  const bookedCount = stationModels.filter((s) => s.nextBooking !== null).length;
  const maintenanceCount = stationModels.filter((s) => s.isMaintenance).length;

  return {
    summary: {
      weekdayLabel: dateParts.weekdayLabel,
      dateNumeric: dateParts.dateNumeric,
      monthUpper: dateParts.monthUpper,
      currentTimeLabel: formatClockTime12(nowMs),
      todayDateIso: dateParts.todayDateIso,
      totalCount: stationModels.length,
      freeCount,
      liveCount,
      bookedCount,
      maintenanceCount,
      isActuallyClosed,
      effectiveMode,
    },
    categoryTabs,
    groups,
    stations: stationModels,
  };
}

/**
 * Counts how many times a station's physical display name (or normalized root token)
 * appears in the card's rendered text fields to enforce the "setup name appears ONLY ONCE per card" rule.
 */
export function countSetupNameOccurrencesInCard(card: OperationsStationCardModel): number {
  const fields = [
    card.displayName,
    card.statusCode,
    card.startValue,
    card.endValue,
    card.insetTop,
    card.insetMid,
    card.insetBot,
    card.durationBadge,
  ];
  const escaped = card.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(escaped, 'gi');
  return fields.reduce((acc, text) => acc + (String(text || '').match(pattern)?.length ?? 0), 0);
}
