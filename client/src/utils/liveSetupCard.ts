import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  SETUP_CAPACITY_REGISTRY,
  sessionEffectiveEndMs,
  INTERNAL_SAFETY_BUFFER_MS,
} from './availabilityEngine.ts';
import { formatClockTime12, isShopClosed, getOperatingDayLimits } from './timeFormat.ts';
import { isSessionActiveInOperatingDay, AUTO_END_OVERTIME_SECONDS } from './sessionTiming.ts';

export interface LiveSetupMetricRow {
  label: string;
  value: string;
  variant?: 'green' | 'cyan' | 'purple' | 'amber' | 'red' | 'neutral';
}

export interface LiveSetupCardInfo {
  stationId: string;
  name: string;
  platform: string;
  category: string;
  maxPlayers: number;
  statusKey: 'available' | 'active' | 'open-timer' | 'booked' | 'time-over' | 'shop-closed';
  statusLabel: 'AVAILABLE NOW' | 'ACTIVE' | 'OPEN TIMER' | 'BOOKED' | 'TIME OVER' | 'CLOSED';
  timingText: string;
  rows: LiveSetupMetricRow[];
  remainingText: string;
  availableAtText: string;
  scheduledText: string;
  activeCustomer?: string;
}

/**
 * Evaluates the exact instantaneous operational state of a physical setup.
 * Pure physical setup monitoring — no booking window calculations or hypothetical slot shifts.
 */
