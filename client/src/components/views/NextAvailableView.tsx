import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Phone,
  Play,
  Printer,
  RotateCcw,
  User,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import {
  fetchActiveSessions,
  fetchAllBookings,
  createBookingApi,
  createSessionApi,
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import {
  findNextAvailableSlot,
  type NextAvailableSearchResult,
  type NextAvailableCandidate,
} from '../../utils/availabilityEngine.ts';
import {
  printerService,
  type AdvanceBookingBillData,
  type GroupSessionTicketData,
} from '../../services/printerService.ts';
import '../../styles/new-session.css';
import '../../styles/next-available.css';

export interface NextAvailableViewProps {
  onBack: () => void;
  onBookingConfirmed?: (booking: BookingRecord) => void;
  onSessionStarted?: (session: GameSession) => void;
  previewSessions?: GameSession[];
  previewBookings?: BookingRecord[];
  previewNowMs?: number;
  onPreviewStartSession?: (payload: {
    stationId: string;
    stationName: string;
    playerCount: number;
    customerName: string;
    customerPhone: string;
    durationMinutes: number;
  }) => { session: GameSession; tokenDisplay?: string };
  onPreviewReserveSlot?: (payload: {
    stationId: string;
    stationName: string;
    setupTypeId: string;
    playerCount: number;
    customerName: string;
    customerPhone: string;
    scheduledStartTime: string;
    durationMinutes: number;
  }) => { booking: BookingRecord; tokenDisplay?: string };
}

type SetupCategory = 'ALL' | '50_ps5' | '50_ps4' | '65_ps5' | '32_ps4' | 'pc';

const DURATION_PRESETS = [
  { label: '1 HOUR', minutes: 60 },
  { label: '2 HOURS', minutes: 120 },
  { label: '3 HOURS', minutes: 180 },
  { label: '4 HOURS', minutes: 240 },
  { label: '5 HOURS', minutes: 300 },
];

const CATEGORY_PRESETS: Array<{ label: string; value: SetupCategory }> = [
  { label: 'All Setups', value: 'ALL' },
  { label: '50" PS5', value: '50_ps5' },
  { label: '50" PS4', value: '50_ps4' },
  { label: '65" PS5', value: '65_ps5' },
  { label: '32" PS4', value: '32_ps4' },
  { label: 'PC Arena', value: 'pc' },
];

export const NextAvailableView: React.FC<NextAvailableViewProps> = ({
  onBack,
  onBookingConfirmed,
  onSessionStarted,
  previewSessions,
  previewBookings,
  previewNowMs,
  onPreviewStartSession,
  onPreviewReserveSlot,
}) => {
  const isPreviewMode = Array.isArray(previewSessions) || Array.isArray(previewBookings);

  // Live state
  const [sessions, setSessions] = useState<GameSession[]>(previewSessions ?? []);
  const [bookings, setBookings] = useState<BookingRecord[]>(previewBookings ?? []);
  const [loading, setLoading] = useState<boolean>(!isPreviewMode);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(previewNowMs ?? Date.now());

  // Search parameters (strictly duration + optional category; start/end/gap are AUTOMATIC)
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [selectedCategory, setSelectedCategory] = useState<SetupCategory>('ALL');
  const [selectedCandidate, setSelectedCandidate] = useState<NextAvailableCandidate | null>(null);

  // Customer info & player allocation
  const [customerName, setCustomerName] = useState<string>('Walk-in');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [playerCount, setPlayerCount] = useState<number>(1);

  // Mutation execution state
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Success state
  const [successResult, setSuccessResult] = useState<{
    tokenDisplay?: string;
    stationName: string;
    startTimeFormatted: string;
    endTimeFormatted: string;
    customerName: string;
    playerCount: number;
    isSession: boolean;
    bookingRecord?: BookingRecord;
    sessionRecord?: GameSession;
  } | null>(null);

  // Fetch live state (skipped cleanly when preview props are passed)
  const refreshData = useCallback(
    async (silent = false) => {
      if (isPreviewMode) {
        setSessions(previewSessions ?? []);
        setBookings(previewBookings ?? []);
        setNowMs(previewNowMs ?? Date.now());
        setLoading(false);
        return;
      }
      if (!silent) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      try {
        const [sList, bList] = await Promise.all([fetchActiveSessions(), fetchAllBookings()]);
        setSessions(sList);
        setBookings(bList);
        setNowMs(Date.now());
      } catch (err: any) {
        console.error('Failed to load availability state:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isPreviewMode, previewBookings, previewNowMs, previewSessions],
  );

  useEffect(() => {
    if (!isPreviewMode) return;
    setSessions(previewSessions ?? []);
    setBookings(previewBookings ?? []);
    setNowMs(previewNowMs ?? Date.now());
    setLoading(false);
  }, [isPreviewMode, previewBookings, previewNowMs, previewSessions]);

  // Initial load + 10-second ticker + Socket.io sync
  useEffect(() => {
    if (isPreviewMode) return;

    void refreshData(false);

    const ticker = setInterval(() => {
      setNowMs(Date.now());
    }, 10_000);

    const socket = getSocket();
    const handleSync = () => {
      void refreshData(true);
    };

    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_STARTED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_STARTED, handleSync);

    return () => {
      clearInterval(ticker);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_STARTED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_STARTED, handleSync);
    };
  }, [isPreviewMode, refreshData]);

  // Authoritative Search calculation (100% preserved)
  const searchResult: NextAvailableSearchResult = useMemo(() => {
    return findNextAvailableSlot(
      durationMinutes,
      sessions,
      bookings,
      selectedCategory,
      nowMs,
      playerCount,
    );
  }, [durationMinutes, sessions, bookings, selectedCategory, nowMs, playerCount]);

  // Keep selectedCandidate synced to bestSlot if not manually picked from alternatives
  const activeCandidate = useMemo(() => {
    if (selectedCandidate) {
      const exists = [searchResult.bestSlot, ...searchResult.alternatives].find(
        (c) => c && c.stationId === selectedCandidate.stationId,
      );
      if (exists) return exists;
    }
    return searchResult.bestSlot;
  }, [selectedCandidate, searchResult]);

  // Adjust player count if it exceeds active candidate's max capacity
  useEffect(() => {
    if (activeCandidate && playerCount > activeCandidate.maxPlayers) {
      setPlayerCount(activeCandidate.maxPlayers);
    }
  }, [activeCandidate, playerCount]);

  // Handle immediate session creation (for AVAILABLE NOW)
  const handleStartSessionNow = async () => {
    if (!activeCandidate) return;
    setSubmitting(true);
    setError(null);
    try {
      if (isPreviewMode && onPreviewStartSession) {
        const res = onPreviewStartSession({
          stationId: activeCandidate.stationId,
          stationName: activeCandidate.stationName,
          playerCount,
          customerName: customerName.trim() || 'Walk-in',
          customerPhone: customerPhone.trim(),
          durationMinutes,
        });
        setSuccessResult({
          tokenDisplay: res.tokenDisplay ?? res.session.tokenDisplay,
          stationName: activeCandidate.stationName,
          startTimeFormatted: activeCandidate.startTimeFormatted,
          endTimeFormatted: activeCandidate.endTimeFormatted,
          customerName: customerName.trim() || 'Walk-in',
          playerCount,
          isSession: true,
          sessionRecord: res.session,
        });
        onSessionStarted?.(res.session);
        return;
      }

      const session = await createSessionApi({
        stationId: activeCandidate.stationId,
        playerCount,
        customerName: customerName.trim() || 'Walk-in',
        customerPhone: customerPhone.trim(),
        mode: 'FIXED',
        plannedDurationMinutes: durationMinutes,
      });

      const sessionObj = Array.isArray(session) ? session[0] : session;
      setSuccessResult({
        tokenDisplay: sessionObj.tokenDisplay,
        stationName: activeCandidate.stationName,
        startTimeFormatted: activeCandidate.startTimeFormatted,
        endTimeFormatted: activeCandidate.endTimeFormatted,
        customerName: customerName.trim() || 'Walk-in',
        playerCount,
        isSession: true,
        sessionRecord: sessionObj,
      });

      onSessionStarted?.(sessionObj);
    } catch (err: any) {
      setError(err?.message || 'Failed to start session. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // Handle reservation (future slot or advance booking)
  const handleReserveSlot = async () => {
    if (!activeCandidate) return;
    setSubmitting(true);
    setError(null);
    try {
      const scheduledStartTime = new Date(activeCandidate.startMs).toISOString();
      if (isPreviewMode && onPreviewReserveSlot) {
        const res = onPreviewReserveSlot({
          stationId: activeCandidate.stationId,
          stationName: activeCandidate.stationName,
          setupTypeId: activeCandidate.category,
          playerCount,
          customerName: customerName.trim() || 'Customer',
          customerPhone: customerPhone.trim(),
          scheduledStartTime,
          durationMinutes,
        });
        setSuccessResult({
          tokenDisplay: res.tokenDisplay ?? res.booking.tokenDisplay,
          stationName: activeCandidate.stationName,
          startTimeFormatted: activeCandidate.startTimeFormatted,
          endTimeFormatted: activeCandidate.endTimeFormatted,
          customerName: customerName.trim() || 'Customer',
          playerCount,
          isSession: false,
          bookingRecord: res.booking,
        });
        onBookingConfirmed?.(res.booking);
        return;
      }

      const booking = await createBookingApi({
        stationId: activeCandidate.stationId,
        setupTypeId: activeCandidate.category,
        playerCount,
        customerName: customerName.trim() || 'Customer',
        customerPhone: customerPhone.trim(),
        scheduledStartTime,
        durationMinutes,
      });

      setSuccessResult({
        tokenDisplay: booking.tokenDisplay,
        stationName: activeCandidate.stationName,
        startTimeFormatted: activeCandidate.startTimeFormatted,
        endTimeFormatted: activeCandidate.endTimeFormatted,
        customerName: customerName.trim() || 'Customer',
        playerCount,
        isSession: false,
        bookingRecord: booking,
      });

      onBookingConfirmed?.(booking);
    } catch (err: any) {
      setError(err?.message || 'Failed to create booking. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // Thermal ticket printer fallback
  const handlePrintReceipt = async () => {
    if (!successResult) return;
    try {
      if (successResult.isSession && successResult.sessionRecord) {
        const ticketData: GroupSessionTicketData = {
          customerName: successResult.customerName,
          customerPhone: customerPhone.trim() || undefined,
          tokenDisplay: successResult.tokenDisplay,
          mode: 'REGULAR',
          totalPlayers: successResult.playerCount,
          durationMinutes,
          startTimeIso: successResult.sessionRecord.startTime,
          endTimeIso: successResult.sessionRecord.currentEndTime,
          setups: [
            {
              name: successResult.stationName,
              players: successResult.playerCount,
            },
          ],
        };
        await printerService.printGroupSessionTicket(ticketData);
      } else if (successResult.bookingRecord) {
        const billData: AdvanceBookingBillData = {
          bookingId: successResult.bookingRecord.id,
          tokenDisplay: successResult.tokenDisplay,
          customerName: successResult.customerName,
          customerPhone: customerPhone.trim() || undefined,
          dateFormatted: new Date().toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          }),
          startTimeFormatted: successResult.startTimeFormatted,
          endTimeFormatted: successResult.endTimeFormatted,
          setups: [
            {
              name: successResult.stationName,
              players: successResult.playerCount,
            },
          ],
          totalPlayers: successResult.playerCount,
          totalSetups: 1,
          status: 'SCHEDULED',
        };
        await printerService.printAdvanceBookingBill(billData);
      }
    } catch (err: any) {
      console.warn('Printing error:', err);
    }
  };

  const resetForAnotherSearch = () => {
    setSuccessResult(null);
    setError(null);
    setSelectedCandidate(null);
    void refreshData(true);
  };

  // Include bestSlot + alternatives cleanly without duplicating the same station
  const alternativeOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: NextAvailableCandidate[] = [];
    for (const candidate of [searchResult.bestSlot, ...searchResult.alternatives]) {
      if (!candidate || seen.has(candidate.stationId)) continue;
      seen.add(candidate.stationId);
      list.push(candidate);
    }
    return list;
  }, [searchResult.alternatives, searchResult.bestSlot]);

  return (
    <div
      className="rd-ns-page rd-na-page"
      data-testid="next-available-view"
    >
      {/* ─── FULL-SCREEN PAGE HEADER ─── */}
      <section className="rd-ns-hero-head" aria-label="Next Free Mode">
        <div className="rd-ns-hero-top" style={{ width: '100%', alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="rd-na-hero-left">
            <button
              type="button"
              className="rd-na-back-btn"
              onClick={onBack}
              disabled={submitting}
              aria-label="Go back"
              data-testid="na-back-btn"
            >
              <ArrowLeft size={19} strokeWidth={2.3} />
            </button>

            <div className="rd-ns-hero-copy">
              <span className="rd-ns-eyebrow">Quick Booking Mode</span>
              <h1 className="rd-ns-title">Next Free Slot</h1>
              <p className="rd-ns-subtitle">
                Automatically finds the earliest open window across all 16 setups.
              </p>
            </div>
          </div>

          <div className="rd-na-hero-actions">
            <span className="rd-na-live-badge">
              <Zap size={14} color="#F16B36" aria-hidden="true" />
              <span>Auto-scan · IST</span>
            </span>
            <button
              type="button"
              className="rd-na-refresh-btn"
              onClick={() => void refreshData(true)}
              disabled={loading || refreshing || submitting}
              data-testid="na-refresh-btn"
            >
              <RotateCcw size={14} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      </section>

      {successResult ? (
        /* ─── SUCCESS CONFIRMATION VIEW ─── */
        <section className="rd-na-success-card" aria-live="polite" data-testid="na-success-view">
          <div className="rd-na-success-badge" aria-hidden="true">
            <CheckCircle2 size={34} />
          </div>

          <div>
            <h2 className="rd-ns-title" style={{ marginBottom: '0.25rem' }}>
              {successResult.isSession ? 'Session Started!' : 'Slot Reserved!'}
            </h2>
            <p className="rd-ns-subtitle">
              {successResult.isSession
                ? 'Live play is now active on the floor.'
                : 'Advance booking has been created.'}
            </p>
          </div>

          {successResult.tokenDisplay && (
            <div className="rd-na-token-pill" data-testid="na-success-token">
              {successResult.tokenDisplay}
            </div>
          )}

          <div className="rd-na-summary-list">
            <div className="rd-na-summary-row">
              <span>Setup</span>
              <strong>{successResult.stationName}</strong>
            </div>
            <div className="rd-na-summary-row">
              <span>Time Window</span>
              <strong className="tabular-nums">
                {successResult.startTimeFormatted} → {successResult.endTimeFormatted}
              </strong>
            </div>
            <div className="rd-na-summary-row">
              <span>Guest</span>
              <strong>
                {successResult.customerName} ({successResult.playerCount}P)
              </strong>
            </div>
            <div className="rd-na-summary-row">
              <span>Duration</span>
              <strong>{durationMinutes / 60} {durationMinutes === 60 ? 'Hour' : 'Hours'}</strong>
            </div>
          </div>

          <div className="rd-na-success-actions">
            <button
              type="button"
              className="rd-na-btn-secondary"
              onClick={() => void handlePrintReceipt()}
            >
              <Printer size={16} aria-hidden="true" />
              <span>Print Slip</span>
            </button>
            <button
              type="button"
              className="rd-na-btn-secondary"
              onClick={resetForAnotherSearch}
            >
              <RotateCcw size={16} aria-hidden="true" />
              <span>Find Another</span>
            </button>
            <button
              type="button"
              className="rd-na-btn-primary"
              onClick={onBack}
            >
              <span>Done</span>
            </button>
          </div>
        </section>
      ) : (
        /* ─── MAIN FULL-SCREEN SEARCH & CONFIRM WORKSPACE ─── */
        <>
          {error && (
            <div className="rd-ns-alert" role="alert" data-testid="na-error-alert">
              <div className="rd-ns-alert-lead">
                <AlertCircle size={19} aria-hidden="true" />
                <div>
                  <strong>Unable to complete action</strong>
                  <span>{error}</span>
                </div>
              </div>
              <button
                type="button"
                className="rd-ns-alert-close"
                onClick={() => setError(null)}
                aria-label="Dismiss alert"
              >
                <X size={17} />
              </button>
            </div>
          )}

          <div className="rd-ns-grid">
            {/* LEFT COLUMN: Controls & Selectable Setups */}
            <div className="rd-ns-setups-col">
              {/* 1. Duration Selection */}
              <section className="rd-ns-surface" aria-label="Session duration">
                <div className="rd-ns-section-head">
                  <h2>Session Duration</h2>
                  <span className="rd-ns-section-meta tabular-nums">
                    {durationMinutes} min selected
                  </span>
                </div>
                <div className="rd-na-duration-grid" role="radiogroup" aria-label="Session duration">
                  {DURATION_PRESETS.map((preset) => {
                    const isSelected = durationMinutes === preset.minutes;
                    return (
                      <button
                        key={preset.minutes}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className={`rd-na-duration-btn ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => {
                          setDurationMinutes(preset.minutes);
                          setSelectedCandidate(null);
                        }}
                        data-testid={`na-duration-${preset.minutes}`}
                      >
                        <strong>{preset.label}</strong>
                        <span className="tabular-nums">{preset.minutes} mins</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* 2. Setup Preference */}
              <section className="rd-ns-surface" aria-label="Setup preference">
                <div className="rd-ns-section-head">
                  <h2>Setup Preference</h2>
                  <span className="rd-ns-section-meta">
                    {CATEGORY_PRESETS.find((c) => c.value === selectedCategory)?.label}
                  </span>
                </div>
                <div className="rd-na-category-grid" role="radiogroup" aria-label="Setup category">
                  {CATEGORY_PRESETS.map((category) => {
                    const isSelected = selectedCategory === category.value;
                    return (
                      <button
                        key={category.value}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className={`rd-na-category-btn ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => {
                          setSelectedCategory(category.value);
                          setSelectedCandidate(null);
                        }}
                        data-testid={`na-category-${category.value}`}
                      >
                        <span>{category.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* 3. Matching Available Setups (Best + Alternatives) */}
              {alternativeOptions.length > 0 && (
                <section className="rd-ns-surface" aria-label="Available setups">
                  <div className="rd-ns-section-head">
                    <h2>Available Setups</h2>
                    <span className="rd-ns-section-meta tabular-nums">
                      {alternativeOptions.length} option{alternativeOptions.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="rd-na-alt-list" role="radiogroup" aria-label="Choose setup">
                    {alternativeOptions.slice(0, 6).map((candidate) => {
                      const isSelected = activeCandidate?.stationId === candidate.stationId;
                      return (
                        <button
                          key={candidate.stationId}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          className={`rd-na-alt-card ${isSelected ? 'is-selected' : ''}`}
                          onClick={() => setSelectedCandidate(candidate)}
                          data-testid={`na-option-${candidate.stationId}`}
                        >
                          <div className="rd-na-alt-main">
                            <strong>{candidate.stationName}</strong>
                            <span className="rd-na-alt-meta">
                              {candidate.platform} · Max {candidate.maxPlayers}P
                            </span>
                          </div>
                          <div className="rd-na-alt-right">
                            <div className="rd-na-alt-time tabular-nums">
                              <span
                                className={`rd-na-alt-status ${candidate.isAvailableNow ? 'is-now' : 'is-wait'}`}
                              >
                                {candidate.isAvailableNow ? 'Available Now' : `Wait ${candidate.waitFormatted || ''}`.trim()}
                              </span>
                              <span>{candidate.startTimeFormatted}</span>
                            </div>
                            <span className="rd-na-alt-check" aria-hidden="true">
                              {isSelected && <Check size={15} strokeWidth={2.8} />}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>

            {/* RIGHT COLUMN (Sticky on Desktop): Selected Result + Guest Details */}
            <div className="rd-ns-details-col">
              {/* Earliest Complete Slot Card */}
              <section className="rd-ns-surface" aria-label="Earliest complete slot">
                <div className="rd-ns-section-head">
                  <h2>Earliest Complete Slot</h2>
                  <span className="rd-ns-section-meta">
                    {activeCandidate ? 'Selected' : 'Unavailable'}
                  </span>
                </div>

                {loading ? (
                  <div className="rd-na-loading-card">
                    <RotateCcw size={20} className="spin" aria-hidden="true" />
                    <strong>Scanning all 16 setups…</strong>
                    <span>Checking active sessions and reservations.</span>
                  </div>
                ) : activeCandidate ? (
                  <div
                    className={`rd-na-result-card ${activeCandidate.isAvailableNow ? 'is-now' : 'is-wait'}`}
                    data-testid="na-selected-slot-card"
                  >
                    <div className="rd-na-result-top">
                      <span
                        className={`rd-na-status-tag ${activeCandidate.isAvailableNow ? 'is-now' : 'is-wait'}`}
                      >
                        {activeCandidate.isAvailableNow ? (
                          <>
                            <Zap size={13} aria-hidden="true" />
                            <span>Available Now</span>
                          </>
                        ) : (
                          <>
                            <Clock size={13} aria-hidden="true" />
                            <span>Next Slot · {activeCandidate.startTimeFormatted}</span>
                          </>
                        )}
                      </span>
                      {!activeCandidate.isAvailableNow && activeCandidate.waitFormatted && (
                        <span className="rd-na-wait-tag tabular-nums">
                          Wait {activeCandidate.waitFormatted}
                        </span>
                      )}
                    </div>

                    <div className="rd-na-result-station">
                      <strong>{activeCandidate.stationName}</strong>
                      <span>
                        {activeCandidate.platform} · Up to {activeCandidate.maxPlayers} player{activeCandidate.maxPlayers === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="rd-na-window-box tabular-nums">
                      <div className="rd-na-window-col">
                        <span>Start</span>
                        <strong>{activeCandidate.startTimeFormatted}</strong>
                      </div>
                      <ArrowRight size={18} color="#FFAA65" aria-hidden="true" />
                      <div className="rd-na-window-col is-end">
                        <span>End</span>
                        <strong>{activeCandidate.endTimeFormatted}</strong>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rd-na-empty-card" data-testid="na-empty-result">
                    <AlertCircle size={22} color="#BA1A1A" aria-hidden="true" />
                    <strong>NOT AVAILABLE</strong>
                    <span>
                      {searchResult.reason || 'No complete slot available before 11:30 PM hard close.'}
                    </span>
                  </div>
                )}
              </section>

              {/* Guest Details & Players */}
              {activeCandidate && (
                <section className="rd-ns-surface" aria-label="Guest details and players">
                  <div className="rd-ns-section-head">
                    <h2>Guest Details</h2>
                    <span className="rd-ns-section-meta">
                      <Users size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} aria-hidden="true" />
                      {playerCount}P selected
                    </span>
                  </div>

                  <div className="rd-na-guest-fields">
                    <div className="rd-na-field">
                      <label htmlFor="na-customer-name">Customer Name</label>
                      <div className="rd-na-input-wrap">
                        <User size={15} className="rd-na-input-ico" aria-hidden="true" />
                        <input
                          id="na-customer-name"
                          type="text"
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Guest / Walk-in"
                          className="rd-na-input"
                        />
                      </div>
                    </div>

                    <div className="rd-na-field">
                      <label htmlFor="na-customer-phone">Phone Number (Optional)</label>
                      <div className="rd-na-input-wrap">
                        <Phone size={15} className="rd-na-input-ico" aria-hidden="true" />
                        <input
                          id="na-customer-phone"
                          type="tel"
                          inputMode="tel"
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          placeholder="10-digit mobile number"
                          className="rd-na-input tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="rd-na-field">
                      <label>Players</label>
                      <div className="rd-na-players-grid" role="radiogroup" aria-label="Number of players">
                        {Array.from({ length: activeCandidate.maxPlayers }, (_, i) => i + 1).map((cnt) => (
                          <button
                            key={cnt}
                            type="button"
                            role="radio"
                            aria-checked={playerCount === cnt}
                            className={`rd-na-player-btn ${playerCount === cnt ? 'is-active' : ''}`}
                            onClick={() => setPlayerCount(cnt)}
                            data-testid={`na-player-${cnt}`}
                          >
                            {cnt}P
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>

          {/* ─── FIXED BOTTOM ACTION DOCK (Matches NewSessionView) ─── */}
          <div
            className="rd-ns-bottom-dock"
            role="region"
            aria-label="Next Free actions"
            data-testid="na-bottom-dock"
          >
            <div className="rd-ns-bottom-inner">
              <button
                type="button"
                className="rd-ns-home-btn"
                onClick={onBack}
                disabled={submitting}
                aria-label="Return to previous screen"
                data-testid="na-dock-back-btn"
              >
                <ArrowLeft size={20} strokeWidth={2.3} />
              </button>

              {activeCandidate ? (
                activeCandidate.isAvailableNow ? (
                  <>
                    <button
                      type="button"
                      className="rd-ns-start-btn"
                      onClick={() => void handleStartSessionNow()}
                      disabled={submitting}
                      data-testid="na-start-now-btn"
                    >
                      <Play size={16} fill="currentColor" aria-hidden="true" />
                      <span className="rd-na-cta-full">
                        {submitting ? 'Starting…' : 'Start Session Now'}
                      </span>
                      <span className="rd-na-cta-short">
                        {submitting ? 'Starting…' : 'Start Now'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="rd-na-book-alt-btn"
                      onClick={() => void handleReserveSlot()}
                      disabled={submitting}
                      title="Create reservation instead of immediate play"
                      data-testid="na-book-slot-btn"
                    >
                      <Calendar size={15} aria-hidden="true" />
                      <span>Book</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="rd-ns-start-btn"
                    onClick={() => void handleReserveSlot()}
                    disabled={submitting}
                    data-testid="na-reserve-slot-btn"
                  >
                    <Calendar size={16} aria-hidden="true" />
                    <span>
                      {submitting ? 'Reserving…' : `Reserve ${activeCandidate.startTimeFormatted} Slot`}
                    </span>
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="rd-ns-start-btn is-empty"
                  onClick={onBack}
                  data-testid="na-close-unavailable-btn"
                >
                  <span>Back to Active Sessions</span>
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
