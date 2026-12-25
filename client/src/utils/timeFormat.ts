/**
 * Canonical Time & Duration Formatting Utilities for RD Game Zone
 * 
 * Rules:
 * 1. Clock times MUST use 12-hour AM/PM format with 2-digit padding:
 *    e.g. '06:00 AM', '09:30 AM', '12:00 PM', '01:00 PM', '06:30 PM', '08:00 PM', '09:30 PM', '11:59 PM', '12:00 AM'.
 * 2. Durations (gaps/availability) MUST use smart human-readable format:
 *    0 -> '0 MIN'
 *    1 -> '1 MIN'
 *    30 -> '30 MIN'
 *    60 -> '1 HOUR' (singular)
 *    80 -> '1 HOUR 20 MIN'
 *    90 -> '1 HOUR 30 MIN'
 *    120 -> '2 HOURS' (plural)
 *    150 -> '2 HOURS 30 MIN'
 *    190 -> '3 HOURS 10 MIN'
 * 3. Running timers MUST remain 'HH:MM:SS' (e.g. '00:54:38', '01:40:00').
 * 4. Countdown timers MUST remain 'MM:SS' (e.g. '05:21', '+03:25').
 */

/**
 * Formats a Date, ISO string, or timestamp into 12-hour AM/PM clock time with leading zero on hour:
 * e.g. '06:00 AM', '12:00 PM', '01:00 PM', '06:30 PM'
 */
export function formatClockTime12(dateOrIso?: string | Date | number | null): string {
  if (!dateOrIso) return '—';
  try {
    const d = typeof dateOrIso === 'string' || typeof dateOrIso === 'number' 
      ? new Date(dateOrIso) 
      : dateOrIso;
    if (isNaN(d.getTime())) return String(dateOrIso);

    // Session rules use India time. Formatting the instant explicitly avoids
    // showing a different start/end time when a staff tablet is in another
    // browser or device timezone.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).formatToParts(d);
    const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || '';
    const hour = read('hour').padStart(2, '0');
    const minute = read('minute').padStart(2, '0');
    const period = read('dayPeriod').toUpperCase();
    return `${hour}:${minute} ${period}`;
  } catch {
    return String(dateOrIso);
  }
}

/**
 * Formats a start and end time into 'START → END' in 12-hour AM/PM format:
 * e.g. '06:00 PM → 07:00 PM'
 */
export function formatSlot12(startIso?: string | Date | number | null, endIso?: string | Date | number | null): string {
  if (!startIso) return '—';
  const s = formatClockTime12(startIso);
  if (!endIso) return s;
  const e = formatClockTime12(endIso);
  return `${s} → ${e}`;
}

/**
 * Converts minutes into a clean human-readable duration:
 * 0 -> '0 MIN'
 * 1 -> '1 MIN'
 * 30 -> '30 MIN'
 * 60 -> '1 HOUR'
 * 80 -> '1 HOUR 20 MIN'
 * 90 -> '1 HOUR 30 MIN'
 * 120 -> '2 HOURS'
 * 150 -> '2 HOURS 30 MIN'
 * 190 -> '3 HOURS 10 MIN'
 */
export function formatDurationHuman(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins === 0) return '0 MIN';
  if (mins < 60) {
    return mins === 1 ? '1 MIN' : `${mins} MIN`;
  }

  const hours = Math.floor(mins / 60);
  const remainderMins = mins % 60;
  const hourWord = hours === 1 ? 'HOUR' : 'HOURS';

  if (remainderMins === 0) {
    return `${hours} ${hourWord}`;
  }

  const remStr = remainderMins < 10 ? '0' + remainderMins : remainderMins;
  return `${hours} ${hourWord} ${remStr} MIN`;
}

/**
 * Human-friendly duration in standard staff format:
 * e.g. '2 hours', '2 hr 30 min', '45 min', '1 hour'
 */
export function formatDurationHumanFriendly(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins === 0) return '0 min';
  if (mins < 60) return `${mins} min`;

  const hours = Math.floor(mins / 60);
  const remainderMins = mins % 60;

  if (remainderMins === 0) {
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  return `${hours} hr ${remainderMins} min`;
}

