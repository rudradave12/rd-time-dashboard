import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  RefreshCw,
  X,
} from 'lucide-react';
import { BookingRecord, GameSession, getPublicSetupName, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { fetchAllBookings } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { formatClockTime12, formatDurationHuman, formatHHMMSS, formatMMSS, formatSlot12 } from '../../utils/timeFormat.js';
import { getSessionTiming } from '../../utils/sessionTiming.ts';

type SetupCategory = 'ALL' | '32_ps4' | '50_ps5' | '65_ps5' | 'pc';
type TimelineType = 'CURRENT' | 'FREE' | 'BOOKED' | 'CLOSING';

interface StationScheduleItem {
  type: TimelineType;
  label: string;
  timeText: string;
  subText?: string;
}

interface BoardTimer {
  runningStr: string;
  remainingStr: string;
  isOverdue: boolean;
  isPaused: boolean;
  isOpenTimer: boolean;
  progressPercent: number;
  actualStartText: string;
  endText: string;
}

interface GapPresentation {
  badgeText: string;
  subText: string;
  color: string;
  background: string;
  border: string;
}

interface BoardStation {
  id: string;
  name: string;
  category: Exclude<SetupCategory, 'ALL'>;
  displayCategory: string;
}

interface StationRowData {
  station: BoardStation;
  displayName: string;
  isBeforeOpening: boolean;
  activeSession: GameSession | undefined;
  timer: BoardTimer | null;
  nextBooking: BookingRecord | null;
  stationBookings: BookingRecord[];
  gap: GapPresentation;
  timelineItems: StationScheduleItem[];
}

const INDIA_TIME_ZONE = 'Asia/Kolkata';

// Exactly 16 physical stations.
const ALL_16_STATIONS: BoardStation[] = [
  { id: '32-ps4-a', name: '32 A PS4', category: '32_ps4', displayCategory: '32" PS4' },
  { id: '32-ps4-b', name: '32 B PS4', category: '32_ps4', displayCategory: '32" PS4' },
  { id: '32-ps4-c', name: '32 C PS4', category: '32_ps4', displayCategory: '32" PS4' },
  { id: '50-ps5-a', name: '50 A PS5', category: '50_ps5', displayCategory: '50" PS5' },
  { id: '50-ps5-b', name: '50 B PS5', category: '50_ps5', displayCategory: '50" PS5' },
  { id: '32-ps4-d', name: '50 C PS5', category: '50_ps5', displayCategory: '50" PS5' },
  { id: '65-ps5-a', name: '65 A PS5', category: '65_ps5', displayCategory: '65" PS5' },
  { id: '65-ps5-b', name: '65 B PS5', category: '65_ps5', displayCategory: '65" PS5' },
  { id: 'pc-01', name: 'PRO PC 01', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-02', name: 'PRO PC 02', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-03', name: 'PC 03', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-04', name: 'PC 04', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-05', name: 'PC 05', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-06', name: 'PC 06', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-07', name: 'PC 07', category: 'pc', displayCategory: 'PC Arena' },
  { id: 'pc-08', name: 'PC 08', category: 'pc', displayCategory: 'PC Arena' },
];

function indiaDayKey(value: string | number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  const read = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${read('year')}-${read('month')}-${read('day')}`;
}

function indiaMidnightMs(value: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return Date.UTC(read('year'), read('month') - 1, read('day'), 18, 0, 0, 0);
}

function indiaOperatingWindow(value: number): { openMs: number; closeMs: number; isBeforeOpening: boolean } {
  const closeMs = indiaMidnightMs(value);
  const openMs = closeMs - (13.5 * 60 * 60 * 1000);
  return { openMs, closeMs, isBeforeOpening: value < openMs };
}

function calculateTimer(session: GameSession, now: number): BoardTimer {
  const timing = getSessionTiming(session, now);
  const runningStr = formatHHMMSS(timing.elapsedSeconds);
  const actualStartText = formatClockTime12(session.actualStartTime || session.startTime);

  if (timing.isOpenTimer) {
    return {
      runningStr,
      remainingStr: 'Open timer',
      isOverdue: false,
      isPaused: timing.isPaused,
      isOpenTimer: true,
      progressPercent: Math.min(100, Math.max(0, (timing.elapsedSeconds / 21600) * 100)),
      actualStartText,
      endText: '—',
    };
  }

  const remainingSeconds = timing.remainingSeconds ?? 0;
  const isOverdue = remainingSeconds < 0;
  return {
    runningStr,
    remainingStr: isOverdue
      ? (timing.isInHiddenAutoEnd ? 'AUTO-ENDING' : `+${formatMMSS(timing.visibleOverdueSeconds)}`)
      : timing.isPaused
        ? `Paused · ${formatDurationHuman(Math.ceil(remainingSeconds / 60))}`
        : `${formatDurationHuman(Math.ceil(remainingSeconds / 60))} left`,
    isOverdue,
    isPaused: timing.isPaused,
    isOpenTimer: false,
    progressPercent: Math.min(100, Math.max(0, (timing.progressElapsedSeconds / Math.max(1, timing.totalProgressSeconds)) * 100)),
    actualStartText,
    endText: formatClockTime12(session.currentEndTime || session.endTime),
  };
}

function presentGap(activeSession: GameSession | undefined, nextBooking: BookingRecord | null, now: number): GapPresentation {
  const safe = (badgeText: string, subText: string): GapPresentation => ({
    badgeText,
    subText,
    color: '#a9c8b2',
    background: 'rgba(143, 179, 157, 0.12)',
    border: 'rgba(143, 179, 157, 0.3)',
  });
  const neutral = (badgeText: string, subText: string): GapPresentation => ({
    badgeText,
    subText,
    color: '#c4d2df',
    background: 'rgba(159, 181, 201, 0.12)',
    border: 'rgba(159, 181, 201, 0.3)',
  });
  const warning = (badgeText: string, subText: string, urgent = false): GapPresentation => ({
    badgeText,
    subText,
    color: urgent ? '#e1a09a' : '#dcb680',
    background: urgent ? 'rgba(209, 123, 118, 0.15)' : 'rgba(209, 154, 109, 0.15)',
    border: urgent ? 'rgba(209, 123, 118, 0.4)' : 'rgba(209, 154, 109, 0.4)',
  });

  const operatingWindow = indiaOperatingWindow(now);

  if (operatingWindow.isBeforeOpening) {
    return {
      badgeText: 'SHOP CLOSED',
      subText: 'Opens at 10:00 AM',
      color: '#9fb5c9',
      background: 'rgba(159, 181, 201, 0.12)',
      border: 'rgba(159, 181, 201, 0.3)',
    };
  }

  if (!activeSession) {
    const nextBookingMs = nextBooking ? new Date(nextBooking.scheduledStartTime).getTime() : 0;
    const isNextBookingToday = nextBooking && nextBookingMs >= operatingWindow.openMs && nextBookingMs < operatingWindow.closeMs;

    if (!isNextBookingToday) return safe('AVAILABLE', 'Free until 11:30 PM');
    const untilStart = Math.floor((nextBookingMs - now) / 60000);
    return untilStart <= 0
      ? warning('BOOKING DUE NOW', `Scheduled at ${formatClockTime12(nextBooking.scheduledStartTime)}`)
      : neutral(formatDurationHuman(untilStart), `Available until ${formatClockTime12(nextBooking.scheduledStartTime)}`);
  }

  if (activeSession.mode === 'OPEN_TIMER') {
    const nextBookingMs = nextBooking ? new Date(nextBooking.scheduledStartTime).getTime() : 0;
    const isNextBookingToday = nextBooking && nextBookingMs >= operatingWindow.openMs && nextBookingMs < operatingWindow.closeMs;

    if (!isNextBookingToday) return safe('OPEN TIMER', 'Allowed until 11:30 PM');
    const untilBooking = Math.floor((nextBookingMs - now) / 60000);
    if (untilBooking <= 0) return warning('BOOKING DUE NOW', `Booking starts at ${formatClockTime12(nextBooking.scheduledStartTime)}`, true);
    if (untilBooking <= 15) return warning(`STOP IN ${untilBooking} MIN`, `Next booking at ${formatClockTime12(nextBooking.scheduledStartTime)}`);
    return neutral(`SAFE UNTIL ${formatClockTime12(nextBooking.scheduledStartTime)}`, `${formatDurationHuman(untilBooking)} until next booking`);
  }

  const currentEnd = getSessionTiming(activeSession, now).endMs || now;
  const nextBookingMs = nextBooking ? new Date(nextBooking.scheduledStartTime).getTime() : 0;
  const isNextBookingToday = nextBooking && nextBookingMs >= operatingWindow.openMs && nextBookingMs < operatingWindow.closeMs;

  if (!isNextBookingToday) return safe('FREE AFTER SESSION', `Available from ${formatClockTime12(currentEnd)} to 11:30 PM`);
  const gapMinutes = Math.floor((nextBookingMs - currentEnd) / 60000);
  return gapMinutes <= 0
    ? warning('0 MIN · BACK-TO-BACK', `Next booking starts at ${formatClockTime12(nextBooking.scheduledStartTime)}`)
    : neutral(formatDurationHuman(gapMinutes), `Buffer: ${formatClockTime12(currentEnd)} → ${formatClockTime12(nextBooking.scheduledStartTime)}`);
}

function buildTimelineItems(activeSession: GameSession | undefined, stationBookings: BookingRecord[], timer: BoardTimer | null, now: number): StationScheduleItem[] {
  const items: StationScheduleItem[] = [];
  const operatingWindow = indiaOperatingWindow(now);

  if (operatingWindow.isBeforeOpening) {
    items.push({
      type: 'CLOSING',
      label: 'SHOP CLOSED',
      timeText: 'Opens at 10:00 AM',
      subText: 'Operating window: 10:00 AM – 11:30 PM',
    });
  }

  // Conceptual timeline begins strictly at 10:00 AM
  let cursorMs = operatingWindow.openMs;

  if (activeSession && timer) {
    const sessionStart = Math.max(operatingWindow.openMs, new Date(activeSession.actualStartTime || activeSession.startTime).getTime());
    if (sessionStart > cursorMs) {
      const freeMinutes = Math.floor((sessionStart - cursorMs) / 60000);
      if (freeMinutes > 0) {
        items.push({
          type: 'FREE',
          label: `FREE · ${formatDurationHuman(freeMinutes)}`,
          timeText: `10:00 AM → ${formatClockTime12(sessionStart)}`,
        });
      }
    }

    const sessionEnd = timer.isOpenTimer ? null : Math.min(operatingWindow.closeMs, getSessionTiming(activeSession, now).endMs || operatingWindow.closeMs);
    items.push({
      type: 'CURRENT',
      label: timer.isPaused ? 'CURRENT · PAUSED' : 'CURRENT · ACTIVE',
      timeText: timer.isOpenTimer
        ? `Actual start ${timer.actualStartText} → Open Timer`
        : `Actual ${timer.actualStartText} → End ${timer.endText}`,
      subText: timer.isOpenTimer
        ? `Running ${timer.runningStr} · Allowed until 11:30 PM`
        : `Running ${timer.runningStr} · ${timer.remainingStr}`,
    });
    cursorMs = sessionEnd || operatingWindow.closeMs;
  }

  // Only consider active/future bookings within today's operating limits [openMs, closeMs)
  const todayBookings = stationBookings.filter((booking) => {
    const startMs = new Date(booking.scheduledStartTime).getTime();
    const endMs = new Date(booking.scheduledEndTime).getTime();
    return endMs > cursorMs && startMs >= operatingWindow.openMs && startMs < operatingWindow.closeMs;
  });

  for (const booking of todayBookings) {
    const bookingStart = new Date(booking.scheduledStartTime).getTime();
    const bookingEnd = Math.min(operatingWindow.closeMs, new Date(booking.scheduledEndTime).getTime());
    if (bookingStart > cursorMs) {
      const gapMinutes = Math.floor((bookingStart - cursorMs) / 60000);
      if (gapMinutes > 0) {
        items.push({
          type: 'FREE',
          label: `FREE · ${formatDurationHuman(gapMinutes)}`,
          timeText: `${formatClockTime12(cursorMs)} → ${formatClockTime12(bookingStart)}`,
        });
      }
    }
    items.push({
      type: 'BOOKED',
      label: `BOOKED · ${booking.playerCount}P`,
      timeText: formatSlot12(bookingStart, bookingEnd),
      subText: `Advance reservation · ${booking.status}`,
    });
    if (bookingEnd > cursorMs) cursorMs = bookingEnd;
  }

  const closeMs = operatingWindow.closeMs;
  if (closeMs > cursorMs) {
    const gapMinutes = Math.floor((closeMs - cursorMs) / 60000);
    if (gapMinutes > 0) {
      items.push({
        type: 'CLOSING',
        label: `FREE · ${formatDurationHuman(gapMinutes)}`,
        timeText: `${formatClockTime12(cursorMs)} → 11:30 PM`,
        subText: 'Until shop closing at 11:30 PM',
      });
    }
  }

  return items;
}

function TimelineList({ items }: { items: StationScheduleItem[] }) {
  if (items.length === 0) {
    return <div className="operations-timeline-empty">No sessions or bookings today. This setup is free until 11:30 PM.</div>;
  }

  return (
    <div className="operations-timeline-list">
      {items.map((item, index) => (
        <article key={`${item.type}-${index}`} className={`operations-timeline-item operations-timeline-${item.type.toLowerCase()}`}>
          <div>
            <strong>{item.label}</strong>
            <span>{item.timeText}</span>
          </div>
          {item.subText && <small>{item.subText}</small>}
        </article>
      ))}
    </div>
  );
}

function MobileStationDetail({ row, onClose }: { row: StationRowData; onClose: () => void }) {
  return createPortal(
    <div className="operations-detail-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <section className="operations-detail-sheet" role="dialog" aria-modal="true" aria-labelledby="operations-detail-title" onClick={(event) => event.stopPropagation()}>
        <header className="operations-detail-header">
          <div>
            <span>SETUP SCHEDULE · TODAY</span>
            <h2 id="operations-detail-title">{row.displayName}</h2>
            <small>{row.station.displayCategory}</small>
          </div>
          <button type="button" onClick={onClose} aria-label="Close setup schedule"><X size={18} /></button>
        </header>

        {row.activeSession && row.timer && (
          <section className="operations-detail-live-summary">
            <div>
              <span>{row.timer.isPaused ? 'PAUSED' : row.timer.isOverdue ? 'TIME OVER' : 'LIVE NOW'}</span>
              <strong>{row.timer.isOpenTimer ? `Started ${row.timer.actualStartText}` : `${row.timer.actualStartText} → ${row.timer.endText}`}</strong>
            </div>
            <b>{row.timer.runningStr}</b>
          </section>
        )}

        {!row.activeSession && (
          <section className="operations-detail-status-strip">
            <span>{row.isBeforeOpening ? 'SHOP CLOSED' : 'AVAILABLE NOW'}</span>
            <strong>{row.isBeforeOpening ? 'Opens at 10:00 AM' : row.nextBooking ? `Next ${formatSlot12(row.nextBooking.scheduledStartTime, row.nextBooking.scheduledEndTime)}` : 'Free until 11:30 PM'}</strong>
            <small>{row.gap.badgeText}</small>
          </section>
        )}

        <div className="operations-detail-content">
          <TimelineList items={row.timelineItems} />
        </div>
      </section>
    </div>
    , document.body,
  );
}

export interface OperationsBoardViewProps {
  onNavigate?: (view: any) => void;
}

export function OperationsBoardView({ onNavigate }: OperationsBoardViewProps = {}) {
  void onNavigate;
  const { sessions, now, refreshSessions } = useLiveSessions({ enableClockTick: true });
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loadingBookings, setLoadingBookings] = useState(true);
  const [activeCategory, setActiveCategory] = useState<SetupCategory>('ALL');
  const [expandedStationId, setExpandedStationId] = useState<string | null>(null);
  const [mobileDetailStationId, setMobileDetailStationId] = useState<string | null>(null);
  const [isMobileBoard, setIsMobileBoard] = useState(false);

  const loadBookings = useCallback(async () => {
    try {
      setLoadingBookings(true);
      setBookings(await fetchAllBookings());
    } catch (error) {
      console.error('Failed to load advance bookings for Operations Board:', error);
    } finally {
      setLoadingBookings(false);
    }
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 600px)');
    const updateViewport = () => setIsMobileBoard(media.matches);
    updateViewport();
    media.addEventListener('change', updateViewport);
    return () => media.removeEventListener('change', updateViewport);
  }, []);

  useEffect(() => {
    void loadBookings();
    const socket = getSocket();
    const refreshBoardBookings = () => void loadBookings();
    const bookingEvents = [
      SOCKET_EVENTS.BOOKINGS_SYNC,
      SOCKET_EVENTS.BOOKING_CREATED,
      SOCKET_EVENTS.BOOKING_UPDATED,
      SOCKET_EVENTS.BOOKING_RESCHEDULED,
      SOCKET_EVENTS.BOOKING_CANCELLED,
      SOCKET_EVENTS.BOOKING_STARTED,
    ];
    bookingEvents.forEach((event) => socket.on(event, refreshBoardBookings));
    return () => bookingEvents.forEach((event) => socket.off(event, refreshBoardBookings));
  }, [loadBookings]);

  const visibleStations = useMemo(() => ALL_16_STATIONS.filter((station) => (
    activeCategory === 'ALL' || station.category === activeCategory
  )), [activeCategory]);

  const stationRows = useMemo<StationRowData[]>(() => {
    const today = indiaDayKey(now);
    const operatingWindow = indiaOperatingWindow(now);

    return visibleStations.map((station) => {
      const activeSession = sessions.find((session) => (
        session.stationId === station.id && (session.status === 'active' || session.status === 'paused')
      ));
      const stationBookings = bookings
        .filter((booking) => {
          const startMs = new Date(booking.scheduledStartTime).getTime();
          return (
            booking.stationId === station.id
            && (booking.status === 'SCHEDULED' || booking.status === 'READY')
            && indiaDayKey(booking.scheduledStartTime) === today
            && startMs >= operatingWindow.openMs
            && startMs < operatingWindow.closeMs
          );
        })
        .sort((left, right) => new Date(left.scheduledStartTime).getTime() - new Date(right.scheduledStartTime).getTime());
      const timer = activeSession ? calculateTimer(activeSession, now) : null;
      const nextBooking = stationBookings.find((b) => new Date(b.scheduledEndTime).getTime() > now) || null;
      const isBeforeOpening = operatingWindow.isBeforeOpening;

      return {
        station,
        displayName: getPublicSetupName(station.id, station.name),
        isBeforeOpening,
        activeSession,
        timer,
        nextBooking,
        stationBookings,
        gap: presentGap(activeSession, nextBooking, now),
        timelineItems: buildTimelineItems(activeSession, stationBookings, timer, now),
      };
    });
  }, [bookings, now, sessions, visibleStations]);

  useEffect(() => {
    if (mobileDetailStationId && !stationRows.some((row) => row.station.id === mobileDetailStationId)) {
      setMobileDetailStationId(null);
    }
  }, [mobileDetailStationId, stationRows]);

  const handleStationOpen = (stationId: string) => {
    if (isMobileBoard) {
      setMobileDetailStationId(stationId);
      return;
    }
    setExpandedStationId((current) => current === stationId ? null : stationId);
  };

  const mobileDetail = isMobileBoard
    ? stationRows.find((row) => row.station.id === mobileDetailStationId) || null
    : null;

  return (
    <div className="operations-page view-container">
      <header className="operations-header">
        <div>
          <div className="operations-title-row">
            <CalendarDays size={22} color="var(--accent-cyan)" />
            <h1>Operations Board</h1>
            <span>TIME MANAGEMENT</span>
          </div>
          <p className="operations-description">
            Live station availability, actual starts and booked windows · <strong>10:00 AM – 11:30 PM</strong>
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary compact"
          aria-label="Refresh operations board"
          onClick={() => { void refreshSessions(); void loadBookings(); }}
        >
          <RefreshCw size={14} className={loadingBookings ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </header>

      <div className="operations-filter-scroll" role="tablist" aria-label="Setup category">
        {[
          { id: 'ALL', label: 'All · 16' },
          { id: '32_ps4', label: '32" PS4 · 3' },
          { id: '50_ps5', label: '50" PS5 · 3' },
          { id: '65_ps5', label: '65" PS5 · 2' },
          { id: 'pc', label: 'PC Arena · 8' },
        ].map((category) => (
          <button
            key={category.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === category.id}
            className={activeCategory === category.id ? 'is-active' : ''}
            onClick={() => setActiveCategory(category.id as SetupCategory)}
          >
            {category.label}
          </button>
        ))}
      </div>

      <section className="operations-board" aria-label="Today's station availability">
        <div className="operations-board-header">
          <span>Setup</span>
          <span>Now</span>
          <span>Next booking</span>
          <span>Available gap</span>
          <span>View</span>
        </div>

        <div className="operations-station-list">
          {stationRows.map((row) => {
            const isExpanded = !isMobileBoard && expandedStationId === row.station.id;
            const activeState = row.timer?.isOverdue ? 'is-overdue' : row.timer?.isPaused ? 'is-paused' : row.activeSession ? 'is-live' : row.isBeforeOpening ? 'is-closed' : 'is-available';
            const mobileWindow = row.activeSession && row.timer
              ? row.timer.isOpenTimer
                ? `Started ${row.timer.actualStartText}`
                : `${row.timer.actualStartText} → ${row.timer.endText}`
              : row.nextBooking
                ? `Next ${formatSlot12(row.nextBooking.scheduledStartTime, row.nextBooking.scheduledEndTime)}`
                : row.isBeforeOpening
                  ? 'Shop opens at 10:00 AM'
                  : 'Available until closing';

            return (
              <React.Fragment key={row.station.id}>
                <div
                  id={`ops-station-row-${row.station.id}`}
                  className={`operations-station-row ${activeState} ${isExpanded ? 'is-expanded' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleStationOpen(row.station.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      handleStationOpen(row.station.id);
                    }
                  }}
                  aria-expanded={isMobileBoard ? undefined : isExpanded}
                  aria-label={`${row.displayName}. ${mobileWindow}. View today's schedule.`}
                >
                  <div className="operations-station-identity">
                    <strong>{row.displayName}</strong>
                    <span>{row.station.displayCategory}</span>
                  </div>

                  <div className="operations-station-now">
                    {row.activeSession && row.timer ? (
                      <div className="operations-now-content">
                        <div>
                          <span className={`operations-state-pill ${activeState}`}>
                            {row.timer.isOverdue ? 'TIME OVER' : row.timer.isPaused ? 'PAUSED' : 'LIVE'}
                          </span>
                          <strong>{row.timer.isOpenTimer ? `Start ${row.timer.actualStartText}` : `${row.timer.actualStartText} → ${row.timer.endText}`}</strong>
                          <em>{row.activeSession.playerCount}P</em>
                        </div>
                        <small>Running {row.timer.runningStr}{row.timer.isOpenTimer ? ' · Open timer' : ` · ${row.timer.remainingStr}`}</small>
                      </div>
                    ) : (
                      <span className={`operations-available-state ${row.isBeforeOpening ? 'is-closed' : ''}`}><i /> {row.isBeforeOpening ? 'Closed' : 'Available'}</span>
                    )}
                  </div>

                  <div className="operations-station-next">
                    {row.nextBooking ? (
                      <div className="operations-next-content">
                        <strong>{formatSlot12(row.nextBooking.scheduledStartTime, row.nextBooking.scheduledEndTime)}</strong>
                        <span>{row.nextBooking.playerCount}P{row.stationBookings.length > 1 ? ` · +${row.stationBookings.length - 1} more` : ''}</span>
                      </div>
                    ) : <span className="operations-empty-value">No upcoming booking</span>}
                  </div>

                  <div className="operations-station-gap">
                    <strong style={{ color: row.gap.color, background: row.gap.background, borderColor: row.gap.border }}>{row.gap.badgeText}</strong>
                    <span>{row.gap.subText}</span>
                  </div>

                  <div className="operations-station-toggle" aria-hidden="true">
                    {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                  </div>

                  <div className="operations-mobile-summary">
                    <div className="operations-mobile-mainline">
                      <div>
                        <strong>{row.displayName}</strong>
                        <span>{row.station.displayCategory}</span>
                      </div>
                      <span className={`operations-mobile-state ${activeState}`}>
                        {row.activeSession ? (row.timer?.isPaused ? 'Paused' : row.timer?.isOverdue ? 'Time over' : 'Live') : row.isBeforeOpening ? 'Closed' : 'Available'}
                      </span>
                      <ChevronRight size={18} aria-hidden="true" />
                    </div>

                    {row.activeSession && row.timer ? (
                      <>
                        <div className="operations-mobile-time-row">
                          <div><span>ACTUAL START</span><strong>{row.timer.actualStartText}</strong></div>
                          <span aria-hidden="true">→</span>
                          <div><span>{row.timer.isOpenTimer ? 'STATUS' : 'END'}</span><strong>{row.timer.isOpenTimer ? 'OPEN' : row.timer.endText}</strong></div>
                          <div><span>RUNNING</span><strong>{row.timer.runningStr}</strong></div>
                        </div>
                        <div className="operations-mobile-progress" aria-label={`Session progress ${Math.round(row.timer.progressPercent)} percent`}>
                          <span style={{ width: `${row.timer.progressPercent}%` }} />
                        </div>
                        <div className="operations-mobile-subline">
                          <span>{row.timer.isOpenTimer ? 'Open timer · no fixed end' : row.timer.remainingStr}</span>
                          {row.nextBooking && <strong>Next {formatSlot12(row.nextBooking.scheduledStartTime, row.nextBooking.scheduledEndTime)}</strong>}
                        </div>
                      </>
                    ) : (
                      <div className="operations-mobile-available-line">
                        <strong>{row.isBeforeOpening ? 'Opens at 10:00 AM' : row.nextBooking ? `Next: ${formatSlot12(row.nextBooking.scheduledStartTime, row.nextBooking.scheduledEndTime)}` : 'Open until 11:30 PM'}</strong>
                        <span>{row.gap.badgeText}</span>
                      </div>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <section className="operations-station-timeline">
                    <div className="operations-timeline-heading">
                      <div>
                        <span>Today’s chronological schedule</span>
                        <strong>{row.displayName}</strong>
                      </div>
                      <small>Tap the station row to collapse</small>
                    </div>
                    <TimelineList items={row.timelineItems} />
                  </section>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </section>

      {mobileDetail && <MobileStationDetail row={mobileDetail} onClose={() => setMobileDetailStationId(null)} />}
    </div>
  );
}
