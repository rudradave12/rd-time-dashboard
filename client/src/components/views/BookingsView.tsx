import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarCheck,
  ChevronRight,
  Clock,
  Gamepad2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  SOCKET_EVENTS,
  type BookingRecord,
  type GameSession,
  type PhysicalStationInfo,
} from '@rd-dashboard/shared';
import {
  fetchActiveSessions,
  fetchAllBookings,
  startScheduledBookingApi,
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { LateStartConflictModal } from '../booking/LateStartConflictModal.tsx';
import { BookingTimelineCard } from '../booking/BookingTimelineCard.tsx';
import {
  buildBookingFoodSummary,
  computeBookingBillingSummary,
  computeBookingsDashboardKpis,
  computeBookingTimeProgress,
  computeLiveBookingTimerState,
  filterBookingGroups,
  formatInrAmount,
  groupBookingsForDisplay,
  resolveBookingCustomerName,
  type BookingDashboardFilter,
  type BookingDisplayGroup,
} from '../../utils/bookingsModel.ts';
import {
  useBookingFoodCatalogWithPrices,
  type PreviewFoodCatalogData,
} from '../../hooks/useBookingFoodCatalogWithPrices.ts';
import { formatBookingPaymentStatusLabel } from '../../utils/bookingEnhancements.ts';

export interface BookingsViewPreviewData {
  readonly bookings: readonly BookingRecord[];
  readonly sessions: readonly GameSession[];
  readonly stations?: readonly PhysicalStationInfo[];
  readonly foodCatalog?: PreviewFoodCatalogData;
  readonly nowMs?: number;
  readonly onPreviewStartBooking?: (bookingId: string) => void;
}

interface BookingsViewProps {
  onNavigate?: (view: string, entityId?: string) => void;
  previewData?: BookingsViewPreviewData;
}

const FILTER_TABS: Array<{ id: BookingDashboardFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'UPCOMING', label: 'Upcoming' },
  { id: 'READY', label: 'Ready' },
  { id: 'ACTIVE', label: 'Active' },
  { id: 'COMPLETED', label: 'Completed' },
  { id: 'CANCELLED', label: 'Cancelled' },
];

