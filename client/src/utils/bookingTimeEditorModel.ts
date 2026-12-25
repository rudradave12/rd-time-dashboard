import {
  DURATION_OPTIONS,
  SHOP_OPERATING_HOURS,
  formatClockTime12,
  validateRegularDurationMinutes,
  type BookingRecord,
  type GameSession,
  type PhysicalStationInfo,
} from '@rd-dashboard/shared';
import {
  SETUP_CAPACITY_REGISTRY,
  SHORT_GAP_MIN_MINUTES,
  checkSlotAvailability,
  getUpcomingBookingGapConstraint,
  type UpcomingBookingGapConstraint,
} from './availabilityEngine.ts';
import { validateBookingDurationMinutes } from './timeFormat.ts';
import {
  computeAutomaticTodayBookingSchedule,
  findEarliestAvailableStartTodayForSetup,
  getIstCalendarDateStr,
  type AutomaticTodayScheduleResult,
} from './bookingsModel.ts';

export type TimePeriod = 'AM' | 'PM';
export type EditableTimeField = 'START' | 'END';

export interface Ist12HourParts {
  hour12: number;
  minute: number;
  period: TimePeriod;
}

export interface OperatingBoundsIst {
  todayDateStr: string;
  openMs: number;
  closeMs: number;
  label: string;
}

export interface SetupWindowAvailability {
  availableToday: boolean;
  isImmediate: boolean;
  statusLabel: string;
  subNote?: string;
  isMaintenance: boolean;
  conflictReason?: string;
}

export interface ManualBookingScheduleEvaluation {
  valid: boolean;
  todayDateStr: string;
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
  startTimeLabel: string;
  endTimeLabel: string;
  durationMinutes: number;
  durationLabel: string;
  reason?: string;
  conflictingSetups: Array<{ id: string; name: string; reason: string }>;
  nextAvailable: AutomaticTodayScheduleResult;
  suggestedValidEndMs?: number;
  suggestedValidDurationMinutes?: number;
  shortGapConstraint?: UpcomingBookingGapConstraint;
}

export interface BookingPresetSlot {
  startMs: number;
  endMs: number;
  startLabel: string;
  endLabel: string;
  isEarliest: boolean;
}

const IST_OFFSET_MS = 330 * 60_000;

export const HOUR_WHEEL_VALUES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
export const MINUTE_WHEEL_VALUES: readonly number[] = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

export const ALLOWED_BOOKING_DURATION_MINUTES: readonly number[] = DURATION_OPTIONS.filter(
  (opt) => opt.minutes >= 60 && opt.minutes <= 300,
).map((opt) => opt.minutes);

/**
 * Format duration in clear full words as expected on booking time pickers:
 * e.g., 60 -> '1 hour', 90 -> '1 hour 30 minutes', 120 -> '2 hours', 210 -> '3 hours 30 minutes'.
 */
export function formatBookingDurationReadable(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins === 0) return '0 minutes';
  if (mins < 60) {
    return mins === 1 ? '1 minute' : `${mins} minutes`;
  }
  const hours = Math.floor(mins / 60);
  const remainder = mins % 60;
  const hourWord = hours === 1 ? 'hour' : 'hours';
  if (remainder === 0) {
    return `${hours} ${hourWord}`;
  }
  const minWord = remainder === 1 ? 'minute' : 'minutes';
  return `${hours} ${hourWord} ${remainder} ${minWord}`;
}

/**
 * Guarantee an initial booking duration that is always >= 60 minutes and valid
 * (or preserves a valid short-gap duration when editing an existing short-gap booking).
 */
export function resolveInitialBookingDurationMinutes(
  requestedDuration?: number | null,
  options?: { allowShortGap?: boolean },
): number {
  if (
    typeof requestedDuration === 'number' &&
    Number.isFinite(requestedDuration) &&
    validateBookingDurationMinutes(requestedDuration, Boolean(options?.allowShortGap)).valid
  ) {
    return requestedDuration;
  }
  return ALLOWED_BOOKING_DURATION_MINUTES[0] ?? 60;
}

