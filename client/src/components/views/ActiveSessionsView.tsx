import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  PlayCircle,
  Pause,
  Play,
  Plus,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Zap,
  Utensils,
  Users,
  Gamepad2,
  Monitor,
  CheckCircle2,
  ArrowRight,
} from 'lucide-react';
import {
  BookingRecord,
  GameSession,
  getPublicSetupName,
  SOCKET_EVENTS,
} from '@rd-dashboard/shared';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import {
  pauseSessionApi,
  resumeSessionApi,
  fetchUpcomingBookings,
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { canRoleAccessRoute, canStaffOperateSessionMode } from '../../utils/navigationModel.ts';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { PlayerChangeModal } from '../session/PlayerChangeModal.tsx';
import { EndConfirmModal, type FinalizedBillOutcome } from '../session/EndConfirmModal.tsx';
import { SessionCompletionToast } from '../session/SessionCompletionToast.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';
import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';
import { TransferModal } from '../session/TransferModal.tsx';
import { IndividualRunningTimerModal } from '../session/IndividualRunningTimerModal.tsx';
import { NavItem } from '../layout/Sidebar.tsx';
import { NextAvailableModal } from '../booking/NextAvailableModal.tsx';
import {
  formatClockTime12,
  formatDurationHuman,
  formatHHMMSS,
  formatMMSS,
  isShopClosed,
} from '../../utils/timeFormat.js';
import { getSessionTiming } from '../../utils/sessionTiming.ts';
import {
  RD_PHYSICAL_SETUPS,
  computeActiveFloorStats,
  findNextUpcomingBookingForStation,
  getSetupCategoryLabel,
} from '../../utils/sessionDetailModel.ts';
import {
  EmptyStateIllustration,
  StationIllustration,
  resolveStationVisualKind,
} from '../common/RdIllustrations.tsx';

interface ActiveSessionsViewProps {
  onNavigate?: (view: NavItem | string) => void;
  onOpenBooking: (stationId?: string) => void;
  onOpenFoodItems?: (session: GameSession) => void;
  onSelectSessionDetail?: (sessionOrStationId: string) => void;
  onSessionBillFinalized?: (outcome: FinalizedBillOutcome) => void;
  /** Optional overrides for workspace preview mode */
  previewSessions?: GameSession[];
  previewNow?: number;
  previewBookings?: BookingRecord[];
  onPreviewPauseToggle?: (sessionId: string) => void;
}

type FilterStatus = 'all' | 'active' | 'paused' | 'timeover';
type PanelMode = 'sessions' | 'setups';
type SetupPlatformFilter = 'all' | 'PS5' | 'PS4' | 'PC';
const PAGE_SIZE = 8;

export function ActiveSessionsView({
  onNavigate,
  onOpenBooking,
  onOpenFoodItems,
  onSelectSessionDetail,
  onSessionBillFinalized,
  previewSessions,
  previewNow,
  previewBookings,
  onPreviewPauseToggle,
}: ActiveSessionsViewProps) {
  const isPreview = previewSessions !== undefined;
  const { role, permissions } = useVerifiedAccountRole();
  const canUseNextAvailable = isPreview || canRoleAccessRoute(role, 'next-available', permissions);
  const canCreateSession = isPreview || canRoleAccessRoute(role, 'new-session', permissions);
  const live = useLiveSessions({ enableClockTick: !isPreview, disabled: isPreview });
  const sessions = isPreview ? previewSessions : live.sessions;
  const now = isPreview ? (previewNow ?? Date.now()) : live.now;
  const refreshSessions = live.refreshSessions;

  const [upcomingBookings, setUpcomingBookings] = useState<BookingRecord[]>([]);
  const [panelMode, setPanelMode] = useState<PanelMode>('sessions');
  const [filter, setFilter] = useState<FilterStatus>('all');
  const [platformFilter, setPlatformFilter] = useState<SetupPlatformFilter>('all');
  const [currentPage, setCurrentPage] = useState<number>(0);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const [isExtendOpen, setIsExtendOpen] = useState(false);
  const [isPlayerChangeOpen, setIsPlayerChangeOpen] = useState(false);
  const [isEndConfirmOpen, setIsEndConfirmOpen] = useState(false);
  const [isEditStartOpen, setIsEditStartOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isFocusTimerOpen, setIsFocusTimerOpen] = useState(false);
  const [isNextAvailableOpen, setIsNextAvailableOpen] = useState(false);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadBookings = useCallback(async () => {
    if (isPreview) return;
    try {
      const list = await fetchUpcomingBookings();
      setUpcomingBookings(list || []);
    } catch {
      // Preserve last known bookings on transient errors
    }
  }, [isPreview]);

  useEffect(() => {
    if (isPreview) return;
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
  }, [isPreview, loadBookings]);

  const effectiveBookings = isPreview ? (previewBookings ?? []) : upcomingBookings;
  const floorStats = useMemo(
    () => computeActiveFloorStats(sessions, now, getSessionTiming, RD_PHYSICAL_SETUPS.length),
    [sessions, now],
  );

  const sessionByStationId = useMemo(() => {
    const map = new Map<string, GameSession>();
    for (const s of sessions) {
      if (s.stationId) map.set(s.stationId, s);
    }
    return map;
  }, [sessions]);

  const formattedDateContext = useMemo(() => {
    return new Date(now).toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  }, [Math.floor(now / 60000)]);

  const selectedSession = sessions.find((s) => s.id === selectedSessionId) || null;
  const selectedUpcomingBooking = selectedSession
    ? findNextUpcomingBookingForStation(
        selectedSession.stationId,
        effectiveBookings,
        now,
        selectedSession.bookingId,
      ) ?? undefined
    : undefined;

  const getSessionRowMetrics = (session: GameSession) => {
    const timing = getSessionTiming(session, now);
    const elapsedStr = formatHHMMSS(timing.elapsedSeconds);
    const isOpenTimer = timing.isOpenTimer;

    if (isOpenTimer) {
      const progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / (6 * 3600)) * 100));
      return {
        primaryClock: elapsedStr,
        primaryCaption: timing.isPaused ? 'Open · Paused' : 'Open Timer',
        elapsedStr,
        remainingStr: timing.isPaused ? 'Paused' : 'Open Ended',
        isOverdue: false,
        isPaused: timing.isPaused,
        isNearingEnd: false,
        isOpenTimer: true,
        progressPercent,
        statusLabel: timing.isPaused ? 'Paused' : 'Open',
        tone: timing.isPaused ? 'is-paused' : 'is-open',
      };
    }

    const diffSec = timing.remainingSeconds ?? 0;
    if (diffSec < 0) {
      const overdueClock = timing.isInHiddenAutoEnd
        ? 'AUTO'
        : `+${formatMMSS(timing.visibleOverdueSeconds)}`;
      return {
        primaryClock: overdueClock,
        primaryCaption: 'Overtime',
        elapsedStr,
        remainingStr: timing.isInHiddenAutoEnd ? 'Auto-ending' : overdueClock,
        isOverdue: true,
        isPaused: false,
        isNearingEnd: false,
        isOpenTimer: false,
        progressPercent: 100,
        statusLabel: 'Time Over',
        tone: 'is-overdue',
      };
    }

    const progressPercent = Math.min(
      100,
      Math.max(0, (timing.progressElapsedSeconds / timing.totalProgressSeconds) * 100),
    );
    const isNearingEnd = !timing.isPaused && diffSec <= 600;
    const remMins = Math.ceil(diffSec / 60);

    return {
      primaryClock: formatHHMMSS(Math.max(0, diffSec)),
      primaryCaption: timing.isPaused
        ? 'Paused'
        : isNearingEnd
          ? 'Ending Soon'
          : 'Remaining',
      elapsedStr,
      remainingStr: formatDurationHuman(remMins),
      isOverdue: false,
      isPaused: timing.isPaused,
      isNearingEnd,
      isOpenTimer: false,
      progressPercent,
      statusLabel: timing.isPaused
        ? 'Paused'
        : isNearingEnd
          ? 'Ending Soon'
          : 'Running',
      tone: timing.isPaused
        ? 'is-paused'
        : isNearingEnd
          ? 'is-ending'
          : 'is-live',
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

  const filteredSetups = useMemo(() => {
    if (platformFilter === 'all') return RD_PHYSICAL_SETUPS;
    return RD_PHYSICAL_SETUPS.filter((setup) => setup.platform === platformFilter);
  }, [platformFilter]);

  const totalPages = Math.ceil(filteredSessions.length / PAGE_SIZE) || 1;
  const safePage = Math.min(currentPage, totalPages - 1);
  const pageStart = safePage * PAGE_SIZE;
  const pageSessions = filteredSessions.slice(pageStart, pageStart + PAGE_SIZE);

  const handleTogglePauseForSession = async (session: GameSession, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (isPreview) {
      onPreviewPauseToggle?.(session.id);
      return;
    }
    setBusySessionId(session.id);
    setActionError(null);
    try {
      if (session.status === 'paused') {
        await resumeSessionApi(session.id);
      } else {
        await pauseSessionApi(session.id);
      }
      refreshSessions();
    } catch (err: any) {
      setActionError(err?.message || 'Unable to toggle timer state.');
    } finally {
      setBusySessionId(null);
    }
  };

  const handleOpenSessionDetail = (session: GameSession) => {
    if (onSelectSessionDetail) {
      onSelectSessionDetail(session.id);
    } else {
      setSelectedSessionId(session.id);
      setIsFocusTimerOpen(true);
    }
  };

  const handleOpenSetupDetail = (stationId: string) => {
    const running = sessionByStationId.get(stationId);
    if (onSelectSessionDetail) {
      onSelectSessionDetail(running ? running.id : stationId);
    } else if (running) {
      setSelectedSessionId(running.id);
      setIsFocusTimerOpen(true);
    } else {
      onOpenBooking(stationId);
    }
  };

  return (
    <div className="rd-as-shell view-container" data-testid="active-sessions-view">
      {/* ================================================================
          REFERENCE A — UPPER WARM GRADIENT OPERATIONAL STAGE
         ================================================================ */}
      <section className="rd-as-hero" aria-label="Active sessions floor overview">
        <div className="rd-as-hero-top">
          <div className="rd-as-date-cluster">
            <span className="rd-as-date-label">{formattedDateContext}</span>
            <span className="rd-as-date-sep" aria-hidden="true">·</span>
            <span className="rd-as-brand-kicker">RD Time Floor</span>
          </div>

          <div className="rd-as-hero-triggers">
            {canUseNextAvailable && (
              <button
                id="btn-next-available-sessions"
                type="button"
                className="rd-as-hero-glass-btn"
                onClick={() => (onNavigate ? onNavigate('next-available') : setIsNextAvailableOpen(true))}
                title="Find Next Available Slot Instantly"
              >
                <Zap size={15} />
                <span>Next Free</span>
              </button>
            )}

            {canCreateSession && (
              <button
                type="button"
                className="rd-as-hero-primary-btn"
                onClick={() => (onNavigate ? onNavigate('new-session') : onOpenBooking())}
              >
                <Plus size={16} strokeWidth={2.5} />
                <span>New Session</span>
              </button>
            )}
          </div>
        </div>

        <div className="rd-as-hero-narrative">
          <h1>Active Sessions</h1>
          {floorStats.occupiedCount > 0 ? (
            <p className="rd-as-editorial-lead">
              <strong className="tabular-nums">
                <Gamepad2 size={20} className="rd-as-inline-icon" aria-hidden="true" />
                {floorStats.occupiedCount} {floorStats.occupiedCount === 1 ? 'setup' : 'setups'}
              </strong>{' '}
              running now with{' '}
              <strong className="tabular-nums">
                <Monitor size={19} className="rd-as-inline-icon" aria-hidden="true" />
                {floorStats.availableCount} available
              </strong>
              {floorStats.overdueCount > 0 ? (
                <>
                  {' '}and{' '}
                  <strong className="tabular-nums rd-as-emphasis-alert">
                    {floorStats.overdueCount} time over
                  </strong>
                  .
                </>
              ) : floorStats.endingSoonCount > 0 ? (
                <>
                  {' '}and{' '}
                  <strong className="tabular-nums">
                    {floorStats.endingSoonCount} nearing finish
                  </strong>
                  .
                </>
              ) : (
                ' across the lounge.'
              )}
            </p>
          ) : (
            <p className="rd-as-editorial-lead">
              All{' '}
              <strong className="tabular-nums">
                <Monitor size={19} className="rd-as-inline-icon" aria-hidden="true" />
                {floorStats.totalSetups} gaming setups
              </strong>{' '}
              are open and ready for walk-in play or bookings.
            </p>
          )}
        </div>

        {/* Clean inline operational metrics strip mirroring reference footer line */}
        <div className="rd-as-stats-strip" role="list" aria-label="Live floor statistics">
          <div className="rd-as-stat-item" role="listitem">
            <span className="rd-as-stat-label">Occupied</span>
            <strong className="tabular-nums">
              {floorStats.occupiedCount}/{floorStats.totalSetups}
            </strong>
          </div>
          <span className="rd-as-stat-divider" aria-hidden="true" />
          <div className="rd-as-stat-item" role="listitem">
            <span className="rd-as-stat-label">Available</span>
            <strong className="tabular-nums">{floorStats.availableCount}</strong>
          </div>
          <span className="rd-as-stat-divider" aria-hidden="true" />
          <div className="rd-as-stat-item" role="listitem">
            <span className="rd-as-stat-label">Players</span>
            <strong className="tabular-nums">{floorStats.totalPlayers}P</strong>
          </div>
          {floorStats.endingSoonCount + floorStats.overdueCount > 0 && (
            <>
              <span className="rd-as-stat-divider" aria-hidden="true" />
              <div className="rd-as-stat-item" role="listitem">
                <span className="rd-as-stat-label">Attention</span>
                <strong className="tabular-nums">
                  {floorStats.endingSoonCount + floorStats.overdueCount}
                </strong>
              </div>
            </>
          )}
        </div>
      </section>

      {actionError && (
        <div className="rd-inline-alert is-error" role="alert">
          {actionError}
        </div>
      )}

      {/* ================================================================
          REFERENCE A — SIGNATURE DARK OBSIDIAN SESSIONS SHEET
         ================================================================ */}
      <section className="rd-as-dark-sheet" aria-label="Live floor sessions list">
        <div className="rd-as-dark-sheet-head">
          <div className="rd-as-sheet-title-group">
            <h2>{panelMode === 'sessions' ? 'Sessions' : 'All Gaming Setups'}</h2>
            <span className="rd-as-sheet-count tabular-nums">
              {panelMode === 'sessions'
                ? `${filteredSessions.length} active`
                : `${floorStats.availableCount} free · ${floorStats.occupiedCount} live`}
            </span>
          </div>

          <div className="rd-as-sheet-controls">
            {/* Switch between Live Sessions and All 16 Setups */}
            <div className="rd-as-mode-switch" role="tablist" aria-label="Floor view mode">
              <button
                type="button"
                role="tab"
                aria-selected={panelMode === 'sessions'}
                className={`rd-as-mode-btn ${panelMode === 'sessions' ? 'is-active' : ''}`}
                onClick={() => setPanelMode('sessions')}
              >
                Running ({sessions.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelMode === 'setups'}
                className={`rd-as-mode-btn ${panelMode === 'setups' ? 'is-active' : ''}`}
                onClick={() => setPanelMode('setups')}
              >
                All 16 Setups
              </button>
            </div>

            {panelMode === 'sessions' ? (
              <div className="rd-as-filter-bar" role="tablist" aria-label="Filter active sessions">
                {(
                  [
                    { id: 'all', label: `All (${sessions.length})` },
                    { id: 'active', label: `Live (${floorStats.runningCount})` },
                    { id: 'paused', label: `Paused (${floorStats.pausedCount})` },
                    { id: 'timeover', label: `Over (${floorStats.overdueCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === tab.id}
                    className={`rd-as-filter-btn ${filter === tab.id ? 'is-active' : ''}`}
                    onClick={() => {
                      setFilter(tab.id);
                      setCurrentPage(0);
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="rd-as-filter-bar" role="tablist" aria-label="Filter gaming setups by platform">
                {(['all', 'PS5', 'PS4', 'PC'] as const).map((plat) => (
                  <button
                    key={plat}
                    type="button"
                    role="tab"
                    aria-selected={platformFilter === plat}
                    className={`rd-as-filter-btn ${platformFilter === plat ? 'is-active' : ''}`}
                    onClick={() => setPlatformFilter(plat)}
                  >
                    {plat === 'all' ? 'All (16)' : plat}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* CONTENT: LIVE SESSIONS LIST OR ALL 16 SETUPS FLOOR DIRECTORY */}
        {panelMode === 'sessions' ? (
          filteredSessions.length === 0 ? (
            <div className="rd-as-dark-empty" data-testid="sessions-empty-state">
              <EmptyStateIllustration variant="sessions" />
              <h3>
                {filter === 'all'
                  ? 'All 16 gaming stations are free'
                  : `No ${filter === 'timeover' ? 'time-over' : filter} sessions right now`}
              </h3>
              <p>
                {filter === 'all'
                  ? 'The floor is clear and ready for walk-in players or scheduled reservations.'
                  : 'Switch back to All to monitor every active station on the lounge floor.'}
              </p>
              {isShopClosed() && (
                <span className="rd-as-closed-note">Shop closed · Opens 10:00 AM</span>
              )}
              <div className="rd-as-empty-actions">
                {filter !== 'all' ? (
                  <button
                    type="button"
                    className="rd-as-hero-primary-btn"
                    onClick={() => setFilter('all')}
                  >
                    <span>Show All Sessions</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="rd-as-hero-primary-btn"
                      onClick={() => (onNavigate ? onNavigate('new-session') : onOpenBooking())}
                    >
                      <Plus size={16} />
                      <span>Start New Session</span>
                    </button>
                    <button
                      type="button"
                      className="rd-as-dark-ghost-btn"
                      onClick={() => setPanelMode('setups')}
                    >
                      <Monitor size={15} />
                      <span>View All 16 Setups</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="rd-as-sessions-grid">
                {pageSessions.map((session) => {
                  const displayName = getPublicSetupName(session.stationId, session.stationName);
                  const metrics = getSessionRowMetrics(session);
                  const startIso = session.bookingId
                    ? session.startTime
                    : session.actualStartTime || session.startTime;
                  const endIso = session.currentEndTime || session.endTime;
                  const foodCount = session.foodOrders?.length || 0;
                  const upcomingBooking = findNextUpcomingBookingForStation(
                    session.stationId,
                    effectiveBookings,
                    now,
                    session.bookingId,
                  );

                  return (
                    <article
                      key={session.id}
                      className={`rd-as-session-row ${metrics.tone}`}
                      data-testid={`session-row-${session.stationId}`}
                    >
                      {/* Primary Clickable Body — navigates cleanly to Individual Setup Detail */}
                      <button
                        type="button"
                        className="rd-as-row-main-trigger"
                        onClick={() => handleOpenSessionDetail(session)}
                        aria-label={`Open ${displayName} details, ${session.customerName || 'Walk-in Guest'}, ${metrics.statusLabel}, ${metrics.primaryClock}`}
                      >
                        <div className="rd-as-row-left">
                          {/* Top identity line: Station · Customer · Players · Status */}
                          <div className="rd-as-row-meta-top">
                            <span className="rd-as-row-station">{displayName}</span>
                            {session.tokenDisplay && (
                              <>
                                <span className="rd-as-dot-sep" aria-hidden="true">·</span>
                                <span className="rd-as-row-token tabular-nums">{session.tokenDisplay}</span>
                              </>
                            )}
                            <span className="rd-as-dot-sep" aria-hidden="true">·</span>
                            <span className={`rd-as-row-status ${metrics.tone}`}>{metrics.statusLabel}</span>
                          </div>

                          {/* Giant High-Contrast Tabular Timer (signature of middle reference) */}
                          <div className="rd-as-row-clock-line">
                            <strong className={`rd-as-row-clock tabular-nums ${metrics.tone}`}>
                              {metrics.primaryClock}
                            </strong>
                            <span className="rd-as-row-clock-caption">{metrics.primaryCaption}</span>
                          </div>

                          {/* Customer & Players + Start/End Window */}
                          <div className="rd-as-row-subline">
                            <span className="rd-as-row-customer">
                              {session.customerName || 'Walk-in Guest'}
                            </span>
                            <span className="rd-as-dot-sep" aria-hidden="true">·</span>
                            <span className="rd-as-row-players tabular-nums">
                              <Users size={12} aria-hidden="true" />
                              {session.playerCount}P
                            </span>
                            <span className="rd-as-dot-sep" aria-hidden="true">·</span>
                            <span className="rd-as-row-window tabular-nums">
                              {formatClockTime12(startIso)} →{' '}
                              {metrics.isOpenTimer ? 'Open' : formatClockTime12(endIso)}
                            </span>
                          </div>

                          {/* Compact elapsed + linear progress bar */}
                          <div className="rd-as-row-progress-wrap">
                            <div className="rd-as-row-progress-track" aria-hidden="true">
                              <div
                                className={`rd-as-row-progress-fill ${metrics.tone}`}
                                style={{ width: `${Math.max(4, Math.min(100, metrics.progressPercent))}%` }}
                              />
                            </div>
                            <span className="rd-as-row-elapsed tabular-nums">
                              Elapsed {metrics.elapsedStr}
                            </span>
                          </div>
                        </div>

                        {/* Signature Luminous Circular Action Indicator (middle reference) */}
                        <span className={`rd-as-row-circle-cta ${metrics.tone}`} aria-hidden="true">
                          <span className="rd-as-row-circle-inner">
                            {metrics.isPaused ? (
                              <Pause size={15} strokeWidth={2.5} />
                            ) : (
                              <Play size={15} strokeWidth={2.5} />
                            )}
                          </span>
                        </span>
                      </button>

                      {/* Upcoming Booking Alert Strip */}
                      {upcomingBooking && (
                        <div className="rd-as-row-booking-alert">
                          <AlertTriangle size={13} />
                          <span>
                            Next booking {formatClockTime12(upcomingBooking.scheduledStartTime)} ·{' '}
                            {upcomingBooking.customerName || 'Booked Guest'}
                          </span>
                        </div>
                      )}

                      {/* Clearly Bounded Secondary Actions Footer */}
                      {(() => {
                        const canControlRow =
                          isPreview || canStaffOperateSessionMode(role, permissions, session.mode);
                        return (
                      <div className="rd-as-row-actions">
                        <button
                          type="button"
                          className="rd-as-row-action-btn"
                          disabled={busySessionId === session.id || !canControlRow}
                          onClick={(e) => canControlRow && handleTogglePauseForSession(session, e)}
                        >
                          {session.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                          <span>{canControlRow ? (session.status === 'paused' ? 'Resume' : 'Pause') : 'No Permission'}</span>
                        </button>

                        <button
                          type="button"
                          className="rd-as-row-action-btn"
                          disabled={!canControlRow}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!canControlRow) return;
                            if (onOpenFoodItems) {
                              onOpenFoodItems(session);
                            } else if (onNavigate) {
                              onNavigate('session-food');
                            }
                          }}
                        >
                          <Utensils size={13} />
                          <span>Food{foodCount > 0 ? ` (${foodCount})` : ''}</span>
                        </button>

                        <button
                          type="button"
                          className="rd-as-row-action-btn is-open-detail"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenSessionDetail(session);
                          }}
                        >
                          <span>Details</span>
                          <ArrowRight size={13} />
                        </button>
                      </div>
                        );
                      })()}
                    </article>
                  );
                })}
              </div>

              {/* Pagination for 9–16 Active Sessions */}
              {totalPages > 1 && (
                <div className="rd-as-dark-pagination">
                  <span className="rd-as-pagination-text tabular-nums">
                    Showing {pageStart + 1}–{Math.min(filteredSessions.length, pageStart + PAGE_SIZE)} of{' '}
                    {filteredSessions.length}
                  </span>
                  <div className="rd-as-pagination-btns">
                    <button
                      type="button"
                      className="rd-as-page-btn"
                      disabled={safePage <= 0}
                      onClick={() => setCurrentPage(Math.max(0, safePage - 1))}
                      aria-label="Previous page"
                    >
                      <ChevronLeft size={15} />
                    </button>
                    {Array.from({ length: totalPages }).map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={`rd-as-page-btn ${safePage === idx ? 'is-active' : ''}`}
                        onClick={() => setCurrentPage(idx)}
                      >
                        {idx === 0 ? '1–8' : '9–16'}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="rd-as-page-btn"
                      disabled={safePage >= totalPages - 1}
                      onClick={() => setCurrentPage(Math.min(totalPages - 1, safePage + 1))}
                      aria-label="Next page"
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </div>
              )}
            </>
          )
        ) : (
          /* ALL 16 GAMING SETUPS DIRECTORY — Tapping ANY setup opens its dedicated detail screen */
          <div className="rd-as-setups-grid" data-testid="all-setups-grid">
            {filteredSetups.map((setup) => {
              const running = sessionByStationId.get(setup.id);
              const metrics = running ? getSessionRowMetrics(running) : null;
              const visualKind = resolveStationVisualKind(setup.category || setup.name);
              const nextBooking = findNextUpcomingBookingForStation(
                setup.id,
                effectiveBookings,
                now,
                running?.bookingId,
              );

              return (
                <button
                  key={setup.id}
                  type="button"
                  id={`floor-setup-card-${setup.id}`}
                  className={`rd-as-setup-tile ${running ? metrics?.tone || 'is-live' : 'is-available'}`}
                  onClick={() => handleOpenSetupDetail(setup.id)}
                  aria-label={`${setup.name}, ${running ? `${metrics?.statusLabel}, ${metrics?.primaryClock}` : 'Available now'}`}
                >
                  <div className="rd-as-setup-tile-top">
                    <StationIllustration
                      kind={visualKind}
                      accent={
                        running
                          ? metrics?.isOverdue
                            ? 'red'
                            : metrics?.isPaused
                              ? 'amber'
                              : 'orange'
                          : 'green'
                      }
                      size={40}
                    />
                    <div className="rd-as-setup-tile-copy">
                      <strong>{setup.name}</strong>
                      <span>
                        {getSetupCategoryLabel(setup.category)} · Max {setup.maxPlayers}P
                      </span>
                    </div>
                  </div>

                  <div className="rd-as-setup-tile-bottom">
                    {running && metrics ? (
                      <>
                        <div className="rd-as-setup-live-readout">
                          <strong className={`tabular-nums ${metrics.tone}`}>
                            {metrics.primaryClock}
                          </strong>
                          <span>
                            {running.customerName || 'Walk-in'} · {metrics.statusLabel}
                          </span>
                        </div>
                        <span className="rd-as-setup-chevron" aria-hidden="true">
                          <PlayCircle size={18} />
                        </span>
                      </>
                    ) : (
                      <>
                        <div className="rd-as-setup-avail-readout">
                          <strong className="is-available">
                            <CheckCircle2 size={14} /> Available Now
                          </strong>
                          <span>
                            {nextBooking
                              ? `Next booking ${formatClockTime12(nextBooking.scheduledStartTime)}`
                              : 'Ready for walk-in or booking'}
                          </span>
                        </div>
                        <span className="rd-as-setup-chevron is-free" aria-hidden="true">
                          <ArrowRight size={16} />
                        </span>
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Fallback Modals (used only when ActiveSessionsView is mounted without detail route handler) */}
      {!isPreview && selectedSession && (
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
              onFinalizedBill={(outcome) => {
                if (onSessionBillFinalized) {
                  onSessionBillFinalized(outcome);
                  return;
                }
                setCompletionToast(
                  buildSessionCompletionToast({
                    bill: outcome.bill,
                    printStatus: outcome.printStatus,
                    errorMessage: outcome.errorMessage,
                  }),
                );
                onNavigate?.('dashboard');
              }}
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

          {isFocusTimerOpen && (
            <IndividualRunningTimerModal
              session={selectedSession}
              now={now}
              hasUpcomingBooking={Boolean(selectedUpcomingBooking)}
              isActionLoading={busySessionId === selectedSession.id}
              onClose={() => setIsFocusTimerOpen(false)}
              onTogglePause={() => handleTogglePauseForSession(selectedSession)}
              onOpenExtend={() => {
                setIsFocusTimerOpen(false);
                setIsExtendOpen(true);
              }}
              onOpenPlayers={() => {
                setIsFocusTimerOpen(false);
                setIsPlayerChangeOpen(true);
              }}
              onOpenEditTime={() => {
                setIsFocusTimerOpen(false);
                setIsEditStartOpen(true);
              }}
              onOpenTransfer={() => {
                setIsFocusTimerOpen(false);
                setIsTransferOpen(true);
              }}
              onOpenFood={() => {
                setIsFocusTimerOpen(false);
                if (onOpenFoodItems) {
                  onOpenFoodItems(selectedSession);
                } else if (onNavigate) {
                  onNavigate('session-food');
                }
              }}
              onOpenEnd={() => {
                setIsFocusTimerOpen(false);
                setIsEndConfirmOpen(true);
              }}
            />
          )}

          {isEditStartOpen && (
            <EditStartTimeModal
              session={selectedSession}
              previewNow={now}
              upcomingBookings={isPreview ? (previewBookings ?? []) : upcomingBookings}
              onClose={() => setIsEditStartOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setIsEditStartOpen(false);
              }}
            />
          )}
        </>
      )}

      {!isPreview && (
        <>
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

          <SessionCompletionToast
            toast={completionToast}
            onDismiss={() => setCompletionToast(null)}
          />
        </>
      )}
    </div>
  );
}
