/**
 * Transfer Setup Eligibility Engine
 *
 * Evaluates all 16 physical gaming setups for live session transfers & splits:
 * - 65" PS5: 65 A PS5, 65 B PS5 (Max 4P)
 * - 50" PS5: 50 A PS5, 50 B PS5 (Max 2P)
 * - 50" PS4: 50 C PS4 (32-ps4-d, Max 2P)
 * - 32" PS4: 32 A PS4, 32 B PS4, 32 C PS4 (Max 1P)
 * - Pro PC: PRO PC 01, PRO PC 02 (Max 1P)
 * - Reg PC: PC 03 - PC 08 (Max 1P)
 *
 * Enforces capacity, active session collision, future booking overlap, and maintenance status.
 */

import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  SETUP_CAPACITY_REGISTRY,
  type SetupCapacityRule,
  checkSlotAvailability,
  sessionEffectiveEndMs,
  INTERNAL_SAFETY_BUFFER_MS,
} from './availabilityEngine.ts';
import { formatClockTime12, getOperatingDayLimits } from './timeFormat.ts';
import { isSessionActiveInOperatingDay, AUTO_END_OVERTIME_SECONDS } from './sessionTiming.ts';

export type TransferCardStatus =
  | 'CURRENT_SETUP'
  | 'CURRENT'
  | 'AVAILABLE'
  | 'ACTIVE'
  | 'TIME_OVER'
  | 'OPEN_TIMER'
  | 'BOOKED'
  | 'OUT_OF_SERVICE'
  | 'CAPACITY_EXCEEDED'
  | 'UNAVAILABLE';

export type TransferSetupGroupKey =
  | '65_ps5'
  | '50_ps5'
  | '50_ps4'
  | '32_ps4'
  | 'pro_pc'
  | 'reg_pc';

export interface StationSimple {
  id: string;
  name: string;
  label?: string;
  status?: string;
  setupTypeId?: string;
  platform?: string;
}

export interface SetupTransferOption {
  stationId: string;
  stationName: string;
  category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  groupKey: TransferSetupGroupKey;
  specLabel: string;
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
  status: TransferCardStatus;
  statusLabel: string;
  isEligible: boolean;
  reason?: string;
  timingInfo?: string;
  nextBookingTime?: string;
}

export interface EvaluateTransferOptionsConfig {
  /**
   * When true (default for live session multi-setup transfer/split), any free station
   * with maxPlayers >= 1 is eligible to receive a subset of players even if
   * sourcePlayerCount > station.maxPlayers.
   * When false (single 1-to-1 booking or legacy full-group mode), stations smaller than
   * sourcePlayerCount are marked UNAVAILABLE (CAPACITY_EXCEEDED).
   */
  allowSplitCapacity?: boolean;
}

/**
 * Canonical ordering of the 16 setups grouped logically for visual presentation
 */
export const ORDERED_SETUP_IDS: string[] = [
  // 65" PS5
  '65-ps5-a', '65-ps5-b',
  // 50" PS5
  '50-ps5-a', '50-ps5-b',
  // 50" PS4
  '32-ps4-d',
  // 32" PS4
  '32-ps4-a', '32-ps4-b', '32-ps4-c',
  // Pro PC
  'pc-01', 'pc-02',
  // Reg PC
  'pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08',
];

export function resolveTransferGroupKey(
  stationId: string,
  category: SetupCapacityRule['category'],
): { groupKey: TransferSetupGroupKey; specLabel: string } {
  if (category === '65_ps5') return { groupKey: '65_ps5', specLabel: '65" PS5' };
  if (category === '50_ps5') return { groupKey: '50_ps5', specLabel: '50" PS5' };
  if (category === '50_ps4' || stationId === '32-ps4-d') {
    return { groupKey: '50_ps4', specLabel: '50" PS4' };
  }
  if (category === '32_ps4') return { groupKey: '32_ps4', specLabel: '32" PS4' };
  if (stationId === 'pc-01' || stationId === 'pc-02') {
    return { groupKey: 'pro_pc', specLabel: 'Pro PC' };
  }
  return { groupKey: 'reg_pc', specLabel: 'Reg PC' };
}