/**
 * Compute updated end time and duration when Start Time changes:
 * - Preserves existing duration where valid before closing.
 * - If preserving existing duration exceeds closing boundary, automatically adjusts
 *   to the largest valid >= 1 hour slot that fits before close (or minimum 1 hour).
 */
export function resolveEndTimeAfterStartChange(params: {
  newStartMs: number;
  currentDurationMinutes: number;
  closeMs: number;
  allowShortGap?: boolean;
}): {
  endMs: number;
  durationMinutes: number;
  adjustedFromPrevious: boolean;
} {
  const minDuration = params.allowShortGap
    ? SHORT_GAP_MIN_MINUTES
    : ALLOWED_BOOKING_DURATION_MINUTES[0] ?? 60;
  const baseDuration = validateBookingDurationMinutes(
    params.currentDurationMinutes,
    Boolean(params.allowShortGap),
  ).valid
    ? params.currentDurationMinutes
    : ALLOWED_BOOKING_DURATION_MINUTES[0] ?? 60;

  const preservedEndMs = params.newStartMs + baseDuration * 60_000;
  if (preservedEndMs <= params.closeMs) {
    return {
      endMs: preservedEndMs,
      durationMinutes: baseDuration,
      adjustedFromPrevious: false,
    };
  }

  // Try largest valid >= 1 hour duration <= baseDuration that still finishes within closing
  const candidates = [...ALLOWED_BOOKING_DURATION_MINUTES]
    .filter((d) => d <= baseDuration && d >= (ALLOWED_BOOKING_DURATION_MINUTES[0] ?? 60))
    .sort((a, b) => b - a);

  for (const candidate of candidates) {
    const candidateEndMs = params.newStartMs + candidate * 60_000;
    if (candidateEndMs <= params.closeMs) {
      return {
        endMs: candidateEndMs,
        durationMinutes: candidate,
        adjustedFromPrevious: true,
      };
    }
  }

  if (params.allowShortGap) {
    const maxMinsBeforeClose = Math.floor((params.closeMs - params.newStartMs) / 60_000);
    if (maxMinsBeforeClose >= minDuration && maxMinsBeforeClose <= 300) {
      return {
        endMs: params.newStartMs + maxMinsBeforeClose * 60_000,
        durationMinutes: maxMinsBeforeClose,
        adjustedFromPrevious: true,
      };
    }
  }

  // Even a minimum 1-hour slot exceeds closing: keep at least 1 hour so validation blocks cleanly
  const fallbackMin = ALLOWED_BOOKING_DURATION_MINUTES[0] ?? 60;
  return {
    endMs: params.newStartMs + fallbackMin * 60_000,
    durationMinutes: fallbackMin,
    adjustedFromPrevious: true,
  };
}

/**
 * Compute compact progress ratio (0.16..1) for visual timer/range framing.
 */
export function computeTimeRangeProgressMetrics(
  startMs: number,
  endMs: number,
): {
  durationMinutes: number;
  durationRatio: number;
} {
  const durationMinutes = Math.max(0, Math.round((endMs - startMs) / 60_000));
  const maxMinutes = ALLOWED_BOOKING_DURATION_MINUTES[ALLOWED_BOOKING_DURATION_MINUTES.length - 1] ?? 300;
  const clamped = Math.max(0, Math.min(maxMinutes, durationMinutes));
  const durationRatio = durationMinutes <= 0 ? 0 : Math.max(0.18, Math.min(1, clamped / maxMinutes));
  return {
    durationMinutes,
    durationRatio,
  };
}

/**
 * Convert a UTC epoch millisecond timestamp into 12-hour IST parts (Asia/Kolkata).
 * Accurately handles 12:xx AM (midnight) and 12:xx PM (noon).
 */
export function to12HourIstParts(ms: number): Ist12HourParts {
  const ist = new Date(ms + IST_OFFSET_MS);
  const hour24 = ist.getUTCHours();
  const minute = ist.getUTCMinutes();
  const period: TimePeriod = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return { hour12, minute, period };
}

/**
 * Convert 12-hour IST parts on a specific YYYY-MM-DD business date to UTC epoch ms.
 */
