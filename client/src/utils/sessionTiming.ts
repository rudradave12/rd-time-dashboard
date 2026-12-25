import { type GameSession, getOperatingMidnightMs } from '@rd-dashboard/shared';

/**
 * Timing facts shared by the staff board and the public display.
 *
 * Three timing modes for advance bookings:
 *
 *  1. EARLY START  — actualStart < scheduledStart
 *     progressStart = actualStart, effectiveEnd = actualStart + bookedDuration
 *     (timer begins counting immediately; customer gets full booked time)
 *
 *  2. ON-TIME / LATE START  — actualStart >= scheduledStart
 *     progressStart = scheduledStart, effectiveEnd = scheduledEnd  (locked window)
 *     (elapsed shows time since the booking slot opened; remaining = scheduledEnd − now)
 *
 *  3. REGULAR session (no bookingId)
 *     progressStart = actualStart, effectiveEnd = now + duration
 *
 * Business Boundary Rule:
 * Any running session strictly ends at 11:30 PM (Asia/Kolkata).
 * Timers stop at 11:30 PM and never continue ticking or accumulate overrun past business close.
 */
export interface SessionTiming {
  isOpenTimer: boolean;
  isAdvanceBooking: boolean;
  isPaused: boolean;
  effectiveNowMs: number;
  actualStartMs: number;
  progressStartMs: number;
  endMs: number | null;
  elapsedSeconds: number;
  progressElapsedSeconds: number;
  totalProgressSeconds: number;
  remainingSeconds: number | null;
  sessionCloseMs: number;
  sessionMidnightMs: number;
  isPastClosing: boolean;
  isPastMidnight: boolean;
  isOverdue: boolean;
  overdueSeconds: number;
  cappedOverdueSeconds: number;
  /** Overdue seconds visible to staff (capped at 10 min). After 10m the timer freezes while the hidden 2m auto-end countdown runs. */
  visibleOverdueSeconds: number;
  /** True when the session is in the hidden 2-minute auto-end window (10m–12m overdue). */
  isInHiddenAutoEnd: boolean;
  isAutoEndDue: boolean;
}

