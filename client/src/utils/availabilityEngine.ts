/**
 * Shared Availability Engine — RD Dashboard
 *
 * Centralised, authoritative pure-function availability, capacity, and conflict detection.
 * Used across Board, Active Sessions, Bookings, Availability, New Session, ExtendModal.
 *
 * Business rules enforced:
 * - Operating window: 10:00 AM → 11:30 PM IST (Asia/Kolkata)
 * - Open Timers block the setup entirely (no predictable end) until ended
 * - Fixed Time: Max duration 10 hours / 600 minutes (in 30-min intervals)
 * - Exactly 16 physical setups:
 *     32" PS4 (32 A, 32 B, 32 C)       -> Max 1 player each
 *     50" PS5 (50 A, 50 B, 50 C)       -> Max 2 players each
 *     65" PS5 (65 A, 65 B)             -> Max 4 players each
 *     PC Arena (PRO PC 01, PRO PC 02, PC 03 - PC 08) -> Max 1 player each
 * - NEVER allow 50" PS4
 * - Overtime buffer: 12 minutes (720s) post-scheduled end
 */

import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import { getOperatingDayLimits, formatClockTime12, formatDurationHumanFriendly, formatElapsedTime, isShopClosed } from './timeFormat.ts';
import { isSessionEndedAtClosing, AUTO_END_OVERTIME_SECONDS } from './sessionTiming.ts';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ConflictDetail {
  type: 'ACTIVE_SESSION' | 'OPEN_TIMER' | 'BOOKING_OVERLAP' | 'OVERTIME_BUFFER' | 'OUTSIDE_HOURS' | 'CAPACITY_EXCEEDED' | 'INVALID_SETUP';
  description: string;
  /** The conflicting entity ID (session or booking) */
  entityId: string;
  entityName: string;
  /** The overlap window [start, end] in epoch ms */
  overlapStartMs: number;
  overlapEndMs: number;
}

export interface SlotAvailabilityResult {
  available: boolean;
  conflicts: ConflictDetail[];
  /** Maximum minutes this slot could run before hitting the next conflict or closing time */
  maxDurationMinutes: number;
  /** Human-readable explanation of why unavailable, or undefined if available */
  reason?: string;
}

export interface ExtensionAvailabilityResult {
  canExtend: boolean;
  maxAdditionalMinutes: number;
  conflicts: ConflictDetail[];
  /** The next booking that would be blocked, if any */
  nextBooking?: BookingRecord;
  reason?: string;
}

export interface FreeSlot {
  startMs: number;
  endMs: number;
  durationMinutes: number;
}

export interface GroupBookingItemRequest {
  stationId: string;
  startMs: number;
  endMs: number;
  playerCount: number;
}

export interface GroupAvailabilityResult {
  allAvailable: boolean;
  itemResults: Record<string, SlotAvailabilityResult>;
  summaryReason?: string;
}

// ─── Constants & Setup Definitions ──────────────────────────────────────────

/** 1-minute internal safety buffer in milliseconds (Sections 14, 15, 16) */
export const INTERNAL_SAFETY_BUFFER_MS = 60_000;

export const MAX_NORMAL_DURATION_MINUTES = 300; // 5 hours max for normal booking/session selector
export const MAX_FIXED_DURATION_MINUTES = 600; // 10 hours architectural safety limit
export const MIN_FIXED_DURATION_MINUTES = 60; // 1 hour minimum for normal selection
export const SHORT_GAP_MIN_MINUTES = 10; // minimum short-gap duration when justified by upcoming booking
export const SHORT_GAP_PREP_BUFFER_MINUTES = 5;
export const SHORT_GAP_PREP_BUFFER_MS = SHORT_GAP_PREP_BUFFER_MINUTES * 60_000;

export interface UpcomingBookingGapConstraint {
  hasUpcomingBooking: boolean;
  earliestBooking: BookingRecord | null;
  earliestBookingStationId: string | null;
  earliestBookingStationName: string | null;
  nextBookingStartMs: number | null;
  nextBookingStartLabel: string | null;
  latestPermittedEndMs: number;
  latestPermittedEndLabel: string;
  maxDurationMinutes: number;
  isShortGapEligible: boolean;
  prepBufferMinutes: number;
}

export interface SlotAvailabilityOptions {
  hasUpcomingGroupBooking?: boolean;
  ignoreBookingIds?: readonly string[];
  enforceUpcomingFiveMinBuffer?: boolean;
}

export interface SetupCapacityRule {
  id: string;
  name: string;
  category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
}