export function from12HourIstParts(
  todayDateStr: string,
  hour12: number,
  minute: number,
  period: TimePeriod,
): number {
  const clampedHour12 = Math.min(12, Math.max(1, Math.round(hour12)));
  const clampedMinute = Math.min(59, Math.max(0, Math.round(minute)));
  let hour24: number;
  if (period === 'AM') {
    hour24 = clampedHour12 === 12 ? 0 : clampedHour12;
  } else {
    hour24 = clampedHour12 === 12 ? 12 : clampedHour12 + 12;
  }
  const hh = String(hour24).padStart(2, '0');
  const mm = String(clampedMinute).padStart(2, '0');
  return new Date(`${todayDateStr}T${hh}:${mm}:00+05:30`).getTime();
}

/**
 * Snap any minute (0..59) to the nearest 5-minute wheel increment (0..55).
 */
export function snapMinuteTo5Increment(minute: number): number {
  const rounded = Math.round(minute / 5) * 5;
  return rounded >= 60 ? 55 : Math.max(0, rounded);
}

/**
 * Round an epoch timestamp UP to the next 5-minute boundary.
 */
export function roundUpTo5MinMs(ms: number): number {
  const stepMs = 5 * 60_000;
  return Math.ceil(ms / stepMs) * stepMs;
}

/**
 * Authoritative operating hours for today's IST business date, read directly
 * from SHOP_OPERATING_HOURS.
 */
export function getOperatingBoundsIstFromConfig(nowMs: number = Date.now()): OperatingBoundsIst {
  const todayDateStr = getIstCalendarDateStr(nowMs);
  const openH = String(SHOP_OPERATING_HOURS.openHour).padStart(2, '0');
  const openM = String(SHOP_OPERATING_HOURS.openMinute).padStart(2, '0');
  const closeH = String(SHOP_OPERATING_HOURS.closeHour).padStart(2, '0');
  const closeM = String(SHOP_OPERATING_HOURS.closeMinute).padStart(2, '0');
  return {
    todayDateStr,
    openMs: new Date(`${todayDateStr}T${openH}:${openM}:00+05:30`).getTime(),
    closeMs: new Date(`${todayDateStr}T${closeH}:${closeM}:00+05:30`).getTime(),
    label: SHOP_OPERATING_HOURS.label,
  };
}

/**
 * Evaluate a manually chosen Start or End time against:
 * - Today's IST operating hours (SHOP_OPERATING_HOURS)
 * - No past start times
 * - Valid booking duration rules (60..300m in 30m steps when End Time is edited)
 * - Conflict checks across ALL selected setups against active sessions & existing bookings
 *
 * Never silently moves the user's manual selection; returns `nextAvailable` so the UI
 * can clearly explain conflicts and offer a one-tap Next Available option.
 */