export const BookingsView: React.FC<BookingsViewProps> = ({ onNavigate, previewData }) => {
  const [bookings, setBookings] = useState<BookingRecord[]>(() =>
    previewData ? [...previewData.bookings] : [],
  );
  const [sessions, setSessions] = useState<GameSession[]>(() =>
    previewData ? [...previewData.sessions] : [],
  );
  const [loading, setLoading] = useState<boolean>(!previewData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<BookingDashboardFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dateFilter, setDateFilter] = useState<string>(''); // '' | 'TODAY' | 'YYYY-MM-DD'
  const [showFilters, setShowFilters] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => previewData?.nowMs ?? Date.now());
  const [startingBookingId, setStartingBookingId] = useState<string | null>(null);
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

  const { priceLookup } = useBookingFoodCatalogWithPrices(previewData?.foodCatalog);

  useEffect(() => {
    if (!previewData) return;
    setBookings([...previewData.bookings]);
    setSessions([...previewData.sessions]);
    if (previewData.nowMs !== undefined) setNowMs(previewData.nowMs);
    setLoading(false);
  }, [previewData]);

  const loadData = useCallback(
    async (isManualRefresh = false) => {
      if (previewData) return;
      if (isManualRefresh) setRefreshing(true);
      setErrorMessage(null);
      try {
        const [allList, liveSess] = await Promise.all([
          fetchAllBookings('ALL'),
          fetchActiveSessions(),
        ]);
        const [completedList, cancelledList] = await Promise.all([
          fetchAllBookings('COMPLETED').catch(() => []),
          fetchAllBookings('CANCELLED').catch(() => []),
        ]);
        const mergedMap = new Map<string, BookingRecord>();
        for (const item of [...allList, ...completedList, ...cancelledList]) {
          mergedMap.set(item.id, item);
        }
        setBookings(Array.from(mergedMap.values()));
        setSessions(liveSess);
      } catch (err: any) {
        setErrorMessage(err?.message || 'Unable to load bookings right now.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [previewData],
  );

  useEffect(() => {
    if (previewData) return;
    void loadData(false);
    const socket = getSocket();
    const refresh = () => {
      void loadData(false);
    };
    socket.on(SOCKET_EVENTS.BOOKING_CREATED, refresh);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, refresh);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, refresh);
    socket.on(SOCKET_EVENTS.BOOKING_STARTED, refresh);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, refresh);
    socket.on(SOCKET_EVENTS.SESSION_STARTED, refresh);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, refresh);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, refresh);

    return () => {
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, refresh);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, refresh);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, refresh);
      socket.off(SOCKET_EVENTS.BOOKING_STARTED, refresh);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, refresh);
      socket.off(SOCKET_EVENTS.SESSION_STARTED, refresh);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, refresh);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, refresh);
    };
  }, [loadData, previewData]);

  const hasAnyActiveBooking = useMemo(
    () => bookings.some((b) => b.status === 'ACTIVE'),
    [bookings],
  );

  useEffect(() => {
    if (previewData?.nowMs !== undefined) return;
    const intervalMs = hasAnyActiveBooking ? 1_000 : 30_000;
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [previewData?.nowMs, hasAnyActiveBooking]);

  const sessionById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions],
  );
  const occupiedStationIds = useMemo(
    () => new Set(sessions.map((s) => s.stationId)),
    [sessions],
  );

  const allGroups = useMemo(() => groupBookingsForDisplay(bookings), [bookings]);
  const kpis = useMemo(() => computeBookingsDashboardKpis(bookings, nowMs), [bookings, nowMs]);

  const tabCounts = useMemo(() => {
    const counts: Record<BookingDashboardFilter, number> = {
      ALL: allGroups.length,
      UPCOMING: 0,
      READY: 0,
      ACTIVE: 0,
      COMPLETED: 0,
      CANCELLED: 0,
    };
    for (const group of allGroups) {
      if (group.primaryStatus === 'SCHEDULED' || group.primaryStatus === 'READY') {
        counts.UPCOMING += 1;
      }
      if (group.primaryStatus === 'READY') counts.READY += 1;
      if (group.primaryStatus === 'ACTIVE') counts.ACTIVE += 1;
      if (group.primaryStatus === 'COMPLETED') counts.COMPLETED += 1;
      if (group.primaryStatus === 'CANCELLED') counts.CANCELLED += 1;
    }
    return counts;
  }, [allGroups]);

  const visibleGroups = useMemo(
    () =>
      filterBookingGroups(allGroups, {
        statusFilter,
        searchQuery,
        dateFilter,
        nowMs,
      }),
    [allGroups, statusFilter, searchQuery, dateFilter, nowMs],
  );

  const handleQuickStart = async (group: BookingDisplayGroup) => {
    const target = group.movableBookings.find((b) => !occupiedStationIds.has(b.stationId));
    if (!target) {
      setErrorMessage('The assigned setup currently has an active session running.');
      return;
    }

    if (previewData?.onPreviewStartBooking) {
      previewData.onPreviewStartBooking(target.id);
      return;
    }

    setStartingBookingId(target.id);
    setErrorMessage(null);
    try {
      await startScheduledBookingApi(target.id);
      await loadData(false);
    } catch (err: any) {
      if (err?.code === 'LATE_START_CONFLICT' && err?.conflictData) {
        setLateStartModalData({
          booking: target,
          conflictData: err.conflictData,
        });
      } else {
        setErrorMessage(err?.message || 'Unable to start timer for this booking.');
      }
    } finally {
      setStartingBookingId(null);
    }
  };

  const hasActiveFilters = statusFilter !== 'ALL' || Boolean(searchQuery.trim()) || Boolean(dateFilter);

  return (
    <div className="view-container rd-bk-page">
      {/* Focused Clean Header */}
      <header className="rd-bk-header">
        <div className="rd-bk-header-copy">
          <span className="rd-bk-eyebrow">RD TIME · TODAY&apos;S RESERVATIONS</span>
          <h1 className="rd-bk-title">Advanced Bookings</h1>
          <p className="rd-bk-subtitle">
            Track scheduled slots, pre-ordered food, and live session countdowns in real time.
          </p>
        </div>

        <div className="rd-bk-header-actions">
          <button
            type="button"
            className="rd-bk-icon-btn"
            aria-label={showFilters ? 'Hide date filter' : 'Show date filter'}
            aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}
          >
            <Calendar size={17} />
          </button>
          <button
            type="button"
            className="rd-bk-icon-btn"
            aria-label="Refresh bookings"
            disabled={refreshing}
            onClick={() => void loadData(true)}
          >
            <RefreshCw size={17} className={refreshing ? 'rd-spin' : ''} />
          </button>
          <button
            type="button"
            id="btn-new-advanced-booking"
            className="rd-bk-primary-btn"
            onClick={() => onNavigate?.('new-booking')}
          >
            <Plus size={16} strokeWidth={2.5} />
            <span>New Booking</span>
          </button>
        </div>
      </header>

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

      {/* Clean, Non-Repetitive 4-Metric Operational Overview */}
      <section className="rd-bk-overview-strip" aria-label="Booking overview summary">
        <button
          type="button"
          className={`rd-bk-overview-tile is-featured ${statusFilter === 'UPCOMING' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'UPCOMING' ? 'ALL' : 'UPCOMING')}
        >
          <span className="rd-bk-overview-label">Upcoming</span>
          <strong className="rd-bk-overview-value tabular-nums">{kpis.totalUpcoming}</strong>
          <span className="rd-bk-overview-foot">
            {kpis.scheduledCount > 0 ? `${kpis.scheduledCount} scheduled ahead` : 'Queue clear'}
          </span>
        </button>

        <button
          type="button"
          className={`rd-bk-overview-tile ${statusFilter === 'READY' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'READY' ? 'ALL' : 'READY')}
        >
          <span className="rd-bk-overview-label">Ready to Start</span>
          <strong className="rd-bk-overview-value is-orange tabular-nums">{kpis.readyCount}</strong>
          <span className="rd-bk-overview-foot">Check-in ready</span>
        </button>

        <button
          type="button"
          className={`rd-bk-overview-tile ${statusFilter === 'ACTIVE' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'ACTIVE' ? 'ALL' : 'ACTIVE')}
        >
          <span className="rd-bk-overview-label">In Play</span>
          <strong className="rd-bk-overview-value is-green tabular-nums">{kpis.activeCount}</strong>
          <span className="rd-bk-overview-foot">Live timers running</span>
        </button>

        <button
          type="button"
          className={`rd-bk-overview-tile ${statusFilter === 'COMPLETED' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'COMPLETED' ? 'ALL' : 'COMPLETED')}
        >
          <span className="rd-bk-overview-label">Completed</span>
          <strong className="rd-bk-overview-value tabular-nums">{kpis.completedCount}</strong>
          <span className="rd-bk-overview-foot">Closed slots</span>
        </button>
      </section>

      {/* Search & Filter Controls */}
      <section className="rd-bk-controls-bar" aria-label="Filter reservations">
        <div className="rd-bk-search-row">
          <label className="rd-bk-search-field">
            <Search size={16} className="rd-bk-search-icon" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer, token, setup, or food item..."
              aria-label="Search bookings"
            />
            {searchQuery && (
              <button
                type="button"
                className="rd-bk-search-clear"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </label>

          {showFilters && (
            <div className="rd-bk-date-controls">
              <button
                type="button"
                className={`rd-bk-filter-chip ${dateFilter === '' ? 'is-active' : ''}`}
                onClick={() => setDateFilter('')}
              >
                All Dates
              </button>
              <button
                type="button"
                className={`rd-bk-filter-chip ${dateFilter === 'TODAY' ? 'is-active' : ''}`}
                onClick={() => setDateFilter('TODAY')}
              >
                Today
              </button>
              <input
                type="date"
                className="rd-bk-date-input"
                aria-label="Filter bookings by specific date"
                value={dateFilter && dateFilter !== 'TODAY' ? dateFilter : ''}
                onChange={(e) => setDateFilter(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="rd-bk-filter-strip" role="tablist" aria-label="Booking status filter">
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`rd-bk-filter-chip ${active ? 'is-active' : ''}`}
                onClick={() => setStatusFilter(tab.id)}
              >
                <span>{tab.label}</span>
                <span className="rd-bk-filter-count tabular-nums">{tabCounts[tab.id]}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Bookings List */}
      <section className="rd-bk-list-section" aria-label="Reservation list">
        <div className="rd-bk-section-head">
          <h2>
            {statusFilter === 'ALL'
              ? 'All Reservations'
              : `${FILTER_TABS.find((t) => t.id === statusFilter)?.label} Reservations`}
          </h2>
          <span className="rd-bk-section-count tabular-nums">
            {visibleGroups.length} {visibleGroups.length === 1 ? 'booking' : 'bookings'}
          </span>
        </div>

        {loading ? (
          <div className="rd-bk-empty-panel">
            <Clock size={26} />
            <strong>Loading reservations...</strong>
            <p>Syncing schedule and setup availability with RD Time.</p>
          </div>
        ) : visibleGroups.length === 0 ? (
          <div className="rd-bk-empty-panel">
            <CalendarCheck size={28} />
            <strong>
              {hasActiveFilters ? 'No bookings match these filters' : 'No advanced bookings yet'}
            </strong>
            <p>
              {hasActiveFilters
                ? 'Adjust your status tab, date, or search keyword to view other reservations.'
                : 'Reserve a console or PC slot in advance, optionally attach pre-ordered food, and track arrival countdowns here.'}
            </p>
            <div className="rd-bk-empty-actions">
              {hasActiveFilters && (
                <button
                  type="button"
                  className="rd-bk-secondary-btn"
                  onClick={() => {
                    setStatusFilter('ALL');
                    setSearchQuery('');
                    setDateFilter('');
                  }}
                >
                  Clear Filters
                </button>
              )}
              <button
                type="button"
                className="rd-bk-primary-btn"
                onClick={() => onNavigate?.('new-booking')}
              >
                <Plus size={15} />
                <span>Create New Booking</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="rd-bk-card-grid">
            {visibleGroups.map((group) => {
              const primary = group.primary;
              const linkedSession = primary.sessionId ? sessionById.get(primary.sessionId) : null;
              const progress = computeBookingTimeProgress(primary, nowMs, linkedSession);
              const liveTimer = computeLiveBookingTimerState(primary, linkedSession, nowMs);
              const foodSummary = buildBookingFoodSummary(group.foodItems, priceLookup);
              const billingSummary = computeBookingBillingSummary(group.bookings, priceLookup);
              const startableTarget = group.movableBookings.find(
                (item) => !occupiedStationIds.has(item.stationId),
              );
              const isStarting = startingBookingId === startableTarget?.id;
              const isMulti = group.bookings.length > 1;
              const statusClass = `is-${group.primaryStatus.toLowerCase()}`;
              const customerDisplayName = resolveBookingCustomerName(primary.customerName);

              return (
                <article
                  key={group.key}
                  className={`rd-bk-card ${statusClass}`}
                  data-booking-id={primary.id}
                >
                  <button
                    type="button"
                    className="rd-bk-card-open-trigger"
                    onClick={() => onNavigate?.('booking-detail', primary.id)}
                    aria-label={`Open booking details for ${customerDisplayName} on ${group.stationSummary}`}
                  >
                    <div className="rd-bk-card-head">
                      <div className="rd-bk-card-identity">
                        <div className="rd-bk-card-title-row">
                          <h3 className="rd-bk-card-customer">{customerDisplayName}</h3>
                          {primary.tokenDisplay && (
                            <span className="rd-bk-token-code tabular-nums">
                              {primary.tokenDisplay}
                            </span>
                          )}
                        </div>
                        <div className="rd-bk-card-subline">
                          <span className={`rd-bk-status-text ${statusClass}`}>
                            {group.primaryStatus === 'SCHEDULED'
                              ? 'Scheduled'
                              : group.primaryStatus === 'READY'
                                ? 'Ready'
                                : group.primaryStatus === 'ACTIVE'
                                  ? 'In Play'
                                  : group.primaryStatus === 'COMPLETED'
                                    ? 'Completed'
                                    : 'Cancelled'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{primary.platform || 'Console'}</span>
                          {isMulti && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="rd-bk-group-inline">
                                <Layers size={12} /> {group.bookings.length} Setups
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <span className="rd-bk-card-chevron" aria-hidden="true">
                        <ChevronRight size={18} />
                      </span>
                    </div>

                    <BookingTimelineCard
                      progress={progress}
                      liveTimer={liveTimer}
                      setupLabel={group.stationSummary}
                      playerCount={group.totalPlayers}
                      variant="compact"
                    />

                    <div className="rd-bk-card-meta-grid">
                      <div className="rd-bk-meta-cell">
                        <Gamepad2 size={14} className="rd-bk-meta-icon" />
                        <div className="rd-bk-meta-copy">
                          <span className="rd-bk-meta-label">Setup</span>
                          <strong className="rd-bk-meta-value">{group.stationSummary}</strong>
                        </div>
                      </div>

                      <div className="rd-bk-meta-cell">
                        <Users size={14} className="rd-bk-meta-icon" />
                        <div className="rd-bk-meta-copy">
                          <span className="rd-bk-meta-label">Players</span>
                          <strong className="rd-bk-meta-value tabular-nums">
                            {group.totalPlayers} {group.totalPlayers === 1 ? 'Player' : 'Players'}
                          </strong>
                        </div>
                      </div>

                      <div className="rd-bk-meta-cell">
                        <UtensilsCrossed size={14} className="rd-bk-meta-icon" />
                        <div className="rd-bk-meta-copy">
                          <span className="rd-bk-meta-label">Pre-ordered Food</span>
                          <strong className="rd-bk-meta-value">
                            {foodSummary.itemCount > 0
                              ? `${foodSummary.itemCount} ${foodSummary.itemCount === 1 ? 'item' : 'items'}${foodSummary.pricedSubtotalInr > 0 ? ` · ${formatInrAmount(foodSummary.pricedSubtotalInr)}` : ` (${foodSummary.totalQuantity} qty)`}`
                              : 'No food'}
                          </strong>
                        </div>
                      </div>

                      <div className="rd-bk-meta-cell">
                        <Calendar size={14} className="rd-bk-meta-icon" />
                        <div className="rd-bk-meta-copy">
                          <span className="rd-bk-meta-label">
                            {formatBookingPaymentStatusLabel(group.paymentStatus)}
                          </span>
                          <strong className="rd-bk-meta-value tabular-nums">
                            {billingSummary.advancePaidInr > 0
                              ? `Adv ${formatInrAmount(billingSummary.advancePaidInr)}`
                              : formatInrAmount(billingSummary.estimatedTotalInr)}
                          </strong>
                        </div>
                      </div>
                    </div>
                  </button>

                  <div className="rd-bk-card-footer">
                    <button
                      type="button"
                      className="rd-bk-card-link-btn"
                      onClick={() => onNavigate?.('booking-detail', primary.id)}
                    >
                      <span>View Details</span>
                      <ChevronRight size={14} />
                    </button>

                    {group.movableBookings.length > 0 && (
                      <button
                        type="button"
                        className="rd-bk-card-start-btn"
                        disabled={!startableTarget || isStarting}
                        onClick={() => void handleQuickStart(group)}
                      >
                        <Play size={13} />
                        <span>
                          {isStarting
                            ? 'Starting...'
                            : !startableTarget
                              ? 'Setup Busy'
                              : 'Start Timer'}
                        </span>
                      </button>
                    )}

                    {group.primaryStatus === 'ACTIVE' && primary.sessionId && (
                      <button
                        type="button"
                        className="rd-bk-card-session-btn"
                        onClick={() => onNavigate?.('session-detail', primary.sessionId || undefined)}
                      >
                        <span>Open Live Session</span>
                        <ChevronRight size={14} />
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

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
              await loadData(false);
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
              await loadData(false);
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
    </div>
  );
};