/**
 * Formats seconds into HH:MM:SS for running timers (duration):
 * e.g. 3278 -> '00:54:38'
 */
export function formatHHMMSS(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Formats seconds into MM:SS for countdowns (duration):
 * e.g. 321 -> '05:21'
 */
export function formatMMSS(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Converts minutes into a compact human-readable duration for tight spaces:
 * e.g. '30 MIN', '1 H', '1 H 30 MIN', '1 H 40 MIN', '2 H', '2 H 30 MIN'
 */
export function formatDurationCompact(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins === 0) return '0 MIN';
  if (mins < 60) return `${mins} MIN`;

  const hours = Math.floor(mins / 60);
  const remainderMins = mins % 60;

  if (remainderMins === 0) {
    return `${hours} H`;
  }
  return `${hours} H ${remainderMins} MIN`;
}

export const SHOP_OPERATING_HOURS = {
  openHour: 10,
  openMinute: 0,
  closeHour: 23,
  closeMinute: 30,
  closeMidnightHour: 23.5, // 11:30 PM Asia/Kolkata closing
  label: '10:00 AM → 11:30 PM'
};

export const INDIA_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // +05:30 in milliseconds

export const REGULAR_SESSION_DURATION = {
  minMinutes: 60, // Starting from 1 HOUR (60 MIN)
  maxMinutes: 300, // Up to 5 HOURS (300 MIN)
  stepMinutes: 60, // Clean 1-hour increments: 1h, 2h, 3h, 4h, 5h
  allowedDurations: [60, 120, 180, 240, 300],
  minLabel: '1 HOUR',
  maxLabel: '5 HOURS',
};

/**
 * Validates regular session duration: strictly in clean 1-hour increments (60, 120, 180, 240, 300 minutes),
 * or allows custom short-gap durations (10..300 minutes) when isShortGap is true.
 */
export function validateRegularDurationMinutes(minutes: number, isShortGap?: boolean): { valid: boolean; error?: string } {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
    return { valid: false, error: 'Regular session duration must be strictly 1, 2, 3, 4, or 5 hours.' };
  }
  if (isShortGap) {
    if (!Number.isInteger(minutes) || minutes < 10 || minutes > 300) {
      return { valid: false, error: 'Short-gap duration must be between 10 minutes and 5 hours (300 minutes).' };
    }
    return { valid: true };
  }
  if (![60, 120, 180, 240, 300].includes(minutes)) {
    return { valid: false, error: 'Regular session duration must be strictly 1, 2, 3, 4, or 5 hours.' };
  }
  return { valid: true };
}

/**
 * Validates Advanced Booking duration:
 * - Standard bookings: 60..300 minutes in 30-minute increments.
 * - Short-gap exception: 10..300 whole minutes when justified by an upcoming confirmed booking.
 */
export function validateBookingDurationMinutes(minutes: number, isShortGap?: boolean): { valid: boolean; error?: string } {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || !Number.isInteger(minutes)) {
    return { valid: false, error: 'Booking duration must be a whole number of minutes.' };
  }
  if (isShortGap) {
    if (minutes < 10 || minutes > 300) {
      return { valid: false, error: 'Short-gap booking duration must be between 10 minutes and 5 hours (300 minutes).' };
    }
    return { valid: true };
  }
  if (minutes < 60 || minutes > 300 || minutes % 30 !== 0) {
    return { valid: false, error: 'Booking duration must be between 1 hour and 5 hours in 30-minute increments.' };
  }
  return { valid: true };
}

/**
 * Returns operating hours boundary for a business day in Asia/Kolkata timezone:
 * openTime: 10:00 AM of that day
 * closeTime (and closeMidnight alias for compatibility): 11:30 PM of that day (23:30 IST)
 * 
 * Uses strict Asia/Kolkata calculation without relying on local system/browser timezone.
 */
