import { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  X,
  Pause,
  Play,
  AlarmClockPlus,
  Clock,
  Users,
  PencilLine,
  ArrowRightLeft,
  Utensils,
  Square,
  AlertTriangle,
  CalendarClock,
  Phone,
  Ticket,
  User,
  Receipt,
  Plus,
  CalendarPlus,
  CheckCircle2,
  Trash2,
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
  deleteUnbilledSessionApi,
} from '../../services/api.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { canStaffOperateSessionMode } from '../../utils/navigationModel.ts';
import { NO_PERMISSION_LABEL } from '../../utils/staffAccessModel.ts';
import { getSocket } from '../../services/socket.ts';
import { getSessionTiming } from '../../utils/sessionTiming.ts';
import {
  RD_PHYSICAL_SETUPS,
  partitionSessionOrders,
  resolveSetupOrSessionDetail,
} from '../../utils/sessionDetailModel.ts';
import {
  formatClockTime12,
  formatDurationHuman,
  formatHHMMSS,
  formatMMSS,
} from '../../utils/timeFormat.js';
import { PrecisionSessionDial } from '../session/PrecisionSessionDial.tsx';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { PlayerChangeModal } from '../session/PlayerChangeModal.tsx';
import { EndConfirmModal, type FinalizedBillOutcome } from '../session/EndConfirmModal.tsx';
import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';
import { TransferModal } from '../session/TransferModal.tsx';
import { SessionCompletionToast } from '../session/SessionCompletionToast.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';
import {
  getSegmentTimingSnapshot,
  getSessionPlayerSlots,
} from '../../utils/transferSplitEngine.ts';

