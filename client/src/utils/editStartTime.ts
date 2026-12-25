import {
  getOperatingDayLimits,
  type BookingRecord,
  type GameSession,
} from '@rd-dashboard/shared';
import { AUTO_END_OVERTIME_SECONDS } from './sessionTiming.ts';

export const INDIA_TIME_ZONE = 'Asia/Kolkata';
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const START_TIME_CORRECTION_PRESETS = [-5, -10, -15] as const;
export type StartTimeCorrectionPreset = (typeof START_TIME_CORRECTION_PRESETS)[number];

export interface IndiaClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface Clock12 {
  hour: number;
  period: 'AM' | 'PM';
}

export interface EditTimePreview {
  isOpenTimer: boolean;
  isAdvance: boolean;
  isPaused: boolean;
  isInactive: boolean;
  currentStartIso: string;
  proposedStartIso: string;
  currentEndIso: string | null;
  proposedEndIso: string | null;
  deltaMinutes: number;
  elapsedSeconds: number;
  remainingSeconds: number | null;
  totalDurationMinutes: number | null;
  progressPercent: number | null;
  isOverdue: boolean;
  isAtAutoEndThreshold: boolean;
  autoEndThresholdIso: string | null;
  autoEndThresholdReason: 'CLOSING_BOUNDARY' | 'GRACE_EXPIRED' | null;
  conflictingBooking: BookingRecord | null;
  isValid: boolean;
  validationMessage: string | null;
  tone: 'normal' | 'danger';
  hasChange: boolean;
}

export function indiaParts(value: string): IndiaClockParts {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return { year: 1970, month: 1, day: 1, hour: 0, minute: 0 };
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  };
}

