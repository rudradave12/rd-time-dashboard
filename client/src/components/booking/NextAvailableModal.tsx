import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Zap,
  Clock,
  CheckCircle2,
  AlertCircle,
  Play,
  Calendar,
  Printer,
  RotateCcw,
} from 'lucide-react';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import { fetchActiveSessions, fetchAllBookings, createBookingApi, createSessionApi } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import {
  findNextAvailableSlot,
  NextAvailableSearchResult,
  NextAvailableCandidate,
} from '../../utils/availabilityEngine.ts';
import { printerService, AdvanceBookingBillData, GroupSessionTicketData } from '../../services/printerService.ts';

export interface NextAvailableModalProps {
  isOpen: boolean;
  onClose: () => void;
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

const DURATION_PRESETS = [
  { label: '1 HOUR', minutes: 60 },
  { label: '2 HOURS', minutes: 120 },
  { label: '3 HOURS', minutes: 180 },
  { label: '4 HOURS', minutes: 240 },
  { label: '5 HOURS', minutes: 300 },
];

const CATEGORY_PRESETS: Array<{ label: string; value: 'ALL' | '50_ps5' | '50_ps4' | '65_ps5' | '32_ps4' | 'pc' }> = [
  { label: 'All Setups', value: 'ALL' },
  { label: '50" PS5', value: '50_ps5' },
  { label: '50" PS4', value: '50_ps4' },
  { label: '65" PS5', value: '65_ps5' },
  { label: '32" PS4', value: '32_ps4' },
  { label: 'PC Arena', value: 'pc' },
];

export const NextAvailableModal: React.FC<NextAvailableModalProps> = ({
  isOpen,
  onClose,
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
  const [nowMs, setNowMs] = useState<number>(previewNowMs ?? Date.now());

  // Search parameters (strictly duration + optional category; start/end/gap are AUTOMATIC)
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | '50_ps5' | '50_ps4' | '65_ps5' | '32_ps4' | 'pc'>('ALL');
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
  const refreshData = useCallback(async (silent = false) => {
    if (isPreviewMode) {
      setSessions(previewSessions ?? []);
      setBookings(previewBookings ?? []);
      setNowMs(previewNowMs ?? Date.now());
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const [sList, bList] = await Promise.all([
        fetchActiveSessions(),
        fetchAllBookings(),
      ]);
      setSessions(sList);
      setBookings(bList);
      setNowMs(Date.now());
    } catch (err: any) {
      console.error('Failed to load availability state:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [isPreviewMode, previewBookings, previewNowMs, previewSessions]);

  useEffect(() => {
    if (!isPreviewMode) return;
    setSessions(previewSessions ?? []);
    setBookings(previewBookings ?? []);
    setNowMs(previewNowMs ?? Date.now());
    setLoading(false);
  }, [isPreviewMode, previewBookings, previewNowMs, previewSessions]);

  // Sync on open and via Socket.io
  useEffect(() => {
    if (!isOpen) {
      setSuccessResult(null);
      setError(null);
      setSelectedCandidate(null);
      return;
    }

    if (isPreviewMode) {
      setSessions(previewSessions ?? []);
      setBookings(previewBookings ?? []);
      setNowMs(previewNowMs ?? Date.now());
      setLoading(false);
      return;
    }

    refreshData();

    // 10-second ticker to update relative wait times & current time
    const ticker = setInterval(() => {
      setNowMs(Date.now());
    }, 10_000);

    const socket = getSocket();
    const handleSync = () => refreshData(true);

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
  }, [isOpen, isPreviewMode, previewBookings, previewNowMs, previewSessions, refreshData]);

  // Authoritative Search calculation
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
      // Validate that candidate is still valid in current results
      const exists = [searchResult.bestSlot, ...searchResult.alternatives].find(
        (c) => c && c.stationId === selectedCandidate.stationId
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

  if (!isOpen) return null;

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
        if (onSessionStarted) onSessionStarted(res.session);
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

      if (onSessionStarted) onSessionStarted(sessionObj);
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
        if (onBookingConfirmed) onBookingConfirmed(res.booking);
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

      if (onBookingConfirmed) onBookingConfirmed(booking);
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
          setups: [{
            name: successResult.stationName,
            players: successResult.playerCount,
          }],
        };
        await printerService.printGroupSessionTicket(ticketData);
      } else if (successResult.bookingRecord) {
        const billData: AdvanceBookingBillData = {
          bookingId: successResult.bookingRecord.id,
          tokenDisplay: successResult.tokenDisplay,
          customerName: successResult.customerName,
          customerPhone: customerPhone.trim() || undefined,
          dateFormatted: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
          startTimeFormatted: successResult.startTimeFormatted,
          endTimeFormatted: successResult.endTimeFormatted,
          setups: [{ name: successResult.stationName, players: successResult.playerCount }],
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

  return createPortal(
    <div
      className="next-available-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 7, 12, 0.82)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        zIndex: 10000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.75rem',
        overflowY: 'auto',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="next-available-modal-card"
        style={{
          width: '100%',
          maxWidth: '430px',
          background: '#11141c',
          border: '1px solid rgba(255, 255, 255, 0.1)',
          borderRadius: '16px',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.05)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          color: '#ffffff',
          fontFamily: 'inherit',
          animation: 'modalSlideUp 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '1rem 1.2rem 0.85rem',
            borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'linear-gradient(180deg, rgba(56, 189, 248, 0.08) 0%, rgba(17, 20, 28, 0) 100%)',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  fontSize: '0.66rem',
                  fontWeight: 800,
                  letterSpacing: '0.08em',
                  color: '#38bdf8',
                  textTransform: 'uppercase',
                }}
              >
                QUICK BOOKING MODE
              </span>
            </div>
            <h2
              style={{
                margin: '0.15rem 0 0',
                fontSize: '1.2rem',
                fontWeight: 900,
                letterSpacing: '-0.02em',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Zap size={18} fill="#38bdf8" color="#38bdf8" />
              <span>Next Available</span>
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close Next Available modal"
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: '8px',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-secondary, #94a3b8)',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Content Body */}
        <div style={{ padding: '1rem 1.2rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {successResult ? (
            /* ─── SUCCESS VIEW ─── */
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '0.9rem', padding: '0.5rem 0' }}>
              <div
                style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: '50%',
                  background: 'rgba(34, 197, 94, 0.15)',
                  border: '1px solid rgba(34, 197, 94, 0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#22c55e',
                }}
              >
                <CheckCircle2 size={32} />
              </div>

              <div>
                <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 900, color: '#ffffff' }}>
                  {successResult.isSession ? 'Session Started!' : 'Slot Reserved!'}
                </h3>
                <span style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
                  {successResult.isSession ? 'Live play is now active' : 'Advance booking created'}
                </span>
              </div>

              {/* Token Display Pill */}
              {successResult.tokenDisplay && (
                <div
                  style={{
                    background: 'rgba(56, 189, 248, 0.15)',
                    border: '1.5px solid #38bdf8',
                    borderRadius: '8px',
                    padding: '0.45rem 1.1rem',
                    color: '#38bdf8',
                    fontWeight: 900,
                    fontSize: '1.1rem',
                    letterSpacing: '0.04em',
                    boxShadow: '0 0 20px rgba(56, 189, 248, 0.25)',
                  }}
                >
                  {successResult.tokenDisplay}
                </div>
              )}

              {/* Details card */}
              <div
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: '10px',
                  padding: '0.85rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  fontSize: '0.84rem',
                  textAlign: 'left',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Setup:</span>
                  <span style={{ fontWeight: 800, color: '#ffffff' }}>{successResult.stationName}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Time:</span>
                  <span style={{ fontWeight: 800, color: '#38bdf8', fontFamily: 'monospace' }}>
                    {successResult.startTimeFormatted} → {successResult.endTimeFormatted}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Guest:</span>
                  <span style={{ fontWeight: 700, color: '#ffffff' }}>
                    {successResult.customerName} ({successResult.playerCount}P)
                  </span>
                </div>
              </div>

              {/* Post-actions */}
              <div style={{ display: 'flex', gap: '0.65rem', width: '100%', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={handlePrintReceipt}
                  style={{
                    flex: 1,
                    padding: '0.75rem',
                    borderRadius: '8px',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    background: 'rgba(255, 255, 255, 0.06)',
                    color: '#ffffff',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    cursor: 'pointer',
                  }}
                >
                  <Printer size={16} />
                  <span>Print Slip</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  style={{
                    flex: 1,
                    padding: '0.75rem',
                    borderRadius: '8px',
                    border: 'none',
                    background: '#38bdf8',
                    color: '#000000',
                    fontWeight: 800,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            /* ─── SEARCH & CONFIRM VIEW ─── */
            <>
              {/* Error banner */}
              {error && (
                <div
                  style={{
                    padding: '0.65rem 0.85rem',
                    borderRadius: '8px',
                    background: 'rgba(239, 68, 68, 0.15)',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    color: '#f87171',
                    fontSize: '0.82rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0 }} />
                  <span>{error}</span>
                </div>
              )}

              {/* 1. Duration Preset Pills */}
              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    letterSpacing: '0.05em',
                    color: '#94a3b8',
                    marginBottom: '0.45rem',
                    textTransform: 'uppercase',
                  }}
                >
                  Session Duration
                </label>
                <div
                  style={{
                    display: 'flex',
                    gap: '0.35rem',
                    overflowX: 'auto',
                    paddingBottom: '0.2rem',
                    scrollbarWidth: 'none',
                  }}
                >
                  {DURATION_PRESETS.map((p) => {
                    const isSelected = durationMinutes === p.minutes;
                    return (
                      <button
                        key={p.minutes}
                        type="button"
                        onClick={() => {
                          setDurationMinutes(p.minutes);
                          setSelectedCandidate(null);
                        }}
                        style={{
                          flexShrink: 0,
                          padding: '0.45rem 0.75rem',
                          borderRadius: '8px',
                          border: isSelected ? '1.5px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.08)',
                          background: isSelected ? 'rgba(56, 189, 248, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                          color: isSelected ? '#38bdf8' : '#cbd5e1',
                          fontWeight: isSelected ? 800 : 600,
                          fontSize: '0.82rem',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Category Filter Pills */}
              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    letterSpacing: '0.05em',
                    color: '#94a3b8',
                    marginBottom: '0.45rem',
                    textTransform: 'uppercase',
                  }}
                >
                  Setup Preference
                </label>
                <div
                  style={{
                    display: 'flex',
                    gap: '0.35rem',
                    overflowX: 'auto',
                    paddingBottom: '0.2rem',
                    scrollbarWidth: 'none',
                  }}
                >
                  {CATEGORY_PRESETS.map((c) => {
                    const isSelected = selectedCategory === c.value;
                    return (
                      <button
                        key={c.value}
                        type="button"
                        onClick={() => {
                          setSelectedCategory(c.value);
                          setSelectedCandidate(null);
                        }}
                        style={{
                          flexShrink: 0,
                          padding: '0.35rem 0.65rem',
                          borderRadius: '6px',
                          border: isSelected ? '1px solid rgba(56, 189, 248, 0.6)' : '1px solid rgba(255, 255, 255, 0.06)',
                          background: isSelected ? 'rgba(56, 189, 248, 0.12)' : 'rgba(255, 255, 255, 0.02)',
                          color: isSelected ? '#ffffff' : '#94a3b8',
                          fontWeight: isSelected ? 700 : 500,
                          fontSize: '0.74rem',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. Authoritative Result Card */}
              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    letterSpacing: '0.05em',
                    color: '#94a3b8',
                    marginBottom: '0.45rem',
                    textTransform: 'uppercase',
                  }}
                >
                  Earliest Complete Slot
                </label>

                {loading ? (
                  <div
                    style={{
                      padding: '1.5rem',
                      background: 'rgba(255, 255, 255, 0.02)',
                      border: '1px dashed rgba(255, 255, 255, 0.1)',
                      borderRadius: '12px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      color: '#94a3b8',
                      fontSize: '0.84rem',
                    }}
                  >
                    <RotateCcw size={16} className="spin" />
                    <span>Scanning all 16 setups…</span>
                  </div>
                ) : activeCandidate ? (
                  <div
                    style={{
                      background: activeCandidate.isAvailableNow
                        ? 'linear-gradient(145deg, rgba(34, 197, 94, 0.12) 0%, rgba(17, 20, 28, 0.8) 100%)'
                        : 'linear-gradient(145deg, rgba(234, 179, 8, 0.12) 0%, rgba(17, 20, 28, 0.8) 100%)',
                      border: activeCandidate.isAvailableNow
                        ? '1.5px solid rgba(34, 197, 94, 0.4)'
                        : '1.5px solid rgba(234, 179, 8, 0.4)',
                      borderRadius: '12px',
                      padding: '1rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.75rem',
                      boxShadow: activeCandidate.isAvailableNow
                        ? '0 8px 24px rgba(34, 197, 94, 0.12)'
                        : '0 8px 24px rgba(234, 179, 8, 0.12)',
                    }}
                  >
                    {/* Setup Name & Platform Info */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontWeight: 900, fontSize: '1.15rem', color: '#ffffff', letterSpacing: '-0.01em' }}>
                        {activeCandidate.stationName}
                      </span>
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          color: '#94a3b8',
                          background: 'rgba(255, 255, 255, 0.06)',
                          padding: '0.2rem 0.5rem',
                          borderRadius: '5px',
                        }}
                      >
                        {activeCandidate.platform} · Max {activeCandidate.maxPlayers}P
                      </span>
                    </div>

                    {/* Status Badge & Time Window */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                      {activeCandidate.isAvailableNow ? (
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            background: 'rgba(34, 197, 94, 0.2)',
                            border: '1px solid rgba(34, 197, 94, 0.4)',
                            padding: '0.3rem 0.65rem',
                            borderRadius: '6px',
                            color: '#4ade80',
                            fontWeight: 800,
                            fontSize: '0.8rem',
                            letterSpacing: '0.04em',
                          }}
                        >
                          <span
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              backgroundColor: '#22c55e',
                              boxShadow: '0 0 8px #22c55e',
                            }}
                          />
                          <span>AVAILABLE NOW</span>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              background: 'rgba(234, 179, 8, 0.18)',
                              border: '1px solid rgba(234, 179, 8, 0.35)',
                              padding: '0.3rem 0.65rem',
                              borderRadius: '6px',
                              color: '#facc15',
                              fontWeight: 800,
                              fontSize: '0.8rem',
                              letterSpacing: '0.04em',
                            }}
                          >
                            <Clock size={13} />
                            <span>NEXT SLOT · {activeCandidate.startTimeFormatted}</span>
                          </div>
                          {activeCandidate.waitFormatted && (
                            <span
                              style={{
                                fontSize: '0.74rem',
                                fontWeight: 800,
                                color: '#e2e8f0',
                                background: 'rgba(255, 255, 255, 0.08)',
                                padding: '0.25rem 0.5rem',
                                borderRadius: '5px',
                              }}
                            >
                              WAIT {activeCandidate.waitFormatted}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Precise slot clock range */}
                      <span
                        style={{
                          fontWeight: 800,
                          fontSize: '0.92rem',
                          fontFamily: 'monospace',
                          color: '#ffffff',
                        }}
                      >
                        {activeCandidate.startTimeFormatted} → {activeCandidate.endTimeFormatted}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '1.25rem',
                      background: 'rgba(239, 68, 68, 0.08)',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      borderRadius: '12px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      textAlign: 'center',
                      gap: '0.35rem',
                    }}
                  >
                    <span style={{ fontWeight: 800, fontSize: '0.92rem', color: '#f87171' }}>
                      NOT AVAILABLE
                    </span>
                    <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                      {searchResult.reason || 'No complete slot available before 11:30 PM hard close.'}
                    </span>
                  </div>
                )}
              </div>

              {/* 4. Alternative options (if user wants to pick another setup with earliest slot) */}
              {searchResult.alternatives.length > 0 && activeCandidate && (
                <div style={{ marginTop: '-0.35rem' }}>
                  <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: 600 }}>
                    Other available setups:
                  </span>
                  <div style={{ display: 'flex', gap: '0.35rem', overflowX: 'auto', marginTop: '0.3rem', scrollbarWidth: 'none' }}>
                    {searchResult.alternatives.slice(0, 4).map((alt) => {
                      const isSelected = activeCandidate.stationId === alt.stationId;
                      return (
                        <button
                          key={alt.stationId}
                          type="button"
                          onClick={() => setSelectedCandidate(alt)}
                          style={{
                            flexShrink: 0,
                            padding: '0.3rem 0.55rem',
                            borderRadius: '6px',
                            border: isSelected ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.06)',
                            background: isSelected ? 'rgba(56, 189, 248, 0.15)' : 'rgba(255, 255, 255, 0.02)',
                            color: isSelected ? '#38bdf8' : '#94a3b8',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {alt.stationName} ({alt.isAvailableNow ? 'Now' : alt.startTimeFormatted})
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 5. Guest Details & Player Count */}
              {activeCandidate && (
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '10px',
                    padding: '0.85rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.65rem',
                  }}
                >
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <div style={{ flex: 2 }}>
                      <label style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', fontWeight: 700, marginBottom: '0.25rem' }}>
                        CUSTOMER NAME
                      </label>
                      <input
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Guest / Walk-in"
                        style={{
                          width: '100%',
                          padding: '0.45rem 0.65rem',
                          background: 'rgba(0, 0, 0, 0.3)',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                          borderRadius: '6px',
                          color: '#ffffff',
                          fontSize: '0.84rem',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>

                    <div style={{ flex: 1.2 }}>
                      <label style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', fontWeight: 700, marginBottom: '0.25rem' }}>
                        PLAYERS
                      </label>
                      <div style={{ display: 'flex', gap: '0.25rem' }}>
                        {Array.from({ length: activeCandidate.maxPlayers }, (_, i) => i + 1).map((cnt) => (
                          <button
                            key={cnt}
                            type="button"
                            onClick={() => setPlayerCount(cnt)}
                            style={{
                              flex: 1,
                              padding: '0.45rem 0',
                              borderRadius: '6px',
                              border: playerCount === cnt ? '1.5px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.1)',
                              background: playerCount === cnt ? '#38bdf8' : 'rgba(0, 0, 0, 0.25)',
                              color: playerCount === cnt ? '#000000' : '#cbd5e1',
                              fontWeight: 800,
                              fontSize: '0.82rem',
                              cursor: 'pointer',
                            }}
                          >
                            {cnt}P
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', fontWeight: 700, marginBottom: '0.25rem' }}>
                      PHONE (OPTIONAL)
                    </label>
                    <input
                      type="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="10-digit mobile number"
                      style={{
                        width: '100%',
                        padding: '0.45rem 0.65rem',
                        background: 'rgba(0, 0, 0, 0.3)',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        borderRadius: '6px',
                        color: '#ffffff',
                        fontSize: '0.84rem',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>
              )}

              {/* 6. Action Execution Buttons */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.25rem' }}>
                {activeCandidate ? (
                  activeCandidate.isAvailableNow ? (
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button
                        type="button"
                        onClick={handleStartSessionNow}
                        disabled={submitting}
                        style={{
                          flex: 2,
                          padding: '0.85rem 1rem',
                          borderRadius: '10px',
                          border: 'none',
                          background: 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)',
                          color: '#ffffff',
                          fontWeight: 900,
                          fontSize: '0.95rem',
                          letterSpacing: '0.02em',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                          cursor: 'pointer',
                          boxShadow: '0 4px 16px rgba(34, 197, 94, 0.3)',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        <Play size={16} fill="currentColor" />
                        <span>{submitting ? 'Starting…' : 'START SESSION NOW'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleReserveSlot}
                        disabled={submitting}
                        title="Create reservation instead of immediate play"
                        style={{
                          flex: 1,
                          padding: '0.85rem 0.5rem',
                          borderRadius: '10px',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                          background: 'rgba(255, 255, 255, 0.05)',
                          color: '#cbd5e1',
                          fontWeight: 700,
                          fontSize: '0.8rem',
                          cursor: 'pointer',
                        }}
                      >
                        Book Slot
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handleReserveSlot}
                      disabled={submitting}
                      style={{
                        width: '100%',
                        padding: '0.85rem 1rem',
                        borderRadius: '10px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #38bdf8 0%, #0284c7 100%)',
                        color: '#000000',
                        fontWeight: 900,
                        fontSize: '0.95rem',
                        letterSpacing: '0.02em',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        cursor: 'pointer',
                        boxShadow: '0 4px 16px rgba(56, 189, 248, 0.25)',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <Calendar size={16} />
                      <span>{submitting ? 'Reserving…' : `RESERVE ${activeCandidate.startTimeFormatted} SLOT`}</span>
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    style={{
                      width: '100%',
                      padding: '0.75rem',
                      borderRadius: '10px',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      background: 'rgba(255, 255, 255, 0.04)',
                      color: '#94a3b8',
                      fontWeight: 700,
                      fontSize: '0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Close
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