export function getOperatingDayLimits(dateOrIso?: string | Date | number | null): { openTime: Date; closeMidnight: Date; closeTime: Date } {
  const d = dateOrIso ? (typeof dateOrIso === 'string' || typeof dateOrIso === 'number' ? new Date(dateOrIso) : dateOrIso) : new Date();
  const t = d.getTime();

  // Shift by +5:30 to extract UTC year, month, date matching Asia/Kolkata calendar day
  const istDate = new Date(t + IST_OFFSET_MS);
  const y = istDate.getUTCFullYear();
  const m = istDate.getUTCMonth();
  const date = istDate.getUTCDate();

  // 10:00 AM IST = Date.UTC(y, m, date, 10, 0, 0) - IST_OFFSET_MS
  const openTime = new Date(Date.UTC(y, m, date, 10, 0, 0) - IST_OFFSET_MS);
  // 11:30 PM IST (end of business day) = Date.UTC(y, m, date, 23, 30, 0) - IST_OFFSET_MS
  const closeTime = new Date(Date.UTC(y, m, date, 23, 30, 0) - IST_OFFSET_MS);

  return { openTime, closeMidnight: closeTime, closeTime };
}

/**
 * Returns the closing boundary instant in milliseconds for the business day of the given timestamp (11:30 PM IST).
 */
export function getOperatingMidnightMs(dateOrIso?: string | Date | number | null): number {
  return getOperatingDayLimits(dateOrIso).closeTime.getTime();
}

/**
 * Returns the closing boundary instant in milliseconds (11:30 PM IST).
 */
export function getOperatingCloseMs(dateOrIso?: string | Date | number | null): number {
  return getOperatingDayLimits(dateOrIso).closeTime.getTime();
}

/**
 * Returns the opening instant in milliseconds for the business day of the given timestamp (10:00 AM IST).
 */
export function getOperatingOpenMs(dateOrIso?: string | Date | number | null): number {
  return getOperatingDayLimits(dateOrIso).openTime.getTime();
}

/**
 * Returns the Asia/Kolkata business date string (YYYY-MM-DD) for a given instant.
 */
