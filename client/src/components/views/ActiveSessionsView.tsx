import { useState, useEffect, useCallback } from 'react';
import { 
  PlayCircle, 
  Pause, 
  Play, 
  Clock, 
  Users, 
  Square, 
  Plus, 
  Pencil,
  ArrowRightLeft,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Zap,
  Utensils,
} from 'lucide-react';
import { BookingRecord, GameSession, SessionBill, getPublicSetupName, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { pauseSessionApi, resumeSessionApi, fetchUpcomingBookings } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { PlayerChangeModal } from '../session/PlayerChangeModal.tsx';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import { SessionBillReceiptModal } from '../session/SessionBillReceiptModal.tsx';
import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';
import { TransferModal } from '../session/TransferModal.tsx';
import { NavItem } from '../layout/Sidebar.tsx';
import { NextAvailableModal } from '../booking/NextAvailableModal.tsx';
import { formatClockTime12, formatDurationHuman, formatHHMMSS, formatMMSS, isShopClosed } from '../../utils/timeFormat.js';
import { getSessionTiming } from '../../utils/sessionTiming.ts';

interface ActiveSessionsViewProps {
  onNavigate?: (view: NavItem | string) => void;
  onOpenBooking: (stationId?: string) => void;
  onOpenFoodItems?: (session: GameSession) => void;
}

type FilterStatus = 'all' | 'active' | 'paused' | 'timeover';
const PAGE_SIZE = 8;

export function ActiveSessionsView({ onNavigate, onOpenBooking, onOpenFoodItems }: ActiveSessionsViewProps) {
  const { sessions, now, refreshSessions } = useLiveSessions({ enableClockTick: true });
  const [upcomingBookings, setUpcomingBookings] = useState<BookingRecord[]>([]);
  const [filter, setFilter] = useState<FilterStatus>('all');
  const [currentPage, setCurrentPage] = useState<number>(0);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const loadBookings = useCallback(async () => {
    try {
      const list = await fetchUpcomingBookings();
      setUpcomingBookings(list || []);
    } catch {
      // Keep existing list on transient errors
    }
  }, []);

  useEffect(() => {
    void loadBookings();
    const socket = getSocket();
    const handleSync = () => void loadBookings();

    socket.on(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_STARTED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);

    return () => {
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_STARTED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);
    };
  }, [loadBookings]);

  const [isExtendOpen, setIsExtendOpen] = useState<boolean>(false);
  const [isPlayerChangeOpen, setIsPlayerChangeOpen] = useState<boolean>(false);
  const [isEndConfirmOpen, setIsEndConfirmOpen] = useState<boolean>(false);
  const [isEditStartOpen, setIsEditStartOpen] = useState<boolean>(false);
  const [isTransferOpen, setIsTransferOpen] = useState<boolean>(false);
  const [isNextAvailableOpen, setIsNextAvailableOpen] = useState<boolean>(false);
  const [finalizedBillOutcome, setFinalizedBillOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);
  const [isActionLoading, setIsActionLoading] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const selectedSession = sessions.find((s) => s.id === selectedSessionId) || null;

  
  const formatTime = (iso?: string) => formatClockTime12(iso);

  const getSessionTimer = (session: GameSession) => {
    const timing = getSessionTiming(session, now);
    const runningStr = formatHHMMSS(timing.elapsedSeconds);

    const isOpenTimer = timing.isOpenTimer;

    const isAdvance = Boolean(session.bookingId || session.groupId);
    let progressColor = '#b9c9b6';
    if (isAdvance) {
      progressColor = '#a9b0c7';
    } else if (isOpenTimer) {
      progressColor = '#dfe7ef';
    }

    if (isOpenTimer) {
      const openMaxSec = 6 * 3600;
      const progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / openMaxSec) * 100));

      return {
        runningStr,
        remainingStr: '—',
        isOverdue: false,
        isPaused: timing.isPaused,
        isOpenTimer: true,
        progressPercent,
        progressColor,
      };
    }

    const totalDurationSec = timing.totalProgressSeconds;
    const diffSec = timing.remainingSeconds ?? 0;

    if (diffSec < 0) {
      return {
        runningStr,
        remainingStr: timing.isInHiddenAutoEnd ? 'AUTO-ENDING' : `+${formatMMSS(timing.visibleOverdueSeconds)}`,
        isOverdue: true,
        isInHiddenAutoEnd: timing.isInHiddenAutoEnd,
        isPaused: false,
        isOpenTimer: false,
        progressPercent: 0,
        progressColor: timing.isInHiddenAutoEnd ? '#8b3a2e' : '#d47e72',
      };
    }

    const progressPercent = Math.min(100, Math.max(0, (timing.progressElapsedSeconds / totalDurationSec) * 100));

    return {
      runningStr,
      remainingStr: timing.isPaused
        ? `⏸ ${formatDurationHuman(Math.ceil(diffSec / 60))}`
        : formatDurationHuman(Math.ceil(diffSec / 60)),
      isOverdue: false,
      isPaused: timing.isPaused,
      isOpenTimer: false,
      progressPercent,
      progressColor,
    };
  };


  const filteredSessions = sessions.filter((s) => {
    if (filter === 'all') return true;
    if (filter === 'active') return s.status === 'active';
    if (filter === 'paused') return s.status === 'paused';
    if (filter === 'timeover') {
      if (s.mode === 'OPEN_TIMER') return false;
      return getSessionTiming(s, now).isOverdue;
    }
    return true;
  });

  const totalPages = Math.ceil(filteredSessions.length / PAGE_SIZE) || 1;
  const pageStart = currentPage * PAGE_SIZE;
  const pageSessions = filteredSessions.slice(pageStart, pageStart + PAGE_SIZE);
  const emptySlotsCount = Math.max(0, PAGE_SIZE - pageSessions.length);

  const handleTogglePause = async () => {
    if (!selectedSession) return;
    setIsActionLoading(true);
    setActionError(null);
    try {
      if (selectedSession.status === 'paused') {
        await resumeSessionApi(selectedSession.id);
      } else {
        await pauseSessionApi(selectedSession.id);
      }
      refreshSessions();
    } catch (err: any) {
      setActionError(err?.message || 'Action failed');
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleRowClick = (sessionId: string) => {
    setSelectedSessionId(prev => (prev === sessionId ? null : sessionId));
  };

  return (
    <div className="active-sessions-page view-container">
      {/* 1. Header Toolbar */}
      <section className="sessions-hero">
        <div className="sessions-hero-copy">
          <span className="sessions-eyebrow">LIVE FLOOR CONTROL</span>
          <div className="sessions-title-row">
            <div className="sessions-title-icon"><PlayCircle size={21} /></div>
            <h1>Active sessions</h1>
            <span className="sessions-live-count">{filteredSessions.length} live</span>
          </div>
          <p>Track every active station in one operational board. Select a row to manage the live session.</p>
        </div>

        <div className="sessions-hero-actions">
          {/* Status Filter */}
          <div className="sessions-filter-set" role="tablist" aria-label="Filter active sessions">
            {(['all', 'active', 'paused', 'timeover'] as FilterStatus[]).map((f) => (
              <button
                key={f}
                type="button"
                className={'sessions-filter ' + (filter === f ? 'is-active' : '')}
                role="tab"
                aria-selected={filter === f}
                onClick={() => { setFilter(f); setCurrentPage(0); }}
              >
                {f === 'all' ? 'All Live' : f === 'active' ? 'Active' : f === 'paused' ? 'Paused' : 'Time Over'}
              </button>
            ))}
          </div>

          <button
            id="btn-next-available-sessions"
            type="button"
            className="btn btn-secondary"
            style={{
              borderColor: 'rgba(56, 189, 248, 0.4)',
              color: '#38bdf8',
              background: 'rgba(56, 189, 248, 0.08)',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
            onClick={() => setIsNextAvailableOpen(true)}
            title="Find Next Available Slot Instantly (Quick Booking Mode)"
          >
            <Zap size={15} fill="#38bdf8" color="#38bdf8" />
            <span>Next Available</span>
          </button>

          <button
            className="btn btn-action-primary sessions-new-button"
            onClick={() => (onNavigate ? onNavigate('new-session') : onOpenBooking())}
          >
            <Plus size={15} />
            <span>New Session</span>
          </button>
        </div>
      </section>

      {/* 2. Empty State (shown directly when no sessions exist) OR Sessions Board */}
      {filteredSessions.length === 0 ? (
        <div className="sessions-empty-state-card">
          <div className="sessions-empty-icon-wrap">
            <Clock size={24} className="sessions-empty-icon" />
          </div>
          <span className="sessions-empty-title">
            {filter === 'all' ? 'No active sessions' : `No ${filter === 'timeover' ? 'time-over' : filter} sessions`}
          </span>
          <span className="sessions-empty-subtitle">
            All physical setups are currently free.
          </span>
          {isShopClosed() && (
            <span className="sessions-empty-closed-tag">
              Shop closed · Opens 10:00 AM
            </span>
          )}
        </div>
      ) : (
        <div className="sessions-board railway-board-card">
          {/* Table Column Headers */}
          <div
            className="sessions-board-header railway-header-row"
            style={{
              display: 'grid',
              gridTemplateColumns: '36px 1.8fr 0.8fr 1fr 1fr 1.2fr 1.4fr 1.4fr 24px',
              gap: '0.5rem',
              alignItems: 'center',
              padding: '0.5rem 0.85rem',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: '0.68rem',
              fontWeight: 800,
              color: 'var(--text-muted)',
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}
          >
            <span>#</span>
            <span>SETUP</span>
            <span>PLAYERS</span>
            <span>START</span>
            <span>END</span>
            <span>RUNNING TIME</span>
            <span>REMAINING</span>
            <span>PROGRESS</span>
            <span></span>
          </div>

          {/* Rows (Always fixed 8 rows rendered) */}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
          {pageSessions.map((session, idx) => {
            const displayName = getPublicSetupName(session.stationId, session.stationName);
            const timer = getSessionTimer(session);
            const isSelected = selectedSessionId === session.id;
            const slotIndex = pageStart + idx + 1;
            const mobileState = timer.isOverdue
              ? 'TIME OVER'
              : timer.isPaused
                ? 'PAUSED'
                : timer.isOpenTimer
                  ? 'OPEN'
                  : 'LIVE';
            const mobileStateClass = timer.isOverdue ? 'is-overdue' : timer.isPaused ? 'is-paused' : '';
            const mobileEnd = timer.isOpenTimer ? 'OPEN' : formatTime(session.currentEndTime || session.endTime);
            const mobileStatus = timer.isOverdue
              ? timer.remainingStr
              : timer.isPaused
                ? 'PAUSED'
                : timer.isOpenTimer
                  ? 'OPEN TIMER'
                  : timer.remainingStr;

            const upcomingBooking = upcomingBookings
              .filter(
                (b) => b.stationId === session.stationId &&
                       b.id !== session.bookingId &&
                       ['SCHEDULED', 'READY'].includes(b.status) &&
                       new Date(b.scheduledEndTime).getTime() > now
              )
              .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime())[0];

            return (
              <div key={session.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                {/* Fixed-Height Row (44px compact) */}
                <div
                  onClick={() => handleRowClick(session.id)}
                  className={'sessions-board-row railway-session-row ' + (isSelected ? 'is-selected' : '')}
                  style={{
                    background: isSelected ? 'rgba(159, 181, 201, 0.08)' : 'transparent',
                    borderLeft: isSelected ? '4px solid var(--accent-cyan)' : '4px solid transparent',
                    cursor: 'pointer',
                    transition: 'background 0.1s ease',
                  }}
                >
                  {/* Desktop Table Row (hidden on mobile via CSS) */}
                  <div
                    className="sessions-desktop-cells"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '36px 1.8fr 0.8fr 1fr 1fr 1.2fr 1.4fr 1.4fr 24px',
                      gap: '0.5rem',
                      alignItems: 'center',
                      padding: '0.4rem 0.85rem',
                      minHeight: '46px',
                    }}
                  >
                    {/* # */}
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                      {String(slotIndex).padStart(2, '0')}
                    </span>

                    {/* Setup */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.86rem', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {displayName}
                      </span>
                      {session.tokenDisplay && (
                        <span style={{
                          fontSize: '0.66rem',
                          fontWeight: 700,
                          letterSpacing: '0.03em',
                          color: '#38bdf8',
                          background: 'rgba(56, 189, 248, 0.12)',
                          border: '1px solid rgba(56, 189, 248, 0.25)',
                          padding: '1px 5px',
                          borderRadius: '3px',
                          whiteSpace: 'nowrap',
                          flexShrink: 0
                        }}>
                          {session.tokenDisplay}
                        </span>
                      )}
                    </div>

                    {/* Players */}
                    <div>
                      <span className="player-pill" style={{ fontSize: '0.72rem', padding: '0.1rem 0.45rem' }}>
                        {session.playerCount}P
                      </span>
                    </div>

                    {/* Start — scheduled slot start for bookings, actual start for walk-ins */}
                    <span style={{ fontSize: '0.78rem', fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                      {formatTime(session.bookingId ? session.startTime : (session.actualStartTime || session.startTime))}
                    </span>

                    {/* End (BLANK for Open Timer) */}
                    <span style={{ fontSize: '0.78rem', fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                      {session.mode === 'OPEN_TIMER' ? '—' : formatTime(session.currentEndTime || session.endTime)}
                    </span>

                    {/* Running Time */}
                    <span style={{ fontSize: '0.82rem', fontFamily: 'monospace', fontWeight: 700, color: 'var(--accent-cyan)' }}>
                      {timer.runningStr}
                    </span>

                    {/* Remaining (BLANK for Open Timer unless paused) */}
                    <div
                      className="sessions-remaining-cell"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'center',
                        alignItems: 'flex-start',
                        minWidth: 0,
                        gap: '2px',
                        lineHeight: 1.2,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                        {timer.isOpenTimer ? (
                          timer.isPaused ? (
                            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#d19a6d' }}>
                              PAUSED
                            </span>
                          ) : (
                            <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>—</span>
                          )
                        ) : timer.isOverdue ? (
                          <span style={{
                            fontSize: '0.8rem', fontFamily: 'monospace', fontWeight: 800,
                            color: '#d17b76',
                          }}>
                            TIME OVER {timer.remainingStr}
                          </span>
                        ) : (
                          <span style={{
                            fontSize: '0.82rem', fontFamily: 'monospace', fontWeight: 700,
                            color: timer.isPaused ? '#d19a6d' : 'var(--text-primary)',
                          }}>
                            {timer.remainingStr}
                          </span>
                        )}
                      </div>
                      {upcomingBooking && (
                        <div
                          className="sessions-upcoming-booking-badge"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                            fontSize: '0.62rem',
                            fontWeight: 800,
                            color: 'var(--accent-amber)',
                            letterSpacing: '0.02em',
                            lineHeight: 1,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            maxWidth: '100%',
                          }}
                          title={`Upcoming: ${formatTime(upcomingBooking.scheduledStartTime)} → ${formatTime(upcomingBooking.scheduledEndTime)} (${upcomingBooking.customerName}) · Extension Unavailable`}
                        >
                          <span style={{ fontSize: '0.45rem', lineHeight: 1, flexShrink: 0 }}>●</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>UPCOMING BOOKED</span>
                        </div>
                      )}
                    </div>

                    {/* Progress Bar */}
                    <div>
                      <div style={{
                        width: '100%', height: '5px', background: 'rgba(255,255,255,0.1)',
                        borderRadius: '3px', overflow: 'hidden',
                      }}>
                        <div
                          style={{
                            width: `${timer.progressPercent}%`,
                            height: '100%',
                            background: timer.progressColor,
                            boxShadow: timer.progressColor === '#ffffff' ? '0 0 8px rgba(255,255,255,0.7)' : undefined,
                            transition: 'width 0.3s ease',
                          }}
                        />
                      </div>
                    </div>

                    {/* Expand Chevron */}
                    <div className="sessions-expand-cell" style={{ color: 'var(--text-muted)' }}>
                      {isSelected ? <ChevronUp size={15} color="var(--accent-cyan)" /> : <ChevronDown size={15} />}
                    </div>
                  </div>

                  {/* Handsets use this distinct summary rather than trying to
                      shrink nine desktop columns into one narrow line. */}
                  <div className="sessions-mobile-summary">
                    {/* Tier 1: SETUP + PLAYER + STATUS */}
                    <div className="sessions-mobile-tier-1">
                      <div className="sessions-mobile-setup-wrap" style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <strong className="sessions-mobile-setup-name">{displayName}</strong>
                        {session.tokenDisplay && (
                          <span style={{
                            fontSize: '0.64rem',
                            fontWeight: 700,
                            letterSpacing: '0.03em',
                            color: '#38bdf8',
                            background: 'rgba(56, 189, 248, 0.12)',
                            border: '1px solid rgba(56, 189, 248, 0.25)',
                            padding: '1px 4px',
                            borderRadius: '3px',
                          }}>
                            {session.tokenDisplay}
                          </span>
                        )}
                        <span className="player-pill">{session.playerCount}P</span>
                      </div>
                      <span className={`sessions-mobile-state ${mobileStateClass}`}>
                        {mobileState} ●
                      </span>
                    </div>

                    {/* Customer & Player Count Subline */}
                    <div className="sessions-mobile-subline">
                      <span className="sessions-mobile-customer">{session.customerName || 'Walk-in'}</span>
                      <span>·</span>
                      <span className="sessions-mobile-players">{session.playerCount} Player{session.playerCount > 1 ? 's' : ''}</span>
                    </div>

                    {/* Tier 2: START → END */}
                    <div className="sessions-mobile-tier-2">
                      <div className="sessions-mobile-window">
                        <span className="sessions-mobile-window-label">START → END</span>
                        <strong className="sessions-mobile-window-val">
                          {formatTime(session.bookingId ? session.startTime : (session.actualStartTime || session.startTime))} → {mobileEnd}
                        </strong>
                      </div>
                    </div>

                    {/* Tier 3: RUNNING | REMAINING + UPCOMING BOOKING */}
                    <div className="sessions-mobile-tier-3">
                      <div className="sessions-mobile-timer-col">
                        <small>RUNNING</small>
                        <b>{timer.runningStr}</b>
                      </div>
                      <div className={`sessions-mobile-timer-col ${mobileStateClass}`}>
                        <small>{timer.isOverdue ? 'TIME OVER' : timer.isOpenTimer || timer.isPaused ? 'STATUS' : 'REMAINING'}</small>
                        <b className={timer.isOverdue ? 'is-overdue-val' : ''}>{mobileStatus}</b>
                        {upcomingBooking && (
                          <div
                            className="sessions-mobile-upcoming-tag"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                              fontSize: '0.62rem',
                              fontWeight: 800,
                              color: 'var(--accent-amber)',
                              letterSpacing: '0.02em',
                              marginTop: '3px',
                              lineHeight: 1.2,
                              whiteSpace: 'nowrap',
                            }}
                            title={`Upcoming: ${formatTime(upcomingBooking.scheduledStartTime)} → ${formatTime(upcomingBooking.scheduledEndTime)} (${upcomingBooking.customerName}) · Extension Unavailable`}
                          >
                            <span style={{ fontSize: '0.45rem', lineHeight: 1, flexShrink: 0 }}>●</span>
                            <span>UPCOMING BOOKED</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Tier 4: PROGRESS */}
                    <div className="sessions-mobile-progress" aria-label={`Session progress ${Math.round(timer.progressPercent)} percent`}>
                      <span style={{ width: `${timer.progressPercent}%`, background: timer.progressColor }} />
                    </div>

                    {/* Tier 5: Tap to expand / collapse hint */}
                    <div className="sessions-mobile-tap-hint">
                      <span>{isSelected ? 'Tap to collapse' : 'Tap for more details'}</span>
                      <span className="sessions-mobile-chevron">{isSelected ? '‹' : '›'}</span>
                    </div>
                  </div>
                </div>

                {/* Inline Expanded Operational Controls */}
                {isSelected && (
                  <div className="sessions-session-detail" style={{
                    background: 'rgba(15, 23, 42, 0.95)',
                    borderTop: '1px solid var(--border-subtle)',
                    padding: '0.85rem 1rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.75rem',
                  }}>
                    {/* Upcoming Booking Notice in Expanded Details */}
                    {upcomingBooking && (
                      <div className="sessions-upcoming-booking-callout" style={{
                        display: 'flex', alignItems: 'flex-start', gap: '0.65rem',
                        background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)',
                        borderRadius: '8px', padding: '0.65rem 0.85rem', fontSize: '0.75rem', color: '#f1f5f9',
                        fontWeight: 600, lineHeight: 1.35,
                      }}>
                        <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px', color: '#fbbf24' }} />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', minWidth: 0 }}>
                          <span style={{ fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', fontSize: '0.68rem', color: '#fbbf24' }}>
                            UPCOMING BOOKING
                          </span>
                          <strong style={{ fontSize: '0.85rem', color: '#fff', fontFamily: 'monospace' }}>
                            {formatTime(upcomingBooking.scheduledStartTime)} → {formatTime(upcomingBooking.scheduledEndTime)}
                          </strong>
                          <span style={{ color: '#cbd5e1', fontSize: '0.74rem' }}>
                            {upcomingBooking.customerName || 'Customer'} — <span style={{ color: '#fbbf24', fontWeight: 700 }}>EXTENSION UNAVAILABLE</span>
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Action Buttons: Responsive 2-column compact grid */}
                    <div className="sessions-action-buttons" style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, 1fr)',
                      gap: '0.45rem',
                      width: '100%',
                    }}>
                      {/* [Row 1, Col 1]: Pause / Resume */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={handleTogglePause}
                        disabled={isActionLoading}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '38px' }}
                      >
                        {session.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                        <span>{session.status === 'paused' ? 'Resume' : 'Pause'}</span>
                      </button>

                      {/* [Row 1, Col 2]: Change Players */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => setIsPlayerChangeOpen(true)}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '38px' }}
                      >
                        <Users size={13} />
                        <span>Players</span>
                      </button>

                      {/* [Row 2, Col 1]: Edit Time */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => setIsEditStartOpen(true)}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '38px' }}
                      >
                        <Pencil size={13} />
                        <span>Edit time</span>
                      </button>

                      {/* [Row 2, Col 2]: Extend Duration */}
                      {session.mode !== 'OPEN_TIMER' ? (
                        <button
                          type="button"
                          className={`btn btn-secondary compact ${upcomingBooking ? 'is-blocked' : ''}`}
                          onClick={() => setIsExtendOpen(true)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                            minHeight: '38px',
                            borderColor: upcomingBooking ? 'rgba(209, 154, 109, 0.4)' : undefined,
                            color: upcomingBooking ? 'var(--accent-amber)' : undefined
                          }}
                          title={upcomingBooking ? 'Upcoming booking exists: extension unavailable' : 'Extend session duration'}
                        >
                          <Clock size={13} />
                          <span>{upcomingBooking ? 'Blocked' : 'Extend'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-secondary compact"
                          disabled
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                            minHeight: '38px', opacity: 0.4, cursor: 'not-allowed'
                          }}
                          title="Open timer sessions cannot be extended"
                        >
                          <Clock size={13} />
                          <span>Extend N/A</span>
                        </button>
                      )}

                      {/* [Row 3, Col 1]: Transfer Setup */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => setIsTransferOpen(true)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                          minHeight: '40px', borderColor: 'rgba(56, 189, 248, 0.35)', color: 'var(--accent-cyan)'
                        }}
                        title="Transfer session to another eligible setup"
                      >
                        <ArrowRightLeft size={13} />
                        <span>Transfer Setup</span>
                      </button>

                      {/* [Row 3, Col 2]: Food Items (Dedicated Full-Screen Page) */}
                      <button
                        id={`btn-food-items-${session.id}`}
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => {
                          if (onOpenFoodItems) {
                            onOpenFoodItems(session);
                          } else if (onNavigate) {
                            onNavigate('session-food');
                          }
                        }}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                          minHeight: '40px'
                        }}
                        title="Open full-screen Session Billing & Food page"
                      >
                        <Utensils size={13} />
                        <span>
                          Food Items &amp; Bill{session.foodOrders && session.foodOrders.length > 0 ? ` (${session.foodOrders.length})` : ''}
                        </span>
                      </button>

                      {/* [Row 4, Full Width]: End Session */}
                      <button
                        type="button"
                        className="btn btn-action-danger compact"
                        onClick={() => setIsEndConfirmOpen(true)}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '42px', gridColumn: '1 / -1' }}
                      >
                        <Square size={13} />
                        <span>End Session</span>
                      </button>
                    </div>

                    {/* Meta details */}
                    <div className="sessions-detail-meta" style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', fontSize: '0.74rem', flexWrap: 'wrap', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.6rem' }}>
                      <span style={{ color: 'var(--text-muted)' }}>
                        Started: <strong style={{ color: '#a9c8b2', fontFamily: 'monospace' }}>{formatTime(session.actualStartTime || session.startTime)}</strong>
                      </span>
                      {session.bookingId && (
                        <span style={{ color: 'var(--text-muted)' }}>
                          Booking: <strong style={{ color: 'var(--accent-purple)', fontFamily: 'monospace' }}>{formatTime(session.startTime)} → {formatTime(session.endTime)}</strong>
                        </span>
                      )}
                      <span style={{ color: 'var(--text-muted)' }}>
                        Auto-Start: <strong style={{ color: session.startMethod === 'AUTO' ? '#d19a6d' : 'var(--text-secondary)' }}>{session.startMethod === 'AUTO' ? 'Enabled' : 'Manual'}</strong>
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        Customer: <strong style={{ color: '#fff' }}>{session.customerName || 'Walk-in'}</strong>
                      </span>
                      {session.tokenDisplay && (
                        <span style={{ color: 'var(--text-muted)' }}>
                          Token: <strong style={{ color: '#38bdf8' }}>{session.tokenDisplay}</strong>
                        </span>
                      )}
                      {actionError && (
                        <span style={{ color: '#e1a09a', fontWeight: 700, width: '100%' }}>
                          {actionError}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {/* Reserved Empty Rows (desktop only — show numbered ghost rows to fill the 8-row grid) */}
          {pageSessions.length > 0 && Array.from({ length: emptySlotsCount }).map((_, emptyIdx) => {
            const rowNum = pageStart + pageSessions.length + emptyIdx + 1;
            return (
              <div
                key={`empty-row-${emptyIdx}`}
                className="sessions-board-empty-row"
                style={{
                  display: 'grid',
                  gridTemplateColumns: '36px 1.8fr 0.8fr 1fr 1fr 1.2fr 1.4fr 1.4fr 24px',
                  gap: '0.5rem',
                  alignItems: 'center',
                  padding: '0.45rem 0.85rem',
                  minHeight: '46px',
                  borderBottom: '1px solid rgba(255,255,255,0.03)',
                }}
              >
                <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'rgba(255,255,255,0.18)', fontFamily: 'monospace' }}>
                  {String(rowNum).padStart(2, '0')}
                </span>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
              </div>
            );
          })}
        </div>
      </div>
      )}

      {/* 3. Paging Controls for 9-16 Sessions */}
      {totalPages > 1 && (
        <div className="sessions-pagination" style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.6rem 1rem',
          background: 'var(--bg-card)',
          borderRadius: '6px',
          border: '1px solid var(--border-subtle)',
          marginTop: '0.75rem',
        }}>
          <div className="sessions-pagination-copy" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            Showing live sessions <strong style={{ color: '#fff' }}>{pageStart + 1}</strong> to <strong style={{ color: '#fff' }}>{Math.min(filteredSessions.length, pageStart + PAGE_SIZE)}</strong> of <strong style={{ color: '#fff' }}>{filteredSessions.length}</strong>
          </div>

          <div className="sessions-pagination-controls" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <button
              type="button"
              className="btn btn-secondary compact icon-only"
              disabled={currentPage <= 0}
              onClick={() => setCurrentPage(0)}
              style={{ opacity: currentPage <= 0 ? 0.4 : 1, padding: '0.25rem 0.45rem' }}
              title="Page 1 (1-8)"
            >
              <ChevronLeft size={15} />
            </button>

            <button
              type="button"
              onClick={() => setCurrentPage(0)}
              style={{
                padding: '0.25rem 0.55rem',
                fontSize: '0.75rem',
                fontWeight: currentPage === 0 ? 800 : 500,
                borderRadius: '4px',
                border: currentPage === 0 ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                background: currentPage === 0 ? 'rgba(159, 181, 201, 0.18)' : 'transparent',
                color: currentPage === 0 ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              Page 1 (1–8)
            </button>

            <button
              type="button"
              onClick={() => setCurrentPage(1)}
              style={{
                padding: '0.25rem 0.55rem',
                fontSize: '0.75rem',
                fontWeight: currentPage === 1 ? 800 : 500,
                borderRadius: '4px',
                border: currentPage === 1 ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                background: currentPage === 1 ? 'rgba(159, 181, 201, 0.18)' : 'transparent',
                color: currentPage === 1 ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              Page 2 (9–16)
            </button>

            <button
              type="button"
              className="btn btn-secondary compact icon-only"
              disabled={currentPage >= totalPages - 1}
              onClick={() => setCurrentPage(1)}
              style={{ opacity: currentPage >= totalPages - 1 ? 0.4 : 1, padding: '0.25rem 0.45rem' }}
              title="Page 2 (9-16)"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* 4. Action Modals */}
      {selectedSession && (
        <>
          {isExtendOpen && (
            <ExtendModal
              session={selectedSession}
              onClose={() => setIsExtendOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setIsExtendOpen(false);
              }}
            />
          )}

          {isPlayerChangeOpen && (
            <PlayerChangeModal
              session={selectedSession}
              onClose={() => setIsPlayerChangeOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setIsPlayerChangeOpen(false);
              }}
            />
          )}

          {isEndConfirmOpen && (
            <EndConfirmModal
              session={selectedSession}
              now={now}
              onClose={() => setIsEndConfirmOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setSelectedSessionId(null);
                setIsEndConfirmOpen(false);
              }}
              onFinalizedBill={(outcome) => setFinalizedBillOutcome(outcome)}
              onOpenFoodItems={onOpenFoodItems}
            />
          )}

                    {isTransferOpen && (
            <TransferModal
              session={selectedSession}
              onClose={() => setIsTransferOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setIsTransferOpen(false);
              }}
            />
          )}

          {isEditStartOpen && (
            <EditStartTimeModal
              session={selectedSession}
              onClose={() => setIsEditStartOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setIsEditStartOpen(false);
              }}
            />
          )}
        </>
      )}

      <NextAvailableModal
        isOpen={isNextAvailableOpen}
        onClose={() => setIsNextAvailableOpen(false)}
        onSessionStarted={() => {
          refreshSessions();
        }}
        onBookingConfirmed={() => {
          if (onNavigate) onNavigate('bookings');
        }}
      />

      <SessionBillReceiptModal
        bill={finalizedBillOutcome?.bill ?? null}
        mode="POST_CLOSE"
        initialNotice={finalizedBillOutcome?.errorMessage ?? null}
        onClose={() => setFinalizedBillOutcome(null)}
        onBillUpdated={(updated) =>
          setFinalizedBillOutcome((prev) => (prev ? { ...prev, bill: updated } : null))
        }
      />
    </div>
  );
}