/**
 * Evaluate all 16 physical setups for transfer eligibility of the given session or scheduled booking
 */
export function evaluateTransferEligibility(
  target: GameSession | BookingRecord,
  stations: StationSimple[] = [],
  activeSessions: GameSession[] = [],
  bookings: BookingRecord[] = [],
  nowMs: number = Date.now(),
  config: EvaluateTransferOptionsConfig = {},
): SetupTransferOption[] {
  const stationMap = new Map(stations.map((s) => [s.id, s]));

  const isBooking = 'scheduledStartTime' in target && !('mode' in target);
  const allowSplitCapacity = !isBooking && Boolean(config.allowSplitCapacity);
  const targetStationId = target.stationId;
  const targetPlayerCount = target.playerCount || 1;

  let startMs: number;
  let endMs: number;
  let isFixed = true;
  let excludeBookingId: string | undefined;

  if (isBooking) {
    const booking = target as BookingRecord;
    startMs = new Date(booking.scheduledStartTime).getTime();
    endMs = new Date(booking.scheduledEndTime).getTime();
    excludeBookingId = booking.id;
  } else {
    const session = target as GameSession;
    isFixed = session.mode === 'FIXED';
    startMs = nowMs;
    endMs = isFixed && session.currentEndTime
      ? new Date(session.currentEndTime).getTime()
      : nowMs + 60 * 60 * 1000;
    excludeBookingId = session.bookingId || undefined;
  }
  const remainingEndMs = endMs;

  return ORDERED_SETUP_IDS.map((setupId) => {
    const registryRule: SetupCapacityRule = SETUP_CAPACITY_REGISTRY[setupId] || {
      id: setupId,
      name: setupId,
      category: 'pc',
      platform: 'PC',
      maxPlayers: 1,
    };

    const station = stationMap.get(setupId);
    const stationName = setupId === '32-ps4-d'
      ? '50 C PS4'
      : (station?.name || registryRule.name);
    const { groupKey, specLabel } = resolveTransferGroupKey(setupId, registryRule.category);

    // 1. Current Setup
    if (targetStationId === setupId) {
      return {
        stationId: setupId,
        stationName,
        category: registryRule.category,
        groupKey,
        specLabel,
        platform: registryRule.platform,
        maxPlayers: registryRule.maxPlayers,
        status: 'CURRENT',
        statusLabel: 'SOURCE',
        isEligible: false,
        timingInfo: 'Current setup',
        reason: isBooking ? 'Current scheduled setup' : 'Current active session setup',
      };
    }

    // 2. Out of Service (Maintenance)
    const isMaintenance = station?.status === 'maintenance' || station?.status === 'MAINTENANCE';
    if (isMaintenance) {
      return {
        stationId: setupId,
        stationName,
        category: registryRule.category,
        groupKey,
        specLabel,
        platform: registryRule.platform,
        maxPlayers: registryRule.maxPlayers,
        status: 'OUT_OF_SERVICE',
        statusLabel: 'MAINTENANCE',
        isEligible: false,
        timingInfo: 'Under maintenance',
        reason: 'Station is under maintenance',
      };
    }

    // 3. Player Capacity Exceeded (for single-destination / booking mode only)
    if (!allowSplitCapacity && targetPlayerCount > registryRule.maxPlayers) {
      return {
        stationId: setupId,
        stationName,
        category: registryRule.category,
        groupKey,
        specLabel,
        platform: registryRule.platform,
        maxPlayers: registryRule.maxPlayers,
        status: 'UNAVAILABLE',
        statusLabel: 'UNAVAILABLE',
        isEligible: false,
        timingInfo: `Max capacity: ${registryRule.maxPlayers}P`,
        reason: `Requires setup with ${targetPlayerCount}+ players`,
      };
    }

    // 4. Booking Record: Use authoritative checkSlotAvailability for full-duration interval
    if (isBooking) {
      const slotCheck = checkSlotAvailability(
        setupId,
        startMs,
        endMs,
        activeSessions,
        bookings,
        excludeBookingId,
        targetPlayerCount,
      );

      if (!slotCheck.available) {
        const topConflict = slotCheck.conflicts[0];
        let status: TransferCardStatus = 'BOOKED';
        let statusLabel = 'BOOKED';

        if (topConflict?.type === 'OPEN_TIMER') {
          status = 'OPEN_TIMER';
          statusLabel = 'OPEN TIMER';
        } else if (topConflict?.type === 'ACTIVE_SESSION' || topConflict?.type === 'OVERTIME_BUFFER') {
          status = 'ACTIVE';
          statusLabel = 'ACTIVE';
        } else if (topConflict?.type === 'CAPACITY_EXCEEDED' || topConflict?.type === 'OUTSIDE_HOURS') {
          status = 'UNAVAILABLE';
          statusLabel = 'UNAVAILABLE';
        } else {
          status = 'BOOKED';
          statusLabel = 'BOOKED';
        }

        return {
          stationId: setupId,
          stationName,
          category: registryRule.category,
          groupKey,
          specLabel,
          platform: registryRule.platform,
          maxPlayers: registryRule.maxPlayers,
          status,
          statusLabel,
          isEligible: false,
          timingInfo: slotCheck.reason || 'Slot unavailable',
          reason: topConflict?.description || slotCheck.reason || 'Slot unavailable',
        };
      }

      const upcomingBookings = bookings
        .filter((b) => b.stationId === setupId && ['SCHEDULED', 'READY'].includes(b.status) && b.id !== excludeBookingId)
        .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime());

      const nextBooking = upcomingBookings.find(
        (b) => new Date(b.scheduledStartTime).getTime() >= endMs,
      );
      const nextBookingStr = nextBooking
        ? `${formatClockTime12(nextBooking.scheduledStartTime)} → ${formatClockTime12(nextBooking.scheduledEndTime)}`
        : undefined;

      return {
        stationId: setupId,
        stationName,
        category: registryRule.category,
        groupKey,
        specLabel,
        platform: registryRule.platform,
        maxPlayers: registryRule.maxPlayers,
        status: 'AVAILABLE',
        statusLabel: 'OPEN',
        isEligible: true,
        timingInfo: nextBookingStr ? `Next booking ${nextBookingStr}` : 'Free rest of day',
        reason: nextBookingStr ? `Reserved ${nextBookingStr}` : 'No further bookings today',
        nextBookingTime: nextBooking ? formatClockTime12(nextBooking.scheduledStartTime) : undefined,
      };
    }

    // 5. Active GameSession: Occupied by another active or paused session
    const session = target as GameSession;
    const occupyingSession = activeSessions.find(
      (s) => s.stationId === setupId && s.id !== session.id && isSessionActiveInOperatingDay(s, nowMs),
    );

    if (occupyingSession) {
      if (occupyingSession.mode === 'OPEN_TIMER') {
        return {
          stationId: setupId,
          stationName,
          category: registryRule.category,
          groupKey,
          specLabel,
          platform: registryRule.platform,
          maxPlayers: registryRule.maxPlayers,
          status: 'OPEN_TIMER',
          statusLabel: 'OPEN TIMER',
          isEligible: false,
          timingInfo: 'End unknown',
          reason: 'After Open Timer ends',
        };
      }

      const sStartMs = new Date(occupyingSession.actualStartTime || occupyingSession.startTime).getTime();
      const effEndMs = sessionEffectiveEndMs(occupyingSession) || (sStartMs + (occupyingSession.durationMinutes || 60) * 60_000);
      const { closeTime } = getOperatingDayLimits(sStartMs);
      const autoEndMs = Math.min(effEndMs + AUTO_END_OVERTIME_SECONDS * 1000, closeTime.getTime());
      const nextAvailMs = autoEndMs + INTERNAL_SAFETY_BUFFER_MS;
      const isOverdue = nowMs > effEndMs;

      if (isOverdue) {
        return {
          stationId: setupId,
          stationName,
          category: registryRule.category,
          groupKey,
          specLabel,
          platform: registryRule.platform,
          maxPlayers: registryRule.maxPlayers,
          status: 'TIME_OVER',
          statusLabel: 'TIME OVER',
          isEligible: false,
          timingInfo: `Auto end ${formatClockTime12(autoEndMs)}`,
          reason: `Available after ${formatClockTime12(nextAvailMs)}`,
        };
      }

      const remMins = Math.max(0, Math.ceil((effEndMs - nowMs) / 60_000));
      return {
        stationId: setupId,
        stationName,
        category: registryRule.category,
        groupKey,
        specLabel,
        platform: registryRule.platform,
        maxPlayers: registryRule.maxPlayers,
        status: 'ACTIVE',
        statusLabel: 'ACTIVE',
        isEligible: false,
        timingInfo: `Ends ${formatClockTime12(effEndMs)} (${remMins}m left)`,
        reason: `Available after ${formatClockTime12(nextAvailMs)}`,
      };
    }

    // 6. Booking Conflict in Remaining Duration Window
    const upcomingBookings = bookings
      .filter((b) => b.stationId === setupId && ['SCHEDULED', 'READY'].includes(b.status) && b.id !== session.bookingId)
      .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime());

    if (isFixed) {
      const conflictingBooking = upcomingBookings.find((b) => {
        const bStartMs = new Date(b.scheduledStartTime).getTime();
        const bEndMs = new Date(b.scheduledEndTime).getTime();
        return bStartMs < remainingEndMs && bEndMs > nowMs;
      });

      if (conflictingBooking) {
        const startStr = formatClockTime12(conflictingBooking.scheduledStartTime);
        const endStr = formatClockTime12(conflictingBooking.scheduledEndTime);
        return {
          stationId: setupId,
          stationName,
          category: registryRule.category,
          groupKey,
          specLabel,
          platform: registryRule.platform,
          maxPlayers: registryRule.maxPlayers,
          status: 'BOOKED',
          statusLabel: 'BOOKED',
          isEligible: false,
          timingInfo: `Reserved ${startStr} → ${endStr}`,
          reason: `Booking for ${conflictingBooking.customerName || 'Customer'}`,
        };
      }
    } else {
      // Open Timer: If a booking starts within 15 minutes, block transfer
      const soonBooking = upcomingBookings.find((b) => {
        const bStartMs = new Date(b.scheduledStartTime).getTime();
        return bStartMs <= nowMs + 15 * 60 * 1000 && bStartMs >= nowMs - 5 * 60 * 1000;
      });

      if (soonBooking) {
        const startStr = formatClockTime12(soonBooking.scheduledStartTime);
        const endStr = formatClockTime12(soonBooking.scheduledEndTime);
        return {
          stationId: setupId,
          stationName,
          category: registryRule.category,
          groupKey,
          specLabel,
          platform: registryRule.platform,
          maxPlayers: registryRule.maxPlayers,
          status: 'BOOKED',
          statusLabel: 'BOOKED',
          isEligible: false,
          timingInfo: `Booking ${startStr} → ${endStr}`,
          reason: `Booking for ${soonBooking.customerName || 'Customer'} starts soon`,
        };
      }
    }

    // 7. Available!
    const nextBooking = upcomingBookings.find(
      (b) => new Date(b.scheduledStartTime).getTime() > (isFixed ? remainingEndMs : nowMs),
    );
    const nextBookingStr = nextBooking
      ? `${formatClockTime12(nextBooking.scheduledStartTime)} → ${formatClockTime12(nextBooking.scheduledEndTime)}`
      : undefined;

    return {
      stationId: setupId,
      stationName,
      category: registryRule.category,
      groupKey,
      specLabel,
      platform: registryRule.platform,
      maxPlayers: registryRule.maxPlayers,
      status: 'AVAILABLE',
      statusLabel: 'OPEN',
      isEligible: true,
      timingInfo: nextBookingStr ? `Next booking ${nextBookingStr}` : 'Free rest of day',
      reason: nextBookingStr ? `Reserved ${nextBookingStr}` : 'No upcoming bookings today',
      nextBookingTime: nextBooking ? formatClockTime12(nextBooking.scheduledStartTime) : undefined,
    };
  });
}

export function evaluateMultiSetupTransferOptions(
  session: GameSession,
  stations: StationSimple[] = [],
  activeSessions: GameSession[] = [],
  bookings: BookingRecord[] = [],
  nowMs: number = Date.now(),
): SetupTransferOption[] {
  return evaluateTransferEligibility(session, stations, activeSessions, bookings, nowMs, {
    allowSplitCapacity: true,
  });
}