export function evaluateManualBookingSchedule(params: {
  editedField: EditableTimeField;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  selectedSetups: Record<string, number>;
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  nowMs?: number;
  ignoreBookingId?: string;
}): ManualBookingScheduleEvaluation {
  const nowMs = params.nowMs ?? Date.now();
  const bounds = getOperatingBoundsIstFromConfig(nowMs);
  const selectedEntries = Object.entries(params.selectedSetups).filter(([stationId]) =>
    Boolean(SETUP_CAPACITY_REGISTRY[stationId]),
  );
  const selectedStationIds = selectedEntries.map(([stationId]) => stationId);

  const effectiveStartMs = params.startMs;
  const gapConstraint = getUpcomingBookingGapConstraint({
    stationIds: selectedStationIds,
    startMs: effectiveStartMs,
    bookings: params.bookings,
    ignoreBookingId: params.ignoreBookingId,
    closeMs: bounds.closeMs,
  });

  let effectiveEndMs = params.endMs;
  let effectiveDuration = params.durationMinutes;

  if (params.editedField === 'START') {
    const allowCustomPreserve =
      gapConstraint.isShortGapEligible &&
      (params.durationMinutes < 60 || params.durationMinutes % 30 !== 0);
    const resolved = resolveEndTimeAfterStartChange({
      newStartMs: effectiveStartMs,
      currentDurationMinutes: params.durationMinutes,
      closeMs: bounds.closeMs,
      allowShortGap: allowCustomPreserve,
    });
    effectiveDuration = resolved.durationMinutes;
    effectiveEndMs = resolved.endMs;
  } else {
    effectiveDuration = Math.round((effectiveEndMs - effectiveStartMs) / 60_000);
  }

  const startIso = new Date(effectiveStartMs).toISOString();
  const endIso = new Date(effectiveEndMs).toISOString();
  const startTimeLabel = formatClockTime12(startIso);
  const endTimeLabel = formatClockTime12(endIso);
  const durationLabel = formatBookingDurationReadable(Math.max(0, effectiveDuration));

  const nextLookupDuration = validateBookingDurationMinutes(
    effectiveDuration,
    gapConstraint.isShortGapEligible,
  ).valid
    ? effectiveDuration
    : resolveInitialBookingDurationMinutes(params.durationMinutes, {
        allowShortGap: gapConstraint.isShortGapEligible,
      });

  let nextAvailable = computeAutomaticTodayBookingSchedule({
    selectedSetups: params.selectedSetups,
    durationMinutes: nextLookupDuration,
    sessions: params.sessions,
    bookings: params.bookings,
    nowMs,
    ignoreBookingId: params.ignoreBookingId,
  });

  if (!nextAvailable.valid && (nextLookupDuration < 60 || nextLookupDuration % 30 !== 0)) {
    const standardFallbackDuration = resolveInitialBookingDurationMinutes(params.durationMinutes);
    nextAvailable = computeAutomaticTodayBookingSchedule({
      selectedSetups: params.selectedSetups,
      durationMinutes: standardFallbackDuration,
      sessions: params.sessions,
      bookings: params.bookings,
      nowMs,
      ignoreBookingId: params.ignoreBookingId,
    });
  }

  const buildInvalid = (
    reason: string,
    extra?: Partial<
      Pick<
        ManualBookingScheduleEvaluation,
        'conflictingSetups' | 'suggestedValidEndMs' | 'suggestedValidDurationMinutes'
      >
    >,
  ): ManualBookingScheduleEvaluation => ({
    valid: false,
    todayDateStr: bounds.todayDateStr,
    startMs: effectiveStartMs,
    endMs: effectiveEndMs,
    startIso,
    endIso,
    startTimeLabel,
    endTimeLabel,
    durationMinutes: Math.max(0, effectiveDuration),
    durationLabel,
    reason,
    conflictingSetups: extra?.conflictingSetups ?? [],
    nextAvailable,
    suggestedValidEndMs: extra?.suggestedValidEndMs,
    suggestedValidDurationMinutes: extra?.suggestedValidDurationMinutes,
    shortGapConstraint: gapConstraint,
  });

  // 1. Validate End > Start
  if (effectiveEndMs <= effectiveStartMs) {
    const suggestedDuration = validateRegularDurationMinutes(params.durationMinutes).valid
      ? params.durationMinutes
      : ALLOWED_BOOKING_DURATION_MINUTES[0];
    const candidateEnd = effectiveStartMs + suggestedDuration * 60_000;
    const canSuggestShortGap =
      gapConstraint.isShortGapEligible && gapConstraint.maxDurationMinutes >= SHORT_GAP_MIN_MINUTES;
    return buildInvalid('End time must be after start time.', {
      suggestedValidEndMs:
        candidateEnd <= bounds.closeMs &&
        (!gapConstraint.hasUpcomingBooking || candidateEnd <= gapConstraint.latestPermittedEndMs)
          ? candidateEnd
          : canSuggestShortGap
            ? gapConstraint.latestPermittedEndMs
            : undefined,
      suggestedValidDurationMinutes:
        candidateEnd <= bounds.closeMs &&
        (!gapConstraint.hasUpcomingBooking || candidateEnd <= gapConstraint.latestPermittedEndMs)
          ? suggestedDuration
          : canSuggestShortGap
            ? gapConstraint.maxDurationMinutes
            : undefined,
    });
  }

  // 2. Validate today's IST date boundary (report closing time clearly if start is today and end rolls past midnight)
  const startDateIst = getIstCalendarDateStr(effectiveStartMs);
  if (startDateIst !== bounds.todayDateStr) {
    return buildInvalid(`Bookings can only be scheduled for today (${bounds.todayDateStr} IST).`);
  }

  // 3. Validate operating hours (open)
  if (effectiveStartMs < bounds.openMs) {
    return buildInvalid(`Start time is before operating hours (${bounds.label} IST).`);
  }

  // 3b. Validate closing time before date-rollover check so 11:00 PM + 1h gives a clear closing message
  if (effectiveEndMs > bounds.closeMs) {
    return buildInvalid(
      `Booking ends at ${endTimeLabel}, which is past closing time (${formatClockTime12(bounds.closeMs)} IST).`,
    );
  }

  // 4. Validate not in the past (allow 1-minute grace for current minute)
  if (effectiveStartMs < nowMs - 60_000) {
    return buildInvalid(
      `Start time cannot be earlier than current IST time (${formatClockTime12(nowMs)}).`,
    );
  }

  const isCustomDuration = effectiveDuration < 60 || effectiveDuration % 30 !== 0;

  // 5. Validate 5-minute prep buffer and duration rules:
  //    - Standard bookings: 60..300 min in 30-min billing steps
  //    - Short-gap exception: 10..300 whole minutes when justified by an upcoming confirmed booking
  //      and ending at or before nextBookingStart - 5 minutes.
  if (
    gapConstraint.hasUpcomingBooking &&
    effectiveEndMs > gapConstraint.latestPermittedEndMs &&
    effectiveEndMs <= (gapConstraint.nextBookingStartMs ?? Infinity)
  ) {
    const canSuggestShortGap = gapConstraint.maxDurationMinutes >= SHORT_GAP_MIN_MINUTES;
    const targetStationId = gapConstraint.earliestBookingStationId ?? selectedStationIds[0];
    const targetStationName =
      gapConstraint.earliestBookingStationName || targetStationId || 'Selected setup';
    const prepReason = `Must finish by ${gapConstraint.latestPermittedEndLabel} (${gapConstraint.prepBufferMinutes}-minute preparation gap before upcoming booking at ${gapConstraint.nextBookingStartLabel} on ${targetStationName}).`;
    return buildInvalid(prepReason, {
      conflictingSetups: targetStationId
        ? [{ id: targetStationId, name: targetStationName, reason: prepReason }]
        : [],
      suggestedValidEndMs: canSuggestShortGap ? gapConstraint.latestPermittedEndMs : undefined,
      suggestedValidDurationMinutes: canSuggestShortGap
        ? gapConstraint.maxDurationMinutes
        : undefined,
    });
  }

  const allowShortGapHere = isCustomDuration && gapConstraint.hasUpcomingBooking;
  const durationValidation = validateBookingDurationMinutes(effectiveDuration, allowShortGapHere);
  if (!durationValidation.valid) {
    const minDur = allowShortGapHere
      ? SHORT_GAP_MIN_MINUTES
      : ALLOWED_BOOKING_DURATION_MINUTES[0];
    const maxDur = ALLOWED_BOOKING_DURATION_MINUTES[ALLOWED_BOOKING_DURATION_MINUTES.length - 1];
    const nearestAllowed = ALLOWED_BOOKING_DURATION_MINUTES.reduce(
      (best, candidate) =>
        Math.abs(candidate - effectiveDuration) < Math.abs(best - effectiveDuration)
          ? candidate
          : best,
      ALLOWED_BOOKING_DURATION_MINUTES[0],
    );
    const useShortGapSuggestion =
      gapConstraint.isShortGapEligible &&
      gapConstraint.maxDurationMinutes >= SHORT_GAP_MIN_MINUTES &&
      (effectiveStartMs + nearestAllowed * 60_000 > gapConstraint.latestPermittedEndMs ||
        effectiveDuration < minDur);

    const suggestedDuration = useShortGapSuggestion
      ? gapConstraint.maxDurationMinutes
      : nearestAllowed;
    const suggestedEndMs = effectiveStartMs + suggestedDuration * 60_000;
    const withinClose = suggestedEndMs <= bounds.closeMs;
    const reason =
      effectiveDuration < minDur
        ? allowShortGapHere
          ? `Minimum short-gap duration is ${formatBookingDurationReadable(SHORT_GAP_MIN_MINUTES)} (selected ${formatBookingDurationReadable(effectiveDuration)}).`
          : `Minimum booking duration is ${formatBookingDurationReadable(minDur)} (selected ${formatBookingDurationReadable(effectiveDuration)}).`
        : effectiveDuration > maxDur
          ? `Maximum booking duration is ${formatBookingDurationReadable(maxDur)} (selected ${formatBookingDurationReadable(effectiveDuration)}).`
          : `Duration must be in 30-minute billing steps unless filling a 5-minute preparation gap before an upcoming booking (selected ${formatBookingDurationReadable(effectiveDuration)}).`;
    return buildInvalid(reason, {
      suggestedValidEndMs: withinClose ? suggestedEndMs : undefined,
      suggestedValidDurationMinutes: withinClose ? suggestedDuration : undefined,
    });
  }

  // 6. Validate closing time
  if (effectiveEndMs > bounds.closeMs) {
    return buildInvalid(
      `Booking ends at ${endTimeLabel}, which is past closing time (${formatClockTime12(bounds.closeMs)} IST).`,
    );
  }

  // 7. Check conflicts across ALL selected setups (including 5-min prep buffer before upcoming bookings)
  const conflictingSetups: Array<{ id: string; name: string; reason: string }> = [];

  for (const [stationId, playerCount] of selectedEntries) {
    const rule = SETUP_CAPACITY_REGISTRY[stationId];
    const check = checkSlotAvailability(
      stationId,
      effectiveStartMs,
      effectiveEndMs,
      params.sessions as GameSession[],
      params.bookings as BookingRecord[],
      params.ignoreBookingId,
      playerCount,
      false,
      nowMs,
      isCustomDuration,
      {
        hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
        enforceUpcomingFiveMinBuffer: true,
      },
    );
    if (!check.available) {
      conflictingSetups.push({
        id: stationId,
        name: rule?.name || stationId,
        reason: check.reason || 'Setup is already occupied during this time.',
      });
    }
  }

  if (conflictingSetups.length > 0) {
    const primary = conflictingSetups[0];
    const summaryReason =
      conflictingSetups.length === 1
        ? `${primary.name} is unavailable: ${primary.reason}`
        : `${conflictingSetups.map((c) => c.name).join(', ')} are unavailable during ${startTimeLabel} – ${endTimeLabel}.`;
    const canSuggestShortGap =
      gapConstraint.isShortGapEligible &&
      gapConstraint.maxDurationMinutes >= SHORT_GAP_MIN_MINUTES &&
      effectiveEndMs > gapConstraint.latestPermittedEndMs;
    return buildInvalid(summaryReason, {
      conflictingSetups,
      suggestedValidEndMs: canSuggestShortGap ? gapConstraint.latestPermittedEndMs : undefined,
      suggestedValidDurationMinutes: canSuggestShortGap
        ? gapConstraint.maxDurationMinutes
        : undefined,
    });
  }

  return {
    valid: true,
    todayDateStr: bounds.todayDateStr,
    startMs: effectiveStartMs,
    endMs: effectiveEndMs,
    startIso,
    endIso,
    startTimeLabel,
    endTimeLabel,
    durationMinutes: effectiveDuration,
    durationLabel,
    conflictingSetups: [],
    nextAvailable,
    shortGapConstraint: gapConstraint,
  };
}