export const SETUP_CAPACITY_REGISTRY: Record<string, SetupCapacityRule> = {
  '32-ps4-a': { id: '32-ps4-a', name: '32 A PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  '32-ps4-b': { id: '32-ps4-b', name: '32 B PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  '32-ps4-c': { id: '32-ps4-c', name: '32 C PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  '50-ps5-a': { id: '50-ps5-a', name: '50 A PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  '50-ps5-b': { id: '50-ps5-b', name: '50 B PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  '32-ps4-d': { id: '32-ps4-d', name: '50 C PS4', category: '50_ps4', platform: 'PS4', maxPlayers: 2 },
  '65-ps5-a': { id: '65-ps5-a', name: '65 A PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  '65-ps5-b': { id: '65-ps5-b', name: '65 B PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  'pc-01':    { id: 'pc-01',    name: 'PRO PC 01', category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-02':    { id: 'pc-02',    name: 'PRO PC 02', category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-03':    { id: 'pc-03',    name: 'PC 03',     category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-04':    { id: 'pc-04',    name: 'PC 04',     category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-05':    { id: 'pc-05',    name: 'PC 05',     category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-06':    { id: 'pc-06',    name: 'PC 06',     category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-07':    { id: 'pc-07',    name: 'PC 07',     category: 'pc',     platform: 'PC',  maxPlayers: 1 },
  'pc-08':    { id: 'pc-08',    name: 'PC 08',     category: 'pc',     platform: 'PC',  maxPlayers: 1 },
};

// ─── Core Helpers ────────────────────────────────────────────────────────────

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && aEnd > bStart;
}

export function sessionEffectiveEndMs(session: GameSession): number | null {
  if (session.mode === 'OPEN_TIMER') return null; // no predictable end
  const raw = session.currentEndTime || session.endTime;
  if (!raw) return null;
  return new Date(raw).getTime();
}

function sessionOccupiedRangeMs(session: GameSession): { startMs: number; endMs: number | null } {
  const startMs = new Date(session.actualStartTime || session.startTime).getTime();
  const effectiveEnd = sessionEffectiveEndMs(session);
  if (effectiveEnd === null) {
    // Open timer — blocks indefinitely until manually ended
    return { startMs, endMs: null };
  }
  // Fixed session occupies through scheduled end + 10-minute TIME OVER grace + 1-minute internal safety buffer
  const { closeTime } = getOperatingDayLimits(startMs);
  const autoEndMs = Math.min(effectiveEnd + AUTO_END_OVERTIME_SECONDS * 1000, closeTime.getTime());
  return { startMs, endMs: autoEndMs + INTERNAL_SAFETY_BUFFER_MS };
}

/**
 * Validate that a setup exists and player count does not exceed capacity.
 */
export function validateSetupCapacity(
  stationId: string,
  playerCount: number,
): { valid: boolean; error?: string; maxPlayers?: number } {
  const rule = SETUP_CAPACITY_REGISTRY[stationId];
  if (!rule) {
    return { valid: false, error: `Invalid or unknown setup: ${stationId}` };
  }
  if (playerCount < 1) {
    return { valid: false, error: 'Player count must be at least 1.', maxPlayers: rule.maxPlayers };
  }
  if (playerCount > rule.maxPlayers) {
    return {
      valid: false,
      error: `${rule.name} allows a maximum of ${rule.maxPlayers} player${rule.maxPlayers > 1 ? 's' : ''} (requested ${playerCount}).`,
      maxPlayers: rule.maxPlayers,
    };
  }
  return { valid: true, maxPlayers: rule.maxPlayers };
}

/**
 * Format conflict details into a single human-readable explanation sentence.
 */
export function formatConflictExplanation(conflicts: ConflictDetail[]): string {
  if (conflicts.length === 0) return '';
  return conflicts.map((c) => c.description).join('. ');
}

// ─── Slot Availability Check ─────────────────────────────────────────────────

/**
 * Resolves the earliest qualifying upcoming confirmed booking ('SCHEDULED' or 'READY')
 * across a list of setup IDs after `startMs`, together with the exact 5-minute preparation
 * buffer boundary (`latestPermittedEndMs = min(closeMs, nextBookingStartMs - 5m)`).
 */
export function getUpcomingBookingGapConstraint(params: {
  stationIds: readonly string[];
  startMs: number;
  bookings: readonly BookingRecord[];
  ignoreBookingId?: string;
  ignoreBookingIds?: readonly string[];
  closeMs?: number;
}): UpcomingBookingGapConstraint {
  const { closeTime } = getOperatingDayLimits(params.startMs);
  const effectiveCloseMs = params.closeMs ?? closeTime.getTime();
  const stationSet = new Set(params.stationIds.filter(Boolean));
  const ignored = new Set<string>(params.ignoreBookingIds ?? []);
  if (params.ignoreBookingId) ignored.add(params.ignoreBookingId);

  let earliestBooking: BookingRecord | null = null;
  let nextBookingStartMs: number | null = null;

  if (stationSet.size > 0) {
    for (const booking of params.bookings) {
      if (!stationSet.has(booking.stationId)) continue;
      if (booking.status !== 'SCHEDULED' && booking.status !== 'READY') continue;
      if (ignored.has(booking.id)) continue;
      const bStart = new Date(booking.scheduledStartTime).getTime();
      if (!Number.isFinite(bStart)) continue;
      if (bStart <= params.startMs || bStart > effectiveCloseMs) continue;
      if (nextBookingStartMs === null || bStart < nextBookingStartMs) {
        nextBookingStartMs = bStart;
        earliestBooking = booking;
      }
    }
  }

  const rawLatestPermittedEndMs =
    nextBookingStartMs !== null
      ? Math.min(effectiveCloseMs, nextBookingStartMs - SHORT_GAP_PREP_BUFFER_MS)
      : effectiveCloseMs;
  const latestPermittedEndMs = Math.floor(rawLatestPermittedEndMs / 60_000) * 60_000;

  const rawMaxMins = Math.floor((latestPermittedEndMs - params.startMs) / 60_000);
  const maxDurationMinutes = Math.max(0, Math.min(MAX_NORMAL_DURATION_MINUTES, rawMaxMins));
  const earliestStationName = earliestBooking
    ? SETUP_CAPACITY_REGISTRY[earliestBooking.stationId]?.name ||
      earliestBooking.stationName ||
      earliestBooking.stationId
    : null;

  return {
    hasUpcomingBooking: earliestBooking !== null,
    earliestBooking,
    earliestBookingStationId: earliestBooking?.stationId ?? null,
    earliestBookingStationName: earliestStationName,
    nextBookingStartMs,
    nextBookingStartLabel:
      nextBookingStartMs !== null ? formatClockTime12(nextBookingStartMs) : null,
    latestPermittedEndMs,
    latestPermittedEndLabel: formatClockTime12(latestPermittedEndMs),
    maxDurationMinutes,
    isShortGapEligible:
      earliestBooking !== null && maxDurationMinutes >= SHORT_GAP_MIN_MINUTES,
    prepBufferMinutes: SHORT_GAP_PREP_BUFFER_MINUTES,
  };
}

/**
 * Check if a station is available for a given time window.
 *
 * @param stationId The station to check
 * @param startMs   Proposed slot start (epoch ms)
 * @param endMs     Proposed slot end (epoch ms)
 * @param sessions  All current active/paused sessions
 * @param bookings  All current scheduled/ready/active bookings
 * @param excludeBookingId  Optional booking ID to exclude (for reschedule checks)
 * @param playerCount Optional player count to check capacity
 */
export function checkSlotAvailability(
  stationId: string,
  startMs: number,
  endMs: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  excludeBookingId?: string,
  playerCount?: number,
  isOpenTimer?: boolean,
  currentNowMs?: number,
  allowShortGap?: boolean,
  options?: SlotAvailabilityOptions,
): SlotAvailabilityResult {
  const conflicts: ConflictDetail[] = [];
  const setupRule = SETUP_CAPACITY_REGISTRY[stationId];
  const stationDisplayName = setupRule?.name || stationId;
  const excludedIds = new Set<string>(options?.ignoreBookingIds ?? []);
  if (excludeBookingId) excludedIds.add(excludeBookingId);

  // 0. Check capacity if player count provided
  if (playerCount !== undefined) {
    const capCheck = validateSetupCapacity(stationId, playerCount);
    if (!capCheck.valid) {
      conflicts.push({
        type: 'CAPACITY_EXCEEDED',
        description: capCheck.error || 'Capacity exceeded',
        entityId: stationId,
        entityName: stationDisplayName,
        overlapStartMs: startMs,
        overlapEndMs: endMs,
      });
    }
  }

  // 1. Check operating window (10:00 AM -> 11:30 PM IST)
  const { openTime, closeTime } = getOperatingDayLimits(startMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();

  if (isShopClosed(startMs) || startMs < openMs) {
    conflicts.push({
      type: 'OUTSIDE_HOURS',
      description: `Shop is closed. Operating hours: 10:00 AM – 11:30 PM IST (${formatClockTime12(openTime)} – ${formatClockTime12(closeTime)})`,
      entityId: '',
      entityName: 'Operating Window',
      overlapStartMs: startMs,
      overlapEndMs: Math.min(endMs, openMs),
    });
  }

  if (endMs > closeMs) {
    conflicts.push({
      type: 'OUTSIDE_HOURS',
      description: `Crosses 11:30 PM hard closing time (${formatClockTime12(closeTime)})`,
      entityId: '',
      entityName: 'Operating Window',
      overlapStartMs: Math.max(startMs, closeMs),
      overlapEndMs: endMs,
    });
  }

  const stationBookings = bookings.filter(
    (b) =>
      b.stationId === stationId &&
      ['SCHEDULED', 'READY', 'ACTIVE'].includes(b.status) &&
      !excludedIds.has(b.id),
  );

  const hasStationUpcomingConfirmed = stationBookings.some((b) => {
    if (b.status !== 'SCHEDULED' && b.status !== 'READY') return false;
    const bStart = new Date(b.scheduledStartTime).getTime();
    return Number.isFinite(bStart) && bStart > startMs && bStart <= closeMs;
  });

  // Duration sanity check (60 to 300 minutes normal range; 10 to 300m when short-gap justified)
  if (!isOpenTimer) {
    const requestedDurationMins = Math.round((endMs - startMs) / 60000);
    const usesShortGap =
      Boolean(allowShortGap) &&
      (requestedDurationMins < MIN_FIXED_DURATION_MINUTES || requestedDurationMins % 30 !== 0);

    if (usesShortGap) {
      if (requestedDurationMins < SHORT_GAP_MIN_MINUTES) {
        conflicts.push({
          type: 'OUTSIDE_HOURS',
          description: `Short-gap duration (${formatDurationHumanFriendly(requestedDurationMins)}) is below the 10-minute minimum`,
          entityId: '',
          entityName: 'Session Limit',
          overlapStartMs: startMs,
          overlapEndMs: endMs,
        });
      } else if (requestedDurationMins > MAX_NORMAL_DURATION_MINUTES) {
        conflicts.push({
          type: 'OUTSIDE_HOURS',
          description: `Duration (${formatDurationHumanFriendly(requestedDurationMins)}) exceeds maximum allowed length (5 hours / 300 min)`,
          entityId: '',
          entityName: 'Session Limit',
          overlapStartMs: startMs,
          overlapEndMs: endMs,
        });
      } else if (!hasStationUpcomingConfirmed && !options?.hasUpcomingGroupBooking) {
        conflicts.push({
          type: 'OUTSIDE_HOURS',
          description: `Duration (${formatDurationHumanFriendly(requestedDurationMins)}) requires an upcoming confirmed booking on a selected setup`,
          entityId: '',
          entityName: 'Session Limit',
          overlapStartMs: startMs,
          overlapEndMs: endMs,
        });
      }
    } else if (requestedDurationMins < MIN_FIXED_DURATION_MINUTES) {
      conflicts.push({
        type: 'OUTSIDE_HOURS',
        description: `Duration (${formatDurationHumanFriendly(requestedDurationMins)}) is below minimum allowed session length (1 hour / 60 min)`,
        entityId: '',
        entityName: 'Session Limit',
        overlapStartMs: startMs,
        overlapEndMs: endMs,
      });
    } else if (requestedDurationMins > MAX_NORMAL_DURATION_MINUTES) {
      conflicts.push({
        type: 'OUTSIDE_HOURS',
        description: `Duration (${formatDurationHumanFriendly(requestedDurationMins)}) exceeds maximum allowed session length (5 hours / 300 min)`,
        entityId: '',
        entityName: 'Session Limit',
        overlapStartMs: startMs,
        overlapEndMs: endMs,
      });
    }
  }

  // 2. Check active/paused sessions on this station (excluding sessions that reached auto-end)
  const nowMs = currentNowMs !== undefined ? currentNowMs : Date.now();
  const stationSessions = sessions.filter(
    (s) =>
      s.stationId === stationId &&
      ['active', 'paused'].includes(s.status) &&
      !isSessionEndedAtClosing(s, nowMs),
  );

  for (const session of stationSessions) {
    const range = sessionOccupiedRangeMs(session);

    if (range.endMs === null) {
      // Open timer — blocks the setup until manually ended
      if (range.startMs < endMs) {
        conflicts.push({
          type: 'OPEN_TIMER',
          description: `Occupied by Open Timer (${session.customerName}) running since ${formatClockTime12(session.actualStartTime)} with no fixed end`,
          entityId: session.id,
          entityName: session.customerName,
          overlapStartMs: Math.max(startMs, range.startMs),
          overlapEndMs: endMs,
        });
      }
    } else if (rangesOverlap(startMs, endMs, range.startMs, range.endMs)) {
      const scheduledEnd = sessionEffectiveEndMs(session);
      const isOvertimeOnly = scheduledEnd !== null && startMs >= scheduledEnd && startMs < range.endMs;

      conflicts.push({
        type: isOvertimeOnly ? 'OVERTIME_BUFFER' : 'ACTIVE_SESSION',
        description: isOvertimeOnly
          ? `Within 10-minute TIME OVER grace period of ${session.customerName}'s session`
          : `Active session: ${session.customerName} (until ${formatClockTime12(session.currentEndTime)})`,
        entityId: session.id,
        entityName: session.customerName,
        overlapStartMs: Math.max(startMs, range.startMs),
        overlapEndMs: Math.min(endMs, range.endMs),
      });
    }
  }

  // Check closing buffer for Open Timer (cannot start within 10m of 11:30 PM)
  if (isOpenTimer && (startMs >= closeMs || closeMs - startMs < 10 * 60_000)) {
    conflicts.push({
      type: 'OUTSIDE_HOURS',
      description: 'Open Timer cannot be started within 10 minutes of 11:30 PM closing time',
      entityId: '',
      entityName: 'Operating Window',
      overlapStartMs: startMs,
      overlapEndMs: closeMs,
    });
  }

  // 3. Check existing bookings on this station
  const enforceFiveMinBuffer = Boolean(allowShortGap) || Boolean(options?.enforceUpcomingFiveMinBuffer);

  for (const booking of stationBookings) {
    const bStart = new Date(booking.scheduledStartTime).getTime();
    const bEnd = new Date(booking.scheduledEndTime).getTime();
    const isUpcomingConfirmed =
      (booking.status === 'SCHEDULED' || booking.status === 'READY') && bStart > startMs;

    if (isOpenTimer && bStart >= startMs && bStart <= closeMs) {
      // Future Advanced Booking strictly blocks Open Timer on this physical setup!
      conflicts.push({
        type: 'BOOKING_OVERLAP',
        description: `Cannot start Open Timer: setup has an upcoming reservation at ${formatClockTime12(booking.scheduledStartTime)} (${booking.customerName})`,
        entityId: booking.id,
        entityName: booking.customerName,
        overlapStartMs: bStart,
        overlapEndMs: bEnd,
      });
    } else if (rangesOverlap(startMs, endMs, bStart, bEnd)) {
      conflicts.push({
        type: 'BOOKING_OVERLAP',
        description: `Booked by ${booking.customerName} (${formatClockTime12(booking.scheduledStartTime)} → ${formatClockTime12(booking.scheduledEndTime)})`,
        entityId: booking.id,
        entityName: booking.customerName,
        overlapStartMs: Math.max(startMs, bStart),
        overlapEndMs: Math.min(endMs, bEnd),
      });
    } else if (
      !isOpenTimer &&
      enforceFiveMinBuffer &&
      isUpcomingConfirmed &&
      endMs > bStart - SHORT_GAP_PREP_BUFFER_MS
    ) {
      const latestPermitted = formatClockTime12(bStart - SHORT_GAP_PREP_BUFFER_MS);
      conflicts.push({
        type: 'BOOKING_OVERLAP',
        description: `Must end by ${latestPermitted} (5-minute preparation gap before ${formatClockTime12(booking.scheduledStartTime)} booking for ${booking.customerName})`,
        entityId: booking.id,
        entityName: booking.customerName,
        overlapStartMs: Math.max(startMs, bStart - SHORT_GAP_PREP_BUFFER_MS),
        overlapEndMs: bStart,
      });
    }
  }

  // 4. Calculate max available duration from startMs
  let maxEndMs = closeMs; // cannot go past 11:30 PM closing

  for (const session of stationSessions) {
    const range = sessionOccupiedRangeMs(session);
    if (range.endMs === null) {
      if (range.startMs <= startMs) {
        maxEndMs = startMs;
        break;
      }
      maxEndMs = Math.min(maxEndMs, range.startMs);
    } else if (range.startMs > startMs) {
      maxEndMs = Math.min(maxEndMs, range.startMs);
    } else if (range.endMs > startMs) {
      maxEndMs = startMs; // starts during occupied range
      break;
    }
  }

  for (const booking of stationBookings) {
    const bStart = new Date(booking.scheduledStartTime).getTime();
    if (bStart > startMs) {
      const isUpcomingConfirmed = booking.status === 'SCHEDULED' || booking.status === 'READY';
      const limit =
        enforceFiveMinBuffer && isUpcomingConfirmed
          ? Math.max(startMs, bStart - SHORT_GAP_PREP_BUFFER_MS)
          : bStart;
      maxEndMs = Math.min(maxEndMs, limit);
    }
  }

  const maxDurationMinutes = Math.min(
    MAX_FIXED_DURATION_MINUTES,
    Math.max(0, Math.floor((maxEndMs - startMs) / 60_000)),
  );

  const available = conflicts.length === 0;
  const reason = available ? undefined : formatConflictExplanation(conflicts);

  return {
    available,
    conflicts,
    maxDurationMinutes,
    reason,
  };
}

// ─── Group Availability Check ────────────────────────────────────────────────

/**
 * Authoritative availability check for a Group Booking.
 * Evaluates each independent item (setup, start, end, players) and returns whether all are free.
 */
export function checkGroupAvailability(
  items: GroupBookingItemRequest[],
  sessions: GameSession[],
  bookings: BookingRecord[],
  excludeBookingId?: string,
): GroupAvailabilityResult {
  const itemResults: Record<string, SlotAvailabilityResult> = {};
  let allAvailable = true;
  const conflictDescriptions: string[] = [];

  // Check for duplicate setups within the same group request
  const usedStations = new Set<string>();
  for (const item of items) {
    if (usedStations.has(item.stationId)) {
      const name = SETUP_CAPACITY_REGISTRY[item.stationId]?.name || item.stationId;
      itemResults[item.stationId] = {
        available: false,
        conflicts: [{
          type: 'BOOKING_OVERLAP',
          description: `Duplicate setup in group request: ${name} assigned multiple times`,
          entityId: item.stationId,
          entityName: name,
          overlapStartMs: item.startMs,
          overlapEndMs: item.endMs,
        }],
        maxDurationMinutes: 0,
        reason: `Duplicate setup in group request: ${name}`,
      };
      allAvailable = false;
      conflictDescriptions.push(itemResults[item.stationId].reason!);
      continue;
    }
    usedStations.add(item.stationId);

    const result = checkSlotAvailability(
      item.stationId,
      item.startMs,
      item.endMs,
      sessions,
      bookings,
      excludeBookingId,
      item.playerCount,
    );

    itemResults[item.stationId] = result;
    if (!result.available) {
      allAvailable = false;
      const setupName = SETUP_CAPACITY_REGISTRY[item.stationId]?.name || item.stationId;
      conflictDescriptions.push(`${setupName}: ${result.reason}`);
    }
  }

  return {
    allAvailable,
    itemResults,
    summaryReason: allAvailable ? undefined : conflictDescriptions.join('; '),
  };
}

// ─── Extension Availability Check ────────────────────────────────────────────

/**
 * Check if extending a session would cause conflicts.
 *
 * @param session      The session to extend
 * @param addedMinutes How many minutes to add
 * @param _sessions    All active/paused sessions
 * @param bookings     All scheduled/ready/active bookings
 */
export function checkExtensionAvailability(
  session: GameSession,
  addedMinutes: number,
  _sessions: GameSession[],
  bookings: BookingRecord[],
): ExtensionAvailabilityResult {
  if (session.mode === 'OPEN_TIMER' || !session.currentEndTime) {
    return {
      canExtend: false,
      maxAdditionalMinutes: 0,
      conflicts: [{
        type: 'OPEN_TIMER',
        description: 'Open Timer has no scheduled end time. Extension is unavailable.',
        entityId: session.id,
        entityName: session.customerName,
        overlapStartMs: Date.now(),
        overlapEndMs: Date.now(),
      }],
      reason: 'Open Timer has no fixed end time. Extension is unavailable.',
    };
  }

  const currentEndMs = new Date(session.currentEndTime).getTime();
  const proposedEndMs = currentEndMs + addedMinutes * 60_000;
  const { closeTime } = getOperatingDayLimits(currentEndMs);
  const closeMs = closeTime.getTime();

  const conflicts: ConflictDetail[] = [];

  // Check if shop is currently closed
  if (isShopClosed(Date.now())) {
    conflicts.push({
      type: 'OUTSIDE_HOURS',
      description: 'Gaming zone is currently closed. Extensions cannot be processed outside operating hours (10:00 AM – 11:30 PM IST).',
      entityId: '',
      entityName: 'Operating Window',
      overlapStartMs: Date.now(),
      overlapEndMs: proposedEndMs,
    });
  }

  // Check 11:30 PM closing time
  if (proposedEndMs > closeMs) {
    conflicts.push({
      type: 'OUTSIDE_HOURS',
      description: `Extension crosses 11:30 PM hard closing time (${formatClockTime12(closeTime)})`,
      entityId: '',
      entityName: 'Operating Window',
      overlapStartMs: closeMs,
      overlapEndMs: proposedEndMs,
    });
  }

  // Check total session length does not exceed 10 hours
  const startMs = new Date(session.actualStartTime || session.startTime).getTime();
  const totalDurationMinutes = Math.round((proposedEndMs - startMs) / 60000);
  if (totalDurationMinutes > MAX_FIXED_DURATION_MINUTES) {
    conflicts.push({
      type: 'OUTSIDE_HOURS',
      description: `Total session length would be ${formatDurationHumanFriendly(totalDurationMinutes)}, exceeding 10 hours limit`,
      entityId: '',
      entityName: 'Session Limit',
      overlapStartMs: currentEndMs,
      overlapEndMs: proposedEndMs,
    });
  }

  // Check upcoming bookings on the same station (Spec 10 & 15: If future scheduled booking exists -> NO EXTENSION)
  const upcomingBookings = bookings
    .filter(
      (b) =>
        b.stationId === session.stationId &&
        b.id !== session.bookingId &&
        ['SCHEDULED', 'READY'].includes(b.status) &&
        new Date(b.scheduledStartTime).getTime() >= currentEndMs,
    )
    .sort((a, b) => a.scheduledStartTime.localeCompare(b.scheduledStartTime));

  if (upcomingBookings.length > 0) {
    const nextB = upcomingBookings[0];
    const bStartStr = formatClockTime12(nextB.scheduledStartTime);
    const bEndStr = formatClockTime12(nextB.scheduledEndTime);
    conflicts.push({
      type: 'BOOKING_OVERLAP',
      description: `UPCOMING BOOKING: ${bStartStr} → ${bEndStr} (${nextB.customerName}). EXTENSION UNAVAILABLE.`,
      entityId: nextB.id,
      entityName: nextB.customerName,
      overlapStartMs: new Date(nextB.scheduledStartTime).getTime(),
      overlapEndMs: new Date(nextB.scheduledEndTime).getTime(),
    });
    return {
      canExtend: false,
      maxAdditionalMinutes: 0,
      conflicts,
      nextBooking: nextB,
      reason: `UPCOMING BOOKING ${bStartStr} → ${bEndStr} — EXTENSION UNAVAILABLE`,
    };
  }

  const maxAdditionalMinutes = Math.max(0, Math.floor((closeMs - currentEndMs) / 60_000));
  const canExtend = conflicts.length === 0;

  return {
    canExtend,
    maxAdditionalMinutes,
    conflicts,
    nextBooking: upcomingBookings[0] || undefined,
    reason: canExtend ? undefined : formatConflictExplanation(conflicts),
  };
}

// ─── Free Slots Calculator ───────────────────────────────────────────────────

/**
 * Get all free time slots for a station on a given operating day.
 */
export function getStationFreeSlots(
  stationId: string,
  dateMs: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  minSlotMinutes = 30,
): FreeSlot[] {
  const { openTime, closeTime } = getOperatingDayLimits(dateMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();

  // Collect all occupied intervals on this station
  const occupied: Array<{ startMs: number; endMs: number }> = [];

  // Active sessions
  for (const session of sessions.filter((s) => s.stationId === stationId && ['active', 'paused'].includes(s.status) && !isSessionEndedAtClosing(s, dateMs))) {
    const range = sessionOccupiedRangeMs(session);
    if (range.endMs === null) {
      // Open timer blocks everything from its start to close
      occupied.push({ startMs: range.startMs, endMs: closeMs });
    } else {
      occupied.push({ startMs: range.startMs, endMs: range.endMs });
    }
  }

  // Existing bookings
  for (const booking of bookings) {
    if (booking.stationId !== stationId || !['SCHEDULED', 'READY', 'ACTIVE'].includes(booking.status)) continue;
    occupied.push({
      startMs: new Date(booking.scheduledStartTime).getTime(),
      endMs: new Date(booking.scheduledEndTime).getTime(),
    });
  }

  // Sort and merge overlapping intervals
  occupied.sort((a, b) => a.startMs - b.startMs);
  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const interval of occupied) {
    const last = merged[merged.length - 1];
    if (last && interval.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, interval.endMs);
    } else {
      merged.push({ ...interval });
    }
  }

  // Find gaps between occupied intervals within operating window
  const freeSlots: FreeSlot[] = [];
  let cursor = Math.max(openMs, Date.now()); // can't book in the past

  for (const interval of merged) {
    const gapStart = Math.max(cursor, openMs);
    const gapEnd = Math.min(interval.startMs, closeMs);
    const gapMinutes = Math.floor((gapEnd - gapStart) / 60_000);
    if (gapMinutes >= minSlotMinutes) {
      freeSlots.push({ startMs: gapStart, endMs: gapEnd, durationMinutes: gapMinutes });
    }
    cursor = Math.max(cursor, interval.endMs);
  }

  // Final gap after last occupied interval
  const finalGapStart = Math.max(cursor, openMs);
  const finalGapMinutes = Math.floor((closeMs - finalGapStart) / 60_000);
  if (finalGapMinutes >= minSlotMinutes) {
    freeSlots.push({ startMs: finalGapStart, endMs: closeMs, durationMinutes: finalGapMinutes });
  }

  return freeSlots;
}

// ─── Authoritative Domain Status Models & Selectors ──────────────────────────

export type CanonicalSessionStatus = 'UPCOMING' | 'ACTIVE' | 'PAUSED' | 'TIME OVER' | 'COMPLETED' | 'CANCELLED';
export type CanonicalBookingStatus = 'BOOKED' | 'READY' | 'AUTO-STARTED' | 'STARTED' | 'COMPLETED' | 'CANCELLED';
export type CanonicalSetupAvailability = 'AVAILABLE' | 'OCCUPIED' | 'BOOKED' | 'CONFLICT' | 'CLOSED';

export function getCanonicalSessionStatus(session: GameSession, nowMs = Date.now()): CanonicalSessionStatus {
  if (session.status === 'completed') return 'COMPLETED';
  if (session.status === 'cancelled') return 'CANCELLED';
  if (session.isPaused || session.status === 'paused') return 'PAUSED';

  if (session.mode === 'OPEN_TIMER') {
    return 'ACTIVE';
  }

  const endMs = session.currentEndTime ? new Date(session.currentEndTime).getTime() : 0;
  if (endMs > 0 && nowMs > endMs) {
    return 'TIME OVER';
  }

  const startMs = new Date(session.actualStartTime || session.startTime).getTime();
  if (startMs > nowMs) {
    return 'UPCOMING';
  }

  return 'ACTIVE';
}

export function getCanonicalBookingStatus(booking: BookingRecord): CanonicalBookingStatus {
  if (booking.status === 'CANCELLED') return 'CANCELLED';
  if (booking.status === 'COMPLETED') return 'COMPLETED';
  if (booking.status === 'ACTIVE') {
    return booking.startMethod === 'AUTO' ? 'AUTO-STARTED' : 'STARTED';
  }
  if (booking.status === 'READY') return 'READY';
  return 'BOOKED';
}

export interface SetupPlanningDetails {
  status: CanonicalSetupAvailability;
  currentSession?: GameSession;
  nextBooking?: BookingRecord;
  availableFromText?: string;
  reason?: string;
}

export function getCanonicalSetupAvailability(
  stationId: string,
  startMs: number,
  durationMinutes: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  playerCount?: number,
  _nowMs = Date.now(),
): SetupPlanningDetails {
  const endMs = startMs + durationMinutes * 60_000;
  const { openTime, closeTime } = getOperatingDayLimits(startMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();

  if (startMs < openMs || endMs > closeMs) {
    return {
      status: 'CLOSED',
      reason: `Outside business hours (10:00 AM – 11:30 PM)`,
    };
  }

  // Active session on this station
  const activeSession = sessions.find(
    (s) => s.stationId === stationId && ['active', 'paused'].includes(s.status) && !isSessionEndedAtClosing(s, startMs),
  );

  // Duration-aware slot check
  const slot = checkSlotAvailability(stationId, startMs, endMs, sessions, bookings, undefined, playerCount);

  if (activeSession) {
    const isOvertimeOrActive = slot.conflicts.some(
      (c) => c.type === 'ACTIVE_SESSION' || c.type === 'OPEN_TIMER' || c.type === 'OVERTIME_BUFFER'
    );
    if (isOvertimeOrActive) {
      let availableFromText: string | undefined;
      if (activeSession.mode !== 'OPEN_TIMER' && activeSession.currentEndTime) {
        availableFromText = formatClockTime12(activeSession.currentEndTime);
      }
      return {
        status: 'OCCUPIED',
        currentSession: activeSession,
        availableFromText,
        reason: slot.reason,
      };
    }
  }

  // Future booking conflict
  const bookingConflict = slot.conflicts.find((c) => c.type === 'BOOKING_OVERLAP');
  if (bookingConflict) {
    const conflictingBooking = bookings.find((b) => b.id === bookingConflict.entityId);
    let availableFromText: string | undefined;
    if (conflictingBooking) {
      availableFromText = formatClockTime12(conflictingBooking.scheduledEndTime);
    }
    return {
      status: 'BOOKED',
      nextBooking: conflictingBooking,
      availableFromText,
      reason: slot.reason,
    };
  }

  if (!slot.available) {
    return {
      status: 'CONFLICT',
      reason: slot.reason,
    };
  }

  return {
    status: 'AVAILABLE',
  };
}

export interface SetupGroupDefinition {
  title: string;
  category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
  setupIds: string[];
}

export const SETUP_GROUPS: SetupGroupDefinition[] = [
  {
    title: '32" PS4',
    category: '32_ps4',
    platform: 'PS4',
    maxPlayers: 1,
    setupIds: ['32-ps4-a', '32-ps4-b', '32-ps4-c'],
  },
  {
    title: '50" PS5',
    category: '50_ps5',
    platform: 'PS5',
    maxPlayers: 2,
    setupIds: ['50-ps5-a', '50-ps5-b'],
  },
  {
    title: '50" PS4',
    category: '50_ps4',
    platform: 'PS4',
    maxPlayers: 2,
    setupIds: ['32-ps4-d'],
  },
  {
    title: '65" PS5',
    category: '65_ps5',
    platform: 'PS5',
    maxPlayers: 4,
    setupIds: ['65-ps5-a', '65-ps5-b'],
  },
  {
    title: 'PC Arena',
    category: 'pc',
    platform: 'PC',
    maxPlayers: 1,
    setupIds: ['pc-01', 'pc-02', 'pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08'],
  },
];

// ─── Duration-Aware Next Available Calculator ────────────────────────────────

/**
 * Align a timestamp up to the nearest 5-minute boundary.
 */
export function alignToNext5Minutes(timeMs: number): number {
  const d = new Date(timeMs);
  const minutes = d.getMinutes();
  const remainder = minutes % 5;
  if (remainder !== 0 || d.getSeconds() > 0 || d.getMilliseconds() > 0) {
    d.setMinutes(minutes + (5 - remainder), 0, 0);
  } else {
    d.setSeconds(0, 0);
  }
  return d.getTime();
}

/**
 * Find the next available start time for a setup that can accommodate the requested duration.
 * Scans in 5-minute increments within today's business window (10:00 AM – 11:30 PM).
 *
 * Handles gaps properly:
 * If 3:00-4:00 is booked, 4:00-4:30 is free, 4:30-5:30 is booked, and 5:30-8:00 is free:
 * For a 2-hour duration from 4:00 PM, 4:00-4:30 cannot fit 2 hours, so it skips to 5:30 PM.
 *
 * @returns Epoch timestamp of next available start, or null if no slot can fit today.
 */
export function getStationNextAvailable(
  stationId: string,
  fromMs: number,
  durationMinutes: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  excludeBookingId?: string,
  playerCount?: number,
): number | null {
  const { openTime, closeTime } = getOperatingDayLimits(fromMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();

  // Spec 4 & 11: An Open Timer blocks the setup because its end is unknown.
  // Do NOT invent a next available time. Returns null ("After Open Timer ends").
  const hasActiveOpenTimer = sessions.some(
    (s) => s.stationId === stationId && ['active', 'paused'].includes(s.status) && s.mode === 'OPEN_TIMER' && !isSessionEndedAtClosing(s, fromMs)
  );
  if (hasActiveOpenTimer) {
    return null;
  }

  // If fromMs is already at or past closing, or session cannot fit before closing
  if (fromMs >= closeMs || fromMs + durationMinutes * 60_000 > closeMs) {
    return null;
  }

  // Align start to 5-minute increment and clamp to opening time
  let candidateMs = Math.max(openMs, alignToNext5Minutes(fromMs));

  // Step in 5-minute intervals
  const stepMs = 5 * 60_000;
  while (candidateMs + durationMinutes * 60_000 <= closeMs) {
    const slot = checkSlotAvailability(
      stationId,
      candidateMs,
      candidateMs + durationMinutes * 60_000,
      sessions,
      bookings,
      excludeBookingId,
      playerCount,
      false,
      fromMs,
    );

    if (slot.available) {
      return candidateMs;
    }

    candidateMs += stepMs;
  }

  return null;
}

// ─── Authoritative Next Available (Quick Booking Mode) ───────────────────────

/**
 * Formats wait time in minutes into a concise human-readable string:
 * e.g. 115 -> "1H 55M", 60 -> "1H", 45 -> "45M"
 */
export function formatWaitTimeHuman(waitMinutes: number): string {
  if (waitMinutes <= 0) return '';
  const h = Math.floor(waitMinutes / 60);
  const m = waitMinutes % 60;
  if (h > 0 && m > 0) return `${h}H ${m}M`;
  if (h > 0) return `${h}H`;
  return `${m}M`;
}

export interface NextAvailableCandidate {
  stationId: string;
  stationName: string;
  category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  isAvailableNow: boolean;
  waitMinutes: number;
  startTimeFormatted: string;
  endTimeFormatted: string;
  waitFormatted?: string;
}

export interface NextAvailableSearchResult {
  bestSlot: NextAvailableCandidate | null;
  alternatives: NextAvailableCandidate[];
  searchedAtMs: number;
  durationMinutes: number;
  isShopClosed: boolean;
  reason?: string;
}

/**
 * Evaluates all setups (or filtered by category/playerCount) and returns the earliest
 * valid COMPLETE normal booking slot.
 *
 * Reuses the authoritative getStationNextAvailable and checkSlotAvailability engines.
 * NEVER fills partial gaps (e.g. 55m gap for 1h request is rejected).
 * Strictly enforces 10:00 AM – 11:30 PM business window.
 * Preserves canonical setup registry tie-breaker order when multiple setups start at the same time.
 */
export function findNextAvailableSlot(
  durationMinutes: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  categoryFilter?: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc' | 'ALL',
  nowMs = Date.now(),
  playerCount?: number,
): NextAvailableSearchResult {
  const { openTime, closeTime } = getOperatingDayLimits(nowMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();
  const shopClosed = isShopClosed(nowMs);

  // Hard close boundary check: if now is at/past close, or duration cannot fit before 11:30 PM
  if (nowMs >= closeMs || nowMs + durationMinutes * 60_000 > closeMs) {
    return {
      bestSlot: null,
      alternatives: [],
      searchedAtMs: nowMs,
      durationMinutes,
      isShopClosed: shopClosed,
      reason: 'No slot available before 11:30 PM hard close.',
    };
  }

  // Setups in canonical SETUP_CAPACITY_REGISTRY order
  const setupsToScan = Object.values(SETUP_CAPACITY_REGISTRY).filter((setup) => {
    if (categoryFilter && categoryFilter !== 'ALL' && setup.category !== categoryFilter) {
      return false;
    }
    if (playerCount !== undefined && playerCount > setup.maxPlayers) {
      return false;
    }
    return true;
  });

  const candidates: NextAvailableCandidate[] = [];

  for (const setup of setupsToScan) {
    const nextStartMs = getStationNextAvailable(
      setup.id,
      nowMs,
      durationMinutes,
      sessions,
      bookings,
      undefined,
      playerCount,
    );

    if (nextStartMs !== null) {
      const endMs = nextStartMs + durationMinutes * 60_000;
      if (endMs <= closeMs) {
        const alignNow = alignToNext5Minutes(nowMs);
        const isNow = nextStartMs <= alignNow || (nextStartMs <= openMs && nowMs <= openMs);
        const waitMinutes = isNow ? 0 : Math.max(0, Math.round((nextStartMs - nowMs) / 60_000));

        candidates.push({
          stationId: setup.id,
          stationName: setup.name,
          category: setup.category,
          platform: setup.platform,
          maxPlayers: setup.maxPlayers,
          startMs: nextStartMs,
          endMs,
          durationMinutes,
          isAvailableNow: isNow,
          waitMinutes,
          startTimeFormatted: formatClockTime12(nextStartMs),
          endTimeFormatted: formatClockTime12(endMs),
          waitFormatted: isNow ? undefined : `WAIT ${formatWaitTimeHuman(waitMinutes)}`,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return {
      bestSlot: null,
      alternatives: [],
      searchedAtMs: nowMs,
      durationMinutes,
      isShopClosed: shopClosed,
      reason: 'No setup available for requested duration today.',
    };
  }

  // Stable sort: 1) Earliest start time; setups are already in canonical order so ties preserve canonical priority!
  candidates.sort((a, b) => a.startMs - b.startMs);

  return {
    bestSlot: candidates[0],
    alternatives: candidates.slice(1),
    searchedAtMs: nowMs,
    durationMinutes,
    isShopClosed: shopClosed,
  };
}

export interface NextAvailableSlotGroup {
  startMs: number;
  endMs: number;
  startTimeFormatted: string;
  endTimeFormatted: string;
  isAvailableNow: boolean;
  waitFormatted?: string;
  candidates: NextAvailableCandidate[];
  totalSetups: number;
  totalPlayerCapacity: number;
}

/**
 * Groups next available candidates by unique start time to provide aggregate capacity information
 * (e.g. "02:30 PM — 2 Setups Available, Up to 6 Players").
 */
export function groupNextAvailableSlots(candidates: NextAvailableCandidate[]): NextAvailableSlotGroup[] {
  const map = new Map<number, NextAvailableSlotGroup>();
  for (const c of candidates) {
    let group = map.get(c.startMs);
    if (!group) {
      group = {
        startMs: c.startMs,
        endMs: c.endMs,
        startTimeFormatted: c.startTimeFormatted,
        endTimeFormatted: c.endTimeFormatted,
        isAvailableNow: c.isAvailableNow,
        waitFormatted: c.waitFormatted,
        candidates: [],
        totalSetups: 0,
        totalPlayerCapacity: 0,
      };
      map.set(c.startMs, group);
    }
    group.candidates.push(c);
    group.totalSetups += 1;
    group.totalPlayerCapacity += c.maxPlayers;
  }
  return Array.from(map.values()).sort((a, b) => a.startMs - b.startMs);
}

// ─── Schedule Timeline & Free Gaps ──────────────────────────────────────────

export interface ScheduleWindowItem {
  type: 'FREE' | 'BOOKED' | 'ACTIVE_SESSION' | 'OPEN_TIMER' | 'OVERTIME';
  startMs: number;
  endMs: number;
  label: string;
  isGap?: boolean;
  gapMinutes?: number;
  customerName?: string;
  startTimeFormatted: string;
  endTimeFormatted: string;
}

/**
 * Returns a comprehensive schedule timeline showing free windows, booked windows,
 * active sessions, and gaps for a station on a given operating day.
 */
export function getStationScheduleWindows(
  stationId: string,
  dateMs: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
): ScheduleWindowItem[] {
  const { openTime, closeTime } = getOperatingDayLimits(dateMs);
  const openMs = openTime.getTime();
  const closeMs = closeTime.getTime();

  interface OccupiedBlock {
    startMs: number;
    endMs: number;
    type: 'ACTIVE_SESSION' | 'OPEN_TIMER' | 'BOOKED';
    customerName: string;
    rawEndMs: number;
  }

  const occupied: OccupiedBlock[] = [];

  // 1. Active sessions on this station (excluding auto-ended)
  for (const session of sessions.filter((s) => s.stationId === stationId && ['active', 'paused'].includes(s.status) && !isSessionEndedAtClosing(s, dateMs))) {
    const startMs = new Date(session.actualStartTime || session.startTime).getTime();
    if (session.mode === 'OPEN_TIMER') {
      occupied.push({
        startMs: Math.max(openMs, startMs),
        endMs: closeMs,
        rawEndMs: closeMs,
        type: 'OPEN_TIMER',
        customerName: session.customerName || 'Customer',
      });
    } else {
      const scheduledEnd = sessionEffectiveEndMs(session) || (startMs + 60_000);
      const autoEndMs = Math.min(scheduledEnd + AUTO_END_OVERTIME_SECONDS * 1000, closeMs);
      const totalEnd = autoEndMs + INTERNAL_SAFETY_BUFFER_MS;
      occupied.push({
        startMs: Math.max(openMs, startMs),
        endMs: Math.min(closeMs, totalEnd),
        rawEndMs: Math.min(closeMs, scheduledEnd),
        type: 'ACTIVE_SESSION',
        customerName: session.customerName || 'Customer',
      });
    }
  }

  // 2. Scheduled bookings
  for (const booking of bookings) {
    if (booking.stationId !== stationId || !['SCHEDULED', 'READY', 'ACTIVE'].includes(booking.status)) continue;
    const bStart = new Date(booking.scheduledStartTime).getTime();
    const bEnd = new Date(booking.scheduledEndTime).getTime();
    occupied.push({
      startMs: Math.max(openMs, bStart),
      endMs: Math.min(closeMs, bEnd),
      rawEndMs: Math.min(closeMs, bEnd),
      type: 'BOOKED',
      customerName: booking.customerName || 'Customer',
    });
  }

  // Sort occupied blocks chronologically
  occupied.sort((a, b) => a.startMs - b.startMs);

  const windows: ScheduleWindowItem[] = [];
  let cursor = openMs;

  for (let i = 0; i < occupied.length; i++) {
    const block = occupied[i];

    // Check if there is a free gap before this block
    if (block.startMs > cursor) {
      const gapMin = Math.round((block.startMs - cursor) / 60_000);
      windows.push({
        type: 'FREE',
        startMs: cursor,
        endMs: block.startMs,
        isGap: cursor > openMs,
        gapMinutes: gapMin,
        label: cursor > openMs ? `FREE • ${gapMin} MIN GAP` : 'FREE',
        startTimeFormatted: formatClockTime12(new Date(cursor)),
        endTimeFormatted: formatClockTime12(new Date(block.startMs)),
      });
    }

    // Add the occupied block
    const label = block.type === 'OPEN_TIMER'
      ? `OPEN TIMER (${block.customerName})`
      : block.type === 'ACTIVE_SESSION'
      ? `ACTIVE (${block.customerName})`
      : `BOOKED (${block.customerName})`;

    windows.push({
      type: block.type,
      startMs: block.startMs,
      endMs: block.endMs,
      customerName: block.customerName,
      label,
      startTimeFormatted: formatClockTime12(new Date(block.startMs)),
      endTimeFormatted: formatClockTime12(new Date(block.endMs)),
    });

    cursor = Math.max(cursor, block.endMs);
  }

  // Final gap until close
  if (cursor < closeMs) {
    const gapMin = Math.round((closeMs - cursor) / 60_000);
    windows.push({
      type: 'FREE',
      startMs: cursor,
      endMs: closeMs,
      isGap: cursor > openMs,
      gapMinutes: gapMin,
      label: cursor > openMs ? `FREE • ${gapMin} MIN GAP` : 'FREE',
      startTimeFormatted: formatClockTime12(new Date(cursor)),
      endTimeFormatted: formatClockTime12(new Date(closeMs)),
    });
  }

  return windows;
}

// ─── Smart Group Availability Engine ────────────────────────────────────────

export interface GroupSetupAssignment {
  stationId: string;
  stationName: string;
  category: string;
  platform: string;
  maxPlayers: number;
  playerCount: number;
  canStartAtRequested: boolean;
  nextAvailableMs: number | null;
  earliestAvailableFormatted: string;
}

export interface GroupCategoryBreakdown {
  category: string;
  title: string;
  requestedCount: number;
  totalSetupsInCategory: number;
  availableCountAtRequested: number;
  setups: GroupSetupAssignment[];
}

export interface GroupCalculationResult {
  canStartTogether: boolean;
  canStartTogetherAtRequested: boolean;
  earliestCommonStartMs: number | null;
  earliestCommonStartFormatted: string;
  commonStartDeltaMinutes: number;
  canAccommodateFlexible: boolean;
  earliestFlexibleStartMs: number | null;
  earliestFlexibleStartFormatted: string;
  assignedSetups: GroupSetupAssignment[];
  categoryBreakdowns: GroupCategoryBreakdown[];
  totalSetupsAssigned: number;
  totalPlayersAccommodated: number;
  summaryStatus: 'CAN_START_TOGETHER' | 'COMMON_START_LATER' | 'FLEXIBLE_ONLY' | 'NOT_ACCOMMODATED';
  summaryTitle: string;
  summaryMessage: string;
  impossibleReason?: string;
}

/**
 * Authoritative Smart Group Availability calculation.
 * Answers:
 * "8 people came together: 4 want 32" PS4, 2 want 50" PS5 (1 setup), 2 want 65" PS5 (1 setup).
 *  Can they start together at 4:00 PM for 2 hours?"
 *
 * CRITICAL RULE: NEVER use average availability!
 * Earliest Start Together = MAX of the next available times of the assigned setups.
 */
export function calculateGroupAvailability(
  requirements: Record<string, number>, // category -> count of physical setups requested
  requestedStartMs: number,
  durationMinutes: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  mode: 'TOGETHER' | 'FLEXIBLE' = 'TOGETHER',
  totalPlayers?: number,
): GroupCalculationResult {
  const assignedSetups: GroupSetupAssignment[] = [];
  const categoryBreakdowns: GroupCategoryBreakdown[] = [];
  let isImpossible = false;
  let impossibleReason: string | undefined;

  for (const group of SETUP_GROUPS) {
    const requestedCount = requirements[group.category] || requirements[group.category.toLowerCase()] || 0;
    if (requestedCount <= 0) continue;

    const setupsInCategory = group.setupIds.map((id) => SETUP_CAPACITY_REGISTRY[id]).filter(Boolean);

    if (requestedCount > setupsInCategory.length) {
      isImpossible = true;
      impossibleReason = `Requested ${requestedCount} setups in ${group.title}, but only ${setupsInCategory.length} physical setups exist.`;
    }

    // Evaluate each physical setup's availability for the requested duration
    const evaluatedSetups: GroupSetupAssignment[] = setupsInCategory.map((rule) => {
      const nextAvailableMs = getStationNextAvailable(
        rule.id,
        requestedStartMs,
        durationMinutes,
        sessions,
        bookings,
        undefined,
        rule.maxPlayers,
      );

      const canStartAtRequested = nextAvailableMs !== null && nextAvailableMs <= requestedStartMs;

      return {
        stationId: rule.id,
        stationName: rule.name,
        category: group.category,
        platform: group.platform,
        maxPlayers: rule.maxPlayers,
        playerCount: rule.maxPlayers,
        canStartAtRequested,
        nextAvailableMs,
        earliestAvailableFormatted: nextAvailableMs ? formatClockTime12(new Date(nextAvailableMs)) : 'No slot today',
      };
    });

    // Sort: 1) available at requested first, 2) earliest nextAvailableMs second
    evaluatedSetups.sort((a, b) => {
      if (a.canStartAtRequested && !b.canStartAtRequested) return -1;
      if (!a.canStartAtRequested && b.canStartAtRequested) return 1;
      const aTime = a.nextAvailableMs || Number.MAX_SAFE_INTEGER;
      const bTime = b.nextAvailableMs || Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    });

    // Auto-assign the best `requestedCount` setups
    const chosen = evaluatedSetups.slice(0, requestedCount);
    assignedSetups.push(...chosen);

    const availableCountAtRequested = evaluatedSetups.filter((s) => s.canStartAtRequested).length;

    categoryBreakdowns.push({
      category: group.category,
      title: group.title,
      requestedCount,
      totalSetupsInCategory: setupsInCategory.length,
      availableCountAtRequested,
      setups: evaluatedSetups,
    });

    // If fewer setups have slots today than requested
    const validSlotsCount = evaluatedSetups.filter((s) => s.nextAvailableMs !== null).length;
    if (validSlotsCount < requestedCount) {
      isImpossible = true;
      impossibleReason = `Only ${validSlotsCount} of ${requestedCount} required ${group.title} setups have a ${durationMinutes}m window today.`;
    }
  }

  // If no requirements given
  if (assignedSetups.length === 0) {
    return {
      canStartTogether: false,
      canStartTogetherAtRequested: false,
      earliestCommonStartMs: null,
      earliestCommonStartFormatted: '—',
      commonStartDeltaMinutes: 0,
      canAccommodateFlexible: false,
      earliestFlexibleStartMs: null,
      earliestFlexibleStartFormatted: '—',
      assignedSetups: [],
      categoryBreakdowns: [],
      totalSetupsAssigned: 0,
      totalPlayersAccommodated: 0,
      summaryStatus: 'NOT_ACCOMMODATED',
      summaryTitle: 'NO SETUPS SELECTED',
      summaryMessage: 'Select players or setup requirements to evaluate availability.',
    };
  }

  // Distribute requested player count across assigned setups
  if (totalPlayers !== undefined && totalPlayers > 0) {
    let remaining = totalPlayers;
    // Pass 1: Give 1 player to each assigned setup
    for (const s of assignedSetups) {
      s.playerCount = 1;
      remaining = Math.max(0, remaining - 1);
    }
    // Pass 2: Distribute remaining players up to maxPlayers of each setup
    for (const s of assignedSetups) {
      if (remaining <= 0) break;
      const capacityAdd = Math.min(s.maxPlayers - s.playerCount, remaining);
      s.playerCount += capacityAdd;
      remaining -= capacityAdd;
    }
  }

  const totalSetupsAssigned = assignedSetups.length;
  const totalPlayersAccommodated = assignedSetups.reduce((acc, s) => acc + s.playerCount, 0);

  if (isImpossible) {
    return {
      canStartTogether: false,
      canStartTogetherAtRequested: false,
      earliestCommonStartMs: null,
      earliestCommonStartFormatted: '—',
      commonStartDeltaMinutes: 0,
      canAccommodateFlexible: false,
      earliestFlexibleStartMs: null,
      earliestFlexibleStartFormatted: '—',
      assignedSetups,
      categoryBreakdowns,
      totalSetupsAssigned,
      totalPlayersAccommodated,
      summaryStatus: 'NOT_ACCOMMODATED',
      summaryTitle: 'CANNOT ACCOMMODATE TODAY',
      summaryMessage: impossibleReason || 'Not enough setups available for the requested duration.',
      impossibleReason,
    };
  }

  // Check Start Together:
  // Earliest common start = MAX of nextAvailableMs among all assigned setups! (NEVER average!)
  const assignedValidTimes = assignedSetups.map((s) => s.nextAvailableMs).filter((t): t is number => t !== null);
  const earliestCommonStartMs = assignedValidTimes.length === assignedSetups.length
    ? Math.max(...assignedValidTimes)
    : null;

  const canStartTogether = earliestCommonStartMs !== null;
  const canStartTogetherAtRequested = canStartTogether && earliestCommonStartMs <= requestedStartMs;
  const commonStartDeltaMinutes = canStartTogether && requestedStartMs
    ? Math.max(0, Math.round((earliestCommonStartMs - requestedStartMs) / 60_000))
    : 0;

  // Check Flexible Start:
  // Earliest flexible start = MIN of nextAvailableMs
  const earliestFlexibleStartMs = assignedValidTimes.length > 0
    ? Math.min(...assignedValidTimes)
    : null;
  const canAccommodateFlexible = assignedValidTimes.length === assignedSetups.length;

  // Format strings
  const earliestCommonStartFormatted = earliestCommonStartMs
    ? formatClockTime12(new Date(earliestCommonStartMs))
    : '—';
  const earliestFlexibleStartFormatted = earliestFlexibleStartMs
    ? formatClockTime12(new Date(earliestFlexibleStartMs))
    : '—';

  let summaryStatus: GroupCalculationResult['summaryStatus'] = 'NOT_ACCOMMODATED';
  let summaryTitle = '';
  let summaryMessage = '';

  if (mode === 'FLEXIBLE' && canAccommodateFlexible) {
    summaryStatus = 'FLEXIBLE_ONLY';
    summaryTitle = `FLEXIBLE START AVAILABLE FROM ${earliestFlexibleStartFormatted}`;
    summaryMessage = `Each setup starts as soon as it becomes available (earliest: ${earliestFlexibleStartFormatted}). Common start together would be ${earliestCommonStartFormatted}.`;
  } else if (canStartTogetherAtRequested) {
    summaryStatus = 'CAN_START_TOGETHER';
    summaryTitle = `YES — CAN START TOGETHER AT ${formatClockTime12(new Date(requestedStartMs))}`;
    summaryMessage = `All ${assignedSetups.length} requested setups are available at ${formatClockTime12(new Date(requestedStartMs))}.`;
  } else if (canStartTogether) {
    summaryStatus = 'COMMON_START_LATER';
    summaryTitle = `NEXT COMMON START: ${earliestCommonStartFormatted}`;
    summaryMessage = `${commonStartDeltaMinutes} min later than requested (${earliestCommonStartFormatted}). Or Flexible Start available from ${earliestFlexibleStartFormatted}.`;
  } else if (canAccommodateFlexible) {
    summaryStatus = 'FLEXIBLE_ONLY';
    summaryTitle = `FLEXIBLE START AVAILABLE FROM ${earliestFlexibleStartFormatted}`;
    summaryMessage = 'Setups cannot start together before 11:30 PM, but can be started in staggered sequence.';
  } else {
    summaryStatus = 'NOT_ACCOMMODATED';
    summaryTitle = 'NOT AVAILABLE TODAY';
    summaryMessage = 'Cannot accommodate this group booking within today’s operating window.';
  }

  return {
    canStartTogether,
    canStartTogetherAtRequested,
    earliestCommonStartMs,
    earliestCommonStartFormatted,
    commonStartDeltaMinutes,
    canAccommodateFlexible,
    earliestFlexibleStartMs,
    earliestFlexibleStartFormatted,
    assignedSetups,
    categoryBreakdowns,
    totalSetupsAssigned,
    totalPlayersAccommodated,
    summaryStatus,
    summaryTitle,
    summaryMessage,
  };
}

// ─── Single Authoritative Operational State Evaluator ─────────────────────────

export interface StationOperationalState {
  stationId: string;
  name: string;
  category: SetupCapacityRule['category'];
  platform: SetupCapacityRule['platform'];
  maxPlayers: number;

  // 1. Current Physical State (right now)
  isPhysicallyFreeNow: boolean;
  physicalStatus: 'AVAILABLE_NOW' | 'ACTIVE_NOW' | 'OPEN_TIMER' | 'PAUSED' | 'TIME_OVER';
  physicalStatusBadgeText: string;
  currentActiveSession?: GameSession;
  activeCustomerName?: string;
  activePlayerCount?: number;
  runningElapsedFormatted?: string;
  activeEndFormatted?: string;
  isOpenTimer: boolean;
  isOverdue: boolean;
  nextAvailableMs: number | null;
  nextAvailableFormatted: string;
  nextAvailableDisplay: string;
  activeCustomer?: string;
  activeElapsedOrEnd?: string;

  // 2. Requested Booking Window Fit (proposedStartMs -> proposedEndMs)
  isEligibleForRequestedWindow: boolean;
  windowConflictReason?: string;
  windowStatusBadgeText: string;
  windowStatusKind: 'AVAILABLE' | 'ACTIVE' | 'PAUSED' | 'BOOKED' | 'TIME_OVER' | 'UNAVAILABLE' | 'UNAVAILABLE_FOR_REQUEST';
  windowSecondaryNotice: string;
  durationWindowFormatted: string;

  // 3. Upcoming booking today (if any)
  upcomingBookingToday?: BookingRecord;
  upcomingBookingNotice?: string;
}

/**
 * Authoritative evaluator separating Current Physical State from Requested Booking Window fit.
 * Guarantees:
 * - 4 active setups strictly leaves 12 setups as AVAILABLE NOW.
 * - When requested window exceeds 11:30 PM, physically free setups show AVAILABLE NOW with secondary note
 *   and NOT AVAILABLE FOR REQUEST badge — strictly NEVER generic "BUSY".
 * - Open Timers show "OPEN TIMER", Running elapsed, End: Unknown, and nextAvailable "After Open Timer ends".
 * - Fixed sessions show Ends HH:MM and nextAvailable "Available after HH:MM".
 */
export function evaluateStationOperationalState(
  stationId: string,
  proposedStartMs: number,
  durationMinutes: number,
  sessions: GameSession[],
  bookings: BookingRecord[],
  targetPlayersOrNowMs?: number,
  explicitNowMs?: number,
  options?: { isRequestedOpenTimer?: boolean; bookingMode?: 'REGULAR' | 'ADVANCED' | 'OPEN_TIMER' | 'NEXT_AVAILABLE' },
): StationOperationalState {
  let targetPlayers: number | undefined;
  let nowMs: number;

  if (typeof targetPlayersOrNowMs === 'number') {
    if (targetPlayersOrNowMs > 10_000_000) {
      targetPlayers = undefined;
      nowMs = targetPlayersOrNowMs;
    } else {
      targetPlayers = targetPlayersOrNowMs;
      nowMs = explicitNowMs !== undefined ? explicitNowMs : Date.now();
    }
  } else {
    nowMs = explicitNowMs !== undefined ? explicitNowMs : Date.now();
  }

  const isRequestedOpenTimer = Boolean(options?.isRequestedOpenTimer || options?.bookingMode === 'OPEN_TIMER' || durationMinutes === 0);
  const isAdvancedBooking = options?.bookingMode === 'ADVANCED' || (durationMinutes > 0 && proposedStartMs > nowMs + 15 * 60_000);

  const setupRule = SETUP_CAPACITY_REGISTRY[stationId];
  const name = setupRule?.name || stationId;
  const category = setupRule?.category || 'pc';
  const platform = setupRule?.platform || 'PC';
  const maxPlayers = setupRule?.maxPlayers || 1;
  const isCapacityExceeded = targetPlayers !== undefined && targetPlayers > maxPlayers;

  const proposedEndMs = proposedStartMs + durationMinutes * 60_000;
  const durationWindowFormatted = `${formatClockTime12(new Date(proposedStartMs).toISOString())} – ${formatClockTime12(new Date(proposedEndMs).toISOString())}`;

  const activeSession = sessions.find(
    (s) => s.stationId === stationId && ['active', 'paused'].includes(s.status) && !isSessionEndedAtClosing(s, nowMs)
  );

  const isOpenTimer = activeSession?.mode === 'OPEN_TIMER';

  // Find future bookings today on this station
  const stationBookings = bookings
    .filter(
      (b) =>
        b.stationId === stationId &&
        ['SCHEDULED', 'READY', 'ACTIVE'].includes(b.status) &&
        new Date(b.scheduledEndTime).getTime() > nowMs
    )
    .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime());

  const upcomingBookingToday = stationBookings.length > 0 ? stationBookings[0] : undefined;
  const upcomingBookingNotice = upcomingBookingToday
    ? `Next booking ${formatClockTime12(upcomingBookingToday.scheduledStartTime)} → ${formatClockTime12(upcomingBookingToday.scheduledEndTime)}`
    : undefined;

  // 1. Current Physical State Evaluation
  if (isOpenTimer && activeSession) {
    return {
      stationId,
      name,
      category,
      platform,
      maxPlayers,
      isPhysicallyFreeNow: false,
      physicalStatus: 'OPEN_TIMER',
      physicalStatusBadgeText: 'OPEN TIMER',
      currentActiveSession: activeSession,
      activeCustomerName: activeSession.customerName || 'Customer',
      activePlayerCount: activeSession.playerCount,
      runningElapsedFormatted: 'End unknown',
      activeEndFormatted: 'Unknown',
      isOpenTimer: true,
      isOverdue: false,
      nextAvailableMs: null,
      nextAvailableFormatted: 'After Open Timer ends',
      nextAvailableDisplay: 'After Open Timer ends',
      activeCustomer: activeSession.customerName || 'Customer',
      activeElapsedOrEnd: 'End: Unknown',
      isEligibleForRequestedWindow: false,
      windowConflictReason: 'Active Open Timer — unavailable until manually ended',
      windowStatusBadgeText: 'OPEN TIMER',
      windowStatusKind: 'ACTIVE',
      windowSecondaryNotice: (isRequestedOpenTimer || options?.bookingMode) ? 'END UNKNOWN' : 'End unknown · After Open Timer ends',
      durationWindowFormatted,
      upcomingBookingToday,
      upcomingBookingNotice,
    };
  }

  if (activeSession) {
    const startMs = new Date(activeSession.actualStartTime || activeSession.startTime).getTime();
    const effectiveEnd = sessionEffectiveEndMs(activeSession);
    const effEndMs = effectiveEnd || (startMs + (activeSession.durationMinutes || 60) * 60_000);
    const { closeTime } = getOperatingDayLimits(startMs);
    const autoEndMs = Math.min(effEndMs + AUTO_END_OVERTIME_SECONDS * 1000, closeTime.getTime());
    const nextAvailMs = autoEndMs + INTERNAL_SAFETY_BUFFER_MS;
    const isOverdue = nowMs > effEndMs;
    const nextAvailableFormatted = `Available after ${formatClockTime12(nextAvailMs)}`;
    const isPaused = activeSession.status === 'paused';

    const physicalStatus = isOverdue ? 'TIME_OVER' : isPaused ? 'PAUSED' : 'ACTIVE_NOW';
    const physicalStatusBadgeText = isOverdue ? 'TIME OVER' : isPaused ? 'PAUSED' : 'ACTIVE NOW';
    const runningElapsedFormatted = `Running ${formatElapsedTime(startMs, nowMs)}`;
    const activeEndFormatted = isOverdue ? `Automatic end ${formatClockTime12(autoEndMs)}` : `Ends ${formatClockTime12(effEndMs)}`;

    // Window eligibility
    const closeMs = closeTime.getTime();

    let isEligible = false;
    let windowStatusBadgeText = options?.bookingMode
      ? (isOverdue ? 'TIME OVER' : isPaused ? 'PAUSED' : 'ACTIVE')
      : isRequestedOpenTimer
      ? (isOverdue ? 'TIME OVER' : isPaused ? 'PAUSED' : 'ACTIVE')
      : `AVAILABLE AFTER ${formatClockTime12(nextAvailMs)}`;
    let windowStatusKind: StationOperationalState['windowStatusKind'] = isOverdue ? 'TIME_OVER' : isPaused ? 'PAUSED' : 'ACTIVE';
    let windowConflictReason = isOverdue
      ? `In 10-minute TIME OVER grace until ${formatClockTime12(autoEndMs)}`
      : `Active session ends ${formatClockTime12(effEndMs)}`;
    let windowSecondaryNotice = options?.bookingMode
      ? (isOverdue ? `AVAILABLE ${formatClockTime12(nextAvailMs)}` : `ENDS ${formatClockTime12(effEndMs)}`)
      : isRequestedOpenTimer
      ? (isOverdue ? `AVAILABLE ${formatClockTime12(nextAvailMs)}` : `ENDS ${formatClockTime12(effEndMs)}`)
      : `${activeSession.customerName || 'Customer'} · ${activeSession.playerCount}P · ${activeEndFormatted}`;

    if (!isRequestedOpenTimer && proposedStartMs >= nextAvailMs) {
      if (proposedEndMs > closeMs) {
        const durLabel = durationMinutes >= 60 ? `${durationMinutes / 60}h` : `${durationMinutes}m`;
        windowStatusBadgeText = 'NOT AVAILABLE FOR REQUEST';
        windowStatusKind = 'UNAVAILABLE_FOR_REQUEST';
        windowConflictReason = `${durLabel} request unavailable — exceeds 11:30 PM close`;
        windowSecondaryNotice = 'Requested window exceeds 11:30 PM close';
      } else {
        // Check future bookings overlap
        const conflictBooking = stationBookings.find((b) =>
          rangesOverlap(proposedStartMs, proposedEndMs, new Date(b.scheduledStartTime).getTime(), new Date(b.scheduledEndTime).getTime())
        );
        if (conflictBooking) {
          windowStatusBadgeText = 'UNAVAILABLE';
          windowStatusKind = 'BOOKED';
          windowConflictReason = `Booked ${formatClockTime12(conflictBooking.scheduledStartTime)} → ${formatClockTime12(conflictBooking.scheduledEndTime)} (${conflictBooking.customerName})`;
          windowSecondaryNotice = `Next booking ${formatClockTime12(conflictBooking.scheduledStartTime)}`;
        } else {
          isEligible = true;
          windowStatusBadgeText = 'AVAILABLE';
          windowStatusKind = 'AVAILABLE';
          windowSecondaryNotice = (options?.bookingMode === 'ADVANCED' || isAdvancedBooking)
            ? `${formatClockTime12(proposedStartMs)} → ${formatClockTime12(proposedEndMs)}`
            : `Ready after current session (${formatClockTime12(nextAvailMs)})`;
        }
      }
    }

    return {
      stationId,
      name,
      category,
      platform,
      maxPlayers,
      isPhysicallyFreeNow: false,
      physicalStatus,
      physicalStatusBadgeText,
      currentActiveSession: activeSession,
      activeCustomerName: activeSession.customerName || 'Customer',
      activePlayerCount: activeSession.playerCount,
      runningElapsedFormatted,
      activeEndFormatted,
      isOpenTimer: false,
      isOverdue,
      nextAvailableMs: nextAvailMs,
      nextAvailableFormatted,
      nextAvailableDisplay: nextAvailableFormatted,
      activeCustomer: activeSession.customerName || 'Customer',
      activeElapsedOrEnd: isOverdue ? `Automatic end ${formatClockTime12(autoEndMs)}` : `Ends ${formatClockTime12(effEndMs)}`,
      isEligibleForRequestedWindow: isEligible,
      windowConflictReason,
      windowStatusBadgeText,
      windowStatusKind,
      windowSecondaryNotice,
      durationWindowFormatted,
      upcomingBookingToday,
      upcomingBookingNotice,
    };
  }

  // ─── Setup is physically free right now! ──────────────────────────────────
  const { closeTime } = getOperatingDayLimits(proposedStartMs);
  const closeMs = closeTime.getTime();

  let isEligible = true;
  const durLabel = durationMinutes >= 60 ? (durationMinutes % 60 === 0 ? `${durationMinutes / 60}H` : `${Math.floor(durationMinutes / 60)}H ${durationMinutes % 60}M`) : `${durationMinutes}M`;
  let windowStatusBadgeText = isRequestedOpenTimer ? 'AVAILABLE NOW' : (isAdvancedBooking ? 'AVAILABLE' : 'AVAILABLE NOW');
  let windowStatusKind: StationOperationalState['windowStatusKind'] = 'AVAILABLE';
  let windowConflictReason: string | undefined;
  let windowSecondaryNotice = isRequestedOpenTimer
    ? 'OPEN TIMER'
    : isAdvancedBooking
    ? `${formatClockTime12(proposedStartMs)} → ${formatClockTime12(proposedEndMs)}`
    : `${durLabel} FITS`;

  if (isRequestedOpenTimer && (nowMs >= closeMs || closeMs - nowMs < 10 * 60_000 || isShopClosed(nowMs))) {
    isEligible = false;
    windowStatusBadgeText = 'CLOSED';
    windowStatusKind = 'UNAVAILABLE_FOR_REQUEST';
    windowConflictReason = 'Open Timer cannot be started within 10 minutes of 11:30 PM closing time';
    windowSecondaryNotice = 'Closes at 11:30 PM';
  } else if (!isRequestedOpenTimer && proposedEndMs > closeMs) {
    isEligible = false;
    windowStatusBadgeText = 'CLOSED';
    windowStatusKind = 'UNAVAILABLE_FOR_REQUEST';
    windowConflictReason = `${durLabel} request unavailable — exceeds 11:30 PM close`;
    windowSecondaryNotice = 'Exceeds 11:30 PM close';
  } else if (isCapacityExceeded) {
    isEligible = false;
    windowStatusBadgeText = 'CAPACITY EXCEEDED';
    windowStatusKind = 'UNAVAILABLE_FOR_REQUEST';
    windowConflictReason = `Requested ${targetPlayers}P exceeds setup limit (${maxPlayers}P)`;
    windowSecondaryNotice = `Setup limited to max ${maxPlayers} player${maxPlayers > 1 ? 's' : ''}`;
  } else if (isRequestedOpenTimer && upcomingBookingToday) {
    // Future Advanced Booking strictly blocks Open Timer on this physical setup!
    isEligible = false;
    windowStatusBadgeText = 'BOOKED';
    windowStatusKind = 'BOOKED';
    windowSecondaryNotice = `${formatClockTime12(upcomingBookingToday.scheduledStartTime)}–${formatClockTime12(upcomingBookingToday.scheduledEndTime)}`;
    windowConflictReason = `Cannot start Open Timer: setup has an upcoming reservation at ${formatClockTime12(upcomingBookingToday.scheduledStartTime)} (${upcomingBookingToday.customerName})`;
  } else if (!isRequestedOpenTimer) {
    // 2. Overlaps future booking? (Regular session)
    const conflictBooking = stationBookings.find((b) =>
      rangesOverlap(proposedStartMs, proposedEndMs, new Date(b.scheduledStartTime).getTime(), new Date(b.scheduledEndTime).getTime())
    );

    if (conflictBooking) {
      isEligible = false;
      windowStatusBadgeText = 'UNAVAILABLE';
      windowStatusKind = 'BOOKED';
      windowConflictReason = `Booked ${formatClockTime12(conflictBooking.scheduledStartTime)} → ${formatClockTime12(conflictBooking.scheduledEndTime)} (${conflictBooking.customerName})`;
      windowSecondaryNotice = `Next booking ${formatClockTime12(conflictBooking.scheduledStartTime)}`;
    } else {
      if (isAdvancedBooking) {
        windowStatusBadgeText = 'AVAILABLE';
        windowSecondaryNotice = `${formatClockTime12(proposedStartMs)} → ${formatClockTime12(proposedEndMs)}`;
      } else {
        windowStatusBadgeText = 'AVAILABLE NOW';
        windowSecondaryNotice = `${durLabel} FITS`;
      }
    }
  }

  return {
    stationId,
    name,
    category,
    platform,
    maxPlayers,
    isPhysicallyFreeNow: true,
    physicalStatus: 'AVAILABLE_NOW',
    physicalStatusBadgeText: 'AVAILABLE NOW',
    isOpenTimer: false,
    isOverdue: false,
    nextAvailableMs: nowMs,
    nextAvailableFormatted: 'Available Now',
    nextAvailableDisplay: 'Available Now',
    activeCustomer: undefined,
    activeElapsedOrEnd: undefined,
    isEligibleForRequestedWindow: isEligible,
    windowConflictReason,
    windowStatusBadgeText,
    windowStatusKind,
    windowSecondaryNotice,
    durationWindowFormatted,
    upcomingBookingToday,
    upcomingBookingNotice,
  };
}