export function evaluateLiveSetupCard(
  stationId: string,
  sessions: GameSession[],
  bookings: BookingRecord[],
  nowMs: number = Date.now()
): LiveSetupCardInfo {
  const reg = SETUP_CAPACITY_REGISTRY[stationId];
  const name = reg?.name || stationId;
  const platform = reg?.platform || 'Gaming Setup';
  const category = reg?.category || 'pc';
  const maxPlayers = reg?.maxPlayers || 1;

  // Global Operating Window Rule: 10:00 AM - 11:30 PM (Asia/Kolkata)
  if (isShopClosed(nowMs)) {
    return {
      stationId,
      name,
      platform,
      category,
      maxPlayers,
      statusKey: 'shop-closed',
      statusLabel: 'CLOSED',
      timingText: 'Opens at 10:00 AM',
      rows: [
        { label: 'Opens at', value: '10:00 AM', variant: 'neutral' },
      ],
      remainingText: '—',
      availableAtText: '10:00 AM',
      scheduledText: '—',
    };
  }

  // 1. Check for active session running right now (excluding auto-ended sessions past 10-min grace or closing)
  const activeSession = sessions.find(
    (s) => s.stationId === stationId && isSessionActiveInOperatingDay(s, nowMs)
  );

  // 2. Check for upcoming / active bookings today for this station
  const stationBookings = bookings
    .filter(
      (b) =>
        b.stationId === stationId &&
        ['SCHEDULED', 'READY', 'ACTIVE'].includes(b.status) &&
        new Date(b.scheduledEndTime).getTime() > nowMs
    )
    .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime());

  const nextBooking = stationBookings.find(
    (b) => new Date(b.scheduledStartTime).getTime() > nowMs
  );

  let scheduledText = '—';
  if (nextBooking) {
    const startStr = formatClockTime12(nextBooking.scheduledStartTime);
    const endStr = formatClockTime12(nextBooking.scheduledEndTime);
    scheduledText = `${startStr} → ${endStr}`;
  }

  // Active Session State
  if (activeSession) {
    if (activeSession.mode === 'OPEN_TIMER') {
      const rows: LiveSetupMetricRow[] = [
        { label: 'Status', value: 'End unknown', variant: 'purple' },
      ];
      if (nextBooking) {
        rows.push({
          label: 'Next booking',
          value: `${formatClockTime12(nextBooking.scheduledStartTime)} → ${formatClockTime12(nextBooking.scheduledEndTime)}`,
          variant: 'amber',
        });
      }

      return {
        stationId,
        name,
        platform,
        category,
        maxPlayers,
        statusKey: 'open-timer',
        statusLabel: 'OPEN TIMER',
        timingText: 'END UNKNOWN',
        rows,
        remainingText: '—',
        availableAtText: 'After Open Timer ends',
        scheduledText,
        activeCustomer: activeSession.customerName || 'Customer',
      };
    }

    // Fixed regular countdown session
    const startMs = new Date(activeSession.actualStartTime || activeSession.startTime).getTime();
    const effEndMs = sessionEffectiveEndMs(activeSession) || (startMs + (activeSession.durationMinutes || 60) * 60_000);
    const { closeTime } = getOperatingDayLimits(startMs);
    const autoEndMs = Math.min(effEndMs + AUTO_END_OVERTIME_SECONDS * 1000, closeTime.getTime());
    const nextAvailMs = autoEndMs + INTERNAL_SAFETY_BUFFER_MS;
    const isOverdue = nowMs > effEndMs;

    if (isOverdue) {
      const nextAvailStr = formatClockTime12(nextAvailMs);
      const rows: LiveSetupMetricRow[] = [
        { label: 'Available after', value: nextAvailStr, variant: 'cyan' },
      ];
      if (nextBooking) {
        rows.push({
          label: 'Next booking',
          value: `${formatClockTime12(nextBooking.scheduledStartTime)} → ${formatClockTime12(nextBooking.scheduledEndTime)}`,
          variant: 'amber',
        });
      }

      return {
        stationId,
        name,
        platform,
        category,
        maxPlayers,
        statusKey: 'time-over',
        statusLabel: 'TIME OVER',
        timingText: `AVAILABLE ${nextAvailStr}`,
        rows,
        remainingText: 'Time Over',
        availableAtText: nextAvailStr,
        scheduledText,
        activeCustomer: activeSession.customerName || 'Customer',
      };
    }

    const remMs = effEndMs - nowMs;
    const remMins = Math.max(1, Math.ceil(remMs / 60_000));
    const remFormatted = `${String(remMins).padStart(2, '0')} min`;
    const effEndStr = formatClockTime12(effEndMs);
    const nextAvailStr = formatClockTime12(nextAvailMs);

    const rows: LiveSetupMetricRow[] = [
      { label: 'Remaining', value: remFormatted, variant: 'cyan' },
      { label: 'Ends', value: effEndStr, variant: 'neutral' },
    ];
    if (nextBooking) {
      rows.push({
        label: 'Next booking',
        value: `${formatClockTime12(nextBooking.scheduledStartTime)} → ${formatClockTime12(nextBooking.scheduledEndTime)}`,
        variant: 'amber',
      });
    }

    return {
      stationId,
      name,
      platform,
      category,
      maxPlayers,
      statusKey: 'active',
      statusLabel: 'ACTIVE',
      timingText: `ENDS ${effEndStr}`,
      rows,
      remainingText: remFormatted,
      availableAtText: nextAvailStr,
      scheduledText,
      activeCustomer: activeSession.customerName || 'Customer',
    };
  }

  // No active session — check if inside a scheduled booking slot right now
  const ongoingBooking = stationBookings.find(
    (b) => new Date(b.scheduledStartTime).getTime() <= nowMs && new Date(b.scheduledEndTime).getTime() > nowMs
  );

  if (ongoingBooking) {
    const startStr = formatClockTime12(ongoingBooking.scheduledStartTime);
    const endStr = formatClockTime12(ongoingBooking.scheduledEndTime);
    const bEndMs = new Date(ongoingBooking.scheduledEndTime).getTime();
    const nextAvailMs = bEndMs + INTERNAL_SAFETY_BUFFER_MS;
    const nextAvailStr = formatClockTime12(nextAvailMs);

    const rows: LiveSetupMetricRow[] = [
      { label: 'Slot', value: `${startStr} → ${endStr}`, variant: 'amber' },
    ];

    return {
      stationId,
      name,
      platform,
      category,
      maxPlayers,
      statusKey: 'booked',
      statusLabel: 'BOOKED',
      timingText: `${startStr}–${endStr}`,
      rows,
      remainingText: '—',
      availableAtText: nextAvailStr,
      scheduledText: `${startStr} → ${endStr}`,
    };
  }

  // Station is physically free right now!
  if (nextBooking) {
    const startStr = formatClockTime12(nextBooking.scheduledStartTime);
    const endStr = formatClockTime12(nextBooking.scheduledEndTime);

    const rows: LiveSetupMetricRow[] = [
      { label: 'Free until', value: startStr, variant: 'green' },
      { label: 'Next booking', value: `${startStr} → ${endStr}`, variant: 'amber' },
    ];

    return {
      stationId,
      name,
      platform,
      category,
      maxPlayers,
      statusKey: 'available',
      statusLabel: 'AVAILABLE NOW',
      timingText: `FREE UNTIL ${startStr}`,
      rows,
      remainingText: '—',
      availableAtText: 'NOW',
      scheduledText: `${startStr} → ${endStr}`,
    };
  }

  const rows: LiveSetupMetricRow[] = [
    { label: 'Status', value: 'Free rest of day', variant: 'green' },
  ];

  return {
    stationId,
    name,
    platform,
    category,
    maxPlayers,
    statusKey: 'available',
    statusLabel: 'AVAILABLE NOW',
    timingText: 'FREE REST OF DAY',
    rows,
    remainingText: '—',
    availableAtText: 'NOW',
    scheduledText: '—',
  };
}
