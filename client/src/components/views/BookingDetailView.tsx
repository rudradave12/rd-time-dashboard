import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  Edit3,
  ExternalLink,
  Gamepad2,
  Layers,
  Phone,
  Play,
  Printer,
  Trash2,
  User,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  INITIAL_STATIONS,
  SOCKET_EVENTS,
  getPublicSetupName,
  type BookingRecord,
  type ConsolidatedSessionFoodSummary,
  type GameSession,
  type PhysicalStationInfo,
  type SessionBill,
} from '@rd-dashboard/shared';
import {
  cancelBookingApi,
  fetchActiveSessions,
  fetchAllBookings,
  fetchRealtimeBooking,
  fetchSetupsList,
  startScheduledBookingApi,
} from '../../services/api.ts';
import {
  fetchSessionBill,
  fetchSessionConsolidatedFood,
} from '../../services/sessionBillingApi.ts';
import { getSocket } from '../../services/socket.ts';
import { printerService } from '../../services/printerService.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { BookingTimelineCard } from '../booking/BookingTimelineCard.tsx';
import { LateStartConflictModal } from '../booking/LateStartConflictModal.tsx';
import { RescheduleModal } from '../booking/RescheduleModal.tsx';
import { FoodOrderThumbnail } from '../history/HistoryFoodArtwork.tsx';
import {
  buildBookingFoodSummary,
  buildBookingMilestones,
  calculateSetupGamingChargeInr,
  computeBookingBillingSummary,
  computeBookingTimeProgress,
  computeLiveBookingTimerState,
  formatBookingDateLabel,
  formatInrAmount,
  resolveBookingCustomerName,
  resolveBookingFoodOrderStatus,
} from '../../utils/bookingsModel.ts';
import {
  formatBookingPaymentStatusLabel,
  selectCanonicalGroupBookingLead,
} from '../../utils/bookingEnhancements.ts';
import { formatClockTime12, formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import {
  useBookingFoodCatalogWithPrices,
  type PreviewFoodCatalogData,
} from '../../hooks/useBookingFoodCatalogWithPrices.ts';

export interface BookingDetailPreviewData {
  readonly bookings: readonly BookingRecord[];
  readonly sessions: readonly GameSession[];
  readonly stations?: readonly PhysicalStationInfo[];
  readonly foodCatalog?: PreviewFoodCatalogData;
  readonly nowMs?: number;
  readonly onPreviewStartBooking?: (bookingId: string) => void;
  readonly onPreviewCancelBookings?: (bookingIds: string[]) => void;
}

interface BookingDetailViewProps {
  bookingId: string;
  onNavigate?: (view: string, entityId?: string) => void;
  previewData?: BookingDetailPreviewData;
}

export const BookingDetailView: React.FC<BookingDetailViewProps> = ({
  bookingId,
  onNavigate,
  previewData,
}) => {
  const { isAdmin } = useVerifiedAccountRole();
  const [bookings, setBookings] = useState<BookingRecord[]>(() =>
    previewData ? [...previewData.bookings] : [],
  );
  const [sessions, setSessions] = useState<GameSession[]>(() =>
    previewData ? [...previewData.sessions] : [],
  );
  const [stations, setStations] = useState<PhysicalStationInfo[]>(() =>
    previewData?.stations ? [...previewData.stations] : INITIAL_STATIONS,
  );
  const [consolidatedFood, setConsolidatedFood] = useState<ConsolidatedSessionFoodSummary | null>(null);
  const [sessionBill, setSessionBill] = useState<SessionBill | null>(null);
  const [loading, setLoading] = useState<boolean>(!previewData);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState<boolean>(false);
  const [cancelling, setCancelling] = useState<boolean>(false);
  const [showCancelDialog, setShowCancelDialog] = useState<boolean>(false);
  const [rescheduleOpen, setRescheduleOpen] = useState<boolean>(false);
  const [lateStartModalData, setLateStartModalData] = useState<{
    booking: BookingRecord;
    conflictData: {
      stationId: string;
      stationName: string;
      plannedDurationMinutes: number;
      maxAvailableMinutes: number;
      nextBooking: BookingRecord;
    };
  } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => previewData?.nowMs ?? Date.now());

  const { priceLookup } = useBookingFoodCatalogWithPrices(previewData?.foodCatalog);

  useEffect(() => {
    if (!previewData) return;
    setBookings([...previewData.bookings]);
    setSessions([...previewData.sessions]);
    if (previewData.stations) setStations([...previewData.stations]);
    if (previewData.nowMs !== undefined) setNowMs(previewData.nowMs);
    setLoading(false);
  }, [previewData]);

  const loadBookingContext = useCallback(async () => {
    if (previewData) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const [activeList, completedList, cancelledList, directRecord, liveSess, stationList] =
        await Promise.all([
          fetchAllBookings('ALL').catch(() => []),
          fetchAllBookings('COMPLETED').catch(() => []),
          fetchAllBookings('CANCELLED').catch(() => []),
          bookingId ? fetchRealtimeBooking(bookingId).catch(() => null) : Promise.resolve(null),
          fetchActiveSessions().catch(() => []),
          fetchSetupsList().catch(() => INITIAL_STATIONS),
        ]);

      const merged = new Map<string, BookingRecord>();
      for (const item of [...activeList, ...completedList, ...cancelledList]) {
        merged.set(item.id, item);
      }
      if (directRecord) merged.set(directRecord.id, directRecord);

      const allRecords = Array.from(merged.values());
      setBookings(allRecords);
      setSessions(liveSess);
      setStations(stationList.length > 0 ? stationList : INITIAL_STATIONS);

      const target = merged.get(bookingId);
      if (target?.sessionId) {
        const [cf, sb] = await Promise.all([
          fetchSessionConsolidatedFood(target.sessionId).catch(() => null),
          fetchSessionBill(target.sessionId).catch(() => null),
        ]);
        setConsolidatedFood(cf);
        setSessionBill(sb);
      } else {
        setConsolidatedFood(null);
        setSessionBill(null);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to load booking details.');
    } finally {
      setLoading(false);
    }
  }, [bookingId, previewData]);

  useEffect(() => {
    if (previewData) return;
    void loadBookingContext();
    const socket = getSocket();
    const refresh = () => void loadBookingContext();
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, refresh);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, refresh);
    socket.on(SOCKET_EVENTS.BOOKING_STARTED, refresh);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, refresh);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, refresh);
    return () => {
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, refresh);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, refresh);
      socket.off(SOCKET_EVENTS.BOOKING_STARTED, refresh);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, refresh);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, refresh);
    };
  }, [loadBookingContext, previewData]);

  const targetBooking = useMemo(
    () => bookings.find((b) => b.id === bookingId) || null,
    [bookings, bookingId],
  );

  const isActiveBooking = targetBooking?.status === 'ACTIVE';

  useEffect(() => {
    if (previewData?.nowMs !== undefined) return;
    const intervalMs = isActiveBooking ? 1_000 : 30_000;
    const id = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [previewData?.nowMs, isActiveBooking]);

  const groupBookings = useMemo(() => {
    if (!targetBooking) return [];
    if (!targetBooking.groupId) return [targetBooking];
    return bookings
      .filter((b) => b.groupId === targetBooking.groupId)
      .sort((a, b) => a.stationName.localeCompare(b.stationName));
  }, [bookings, targetBooking]);

  const canonicalLead = useMemo(
    () => selectCanonicalGroupBookingLead(groupBookings) ?? targetBooking,
    [groupBookings, targetBooking],
  );

  const movableBookings = useMemo(
    () => groupBookings.filter((b) => b.status === 'SCHEDULED' || b.status === 'READY'),
    [groupBookings],
  );

  const occupiedStationIds = useMemo(() => new Set(sessions.map((s) => s.stationId)), [sessions]);
  const linkedSession = useMemo(() => {
    if (!targetBooking?.sessionId) return null;
    return sessions.find((s) => s.id === targetBooking.sessionId) || null;
  }, [sessions, targetBooking?.sessionId]);

  const foodSummary = useMemo(
    () => buildBookingFoodSummary(canonicalLead?.foodItems, priceLookup),
    [canonicalLead?.foodItems, priceLookup],
  );

  const billingSummary = useMemo(
    () => computeBookingBillingSummary(groupBookings, priceLookup, sessionBill),
    [groupBookings, priceLookup, sessionBill],
  );

  const timeProgress = useMemo(() => {
    if (!targetBooking) return null;
    return computeBookingTimeProgress(targetBooking, nowMs, linkedSession);
  }, [targetBooking, nowMs, linkedSession]);

  const liveTimer = useMemo(() => {
    if (!targetBooking) return null;
    return computeLiveBookingTimerState(targetBooking, linkedSession, nowMs);
  }, [targetBooking, linkedSession, nowMs]);

  const milestones = useMemo(() => {
    if (!targetBooking) return [];
    return buildBookingMilestones(targetBooking, linkedSession, sessionBill);
  }, [targetBooking, linkedSession, sessionBill]);

  const foodOrderStatus = useMemo(() => {
    if (!targetBooking) return null;
    return resolveBookingFoodOrderStatus(
      targetBooking,
      foodSummary.itemCount,
      consolidatedFood,
      sessionBill,
    );
  }, [targetBooking, foodSummary.itemCount, consolidatedFood, sessionBill]);

  const startableTargets = useMemo(
    () => movableBookings.filter((b) => !occupiedStationIds.has(b.stationId)),
    [movableBookings, occupiedStationIds],
  );

  const handleStartTimers = async () => {
    if (startableTargets.length === 0) {
      setErrorMessage('The reserved setup currently has a running session.');
      return;
    }

    if (previewData?.onPreviewStartBooking) {
      for (const b of startableTargets) {
        previewData.onPreviewStartBooking(b.id);
      }
      setActionNotice('Session timer started for this reservation.');
      return;
    }

    setStarting(true);
    setErrorMessage(null);
    setActionNotice(null);
    try {
      for (const b of startableTargets) {
        await startScheduledBookingApi(b.id);
      }
      setActionNotice('Session timer started successfully.');
      await loadBookingContext();
    } catch (err: any) {
      if (err?.code === 'LATE_START_CONFLICT' && err?.conflictData && startableTargets[0]) {
        setLateStartModalData({
          booking: startableTargets[0],
          conflictData: err.conflictData,
        });
      } else {
        setErrorMessage(err?.message || 'Unable to start booking timer.');
      }
    } finally {
      setStarting(false);
    }
  };

  const handleConfirmCancel = async (cancelAllInGroup: boolean) => {
    if (!targetBooking) return;
    const idsToCancel = cancelAllInGroup
      ? movableBookings.map((b) => b.id)
      : [targetBooking.id];

    if (previewData?.onPreviewCancelBookings) {
      previewData.onPreviewCancelBookings(idsToCancel);
      setShowCancelDialog(false);
      setActionNotice('Booking cancelled and slot released.');
      return;
    }

    setCancelling(true);
    setErrorMessage(null);
    try {
      for (const id of idsToCancel) {
        await cancelBookingApi(id);
      }
      setShowCancelDialog(false);
      setActionNotice('Booking cancelled and preserved in history.');
      await loadBookingContext();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to cancel booking.');
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <div className="view-container rd-bk-page">
        <div className="rd-bk-empty-panel">
          <Clock size={26} />
          <strong>Loading booking details...</strong>
          <p>Retrieving reservation timeline, setup assignment, and pre-ordered food.</p>
        </div>
      </div>
    );
  }

  if (!targetBooking || !timeProgress) {
    return (
      <div className="view-container rd-bk-page">
        <button type="button" className="rd-bk-back-btn" onClick={() => onNavigate?.('bookings')}>
          <ArrowLeft size={16} />
          <span>Back to Advanced Bookings</span>
        </button>
        <div className="rd-bk-empty-panel">
          <AlertCircle size={28} />
          <strong>Booking not found</strong>
          <p>This reservation may have been removed or is unavailable on this device.</p>
          <button type="button" className="rd-bk-primary-btn" onClick={() => onNavigate?.('bookings')}>
            <span>Return to Bookings</span>
          </button>
        </div>
      </div>
    );
  }

  const setupSummaryLabel = groupBookings
    .map((b) => getPublicSetupName(b.stationId, b.stationName))
    .join(' + ');
  const totalPlayers = groupBookings.reduce((sum, b) => sum + Math.max(1, b.playerCount || 1), 0);
  const statusClass = `is-${targetBooking.status.toLowerCase()}`;
  const isMovable = movableBookings.length > 0;
  const customerDisplayName = resolveBookingCustomerName(targetBooking.customerName);

  return (
    <div className="view-container rd-bk-page rd-bk-detail-page">
      {/* Top Bar */}
      <div className="rd-bk-detail-topbar">
        <button type="button" className="rd-bk-back-btn" onClick={() => onNavigate?.('bookings')}>
          <ArrowLeft size={16} />
          <span>Advanced Bookings</span>
        </button>

        <div className="rd-bk-detail-top-actions">
          <button
            type="button"
            className="rd-bk-icon-btn"
            aria-label="Print booking ticket"
            onClick={() => printerService.printBookingTicket(targetBooking)}
          >
            <Printer size={17} />
          </button>
          {isMovable && (
            <button
              type="button"
              className="rd-bk-secondary-btn"
              onClick={() => onNavigate?.('booking-edit', targetBooking.id)}
            >
              <Edit3 size={15} />
              <span>Edit Booking</span>
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div className="rd-bk-inline-alert is-danger" role="alert">
          <div className="rd-bk-inline-alert-copy">
            <AlertCircle size={16} />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            className="rd-bk-icon-dismiss"
            aria-label="Dismiss error"
            onClick={() => setErrorMessage(null)}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {actionNotice && (
        <div className="rd-bk-inline-alert is-success" role="status">
          <div className="rd-bk-inline-alert-copy">
            <CheckCircle2 size={16} />
            <span>{actionNotice}</span>
          </div>
        </div>
      )}

      {/* A. Booking Hero Card */}
      <section className={`rd-bk-detail-hero ${statusClass}`} aria-label="Booking summary">
        <div className="rd-bk-detail-hero-top">
          <div>
            <div className="rd-bk-detail-hero-tags">
              <span className="rd-bk-detail-ref tabular-nums">
                {targetBooking.tokenDisplay || targetBooking.id.slice(0, 8).toUpperCase()}
              </span>
              {targetBooking.memberCode && (
                <span className="rd-record-member-badge" data-testid="booking-detail-member-code">
                  {targetBooking.memberCode}
                </span>
              )}
              <span className={`rd-bk-detail-status ${statusClass}`}>
                {targetBooking.status === 'SCHEDULED'
                  ? 'Scheduled'
                  : targetBooking.status === 'READY'
                    ? 'Ready to Start'
                    : targetBooking.status === 'ACTIVE'
                      ? 'In Play'
                      : targetBooking.status === 'COMPLETED'
                        ? 'Completed'
                        : 'Cancelled'}
              </span>
            </div>
            <h1 className="rd-bk-detail-customer">{customerDisplayName}</h1>
            <p className="rd-bk-detail-hero-meta">
              {formatBookingDateLabel(
                targetBooking.status === 'ACTIVE'
                  ? (linkedSession?.actualStartTime || targetBooking.actualStartTime || targetBooking.scheduledStartTime)
                  : targetBooking.scheduledStartTime,
                nowMs,
              )}{' '}
              ·{' '}
              {formatClockTime12(
                targetBooking.status === 'ACTIVE'
                  ? (linkedSession?.actualStartTime || targetBooking.actualStartTime || targetBooking.scheduledStartTime)
                  : targetBooking.scheduledStartTime,
              )}{' '}
              –{' '}
              {formatClockTime12(
                targetBooking.status === 'ACTIVE'
                  ? (linkedSession?.currentEndTime || targetBooking.scheduledEndTime)
                  : targetBooking.scheduledEndTime,
              )}{' '}
              · {setupSummaryLabel}
            </p>
          </div>

          <div className="rd-bk-detail-hero-figure">
            <span>{billingSummary.isBilledFinal ? 'Final Bill' : 'Est. Total'}</span>
            <strong className="tabular-nums">
              {formatInrAmount(billingSummary.estimatedTotalInr)}
              {billingSummary.hasUnpricedFood ? '+' : ''}
            </strong>
          </div>
        </div>
      </section>

      {/* C. Schedule & Live Timer Panel */}
      <section aria-label="Schedule and live session timer">
        <BookingTimelineCard
          progress={timeProgress}
          liveTimer={liveTimer}
          setupLabel={setupSummaryLabel}
          playerCount={totalPlayers}
          variant="card"
        />
      </section>

      {/* Main Two-Column Detail Grid */}
      <div className="rd-bk-detail-grid">
        <div className="rd-bk-detail-col">
          {/* E. Pre-ordered Food Summary (Essential) */}
          <section className="rd-bk-detail-card" aria-label="Pre-ordered food summary">
            <div className="rd-bk-detail-card-head">
              <div className="rd-bk-detail-card-title">
                <UtensilsCrossed size={17} />
                <h2>Pre-ordered Food</h2>
              </div>
              {foodOrderStatus && (
                <span className={`rd-bk-food-status is-${foodOrderStatus.tone}`}>
                  {foodOrderStatus.label}
                </span>
              )}
            </div>

            {foodSummary.lines.length === 0 ? (
              <div className="rd-bk-food-empty-row">
                <span>No food added to this booking.</span>
                {isMovable && (
                  <button
                    type="button"
                    className="rd-bk-edit-link"
                    onClick={() => onNavigate?.('booking-edit', targetBooking.id)}
                  >
                    Add Food
                  </button>
                )}
              </div>
            ) : (
              <>
                {foodOrderStatus && (
                  <p className="rd-bk-food-status-note">{foodOrderStatus.detail}</p>
                )}

                <div className="rd-bk-food-detail-list">
                  {foodSummary.lines.map((line) => (
                    <div key={line.itemId} className="rd-bk-food-detail-row">
                      <div className="rd-bk-food-detail-left">
                        <FoodOrderThumbnail category={line.categoryName} name={line.name} size="sm" />
                        <div className="rd-bk-food-detail-copy">
                          <div className="rd-bk-food-card-title-row">
                            <strong>{line.name}</strong>
                            {line.itemType === 'ADD_ON' && (
                              <span className="rd-bk-food-addon-tag">Add-on</span>
                            )}
                          </div>
                          <span>
                            {line.categoryName} · Qty {line.quantity}
                            {line.unitPriceInr !== null ? ` × ${formatInrAmount(line.unitPriceInr)}` : ''}
                          </span>
                        </div>
                      </div>
                      <strong className="rd-bk-food-detail-total tabular-nums">
                        {line.lineTotalInr !== null ? formatInrAmount(line.lineTotalInr) : 'At billing'}
                      </strong>
                    </div>
                  ))}
                </div>

                <div className="rd-bk-food-detail-footer">
                  <div>
                    <span>Booking Ref</span>
                    <strong className="tabular-nums">
                      {targetBooking.tokenDisplay || targetBooking.id.slice(0, 8).toUpperCase()}
                    </strong>
                  </div>
                  <div className="rd-bk-align-right">
                    <span>Food Subtotal ({foodSummary.totalQuantity} qty)</span>
                    <strong className="tabular-nums">
                      {foodSummary.pricedSubtotalInr > 0
                        ? `${formatInrAmount(foodSummary.pricedSubtotalInr)}${foodSummary.hasUnpricedItems ? '+' : ''}`
                        : 'Priced at billing'}
                    </strong>
                  </div>
                </div>
              </>
            )}
          </section>

          {/* D. Customer & Setup Details */}
          <section className="rd-bk-detail-card" aria-label="Customer and setup details">
            <div className="rd-bk-detail-card-head">
              <div className="rd-bk-detail-card-title">
                <Gamepad2 size={17} />
                <h2>Customer & Setup Details</h2>
              </div>
              {groupBookings.length > 1 && (
                <span className="rd-bk-group-inline">
                  <Layers size={13} /> {groupBookings.length} Linked Setups
                </span>
              )}
            </div>

            <dl className="rd-bk-dl">
              <div className="rd-bk-dl-row">
                <dt>
                  <User size={14} /> Customer
                </dt>
                <dd>{customerDisplayName}</dd>
              </div>
              <div className="rd-bk-dl-row">
                <dt>
                  <Phone size={14} /> Mobile
                </dt>
                <dd className="tabular-nums">{targetBooking.customerPhone || 'Not provided'}</dd>
              </div>
              {isAdmin && targetBooking.memberCode && (
                <div className="rd-bk-dl-row">
                  <dt>
                    <User size={14} /> Digital Wallet
                  </dt>
                  <dd>
                    <span className="rd-record-member-badge">{targetBooking.memberCode}</span>
                  </dd>
                </div>
              )}
              <div className="rd-bk-dl-row">
                <dt>
                  <Clock size={14} /> Reserved Duration
                </dt>
                <dd>{formatDurationHumanFriendly(targetBooking.durationMinutes)}</dd>
              </div>
              <div className="rd-bk-dl-row">
                <dt>
                  <Users size={14} /> Total Players
                </dt>
                <dd className="tabular-nums">
                  {totalPlayers} {totalPlayers === 1 ? 'Player' : 'Players'}
                </dd>
              </div>
            </dl>

            <div className="rd-bk-setup-list-box">
              {groupBookings.map((item) => {
                const setupCharge = calculateSetupGamingChargeInr(
                  item.stationId,
                  item.playerCount,
                  item.durationMinutes,
                  item.setupTypeId,
                );
                return (
                  <div key={item.id} className="rd-bk-setup-list-row">
                    <div>
                      <strong>{getPublicSetupName(item.stationId, item.stationName)}</strong>
                      <span>
                        {item.platform || 'Console'} · {item.playerCount}{' '}
                        {item.playerCount === 1 ? 'Player' : 'Players'} ·{' '}
                        {formatDurationHumanFriendly(item.durationMinutes)}
                      </span>
                    </div>
                    <div className="rd-bk-setup-list-right">
                      <strong className="tabular-nums">{formatInrAmount(setupCharge)}</strong>
                      <span className={`rd-bk-status-text is-${item.status.toLowerCase()}`}>
                        {item.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <div className="rd-bk-detail-col">
          {/* F. Billing Summary */}
          <section className="rd-bk-detail-card" aria-label="Booking billing summary">
            <div className="rd-bk-detail-card-head">
              <div className="rd-bk-detail-card-title">
                <CreditCard size={17} />
                <h2>Billing Summary</h2>
              </div>
              <span
                className={`rd-bk-pay-status-label ${billingSummary.paymentStatus === 'PAID' ? 'is-paid' : 'is-unpaid'}`}
              >
                {formatBookingPaymentStatusLabel(billingSummary.paymentStatus)}
              </span>
            </div>

            <div className="rd-bk-billing-rows">
              <div className="rd-bk-billing-row">
                <span>
                  {billingSummary.isBilledFinal ? 'Billed Gaming Charge' : 'Estimated Gaming Charge'}
                </span>
                <strong className="tabular-nums">{formatInrAmount(billingSummary.gamingChargeInr)}</strong>
              </div>
              <div className="rd-bk-billing-row">
                <span>Pre-ordered Food Subtotal</span>
                <strong className="tabular-nums">
                  {foodSummary.itemCount === 0
                    ? '₹0'
                    : billingSummary.foodSubtotalInr > 0
                      ? `${formatInrAmount(billingSummary.foodSubtotalInr)}${billingSummary.hasUnpricedFood ? '+' : ''}`
                      : 'At session billing'}
                </strong>
              </div>
              <div className="rd-bk-billing-row is-divider">
                <span>{billingSummary.isBilledFinal ? 'Final Session Total' : 'Estimated Total'}</span>
                <strong className="tabular-nums">
                  {formatInrAmount(billingSummary.estimatedTotalInr)}
                  {billingSummary.hasUnpricedFood ? '+' : ''}
                </strong>
              </div>
              <div className="rd-bk-billing-row">
                <span>Advance Paid</span>
                <strong className="tabular-nums is-green">
                  {billingSummary.advancePaidInr > 0
                    ? `-${formatInrAmount(billingSummary.advancePaidInr)}`
                    : '₹0'}
                </strong>
              </div>
              <div className="rd-bk-billing-row is-balance">
                <span>Remaining Balance</span>
                <strong className="tabular-nums">
                  {formatInrAmount(billingSummary.remainingBalanceInr)}
                  {billingSummary.hasUnpricedFood ? '+' : ''}
                </strong>
              </div>
            </div>

            <p className="rd-bk-billing-footnote">
              {billingSummary.billNumber
                ? `Settled on Session Bill ${billingSummary.billNumber}. Separate from standalone POS bills.`
                : 'Time Management booking estimate. Finalized once inside Session Billing without duplicating pre-ordered food.'}
            </p>
          </section>

          {/* B. Reservation Timeline */}
          <section className="rd-bk-detail-card" aria-label="Reservation timeline">
            <div className="rd-bk-detail-card-head">
              <div className="rd-bk-detail-card-title">
                <CalendarClock size={17} />
                <h2>Reservation Timeline</h2>
              </div>
            </div>

            <ol className="rd-bk-milestones">
              {milestones.map((m) => (
                <li key={m.id} className={`rd-bk-milestone is-${m.state}`}>
                  <span className="rd-bk-milestone-dot" aria-hidden="true" />
                  <div className="rd-bk-milestone-body">
                    <div className="rd-bk-milestone-head">
                      <strong>{m.label}</strong>
                      {m.timestampLabel && (
                        <span className="rd-bk-milestone-time tabular-nums">{m.timestampLabel}</span>
                      )}
                    </div>
                    <p>{m.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {/* G. Booking Actions */}
          <section className="rd-bk-detail-card" aria-label="Booking actions">
            <div className="rd-bk-detail-card-head">
              <div className="rd-bk-detail-card-title">
                <h2>Booking Actions</h2>
              </div>
            </div>

            <div className="rd-bk-action-stack">
              {isMovable && (
                <button
                  type="button"
                  id="btn-detail-start-timer"
                  className="rd-bk-primary-btn is-full"
                  disabled={starting || startableTargets.length === 0}
                  onClick={() => void handleStartTimers()}
                >
                  <Play size={16} />
                  <span>
                    {starting
                      ? 'Starting Timer...'
                      : startableTargets.length === 0
                        ? 'Assigned Setup Currently Busy'
                        : startableTargets.length > 1
                          ? `Start All Available (${startableTargets.length})`
                          : 'Start Session Timer'}
                  </span>
                </button>
              )}

              {targetBooking.sessionId && (
                <button
                  type="button"
                  className="rd-bk-primary-btn is-full"
                  onClick={() =>
                    onNavigate?.(
                      targetBooking.status === 'ACTIVE' ? 'session-detail' : 'history-session-detail',
                      targetBooking.sessionId || undefined,
                    )
                  }
                >
                  <ExternalLink size={16} />
                  <span>
                    {targetBooking.status === 'ACTIVE'
                      ? 'Open Active Session'
                      : 'View Completed Session'}
                  </span>
                </button>
              )}

              <div className="rd-bk-action-pair">
                {isMovable && (
                  <button
                    type="button"
                    className="rd-bk-secondary-btn"
                    onClick={() => onNavigate?.('booking-edit', targetBooking.id)}
                  >
                    <Edit3 size={15} />
                    <span>Edit Details</span>
                  </button>
                )}

                {isMovable && (
                  <button
                    type="button"
                    className="rd-bk-secondary-btn"
                    onClick={() => setRescheduleOpen(true)}
                  >
                    <CalendarClock size={15} />
                    <span>Reschedule</span>
                  </button>
                )}

                <button
                  type="button"
                  className="rd-bk-secondary-btn"
                  onClick={() => printerService.printBookingTicket(targetBooking)}
                >
                  <Printer size={15} />
                  <span>Print Ticket</span>
                </button>
              </div>

              {isMovable && (
                <button
                  type="button"
                  id="btn-detail-cancel-booking"
                  className="rd-bk-danger-btn is-full"
                  onClick={() => setShowCancelDialog(true)}
                >
                  <Trash2 size={15} />
                  <span>Cancel Booking</span>
                </button>
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Cancel Confirmation Dialog */}
      {showCancelDialog && (
        <div
          className="rd-bk-dialog-backdrop"
          role="presentation"
          onClick={() => !cancelling && setShowCancelDialog(false)}
        >
          <div
            className="rd-bk-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bk-cancel-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="rd-bk-dialog-icon">
              <AlertTriangle size={22} />
            </div>
            <h2 id="bk-cancel-title">Cancel this reservation?</h2>
            <p>
              Cancelling releases <strong>{setupSummaryLabel}</strong> for{' '}
              <strong>
                {formatClockTime12(targetBooking.scheduledStartTime)} –{' '}
                {formatClockTime12(targetBooking.scheduledEndTime)}
              </strong>{' '}
              and marks any attached pre-ordered food as cancelled. The booking record remains preserved in
              history as Cancelled.
            </p>
            <div className="rd-bk-dialog-actions">
              <button
                type="button"
                className="rd-bk-secondary-btn"
                disabled={cancelling}
                onClick={() => setShowCancelDialog(false)}
              >
                Keep Booking
              </button>
              {movableBookings.length > 1 ? (
                <>
                  <button
                    type="button"
                    className="rd-bk-danger-btn"
                    disabled={cancelling}
                    onClick={() => void handleConfirmCancel(false)}
                  >
                    {cancelling ? 'Cancelling...' : 'Cancel This Setup'}
                  </button>
                  <button
                    type="button"
                    className="rd-bk-danger-solid-btn"
                    disabled={cancelling}
                    onClick={() => void handleConfirmCancel(true)}
                  >
                    {cancelling ? 'Cancelling...' : `Cancel All (${movableBookings.length})`}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  id="btn-confirm-cancel-booking"
                  className="rd-bk-danger-solid-btn"
                  disabled={cancelling}
                  onClick={() => void handleConfirmCancel(false)}
                >
                  {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {lateStartModalData && (
        <LateStartConflictModal
          isOpen={Boolean(lateStartModalData)}
          onClose={() => setLateStartModalData(null)}
          booking={lateStartModalData.booking}
          conflictData={lateStartModalData.conflictData}
          onStartAdjusted={async (adjustedMinutes) => {
            try {
              await startScheduledBookingApi(lateStartModalData.booking.id, {
                adjustedDurationMinutes: adjustedMinutes,
              });
              setLateStartModalData(null);
              setActionNotice('Session started with adjusted duration.');
              await loadBookingContext();
            } catch (err: any) {
              setErrorMessage(err?.message || 'Unable to start adjusted booking.');
            }
          }}
          onOverride={async () => {
            try {
              await startScheduledBookingApi(lateStartModalData.booking.id, {
                overrideConflict: true,
              });
              setLateStartModalData(null);
              setActionNotice('Session started with conflict override.');
              await loadBookingContext();
            } catch (err: any) {
              setErrorMessage(err?.message || 'Unable to override conflict.');
            }
          }}
          onNavigateToConflicts={() => {
            setLateStartModalData(null);
            onNavigate?.('conflicts');
          }}
        />
      )}

      {rescheduleOpen && !previewData && (
        <RescheduleModal
          isOpen={rescheduleOpen}
          onClose={() => setRescheduleOpen(false)}
          booking={targetBooking}
          relatedBookings={movableBookings.length > 1 ? movableBookings : undefined}
          stations={stations}
          onSuccess={() => {
            setRescheduleOpen(false);
            setActionNotice('Reservation rescheduled successfully.');
            void loadBookingContext();
          }}
        />
      )}
    </div>
  );
};
