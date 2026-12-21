import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  X,
  Pause,
  Play,
  Clock,
  Users,
  Pencil,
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
} from 'lucide-react';
import {
  BookingRecord,
  GameSession,
  SessionBill,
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
import { getSessionTiming } from '../../utils/sessionTiming.ts';
import {
  RD_PHYSICAL_SETUPS,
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
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';
import { TransferModal } from '../session/TransferModal.tsx';
import { SessionBillReceiptModal } from '../session/SessionBillReceiptModal.tsx';

export interface SessionDetailViewProps {
  /** Accepts either a live GameSession ID OR any physical setup stationId (e.g. "32-ps4-a") */
  sessionId: string;
  onBack: () => void;
  onOpenFoodItems?: (session: GameSession) => void;
  onStartSessionForStation?: (stationId: string) => void;
  onBookStation?: (stationId: string) => void;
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

  const [upcomingBookings, setUpcomingBookings] = useState<BookingRecord[]>([]);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  const [isExtendOpen, setIsExtendOpen] = useState(false);
  const [isPlayerChangeOpen, setIsPlayerChangeOpen] = useState(false);
  const [isEndConfirmOpen, setIsEndConfirmOpen] = useState(false);
  const [isEditStartOpen, setIsEditStartOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [finalizedBillOutcome, setFinalizedBillOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);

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

        <SessionBillReceiptModal
          bill={finalizedBillOutcome?.bill ?? null}
          mode="POST_CLOSE"
          initialNotice={finalizedBillOutcome?.errorMessage ?? null}
          onClose={() => {
            setFinalizedBillOutcome(null);
            onBack();
          }}
          onBillUpdated={(updated) =>
            setFinalizedBillOutcome((prev) => (prev ? { ...prev, bill: updated } : null))
          }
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

          {/* Signature 3-Circle Frosted Control Triad (strictly wired to real supported actions!) */}
          <div className="rd-sd-triad-controls" aria-label="Primary session actions">
            <button
              type="button"
              className="rd-sd-triad-btn"
              disabled={isOpenTimer}
              onClick={() => {
                if (isPreview && onPreviewAction) {
                  onPreviewAction('extend', session);
                  setPreviewNotice('Extend duration modal ready in live counter mode.');
                } else {
                  setIsExtendOpen(true);
                }
              }}
              aria-label={isOpenTimer ? 'Open timer cannot be extended' : 'Extend session time'}
              title={isOpenTimer ? 'Open mode runs until ended' : 'Extend Time'}
            >
              <Clock size={19} />
              <span>Extend</span>
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn is-hero"
              disabled={isActionLoading}
              onClick={handleTogglePause}
              aria-label={session.status === 'paused' ? 'Resume session timer' : 'Pause session timer'}
            >
              {session.status === 'paused' ? (
                <Play size={22} strokeWidth={2.5} />
              ) : (
                <Pause size={22} strokeWidth={2.5} />
              )}
              <span>{session.status === 'paused' ? 'Resume' : 'Pause'}</span>
            </button>

            <button
              type="button"
              className="rd-sd-triad-btn"
              onClick={() => {
                if (onOpenFoodItems) {
                  onOpenFoodItems(session);
                } else if (isPreview && onPreviewAction) {
                  onPreviewAction('food', session);
                  setPreviewNotice('Food & Billing opened for this session.');
                }
              }}
              aria-label="Manage food orders and session bill"
            >
              <Utensils size={19} />
              <span>Food{foodCount > 0 ? ` (${foodCount})` : ''}</span>
            </button>
          </div>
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

          {session.playerChanges.length > 0 && (
            <section className="rd-sd-glass-card" aria-label="Player count change history">
              <div className="rd-sd-card-head">
                <h2>Player Changes</h2>
                <span>{session.playerChanges.length} updates</span>
              </div>
              <ol style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                {session.playerChanges.map((change) => {
                  const previousPlayerCount = change.newPlayerCount - change.delta;
                  return (
                    <li
                      key={change.id}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}
                    >
                      <span className="tabular-nums">
                        {previousPlayerCount} → {change.newPlayerCount} players
                      </span>
                      <time
                        className="tabular-nums"
                        dateTime={change.timestamp}
                        style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}
                      >
                        {formatClockTime12(change.timestamp)}
                      </time>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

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
                onClick={() => {
                  if (onOpenFoodItems) {
                    onOpenFoodItems(session);
                  } else if (isPreview && onPreviewAction) {
                    onPreviewAction('food', session);
                    setPreviewNotice('Session Food & Billing screen triggered.');
                  }
                }}
              >
                <Receipt size={15} />
                <span>Food &amp; Bill</span>
              </button>
            </div>

            {Array.isArray(session.foodOrders) && session.foodOrders.length > 0 && (
              <ul className="rd-sd-food-list">
                {session.foodOrders.map((item) => (
                  <li key={item.id}>
                    <span>{item.foodName}</span>
                    <strong className="tabular-nums">×{item.quantity}</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Supported Operational Controls Deck */}
          <section className="rd-sd-glass-card">
            <div className="rd-sd-card-head">
              <h2>Station Controls</h2>
              <span>Supported actions</span>
            </div>

            <div className="rd-sd-controls-grid">
              <button
                type="button"
                className="rd-sd-control-tile"
                disabled={isOpenTimer}
                onClick={() => {
                  if (isPreview && onPreviewAction) {
                    onPreviewAction('extend', session);
                    setPreviewNotice('Extend duration modal ready in live counter mode.');
                  } else {
                    setIsExtendOpen(true);
                  }
                }}
              >
                <Clock size={17} />
                <span>
                  <strong>
                    {isOpenTimer
                      ? 'Open Mode'
                      : upcomingBooking
                        ? 'Extend Blocked'
                        : 'Extend Session'}
                  </strong>
                  <small>
                    {isOpenTimer
                      ? 'No fixed end'
                      : upcomingBooking
                        ? 'Booking queued'
                        : 'Add 15 / 30 / 60m'}
                  </small>
                </span>
              </button>

              <button
                type="button"
                className="rd-sd-control-tile"
                onClick={() => {
                  if (isPreview && onPreviewAction) {
                    onPreviewAction('players', session);
                    setPreviewNotice('Player count editor opened.');
                  } else {
                    setIsPlayerChangeOpen(true);
                  }
                }}
              >
                <Users size={17} />
                <span>
                  <strong>Change Players</strong>
                  <small>Currently {session.playerCount}P</small>
                </span>
              </button>

              <button
                type="button"
                className="rd-sd-control-tile"
                onClick={() => {
                  if (isPreview && onPreviewAction) {
                    onPreviewAction('transfer', session);
                    setPreviewNotice('Setup transfer sheet ready in live counter mode.');
                  } else {
                    setIsTransferOpen(true);
                  }
                }}
              >
                <ArrowRightLeft size={17} />
                <span>
                  <strong>Transfer Setup</strong>
                  <small>Move to free station</small>
                </span>
              </button>

              <button
                type="button"
                className="rd-sd-control-tile"
                onClick={() => {
                  if (isPreview && onPreviewAction) {
                    onPreviewAction('edit-time', session);
                    setPreviewNotice('Start time editor ready in live counter mode.');
                  } else {
                    setIsEditStartOpen(true);
                  }
                }}
              >
                <Pencil size={17} />
                <span>
                  <strong>Edit Start Time</strong>
                  <small>Adjust clock anchor</small>
                </span>
              </button>
            </div>

            {/* Clearly Distinguished Destructive Action with Confirmation */}
            <button
              type="button"
              className="btn btn-action-danger rd-sd-end-btn"
              onClick={() => {
                if (isPreview && onPreviewAction) {
                  onPreviewAction('end', session);
                  setPreviewNotice('End session confirmation triggered.');
                } else {
                  setIsEndConfirmOpen(true);
                }
              }}
            >
              <Square size={15} />
              <span>End Session &amp; Finalize Bill</span>
            </button>
          </section>
        </div>
      </div>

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
              onFinalizedBill={(outcome) => setFinalizedBillOutcome(outcome)}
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
              onClose={() => setIsEditStartOpen(false)}
              onSuccess={() => {
                live.refreshSessions();
                setIsEditStartOpen(false);
              }}
            />
          )}

          <SessionBillReceiptModal
            bill={finalizedBillOutcome?.bill ?? null}
            mode="POST_CLOSE"
            initialNotice={finalizedBillOutcome?.errorMessage ?? null}
            onClose={() => {
              setFinalizedBillOutcome(null);
              onBack();
            }}
            onBillUpdated={(updated) =>
              setFinalizedBillOutcome((prev) => (prev ? { ...prev, bill: updated } : null))
            }
          />
        </>
      )}
    </div>
  );
}