function validTime(value: string | null | undefined, fallback: number): number {
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const AUTO_END_OVERTIME_SECONDS = 600; // +10:00 hard-stop threshold (10 min free bonus grace period -> automatic end)
export const VISIBLE_OVERTIME_SECONDS = 600;   // +10:00 — timer stops counting up visibly after this

export function isSessionEndedAtClosing(session: GameSession, nowMs: number): boolean {
  const actualStartMs = validTime(session.actualStartTime || session.startTime, nowMs);
  const scheduledStartMs = validTime(session.startTime, actualStartMs);
  const sessionCloseMs = getOperatingMidnightMs(actualStartMs); // returns 11:30 PM closing
  if (nowMs >= sessionCloseMs) return true;

  // Regular/fixed sessions automatically end after +10:00 (600s) overtime.
  // For early-start bookings, use the shifted endMs (actualStart + bookedDuration)
  // so the +10 min auto-end grace period is anchored to the correct effective end.
  if (session.mode !== 'OPEN_TIMER') {
    const rawEndMs = validTime(session.currentEndTime || session.endTime, sessionCloseMs);
    const rawEndClamped = Number.isFinite(rawEndMs) ? Math.min(rawEndMs, sessionCloseMs) : sessionCloseMs;
    const isEarlyStart = Boolean(session.bookingId) && actualStartMs < scheduledStartMs;
    const durationMs = (session.plannedDurationMinutes && session.plannedDurationMinutes > 0)
      ? session.plannedDurationMinutes * 60000
      : (session.durationMinutes && session.durationMinutes > 0)
        ? session.durationMinutes * 60000
        : (scheduledStartMs > 0 ? rawEndClamped - scheduledStartMs : 60 * 60000);
    const effectiveEndMs = isEarlyStart
      ? Math.min(actualStartMs + durationMs, sessionCloseMs)
      : rawEndClamped;
    const hardEndMs = Math.min(effectiveEndMs + AUTO_END_OVERTIME_SECONDS * 1000, sessionCloseMs);
    if (nowMs >= hardEndMs) return true;
  }
  return false;
}

// Backward-compatible alias
export const isSessionEndedAtMidnight = isSessionEndedAtClosing;

export function isSessionActiveInOperatingDay(session: GameSession, nowMs: number = Date.now()): boolean {
  if (!session) return false;
  if (session.status !== 'active' && session.status !== 'paused') return false;
  if (isSessionEndedAtClosing(session, nowMs)) return false;
  return true;
}

export function getSessionTiming(session: GameSession, nowMs: number): SessionTiming {
  const isOpenTimer = session.mode === 'OPEN_TIMER';
  const isAdvanceBooking = Boolean(session.bookingId);
  const isPaused = Boolean(session.isPaused || session.status === 'paused');
  const actualStartMs = validTime(session.actualStartTime || session.startTime, nowMs);
  const scheduledStartMs = validTime(session.startTime, actualStartMs);
  const sessionCloseMs = getOperatingMidnightMs(actualStartMs); // 11:30 PM closing
  const isPastClosing = nowMs >= sessionCloseMs;

  // Clamped to 11:30 PM closing boundary so the timer stops at 11:30 PM and never overruns past business close
  const boundedNowMs = Math.min(nowMs, sessionCloseMs);
  const pauseStartMs = validTime(session.currentPauseStart, boundedNowMs);
  const effectiveNowMs = isPaused ? Math.min(pauseStartMs, sessionCloseMs) : boundedNowMs;
  const totalPauseSeconds = Math.max(0, session.totalPauseSeconds || 0);

  // ─── Early-Start Detection ────────────────────────────────────────────────
  // When an advance booking is manually started BEFORE its scheduled start
  // time (e.g., booked for 12:00 PM, admin pressed Start at 11:57 AM):
  //   - progressStartMs anchors to actualStartMs (11:57 AM)
  //   - endMs shifts by the same delta so the full booked duration is preserved
  //     from the actual start:  effectiveEnd = actualStart + bookedDuration
  //
  // When started ON TIME or LATE, the original locked-window behaviour applies
  // (progressStartMs = scheduledStartMs) so:
  //   - Late start (5:13 PM, booked 4:00–6:00) → Elapsed = 1h 13m, Remaining = 47m
  //   - On-time start → normal calculation
  //
  const rawEndMs = isOpenTimer ? sessionCloseMs : validTime(session.currentEndTime || session.endTime, sessionCloseMs);
  const rawEndClamped = Number.isFinite(rawEndMs) ? Math.min(rawEndMs, sessionCloseMs) : sessionCloseMs;

  const isEarlyStart = isAdvanceBooking && !isOpenTimer && actualStartMs < scheduledStartMs;

  let progressStartMs: number;
  let endMs: number;

  if (isEarlyStart) {
    // Early start: count from actual arrival, preserve the full booked duration.
    // bookedDuration = session.plannedDurationMinutes, fallback durationMinutes or scheduled window
    const durationMs = (session.plannedDurationMinutes && session.plannedDurationMinutes > 0)
      ? session.plannedDurationMinutes * 60000
      : (session.durationMinutes && session.durationMinutes > 0)
        ? session.durationMinutes * 60000
        : (scheduledStartMs > 0 ? rawEndClamped - scheduledStartMs : 60 * 60000);
    progressStartMs = actualStartMs;
    endMs = Math.min(actualStartMs + durationMs, sessionCloseMs);
  } else if (isAdvanceBooking) {
    // On-time or late start: keep the locked-window (scheduled timeline).
    // isAdvanceBooking ? scheduledStartMs : actualStartMs
    progressStartMs = scheduledStartMs;
    endMs = rawEndClamped;
  } else {
    // Regular (non-booking) session.
    progressStartMs = actualStartMs;
    endMs = rawEndClamped;
  }

  const elapsedSeconds = Math.max(0, Math.floor((effectiveNowMs - progressStartMs) / 1000) - totalPauseSeconds);
  const progressElapsedSeconds = elapsedSeconds; // identical; both anchor to progressStartMs
  const totalProgressSeconds = Math.max(1, Math.floor((endMs - progressStartMs) / 1000) - totalPauseSeconds);

  // Remaining seconds
  let remainingSeconds: number | null = null;
  let isOverdue = false;
  let overdueSeconds = 0;
  let cappedOverdueSeconds = 0;
  let isAutoEndDue = false;

  if (isOpenTimer) {
    remainingSeconds = Math.max(0, Math.floor((sessionCloseMs - effectiveNowMs) / 1000));
  } else if (isAdvanceBooking && effectiveNowMs < progressStartMs) {
    // If the booking has not reached its scheduled start yet, show the full booked duration as upcoming;
    // do not deduct time before the scheduled start.
    remainingSeconds = totalProgressSeconds;
  } else {
    const rawRemaining = Math.floor((endMs - effectiveNowMs) / 1000);
    remainingSeconds = rawRemaining;
    if (rawRemaining < 0) {
      isOverdue = true;
      overdueSeconds = Math.abs(rawRemaining);
      // Hard cap at +10:00 (600s = 10m free bonus / auto-end)
      cappedOverdueSeconds = Math.min(AUTO_END_OVERTIME_SECONDS, overdueSeconds);
      if (overdueSeconds >= AUTO_END_OVERTIME_SECONDS || isPastClosing) {
        isAutoEndDue = true;
      }
    }
  }

  // Visible overtime: cap at 10 minutes (600s) for display.
  const visibleOverdueSeconds = Math.min(VISIBLE_OVERTIME_SECONDS, cappedOverdueSeconds);
  // Hidden 2-minute logic removed: Scheduled End + 10 minutes = Automatic End.
  const isInHiddenAutoEnd = false;

  if (isPastClosing) {
    isAutoEndDue = true;
  }

  return {
    isOpenTimer,
    isAdvanceBooking,
    isPaused,
    effectiveNowMs,
    actualStartMs,
    progressStartMs,
    endMs,
    elapsedSeconds,
    progressElapsedSeconds,
    totalProgressSeconds,
    remainingSeconds,
    sessionCloseMs,
    sessionMidnightMs: sessionCloseMs,
    isPastClosing,
    isPastMidnight: isPastClosing,
    isOverdue,
    overdueSeconds,
    cappedOverdueSeconds,
    visibleOverdueSeconds,
    isInHiddenAutoEnd,
    isAutoEndDue,
  };
}

export function formatSessionDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

export function formatSessionMinutesSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

/**
 * Pure monotonic Realtime merge for live session updates.
 * Strict numeric `version` wins over wall-clock `updatedAt` comparisons so
 * minor clock skew never discards a newer authoritative server version.
 */
export function mergeRealtimeSessionUpdate(
  prevSessions: GameSession[] | undefined,
  updatedSession: GameSession,
): GameSession[] {
  const list = prevSessions ?? [];
  if (!updatedSession?.id) return list;
  return list.map((current) => {
    if (current.id !== updatedSession.id) return current;

    const hasPrevVersion = typeof current.version === 'number';
    const hasNextVersion = typeof updatedSession.version === 'number';
    if (hasPrevVersion && hasNextVersion) {
      if (updatedSession.version! < current.version!) {
        return current;
      }
    }

    if (
      current.billingDraft &&
      updatedSession.billingDraft &&
      updatedSession.billingDraft.draftVersion < current.billingDraft.draftVersion
    ) {
      return current;
    }

    // Only apply updatedAt ordering when versions are equal or missing
    if (!hasPrevVersion || !hasNextVersion || updatedSession.version === current.version) {
      const prevTime = new Date(current.updatedAt || current.actualStartTime || 0).getTime();
      const nextTime = new Date(updatedSession.updatedAt || updatedSession.actualStartTime || 0).getTime();
      if (Number.isFinite(prevTime) && Number.isFinite(nextTime) && nextTime < prevTime) {
        return current;
      }
    }

    return updatedSession;
  });
}