/**
 * Generate predefined quick-select start times for today that are STRICTLY available
 * for ALL selected setups and fit within today's operating hours.
 *
 * Conflicting slots (overlapping an active session or existing booking on any selected
 * setup, or extending past closing time) are completely excluded.
 */
export function getAvailableBookingPresetSlots(params: {
  selectedSetups: Record<string, number>;
  durationMinutes: number;
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  nowMs?: number;
  ignoreBookingId?: string;
  maxSlots?: number;
}): BookingPresetSlot[] {
  const nowMs = params.nowMs ?? Date.now();
  const maxSlots = params.maxSlots ?? 8;
  const bounds = getOperatingBoundsIstFromConfig(nowMs);
  const durationMs = Math.max(SHORT_GAP_MIN_MINUTES, params.durationMinutes) * 60_000;
  const isCustomDuration = params.durationMinutes < 60 || params.durationMinutes % 30 !== 0;
  const latestStartMs = bounds.closeMs - durationMs;

  if (latestStartMs < bounds.openMs) return [];

  const autoSchedule = computeAutomaticTodayBookingSchedule({
    selectedSetups: params.selectedSetups,
    durationMinutes: params.durationMinutes,
    sessions: params.sessions,
    bookings: params.bookings,
    nowMs,
    ignoreBookingId: params.ignoreBookingId,
  });

  if (!autoSchedule.valid) {
    return [];
  }

  const selectedEntries = Object.entries(params.selectedSetups).filter(
    ([stationId]) => Boolean(SETUP_CAPACITY_REGISTRY[stationId]),
  );
  const selectedStationIds = selectedEntries.map(([stationId]) => stationId);

  const isCandidateValid = (candidateStartMs: number): boolean => {
    const candidateEndMs = candidateStartMs + durationMs;
    if (candidateStartMs < bounds.openMs) return false;
    if (candidateStartMs < nowMs - 60_000) return false;
    if (candidateEndMs > bounds.closeMs) return false;
    if (selectedEntries.length === 0) return true;
    const gap = isCustomDuration
      ? getUpcomingBookingGapConstraint({
          stationIds: selectedStationIds,
          startMs: candidateStartMs,
          bookings: params.bookings,
          ignoreBookingId: params.ignoreBookingId,
          closeMs: bounds.closeMs,
        })
      : null;
    if (isCustomDuration && !gap?.hasUpcomingBooking) {
      return false;
    }
    return selectedEntries.every(
      ([stationId, playerCount]) =>
        checkSlotAvailability(
          stationId,
          candidateStartMs,
          candidateEndMs,
          params.sessions as GameSession[],
          params.bookings as BookingRecord[],
          params.ignoreBookingId,
          playerCount,
          false,
          nowMs,
          isCustomDuration,
          {
            hasUpcomingGroupBooking: gap?.hasUpcomingBooking,
            enforceUpcomingFiveMinBuffer: true,
          },
        ).available,
    );
  };

  const candidates = new Set<number>();

  // Always include the earliest valid automatic slot first (aligned to 5-min wheel if valid)
  const earliestAligned = roundUpTo5MinMs(autoSchedule.startMs);
  if (isCandidateValid(earliestAligned)) {
    candidates.add(earliestAligned);
  } else if (isCandidateValid(autoSchedule.startMs)) {
    candidates.add(autoSchedule.startMs);
  }

  // Add 30-minute boundary slots through the rest of today's operating hours
  const halfHourMs = 30 * 60_000;
  const firstHalfHour = Math.max(
    bounds.openMs,
    Math.ceil(Math.max(bounds.openMs, nowMs) / halfHourMs) * halfHourMs,
  );
  for (let t = firstHalfHour; t <= latestStartMs; t += halfHourMs) {
    if (isCandidateValid(t)) {
      candidates.add(t);
    }
  }

  const sorted = Array.from(candidates)
    .sort((a, b) => a - b)
    .slice(0, maxSlots);

  return sorted.map((startMs, idx) => {
    const endMs = startMs + durationMs;
    return {
      startMs,
      endMs,
      startLabel: formatClockTime12(startMs),
      endLabel: formatClockTime12(endMs),
      isEarliest: idx === 0,
    };
  });
}