export function indiaDateKey(value: string): string {
  const p = indiaParts(value);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function to12(hour24: number): Clock12 {
  if (hour24 === 0) return { hour: 12, period: 'AM' };
  if (hour24 < 12) return { hour: hour24, period: 'AM' };
  if (hour24 === 12) return { hour: 12, period: 'PM' };
  return { hour: hour24 - 12, period: 'PM' };
}

export function to24(hour12: number, period: 'AM' | 'PM'): number {
  if (period === 'AM') return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

export function toIndiaIso(
  source: string,
  hour12: number,
  minute: number,
  period: 'AM' | 'PM',
): string {
  const sourceParts = indiaParts(source);
  // IST has a fixed +05:30 offset. Construct the UTC instant directly so the
  // selected operational time never depends on a tablet's local timezone.
  return new Date(
    Date.UTC(sourceParts.year, sourceParts.month - 1, sourceParts.day, to24(hour12, period), minute) -
      IST_OFFSET_MS,
  ).toISOString();
}

export function shiftIsoMinutes(iso: string, deltaMinutes: number): string {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms + deltaMinutes * 60_000).toISOString();
}

export function getActiveCorrectionPreset(
  currentStartIso: string,
  proposedStartIso: string,
): StartTimeCorrectionPreset | null {
  const currentMs = new Date(currentStartIso).getTime();
  const proposedMs = new Date(proposedStartIso).getTime();
  if (!Number.isFinite(currentMs) || !Number.isFinite(proposedMs)) return null;
  const diffMin = Math.round((proposedMs - currentMs) / 60_000);
  if (diffMin === -5 || diffMin === -10 || diffMin === -15) return diffMin;
  return null;
}

export function formatDurationCompact(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h <= 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function computeEditTimePreview(params: {
  session: GameSession;
  proposedStartIso: string;
  nowMs: number;
  upcomingBookings?: BookingRecord[];
}): EditTimePreview {
  const { session, proposedStartIso, nowMs, upcomingBookings } = params;
  const isOpenTimer = session.mode === 'OPEN_TIMER';
  const isAdvance = Boolean(session.bookingId);
  const isInactive = session.status === 'completed' || session.status === 'cancelled';
  const isPaused = !isInactive && Boolean(session.isPaused || session.status === 'paused');

  const currentStartIso = session.actualStartTime || session.startTime;
  const currentStartMs = new Date(currentStartIso).getTime();
  const scheduledStartMs = new Date(session.startTime || currentStartIso).getTime();
  const proposedStartMs = new Date(proposedStartIso).getTime();
  const pauseOffsetMs = Math.max(0, (session.totalPauseSeconds || 0) * 1000);

  const rawEndIso = isOpenTimer ? null : session.currentEndTime || session.endTime || null;
  const currentEndMs = rawEndIso ? new Date(rawEndIso).getTime() : null;

  // Authoritative edit_session_start_time rules:
  // - Advance booking: keeps scheduled booking window (`currentEndTime` / `endTime`) unchanged.
  // - Regular fixed session: end = proposedStart + plannedDurationMinutes + totalPauseSeconds.
  // - Open timer: no fixed end time.
  let proposedEndIso: string | null = null;
  let proposedEndMs: number | null = null;

  if (!isOpenTimer) {
    if (isAdvance) {
      proposedEndIso = rawEndIso;
      proposedEndMs = currentEndMs;
    } else if (Number.isFinite(proposedStartMs)) {
      if (session.plannedDurationMinutes && session.plannedDurationMinutes > 0) {
        proposedEndMs = proposedStartMs + session.plannedDurationMinutes * 60_000 + pauseOffsetMs;
        proposedEndIso = new Date(proposedEndMs).toISOString();
      } else if (currentEndMs !== null && Number.isFinite(currentStartMs)) {
        proposedEndMs = currentEndMs + (proposedStartMs - currentStartMs);
        proposedEndIso = new Date(proposedEndMs).toISOString();
      }
    }
  }

  const deltaMinutes =
    Number.isFinite(currentStartMs) && Number.isFinite(proposedStartMs)
      ? Math.round((proposedStartMs - currentStartMs) / 60_000)
      : 0;

  const hasExactChange =
    Number.isFinite(currentStartMs) &&
    Number.isFinite(proposedStartMs) &&
    Math.abs(proposedStartMs - currentStartMs) >= 1000;
  const hasChange = deltaMinutes !== 0 || hasExactChange;

  const elapsedSeconds = Number.isFinite(proposedStartMs)
    ? Math.max(0, Math.floor((nowMs - proposedStartMs - pauseOffsetMs) / 1000))
    : 0;

  const remainingSeconds =
    proposedEndMs !== null && Number.isFinite(proposedEndMs)
      ? Math.floor((proposedEndMs - nowMs) / 1000)
      : null;

  const totalWindowMs =
    proposedEndMs !== null && Number.isFinite(proposedEndMs) && Number.isFinite(proposedStartMs)
      ? proposedEndMs - proposedStartMs - pauseOffsetMs
      : null;

  const totalDurationMinutes =
    totalWindowMs !== null ? Math.max(0, Math.round(totalWindowMs / 60_000)) : null;

  const progressPercent =
    totalWindowMs !== null && totalWindowMs > 0
      ? Math.max(0, Math.min(100, Math.round(((elapsedSeconds * 1000) / totalWindowMs) * 100)))
      : totalWindowMs !== null && totalWindowMs <= 0
        ? 0
        : null;

  const { openTime, closeTime } = getOperatingDayLimits(
    Number.isFinite(currentStartMs) ? currentStartMs : nowMs,
  );
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();

  let validationMessage: string | null = null;
  if (isInactive) {
    validationMessage = 'Cannot edit start time of an inactive session.';
  } else if (isPaused) {
    validationMessage = 'Resume this session before correcting its start time.';
  } else if (!Number.isFinite(proposedStartMs) || !Number.isFinite(currentStartMs)) {
    validationMessage = 'Please select a valid start time.';
  } else if (indiaDateKey(proposedStartIso) !== indiaDateKey(currentStartIso)) {
    validationMessage = 'Corrected start time must belong to the same IST operating day.';
  } else if (proposedStartMs < openMs || proposedStartMs >= closeMs) {
    validationMessage = 'Start time must be within operating hours (10:00 AM to 11:30 PM IST).';
  } else if (proposedEndMs !== null && proposedEndMs <= proposedStartMs) {
    validationMessage = 'Start time must be before the scheduled end time.';
  } else if (proposedStartMs > nowMs && (hasExactChange || proposedStartMs > nowMs + 5_000)) {
    validationMessage = 'Start time cannot be set in the future.';
  } else if (!isOpenTimer && !isAdvance && proposedEndMs !== null && proposedEndMs > closeMs) {
    validationMessage = 'Adjusted end time exceeds 11:30 PM closing boundary.';
  }

  const isValid = validationMessage === null;

  // Auto-end threshold detection (10-minute overtime grace or 11:30 PM IST hard close)
  let autoEndThresholdMs: number | null = null;
  let autoEndThresholdReason: 'CLOSING_BOUNDARY' | 'GRACE_EXPIRED' | null = null;
  if (isValid && Number.isFinite(proposedStartMs)) {
    if (isOpenTimer) {
      autoEndThresholdMs = closeMs;
      if (nowMs >= closeMs) {
        autoEndThresholdReason = 'CLOSING_BOUNDARY';
      }
    } else {
      let effectiveEndForAutoEndMs = proposedEndMs;
      if (isAdvance && Number.isFinite(scheduledStartMs) && proposedStartMs < scheduledStartMs) {
        const durationMins =
          session.plannedDurationMinutes && session.plannedDurationMinutes > 0
            ? session.plannedDurationMinutes
            : session.durationMinutes && session.durationMinutes > 0
              ? session.durationMinutes
              : currentEndMs !== null
                ? Math.max(1, Math.round((currentEndMs - scheduledStartMs) / 60_000))
                : 60;
        effectiveEndForAutoEndMs = Math.min(
          proposedStartMs + durationMins * 60_000,
          closeMs,
        );
      } else if (effectiveEndForAutoEndMs !== null) {
        effectiveEndForAutoEndMs = Math.min(effectiveEndForAutoEndMs, closeMs);
      }

      if (effectiveEndForAutoEndMs !== null) {
        const graceEndMs = effectiveEndForAutoEndMs + AUTO_END_OVERTIME_SECONDS * 1000;
        autoEndThresholdMs = Math.min(graceEndMs, closeMs);
        if (nowMs >= autoEndThresholdMs) {
          autoEndThresholdReason =
            nowMs >= closeMs || closeMs <= graceEndMs ? 'CLOSING_BOUNDARY' : 'GRACE_EXPIRED';
        }
      }
    }
  }

  const isAtAutoEndThreshold = autoEndThresholdReason !== null;
  const autoEndThresholdIso =
    autoEndThresholdMs !== null && Number.isFinite(autoEndThresholdMs)
      ? new Date(autoEndThresholdMs).toISOString()
      : null;

  // Upcoming booking overlap preview for regular Fixed sessions
  let conflictingBooking: BookingRecord | null = null;
  if (
    isValid &&
    !isOpenTimer &&
    !isAdvance &&
    proposedEndMs !== null &&
    Array.isArray(upcomingBookings) &&
    upcomingBookings.length > 0
  ) {
    conflictingBooking =
      upcomingBookings
        .filter(
          (booking) =>
            booking.stationId === session.stationId &&
            booking.id !== session.bookingId &&
            (booking.status === 'SCHEDULED' || booking.status === 'READY'),
        )
        .sort((a, b) => a.scheduledStartTime.localeCompare(b.scheduledStartTime))
        .find((booking) => {
          const bStart = new Date(booking.scheduledStartTime).getTime();
          const bEnd = new Date(booking.scheduledEndTime).getTime();
          return Number.isFinite(bStart) && Number.isFinite(bEnd) && bStart < proposedEndMs! && bEnd > proposedStartMs;
        }) ?? null;
  }

  const isOverdue = !isOpenTimer && remainingSeconds !== null && remainingSeconds < 0;
  const isAdvanceShortened = isAdvance && deltaMinutes > 0;
  const tone: 'normal' | 'danger' =
    !isValid || isOverdue || isAdvanceShortened || isAtAutoEndThreshold ? 'danger' : 'normal';

  return {
    isOpenTimer,
    isAdvance,
    isPaused,
    isInactive,
    currentStartIso,
    proposedStartIso,
    currentEndIso: rawEndIso,
    proposedEndIso,
    deltaMinutes,
    elapsedSeconds,
    remainingSeconds,
    totalDurationMinutes,
    progressPercent,
    isOverdue,
    isAtAutoEndThreshold,
    autoEndThresholdIso,
    autoEndThresholdReason,
    conflictingBooking,
    isValid,
    validationMessage,
    tone,
    hasChange,
  };
}