export interface SessionDetailViewProps {
  /** Accepts either a live GameSession ID OR any physical setup stationId (e.g. "32-ps4-a") */
  sessionId: string;
  onBack: () => void;
  onOpenFoodItems?: (session: GameSession) => void;
  onStartSessionForStation?: (stationId: string) => void;
  onBookStation?: (stationId: string) => void;
  onSessionBillFinalized?: (outcome: FinalizedBillOutcome) => void;
  /** Optional overrides for workspace preview mode */
  previewSession?: GameSession | null;
  previewSessions?: GameSession[];
  previewNow?: number;
  previewUpcomingBooking?: BookingRecord;
  previewBookings?: BookingRecord[];
  onPreviewAction?: (action: string, session: GameSession) => void;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function SessionDetailView({
  sessionId,
  onBack,
  onOpenFoodItems,
  onStartSessionForStation,
  onBookStation,
  onSessionBillFinalized,
  previewSession,
  previewSessions,
  previewNow,
  previewUpcomingBooking,
  previewBookings,
  onPreviewAction,
}: SessionDetailViewProps) {
  const isPreview = previewSession !== undefined || previewSessions !== undefined;
  const live = useLiveSessions({ enableClockTick: !isPreview, disabled: isPreview });
  const now = isPreview ? (previewNow ?? Date.now()) : live.now;
  const { role, isAdmin, permissions } = useVerifiedAccountRole();

  const [upcomingBookings, setUpcomingBookings] = useState<BookingRecord[]>([]);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  const [isExtendOpen, setIsExtendOpen] = useState(false);
  const [isPlayerChangeOpen, setIsPlayerChangeOpen] = useState(false);
  const [isEndConfirmOpen, setIsEndConfirmOpen] = useState(false);
  const [isEditStartOpen, setIsEditStartOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingSession, setDeletingSession] = useState(false);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);
  const [navTrailingSlot, setNavTrailingSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const syncSlot = () => {
      const el = document.getElementById('rd-mobile-nav-trailing-slot');
      setNavTrailingSlot((prev) => (prev === el ? prev : el));
    };
    syncSlot();
    const raf = window.requestAnimationFrame(syncSlot);
    return () => window.cancelAnimationFrame(raf);
  }, [sessionId]);

  const loadBookings = useCallback(async () => {
    if (isPreview) return;
    try {
      const list = await fetchUpcomingBookings();
      setUpcomingBookings(list || []);
    } catch {
      // Preserve last known bookings on transient failures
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

  const effectiveSessions = useMemo(() => {
    if (previewSessions) return previewSessions;
    if (previewSession) return [previewSession];
    return isPreview ? [] : live.sessions;
  }, [isPreview, previewSessions, previewSession, live.sessions]);

  const effectiveBookings = useMemo(() => {
    if (previewBookings) return previewBookings;
    if (previewUpcomingBooking) return [previewUpcomingBooking];
    return upcomingBookings;
  }, [previewBookings, previewUpcomingBooking, upcomingBookings]);

  const resolved = useMemo(
    () =>
      resolveSetupOrSessionDetail({
        identifier: sessionId,
        sessions: effectiveSessions,
        bookings: effectiveBookings,
        nowMs: now,
        getTiming: getSessionTiming,
        resolveDisplayName: getPublicSetupName,
        setups: RD_PHYSICAL_SETUPS,
      }),
    [sessionId, effectiveSessions, effectiveBookings, now],
  );

  const session = resolved.session;
  const timing = resolved.timing;
  const upcomingBooking = resolved.upcomingBooking;
  const canOperateCurrentSession =
    isPreview ||
    !session ||
    canStaffOperateSessionMode(role, permissions, session.mode);

  const handleTogglePause = async () => {
    if (!session) return;
    if (isPreview && onPreviewAction) {
      onPreviewAction(session.status === 'paused' ? 'resume' : 'pause', session);
      setPreviewNotice(
        session.status === 'paused' ? 'Session resumed.' : 'Session paused.',
      );
      return;
    }
    setIsActionLoading(true);
    setActionError(null);
    try {
      if (session.status === 'paused') {
        await resumeSessionApi(session.id);
      } else {
        await pauseSessionApi(session.id);
      }
      live.refreshSessions();
    } catch (err: any) {
      setActionError(err?.message || 'Unable to update session timer.');
    } finally {
      setIsActionLoading(false);
    }
  };

  /* ========================================================================
     STATE 1: AVAILABLE PHYSICAL SETUP (NO ACTIVE SESSION — NO FAKE TIMER!)
     ======================================================================== */
  if (resolved.kind === 'available' && resolved.setup) {
    const setup = resolved.setup;
    return (
      <div className="view-container rd-sd-page" data-testid="setup-detail-available">
        <div className="rd-sd-workspace">
          {/* Warm Orange-Ember Hero Stage */}
          <section className="rd-sd-dial-stage is-available">
            <header className="rd-sd-stage-header">
              <button
                type="button"
                className="rd-sd-header-back"
                onClick={onBack}
                aria-label="Back to Active Sessions"
              >
                <ArrowLeft size={17} />
                <span>Sessions</span>
              </button>

              <div className="rd-sd-stage-title-meta">
                <span>{resolved.platformLabel}</span>
                <span aria-hidden="true">·</span>
                <span>{resolved.categoryLabel}</span>
              </div>

              <button
                type="button"
                className="rd-sd-close-circle"
                onClick={onBack}
                aria-label="Close setup details"
              >
                <X size={17} />
              </button>
            </header>

            <div className="rd-sd-dial-wrap">
              <PrecisionSessionDial
                progressPercent={0}
                primaryDisplay="READY"
                subLabel="AVAILABLE NOW"
                metaLabel={`Up to ${setup.maxPlayers} ${setup.maxPlayers === 1 ? 'Player' : 'Players'}`}
                statusKind="available"
                size={258}
              />
            </div>

            <div className="rd-sd-identity-caption">
              <h1>{resolved.stationDisplayName}</h1>
              <p>
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>Open on floor · No active timer running</span>
              </p>
            </div>
          </section>

          {/* Right / Lower Structured Info & Start Actions */}
          <div className="rd-sd-details-col">
            <section className="rd-sd-glass-card">
              <div className="rd-sd-card-head">
                <h2>Setup Specifications</h2>
                <span>{setup.platform}</span>
              </div>
              <dl className="rd-sd-info-grid">
                <div>
                  <dt>Station ID</dt>
                  <dd>{setup.name}</dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{resolved.categoryLabel}</dd>
                </div>
                <div>
                  <dt>Capacity</dt>
                  <dd className="tabular-nums">
                    Up to {setup.maxPlayers} {setup.maxPlayers === 1 ? 'Player' : 'Players'}
                  </dd>
                </div>
                <div>
                  <dt>Floor Status</dt>
                  <dd className="rd-sd-val-available">Available Now</dd>
                </div>
              </dl>
            </section>

            {upcomingBooking && (
              <section className="rd-sd-booking-banner" role="status">
                <CalendarClock size={18} />
                <div>
                  <strong>Upcoming Reservation on {setup.name}</strong>
                  <p>
                    {upcomingBooking.customerName || 'Booked Customer'} ·{' '}
                    <span className="tabular-nums">
                      {formatClockTime12(upcomingBooking.scheduledStartTime)} →{' '}
                      {formatClockTime12(upcomingBooking.scheduledEndTime)}
                    </span>
                  </p>
                </div>
              </section>
            )}

            <section className="rd-sd-glass-card">
              <div className="rd-sd-card-head">
                <h2>Start or Reserve</h2>
                <span>Counter actions</span>
              </div>
              <div className="rd-sd-available-actions">
                <button
                  type="button"
                  className="btn btn-action-primary rd-sd-avail-primary"
                  onClick={() => {
                    if (onStartSessionForStation) {
                      onStartSessionForStation(setup.id);
                    } else {
                      onBack();
                    }
                  }}
                >
                  <Plus size={17} strokeWidth={2.5} />
                  <span>Start Session on {setup.name}</span>
                </button>

                <button
                  type="button"
                  className="btn btn-secondary rd-sd-avail-secondary"
                  onClick={() => {
                    if (onBookStation) {
                      onBookStation(setup.id);
                    } else if (onStartSessionForStation) {
                      onStartSessionForStation(setup.id);
                    } else {
                      onBack();
                    }
                  }}
                >
                  <CalendarPlus size={16} />
                  <span>Book Advance Slot</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    );
  }

  /* ========================================================================
     STATE 2: COMPLETED OR MISSING SESSION
     ======================================================================== */
  if (!session || !timing) {
    return (
      <div className="view-container rd-sd-page" data-testid="setup-detail-missing">
        <div className="rd-sd-workspace">
          <section className="rd-sd-dial-stage is-missing">
            <header className="rd-sd-stage-header">
              <button type="button" className="rd-sd-header-back" onClick={onBack}>
                <ArrowLeft size={17} />
                <span>Sessions</span>
              </button>
              <button
                type="button"
                className="rd-sd-close-circle"
                onClick={onBack}
                aria-label="Close"
              >
                <X size={17} />
              </button>
            </header>

            <div className="rd-sd-dial-wrap">
              <PrecisionSessionDial
                progressPercent={100}
                primaryDisplay="ENDED"
                subLabel="SESSION COMPLETE"
                metaLabel="No active timer"
                statusKind="missing"
                size={240}
              />
            </div>

            <div className="rd-sd-identity-caption">
              <h1>Session Completed</h1>
              <p>This gaming session has already ended or is no longer active on the floor.</p>
            </div>
          </section>

          <div className="rd-sd-details-col">
            <section className="rd-sd-glass-card">
              <div className="rd-sd-card-head">
                <h2>Next Step</h2>
                <span>Floor navigation</span>
              </div>
              <p className="rd-sd-muted-copy">
                Return to Active Sessions to monitor running consoles or launch a new session on any available setup.
              </p>
              <div className="rd-sd-available-actions">
                <button type="button" className="btn btn-action-primary" onClick={onBack}>
                  <ArrowLeft size={16} />
                  <span>Back to Active Sessions</span>
                </button>
              </div>
            </section>
          </div>
        </div>

        <SessionCompletionToast
          toast={completionToast}
          onDismiss={() => setCompletionToast(null)}
        />
      </div>
    );
  }

  /* ========================================================================
     STATE 3: LIVE RUNNING / PAUSED / ENDING SOON / OVERDUE / OPEN SESSION
     REFERENCE B — GREEN-MARKED RIGHT SCREEN
     ======================================================================== */
  const elapsedStr = formatHHMMSS(timing.elapsedSeconds);
  const isOpenTimer = timing.isOpenTimer;
  const totalDurationStr = isOpenTimer
    ? 'Open Ended'
    : formatHHMMSS(Math.max(0, timing.totalProgressSeconds));

  const primaryDialReadout = isOpenTimer
    ? elapsedStr
    : timing.isOverdue
      ? timing.isInHiddenAutoEnd
        ? 'AUTO-END'
        : `+${formatMMSS(timing.visibleOverdueSeconds)}`
      : formatHHMMSS(Math.max(0, timing.remainingSeconds ?? 0));

  const dialMetaLabel = isOpenTimer
    ? 'Live counter'
    : timing.isOverdue
      ? 'Past planned end'
      : `${Math.round(resolved.progressPercent)}% elapsed`;

  const remainingSummaryStr = isOpenTimer
    ? 'No Cap'
    : timing.isOverdue
      ? `+${formatMMSS(timing.visibleOverdueSeconds)}`
      : formatDurationHuman(Math.ceil(Math.max(0, timing.remainingSeconds ?? 0) / 60));

  const startIso = session.bookingId
    ? session.startTime
    : session.actualStartTime || session.startTime;
  const endIso = session.currentEndTime || session.endTime;
  const foodCount = resolved.billing.foodItemCount;
  const segmentTiming = getSegmentTimingSnapshot(session, now);
  const playerSlots = getSessionPlayerSlots(session);
  const latestTransfer =
    Array.isArray(session.transfers) && session.transfers.length > 0
      ? session.transfers[session.transfers.length - 1]
      : null;

  return (
    <div
      className={`view-container rd-sd-page status-${resolved.kind}`}
      data-testid="session-detail-active"
    >
      <div className="rd-sd-workspace">
        {/* ================================================================
            LEFT / TOP HERO — WARM ORANGE-EMBER PRECISION TIMER STAGE
           ================================================================ */}
        <section className={`rd-sd-dial-stage status-${resolved.kind}`}>
          <header className="rd-sd-stage-header">
            <button
              type="button"
              className="rd-sd-header-back"
              onClick={onBack}
              aria-label="Back to Active Sessions"
            >
              <ArrowLeft size={17} />
              <span>Sessions</span>
            </button>

            <div className="rd-sd-stage-title-meta">
              <span>{resolved.platformLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{resolved.statusLabel}</span>
            </div>

            <button
              type="button"
              className="rd-sd-close-circle"
              onClick={onBack}
              aria-label="Close session detail"
            >
              <X size={17} />
            </button>
          </header>

          {/* THE FOCAL ANCHOR — Precision Clockwork Countdown Dial */}
          <div className="rd-sd-dial-wrap">
            <PrecisionSessionDial
              progressPercent={resolved.progressPercent}
              primaryDisplay={primaryDialReadout}
              subLabel={resolved.dialSubLabel}
              metaLabel={dialMetaLabel}
              statusKind={resolved.kind}
              size={274}
            />
          </div>

          {/* Station & Customer Identity (mirrors right reference caption below ring) */}
          <div className="rd-sd-identity-caption">
            <h1>{resolved.stationDisplayName}</h1>
            <p>
              <span>{session.customerName || 'Walk-in Guest'}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {session.playerCount} {session.playerCount === 1 ? 'Player' : 'Players'}
              </span>
              {session.tokenDisplay && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{session.tokenDisplay}</span>
                </>
              )}
            </p>
          </div>

          {/* Side-by-Side Tabular Timing Rows (mirrors Lap Time / Total Time in right reference) */}
          <div className="rd-sd-stage-time-rows">
            <div className="rd-sd-time-col">
              <span className="rd-sd-time-label">Elapsed Time</span>
              <strong className="rd-sd-time-val tabular-nums">{elapsedStr}</strong>
              <span className="rd-sd-time-sub tabular-nums">
                Start {formatClockTime12(startIso)}
              </span>
            </div>
            <div className="rd-sd-time-divider" aria-hidden="true" />
            <div className="rd-sd-time-col">
              <span className="rd-sd-time-label">
                {isOpenTimer ? 'Mode' : 'Total Duration'}
              </span>
              <strong className="rd-sd-time-val tabular-nums">{totalDurationStr}</strong>
              <span className="rd-sd-time-sub tabular-nums">
                {isOpenTimer ? 'Runs until ended' : `End ${formatClockTime12(endIso)}`}
              </span>
            </div>
          </div>

          {/* Compact 6-Action Icon Rail (Balanced 3×2 Frosted Controls) */}
          <div className="rd-sd-action-rail" role="toolbar" aria-label="Session controls">
            <button
              type="button"
              className="rd-sd-triad-btn rd-sd-rail-btn"
              disabled={!canOperateCurrentSession || isOpenTimer}
              onClick={() => {
                if (!canOperateCurrentSession) return;
                if (isPreview && onPreviewAction) {
                  onPreviewAction('extend', session);
                } else {
                  setIsExtendOpen(true);
                }
              }}
              aria-label={isOpenTimer ? 'Open timer cannot be extended' : 'Extend session time'}
              title={
                !canOperateCurrentSession
                  ? NO_PERMISSION_LABEL
                  : isOpenTimer
                    ? 'Open mode runs until ended'
                    : upcomingBooking
                      ? 'Upcoming booking queued'
                      : 'Extend Time (5m – 3h)'
              }
            >
              <AlarmClockPlus size={18} />
              <span>Extend</span>
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn rd-sd-rail-btn is-hero"
              disabled={!canOperateCurrentSession || isActionLoading}
              onClick={handleTogglePause}
              aria-label={session.status === 'paused' ? 'Resume session timer' : 'Pause session timer'}
            >
              {session.status === 'paused' ? (
                <Play size={20} strokeWidth={2.5} />
              ) : (
                <Pause size={20} strokeWidth={2.5} />
              )}
              <span>{session.status === 'paused' ? 'Resume' : 'Pause'}</span>
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn rd-sd-rail-btn"
              disabled={!canOperateCurrentSession}
              onClick={() => {
                if (!canOperateCurrentSession) return;
                if (onOpenFoodItems) {
                  onOpenFoodItems(session);
                } else if (isPreview && onPreviewAction) {
                  onPreviewAction('food', session);
                  setPreviewNotice('Food & Billing opened for this session.');
                }
              }}
              aria-label="Manage food orders and session bill"
              title={!canOperateCurrentSession ? NO_PERMISSION_LABEL : 'Food Orders & Bill'}
            >
              <Utensils size={18} />
              <span>Food</span>
              {foodCount > 0 && (
                <span className="rd-sd-rail-badge tabular-nums" aria-hidden="true">
                  {foodCount}
                </span>
              )}
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn rd-sd-rail-btn"
              disabled={!canOperateCurrentSession}
              onClick={() => {
                if (!canOperateCurrentSession) return;
                if (isPreview && onPreviewAction) {
                  onPreviewAction('players', session);
                  setPreviewNotice('Player count editor opened.');
                } else {
                  setIsPlayerChangeOpen(true);
                }
              }}
              aria-label={`Change players (currently ${session.playerCount})`}
              title={!canOperateCurrentSession ? NO_PERMISSION_LABEL : `Change Players (${session.playerCount}P)`}
            >
              <Users size={18} />
              <span>Players</span>
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn rd-sd-rail-btn"
              disabled={!canOperateCurrentSession}
              onClick={() => {
                if (!canOperateCurrentSession) return;
                if (isPreview && onPreviewAction) {
                  onPreviewAction('transfer', session);
                } else {
                  setIsTransferOpen(true);
                }
              }}
              aria-label="Transfer setup to another station"
              title={!canOperateCurrentSession ? NO_PERMISSION_LABEL : 'Transfer Setup'}
            >
              <ArrowRightLeft size={18} />
              <span>Transfer</span>
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn rd-sd-rail-btn"
              disabled={!canOperateCurrentSession}
              onClick={() => {
                if (!canOperateCurrentSession) return;
                if (isPreview && onPreviewAction) {
                  onPreviewAction('edit-time', session);
                } else {
                  setIsEditStartOpen(true);
                }
              }}
              aria-label="Edit start time"
              title={!canOperateCurrentSession ? NO_PERMISSION_LABEL : 'Edit Start Time'}
            >
              <PencilLine size={18} />
              <span>Edit Time</span>
            </button>
          </div>
          {!canOperateCurrentSession && (
            <div className="rd-inline-alert" role="status" data-testid="session-mode-no-permission" style={{ marginTop: 10 }}>
              <strong>{NO_PERMISSION_LABEL}:</strong> Operating {isOpenTimer ? 'Open Timer' : 'Fixed Timer'} sessions is restricted for your account.
            </div>
          )}
        </section>

        {/* ================================================================
            RIGHT / LOWER — STRUCTURED INFO, BILLING & OPERATIONAL CONTROLS
           ================================================================ */}
        <div className="rd-sd-details-col">
          {upcomingBooking && (
            <section className="rd-sd-booking-banner" role="status">
              <AlertTriangle size={18} />
              <div>
                <strong>Upcoming Booking Queued — Extension Guard Active</strong>
                <p>
                  {upcomingBooking.customerName || 'Booked Customer'} ·{' '}
                  <span className="tabular-nums">
                    {formatClockTime12(upcomingBooking.scheduledStartTime)} →{' '}
                    {formatClockTime12(upcomingBooking.scheduledEndTime)}
                  </span>
                </p>
              </div>
            </section>
          )}

          {actionError && (
            <div className="rd-inline-alert is-error" role="alert">
              {actionError}
            </div>
          )}

          {previewNotice && (
            <div className="rd-inline-alert is-info" role="status">
              {previewNotice}
            </div>
          )}

          {/* Session Timing & Guest Information Card */}
          <section className="rd-sd-glass-card">
            <div className="rd-sd-card-head">
              <h2>Session Information</h2>
              <span>{resolved.categoryLabel}</span>
            </div>

            <dl className="rd-sd-info-grid">
              <div>
                <dt>
                  <User size={13} aria-hidden="true" /> Customer
                </dt>
                <dd>{session.customerName || 'Walk-in Guest'}</dd>
              </div>
              <div>
                <dt>
                  <Users size={13} aria-hidden="true" /> Players
                </dt>
                <dd className="tabular-nums">
                  {session.playerCount} {session.playerCount === 1 ? 'Player' : 'Players'}
                  {Array.isArray(session.assignedPlayerSlots) && session.assignedPlayerSlots.length > 0
                    ? ` (${playerSlots.join(', ')})`
                    : ''}
                </dd>
              </div>
              <div>
                <dt>
                  <CalendarClock size={13} aria-hidden="true" /> Actual Start
                </dt>
                <dd className="tabular-nums">{formatClockTime12(startIso)}</dd>
              </div>
              <div>
                <dt>
                  <Clock size={13} aria-hidden="true" /> Expected End
                </dt>
                <dd className="tabular-nums">
                  {isOpenTimer ? 'Open Ended' : formatClockTime12(endIso)}
                </dd>
              </div>
              <div>
                <dt>Elapsed</dt>
                <dd className="tabular-nums">{elapsedStr}</dd>
              </div>
              {segmentTiming.hasPriorTransferSegment && (
                <div>
                  <dt>
                    <ArrowRightLeft size={13} aria-hidden="true" /> Setup Segment
                  </dt>
                  <dd className="tabular-nums">
                    {formatHHMMSS(segmentTiming.segmentElapsedSeconds)} on {resolved.stationDisplayName}
                  </dd>
                </div>
              )}
              {latestTransfer && (
                <div>
                  <dt>Transferred From</dt>
                  <dd>{latestTransfer.fromStationName}</dd>
                </div>
              )}
              <div>
                <dt>{timing.isOverdue ? 'Overdue' : 'Remaining'}</dt>
                <dd className={`tabular-nums ${timing.isOverdue ? 'rd-sd-val-danger' : ''}`}>
                  {remainingSummaryStr}
                </dd>
              </div>
              {session.customerPhone && (
                <div>
                  <dt>
                    <Phone size={13} aria-hidden="true" /> Phone
                  </dt>
                  <dd className="tabular-nums">{session.customerPhone}</dd>
                </div>
              )}
              {isAdmin && session.memberCode && (
                <div>
                  <dt>
                    <User size={13} aria-hidden="true" /> Digital Wallet
                  </dt>
                  <dd>
                    <span className="rd-record-member-badge" data-testid="session-detail-member-code">
                      {session.memberCode}
                    </span>
                  </dd>
                </div>
              )}
              <div>
                <dt>
                  <Ticket size={13} aria-hidden="true" /> Entry Type
                </dt>
                <dd>
                  {session.bookingId
                    ? 'Advance Booking'
                    : isOpenTimer
                      ? 'Open Timer'
                      : 'Walk-in Session'}
                </dd>
              </div>
            </dl>
          </section>

          {/* Current Billing & Food Summary Card (Real data only — never invented rates) */}
          <section className="rd-sd-glass-card">
            <div className="rd-sd-card-head">
              <h2>Billing &amp; Food Orders</h2>
              <span>
                {resolved.billing.foodItemCount > 0
                  ? `${resolved.billing.foodTotalQuantity} item${resolved.billing.foodTotalQuantity === 1 ? '' : 's'} attached`
                  : 'No food added yet'}
              </span>
            </div>

            <div className="rd-sd-billing-strip">
              <div className="rd-sd-billing-metric">
                <span>Current Draft</span>
                <strong className="tabular-nums">
                  {resolved.billing.estimatedTotalInr !== null
                    ? formatInr(resolved.billing.estimatedTotalInr)
                    : 'Calculated at checkout'}
                </strong>
              </div>
              <button
                type="button"
                className="btn btn-secondary compact"
                disabled={!canOperateCurrentSession}
                onClick={() => {
                  if (!canOperateCurrentSession) return;
                  if (onOpenFoodItems) {
                    onOpenFoodItems(session);
                  } else if (isPreview && onPreviewAction) {
                    onPreviewAction('food', session);
                    setPreviewNotice('Session Food & Billing screen triggered.');
                  }
                }}
              >
                <Receipt size={15} />
                <span>{canOperateCurrentSession ? 'Food & Bill' : NO_PERMISSION_LABEL}</span>
              </button>
            </div>

            {(() => {
              const { preOrders, foodOrders } = partitionSessionOrders(session);
              if (preOrders.length === 0 && foodOrders.length === 0) return null;

              const renderOrderGroup = (
                title: string,
                rows: readonly (typeof preOrders)[number][],
                testId: string,
              ) => {
                if (rows.length === 0) return null;
                return (
                  <div className="rd-sd-order-group" data-testid={testId}>
                    <div className="rd-sd-order-group-head">
                      <h3>{title}</h3>
                      <span className="tabular-nums">{rows.length}</span>
                    </div>
                    <ul className="rd-sd-food-list">
                      {rows.map((row) => {
                        const statusText =
                          row.paymentStatus === 'PAID'
                            ? 'PAID'
                            : row.paymentStatus === 'PARTIALLY_PAID'
                              ? 'PARTIALLY PAID'
                              : 'UNPAID';
                        const statusClass =
                          row.paymentStatus === 'PAID'
                            ? 'is-paid'
                            : row.paymentStatus === 'PARTIALLY_PAID'
                              ? 'is-partial'
                              : 'is-unpaid';
                        const timeLabel = row.createdAt ? formatClockTime12(row.createdAt) : null;
                        return (
                          <li key={row.id} className="rd-sd-order-row">
                            <div className="rd-sd-order-main">
                              <div className="rd-sd-order-title-row">
                                <span>{row.foodName}</span>
                                <span className="rd-sd-order-qty tabular-nums">×{row.quantity}</span>
                                <span className="rd-sd-order-source">{row.sourceTag}</span>
                              </div>
                              <div className="rd-sd-order-meta">
                                {timeLabel && <span className="tabular-nums">{timeLabel}</span>}
                                <span className={`rd-sd-order-pay ${statusClass}`}>{statusText}</span>
                                {row.amountDueInr !== null && row.paymentStatus !== 'PAID' && (
                                  <span className="tabular-nums">Due ₹{row.amountDueInr}</span>
                                )}
                              </div>
                            </div>
                            <strong className="tabular-nums rd-sd-order-amt">
                              {row.amountInr !== null ? formatInr(row.amountInr) : '—'}
                            </strong>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              };

              return (
                <div className="rd-sd-order-sections" data-testid="session-detail-order-sections">
                  {renderOrderGroup('Pre-orders', preOrders, 'session-detail-preorders')}
                  {renderOrderGroup('Food Orders', foodOrders, 'session-detail-foodorders')}
                </div>
              );
            })()}

            {!isPreview && isAdmin && !session.sessionBill && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                {!isDeleteConfirmOpen ? (
                  <button
                    type="button"
                    className="btn btn-secondary compact"
                    style={{ color: '#fda4af', borderColor: 'rgba(253,164,175,0.3)' }}
                    data-testid="session-detail-delete-unbilled-btn"
                    onClick={() => {
                      setActionError(null);
                      setIsDeleteConfirmOpen(true);
                    }}
                  >
                    <Trash2 size={14} />
                    <span>Delete Unbilled Session</span>
                  </button>
                ) : (
                  <div className="rd-sd-delete-confirm" data-testid="session-detail-delete-panel">
                    <p style={{ fontSize: 12, marginBottom: 8 }}>
                      Removes this unbilled session across Sessions, History, Food Orders &amp; Member Details. Audit log is kept.
                    </p>
                    <input
                      type="text"
                      value={deleteReason}
                      onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="Reason for deleting session (min 3 chars)"
                      className="input"
                      style={{ width: '100%', marginBottom: 8 }}
                      data-testid="session-detail-delete-reason"
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        disabled={deletingSession}
                        onClick={() => {
                          setIsDeleteConfirmOpen(false);
                          setDeleteReason('');
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger compact"
                        disabled={deletingSession || deleteReason.trim().length < 3}
                        data-testid="session-detail-delete-confirm"
                        onClick={async () => {
                          setDeletingSession(true);
                          setActionError(null);
                          try {
                            await deleteUnbilledSessionApi({
                              sessionId: session.id,
                              reason: deleteReason.trim(),
                              expectedVersion: session.version,
                            });
                            live.refreshSessions();
                            onBack();
                          } catch (err) {
                            setActionError(err instanceof Error ? err.message : 'Unable to delete unbilled session.');
                          } finally {
                            setDeletingSession(false);
                          }
                        }}
                      >
                        {deletingSession ? 'Deleting…' : 'Confirm Delete'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Detached Red Circular End Session Button (Mobile: beside bottom nav pill) */}
      {canOperateCurrentSession && navTrailingSlot &&
        createPortal(
          <button
            type="button"
            className="rd-sd-end-nav-fab"
            onClick={() => {
              if (isPreview && onPreviewAction) {
                onPreviewAction('end', session);
              } else {
                setIsEndConfirmOpen(true);
              }
            }}
            aria-label="End Session"
            title="End Session & Finalize Bill"
            data-testid="session-detail-end-fab-mobile"
          >
            <Square size={18} fill="currentColor" strokeWidth={2.2} />
          </button>,
          navTrailingSlot,
        )}

      {/* Detached Red Circular End Session Button (Desktop: floating bottom-right) */}
      {canOperateCurrentSession && (
      <button
        type="button"
        className="rd-sd-end-desktop-fab"
        onClick={() => {
          if (isPreview && onPreviewAction) {
            onPreviewAction('end', session);
          } else {
            setIsEndConfirmOpen(true);
          }
        }}
        aria-label="End Session"
        title="End Session & Finalize Bill"
        data-testid="session-detail-end-fab-desktop"
      >
        <Square size={20} fill="currentColor" strokeWidth={2.2} />
      </button>
      )}

      {/* Production Action Modals (Preserving 100% of existing business logic) */}
      {!isPreview && (
        <>
          {isExtendOpen && (
            <ExtendModal
              session={session}
              onClose={() => setIsExtendOpen(false)}
              onSuccess={() => {
                live.refreshSessions();
                setIsExtendOpen(false);
              }}
            />
          )}

          {isPlayerChangeOpen && (
            <PlayerChangeModal
              session={session}
              onClose={() => setIsPlayerChangeOpen(false)}
              onSuccess={() => {
                live.refreshSessions();
                setIsPlayerChangeOpen(false);
              }}
            />
          )}

          {isEndConfirmOpen && (
            <EndConfirmModal
              session={session}
              now={now}
              onClose={() => setIsEndConfirmOpen(false)}
              onSuccess={() => {
                live.refreshSessions();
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
                onBack();
              }}
              onOpenFoodItems={onOpenFoodItems}
            />
          )}

          {isTransferOpen && (
            <TransferModal
              session={session}
              onClose={() => setIsTransferOpen(false)}
              onSuccess={() => {
                live.refreshSessions();
                setIsTransferOpen(false);
              }}
            />
          )}

          {isEditStartOpen && (
            <EditStartTimeModal
              session={session}
              previewNow={now}
              upcomingBookings={
                isPreview
                  ? (previewBookings ?? (previewUpcomingBooking ? [previewUpcomingBooking] : []))
                  : upcomingBookings
              }
              onClose={() => setIsEditStartOpen(false)}
              onSuccess={() => {
                live.refreshSessions();
                setIsEditStartOpen(false);
              }}
            />
          )}

          <SessionCompletionToast
            toast={completionToast}
            onDismiss={() => setCompletionToast(null)}
          />
        </>
      )}
    </div>
  );
}