export function getOperatingBusinessDateStr(dateOrIso?: string | Date | number | null): string {
  const d = dateOrIso ? (typeof dateOrIso === 'string' || typeof dateOrIso === 'number' ? new Date(dateOrIso) : dateOrIso) : new Date();
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Checks if the shop is currently closed in Asia/Kolkata.
 * Operating day is strictly 10:00 AM -> 11:30 PM.
 * Before 10:00 AM or at/after 11:30 PM, the shop is CLOSED.
 */
export function isShopClosed(dateOrIso?: string | Date | number | null): boolean {
  const d = dateOrIso ? (typeof dateOrIso === 'string' || typeof dateOrIso === 'number' ? new Date(dateOrIso) : dateOrIso) : new Date();
  const istDate = new Date(d.getTime() + IST_OFFSET_MS);
  const hour = istDate.getUTCHours();
  const minute = istDate.getUTCMinutes();
  if (hour < 10) return true;
  if (hour > 23) return true;
  if (hour === 23 && minute >= 30) return true;
  return false;
}

/**
 * Standard 27 30-minute booking slots between 10:00 AM and 11:00 PM (all ending at or before 11:30 PM)
 */
export const STANDARD_BOOKING_SLOTS: Array<{ hour: number; minute: number; label: string }> = [
  { hour: 10, minute: 0, label: '10:00 AM' },
  { hour: 10, minute: 30, label: '10:30 AM' },
  { hour: 11, minute: 0, label: '11:00 AM' },
  { hour: 11, minute: 30, label: '11:30 AM' },
  { hour: 12, minute: 0, label: '12:00 PM' },
  { hour: 12, minute: 30, label: '12:30 PM' },
  { hour: 13, minute: 0, label: '01:00 PM' },
  { hour: 13, minute: 30, label: '01:30 PM' },
  { hour: 14, minute: 0, label: '02:00 PM' },
  { hour: 14, minute: 30, label: '02:30 PM' },
  { hour: 15, minute: 0, label: '03:00 PM' },
  { hour: 15, minute: 30, label: '03:30 PM' },
  { hour: 16, minute: 0, label: '04:00 PM' },
  { hour: 16, minute: 30, label: '04:30 PM' },
  { hour: 17, minute: 0, label: '05:00 PM' },
  { hour: 17, minute: 30, label: '05:30 PM' },
  { hour: 18, minute: 0, label: '06:00 PM' },
  { hour: 18, minute: 30, label: '06:30 PM' },
  { hour: 19, minute: 0, label: '07:00 PM' },
  { hour: 19, minute: 30, label: '07:30 PM' },
  { hour: 20, minute: 0, label: '08:00 PM' },
  { hour: 20, minute: 30, label: '08:30 PM' },
  { hour: 21, minute: 0, label: '09:00 PM' },
  { hour: 21, minute: 30, label: '09:30 PM' },
  { hour: 22, minute: 0, label: '10:00 PM' },
  { hour: 22, minute: 30, label: '10:30 PM' },
  { hour: 23, minute: 0, label: '11:00 PM' }
];

/**
 * Validates whether a booking start and duration fit completely within operating hours:
 * 10:00 AM → 11:30 PM.
 * Exact 11:30 PM end is valid. Anything beyond is rejected.
 */
export function validateBookingOperatingHours(
  startIsoOrDate: string | Date | number,
  durationMinutes: number
): { valid: boolean; error?: string; maxAllowedMinutes: number } {
  const start = typeof startIsoOrDate === 'string' || typeof startIsoOrDate === 'number' 
    ? new Date(startIsoOrDate) 
    : startIsoOrDate;

  const { openTime, closeTime } = getOperatingDayLimits(start);

  if (start < openTime) {
    return {
      valid: false,
      error: 'Booking cannot start before operating hours (10:00 AM).',
      maxAllowedMinutes: 0
    };
  }

  if (start >= closeTime) {
    return {
      valid: false,
      error: 'Booking cannot start at or after closing time (11:30 PM). Latest start is 11:00 PM.',
      maxAllowedMinutes: 0
    };
  }

  const maxAllowedMinutes = Math.max(0, Math.floor((closeTime.getTime() - start.getTime()) / 60000));
  const endMs = start.getTime() + durationMinutes * 60000;

  if (endMs > closeTime.getTime()) {
    return {
      valid: false,
      error: `Booking cannot extend beyond closing time (11:30 PM). Selected duration ${formatDurationHuman(durationMinutes)} exceeds available window of ${formatDurationHuman(maxAllowedMinutes)}.`,
      maxAllowedMinutes
    };
  }

  return {
    valid: true,
    maxAllowedMinutes
  };
}

/**
 * Checks whether a session is currently active in the current operating day.
 * Must have status 'active' or 'paused', and its timestamp must not have reached
 * the 11:30 PM closing boundary for that operating day.
 */
export function isSessionActiveInOperatingDay(
  session: { status?: string; actualStartTime?: string | null; startTime?: string | null },
  nowMs: number = Date.now()
): boolean {
  if (!session) return false;
  if (session.status !== 'active' && session.status !== 'paused') return false;
  const startRaw = session.actualStartTime || session.startTime;
  const startMs = startRaw ? new Date(startRaw).getTime() : nowMs;
  if (!Number.isFinite(startMs)) return false;
  const closeMs = getOperatingMidnightMs(startMs);
  return nowMs < closeMs;
}

/**
 * Formats remaining time for occupied setups:
 * e.g. '2h 15m remaining', '45m remaining', '12m remaining', '5m remaining', 'TIME OVER +03:25'
 */
export function formatRemainingTime(endMs: number, nowMs: number = Date.now()): string {
  const diffMs = endMs - nowMs;
  if (diffMs <= 0) {
    const overtimeSec = Math.floor(Math.abs(diffMs) / 1000);
    const mm = String(Math.floor(overtimeSec / 60)).padStart(2, '0');
    const ss = String(overtimeSec % 60).padStart(2, '0');
    return `TIME OVER +${mm}:${ss}`;
  }
  const mins = Math.ceil(diffMs / 60_000);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m remaining` : `${h}h remaining`;
  }
  return `${mins}m remaining`;
}

/**
 * Formats elapsed time for Open Timer:
 * e.g. '1h 18m', '45m', '8m'
 */
export function formatElapsedTime(startMs: number, nowMs: number = Date.now()): string {
  const elapsedMins = Math.max(0, Math.floor((nowMs - startMs) / 60_000));
  if (elapsedMins >= 60) {
    const h = Math.floor(elapsedMins / 60);
    const m = elapsedMins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${elapsedMins}m`;
}