/**
 * Evaluates live availability for all 16 RD setups for the active booking window.
 * - In MANUAL mode with a selected start/end window: checks availability strictly for that exact range
 *   so modifying time immediately refreshes setup eligibility & conflict labels.
 * - In AUTO mode: finds each setup's earliest conflict-free slot today.
 */
export function evaluateAllSetupsAvailabilityForBooking(params: {
  stations: readonly PhysicalStationInfo[];
  selectedSetups: Record<string, number>;
  timeMode: 'AUTO' | 'MANUAL';
  windowStartMs: number;
  windowEndMs: number;
  durationMinutes: number;
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  nowMs?: number;
  ignoreBookingId?: string;
}): Map<string, SetupWindowAvailability> {
  const nowMs = params.nowMs ?? Date.now();
  const bounds = getOperatingBoundsIstFromConfig(nowMs);
  const map = new Map<string, SetupWindowAvailability>();
  const stationInfoById = new Map(params.stations.map((s) => [s.id, s]));
  const closeLabel = formatClockTime12(bounds.closeMs);
  const windowHoursValid =
    params.windowEndMs > params.windowStartMs &&
    params.windowStartMs >= bounds.openMs &&
    params.windowEndMs <= bounds.closeMs &&
    params.windowStartMs >= nowMs - 60_000;

  const windowDurationMinutes = Math.round((params.windowEndMs - params.windowStartMs) / 60_000);
  const isCustomDuration = windowDurationMinutes < 60 || windowDurationMinutes % 30 !== 0;
  const selectedStationIds = Object.keys(params.selectedSetups).filter((id) =>
    Boolean(SETUP_CAPACITY_REGISTRY[id]),
  );
  const hasGroupUpcomingBooking =
    selectedStationIds.length > 0 && windowHoursValid
      ? getUpcomingBookingGapConstraint({
          stationIds: selectedStationIds,
          startMs: params.windowStartMs,
          bookings: params.bookings,
          ignoreBookingId: params.ignoreBookingId,
          closeMs: bounds.closeMs,
        }).hasUpcomingBooking
      : false;

  for (const rule of Object.values(SETUP_CAPACITY_REGISTRY)) {
    const stationInfo = stationInfoById.get(rule.id);
    if (stationInfo?.status === 'maintenance') {
      map.set(rule.id, {
        availableToday: false,
        isImmediate: false,
        statusLabel: 'Maintenance',
        subNote: 'Setup offline for service',
        isMaintenance: true,
      });
      continue;
    }

    const players = params.selectedSetups[rule.id] ?? 1;

    if (params.timeMode === 'MANUAL') {
      if (!windowHoursValid) {
        map.set(rule.id, {
          availableToday: true,
          isImmediate: false,
          statusLabel: 'Check Time',
          subNote: 'Adjust range within today’s hours',
          isMaintenance: false,
        });
        continue;
      }

      const check = checkSlotAvailability(
        rule.id,
        params.windowStartMs,
        params.windowEndMs,
        params.sessions as GameSession[],
        params.bookings as BookingRecord[],
        params.ignoreBookingId,
        players,
        false,
        nowMs,
        isCustomDuration,
        {
          hasUpcomingGroupBooking: hasGroupUpcomingBooking,
          enforceUpcomingFiveMinBuffer: true,
        },
      );

      if (check.available) {
        const isNow = params.windowStartMs <= nowMs + 5 * 60_000;
        map.set(rule.id, {
          availableToday: true,
          isImmediate: isNow,
          statusLabel: isNow ? 'Available Now' : 'Available',
          subNote: `Open ${formatClockTime12(params.windowStartMs)} – ${formatClockTime12(params.windowEndMs)}`,
          isMaintenance: false,
        });
      } else {
        map.set(rule.id, {
          availableToday: false,
          isImmediate: false,
          statusLabel: 'Busy in Slot',
          subNote: check.reason || 'Occupied during selected time',
          isMaintenance: false,
          conflictReason: check.reason || 'Occupied during selected time',
        });
      }
      continue;
    }

    const earliest = findEarliestAvailableStartTodayForSetup(
      rule.id,
      params.durationMinutes,
      players,
      params.sessions,
      params.bookings,
      nowMs,
      params.ignoreBookingId,
    );

    if (!earliest) {
      map.set(rule.id, {
        availableToday: false,
        isImmediate: false,
        statusLabel: 'Full Today',
        subNote: `No free slot left before ${closeLabel}`,
        isMaintenance: false,
      });
    } else if (earliest.isImmediate) {
      map.set(rule.id, {
        availableToday: true,
        isImmediate: true,
        statusLabel: 'Available Now',
        isMaintenance: false,
      });
    } else {
      map.set(rule.id, {
        availableToday: true,
        isImmediate: false,
        statusLabel: `Free ${formatClockTime12(new Date(earliest.startMs).toISOString())}`,
        subNote: 'Next open slot today',
        isMaintenance: false,
      });
    }
  }

  return map;
}
