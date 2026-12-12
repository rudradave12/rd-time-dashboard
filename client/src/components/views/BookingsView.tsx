import React, { useState, useEffect, useMemo } from 'react';
import { 
  Calendar, 
  Plus, 
  AlertCircle, 
  Play, 
  ExternalLink,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ArrowRightLeft,
  Zap,
  Edit3,
  Printer,
} from 'lucide-react';
import { BookingRecord, PhysicalStationInfo, SOCKET_EVENTS, GameSession } from '@rd-dashboard/shared';
import { 
  fetchAllBookings, 
  fetchSetupsList, 
  fetchActiveSessions,
  startScheduledBookingApi, 
  cancelBookingApi
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { formatClockTime12, formatSlot12, formatDurationHuman } from '../../utils/timeFormat.js';
import { LateStartConflictModal } from '../booking/LateStartConflictModal';
import { RescheduleModal } from '../booking/RescheduleModal';
import { EditBookingModal } from '../booking/EditBookingModal.tsx';
import { TransferModal } from '../session/TransferModal';
import { NextAvailableModal } from '../booking/NextAvailableModal.tsx';
import { printerService } from '../../services/printerService.ts';
import {
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  normalizeBookingFoodSelections,
  selectCanonicalGroupBookingLead,
} from '../../utils/bookingEnhancements.ts';

interface BookingsViewProps {
  onNavigate?: (nav: string, focusedId?: string) => void;
}

interface BookingGroupItem {
  key: string;
  groupId: string | null;
  groupName: string;
  customerPhone?: string;
  totalSetups: number;
  totalPlayers: number;
  bookedSlot: string;
  startTime: string;
  endTime: string;
  status: string;
  tokenNumber?: number;
  tokenDisplay?: string;
  businessDate?: string;
  items: BookingRecord[];
}

function getStatusColor(status: string) {
  switch (status) {
    case 'ACTIVE':    return { bg: 'rgba(143,179,157,0.15)', border: '#8fb39d', text: '#a9c8b2' };
    case 'READY':     return { bg: 'rgba(209,154,109,0.15)', border: '#d19a6d', text: '#e2bd88' };
    case 'SCHEDULED': return { bg: 'rgba(159,181,201,0.12)', border: '#9fb5c9', text: '#d5e1ec' };
    case 'COMPLETED': return { bg: 'rgba(148,163,184,0.1)',  border: '#475569', text: '#94a3b8' };
    case 'CANCELLED': return { bg: 'rgba(209,123,118,0.1)',  border: '#d17b76', text: '#e1a09a' };
    default:          return { bg: 'rgba(255,255,255,0.06)', border: '#334155', text: '#94a3b8' };
  }
}

export const BookingsView: React.FC<BookingsViewProps> = ({ onNavigate }) => {
  const [bookings, setBookings]   = useState<BookingRecord[]>([]);
  const [stations, setStations]   = useState<PhysicalStationInfo[]>([]);
  const [sessions, setSessions]   = useState<GameSession[]>([]);
  const [loading, setLoading]     = useState<boolean>(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [isNextAvailableOpen, setIsNextAvailableOpen] = useState<boolean>(false);

  // Inline expand: stores the currently expanded group key (Accordion)
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // Late Arrival Conflict Modal
  const [conflictModalOpen, setConflictModalOpen]         = useState<boolean>(false);
  const [conflictTargetBooking, setConflictTargetBooking] = useState<BookingRecord | null>(null);
  const [conflictData, setConflictData]                   = useState<any>(null);

  // Reschedule Modal
  const [rescheduleOpen, setRescheduleOpen]       = useState<boolean>(false);
  const [rescheduleBooking, setRescheduleBooking] = useState<BookingRecord | null>(null);
  const [rescheduleBookings, setRescheduleBookings] = useState<BookingRecord[]>([]);

  // Edit Booking Modal (Food, Payment, Customer & Schedule)
  const [editBookingTarget, setEditBookingTarget] = useState<BookingRecord | null>(null);
  const [editRelatedBookings, setEditRelatedBookings] = useState<BookingRecord[] | undefined>(undefined);

  // Transfer Modal
  const [transferSession, setTransferSession] = useState<GameSession | null>(null);
  const [transferBooking, setTransferBooking] = useState<BookingRecord | null>(null);

  // Start All Available state
  const [isStartingAll, setIsStartingAll] = useState<boolean>(false);

  const todayBadgeText = useMemo(() => {
    const now = new Date();
    return now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
  }, []);

  const loadData = (silent = false) => {
    if (!silent) setLoading(true);
    Promise.all([
      fetchAllBookings(statusFilter === 'ALL' ? undefined : statusFilter),
      fetchSetupsList(),
      fetchActiveSessions(),
    ])
      .then(([bList, sList, sessList]) => {
        setBookings(bList);
        setStations(sList);
        setSessions(sessList);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
    const socket = getSocket();
    const handleSync = () => loadData(true);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_STARTED, handleSync);

    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_STARTED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_UPDATED, handleSync);
    return () => {
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_STARTED, handleSync);

      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_STARTED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_UPDATED, handleSync);
    };
  }, [statusFilter]);

  // Group bookings by groupId and apply STRICT OPERATIONAL FILTERING (UPCOMING, READY, ACTIVE)
  const groupedBookings = useMemo(() => {
    const map = new Map<string, BookingGroupItem>();
    
    // Strictly filter operational records: exclude COMPLETED and CANCELLED unless explicitly filtered
    const operational = bookings.filter(b => {
      if (statusFilter === 'ALL') {
        return b.status !== 'COMPLETED' && b.status !== 'CANCELLED';
      }
      return b.status === statusFilter;
    });

    for (const b of operational) {
      const groupKey = b.groupId ? `grp_${b.groupId}` : `single_${b.id}`;
      const fmtSlot = (s: string, e: string) => formatSlot12(s, e);
      if (!map.has(groupKey)) {
        map.set(groupKey, {
          key: groupKey,
          groupId: b.groupId || null,
          groupName: b.groupName || b.customerName,
          customerPhone: b.customerPhone,
          totalSetups: 1,
          totalPlayers: b.playerCount,
          bookedSlot: fmtSlot(b.scheduledStartTime, b.scheduledEndTime),
          startTime: b.scheduledStartTime,
          endTime:   b.scheduledEndTime,
          status: b.status,
          tokenNumber: b.tokenNumber,
          tokenDisplay: b.tokenDisplay,
          businessDate: b.businessDate,
          items: [b],
        });
      } else {
        const ex = map.get(groupKey)!;
        ex.totalSetups  += 1;
        ex.totalPlayers += b.playerCount;
        ex.items.push(b);
        ex.items.sort((x, y) => x.stationName.localeCompare(y.stationName, undefined, { numeric: true }));
        const hasActive    = ex.items.some(i => i.status === 'ACTIVE');
        const allCompleted = ex.items.every(i => i.status === 'COMPLETED');
        const allCancelled = ex.items.every(i => i.status === 'CANCELLED');
        if (hasActive)     ex.status = 'ACTIVE';
        else if (allCompleted) ex.status = 'COMPLETED';
        else if (allCancelled) ex.status = 'CANCELLED';
      }
    }
    return Array.from(map.values()).sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }, [bookings, statusFilter]);

  const activeSummary = useMemo(() => ({
    scheduled: groupedBookings.filter(g => g.status === 'SCHEDULED').length,
    ready:     groupedBookings.filter(g => g.status === 'READY').length,
    active:    groupedBookings.filter(g => g.status === 'ACTIVE').length,
  }), [groupedBookings]);

  // Handlers
  const handleToggleExpand = (key: string) =>
    setExpandedKey(prev => (prev === key ? null : key));

  const openReschedule = (bookingItems: BookingRecord[]) => {
    const movableBookings = bookingItems.filter((item) => (
      item.status !== 'ACTIVE' && item.status !== 'COMPLETED' && item.status !== 'CANCELLED'
    ));
    if (!movableBookings.length) return;
    setRescheduleBooking(movableBookings[0]);
    setRescheduleBookings(movableBookings);
    setRescheduleOpen(true);
  };

  const handleStartTimer = async (
    booking: BookingRecord,
    opts: { overrideConflict?: boolean; adjustedDurationMinutes?: number } = {}
  ) => {
    try {
      await startScheduledBookingApi(booking.id, opts);
      loadData(true);
      if (conflictModalOpen) setConflictModalOpen(false);
    } catch (err: any) {
      if (err.isConflict && err.conflictData) {
        setConflictTargetBooking(booking);
        setConflictData(err.conflictData);
        setConflictModalOpen(true);
      } else {
        alert(err?.message || 'Failed to start booking');
      }
    }
  };

  const handleTransferItem = (item: BookingRecord) => {
    if (item.status === 'ACTIVE' || (item as any)?.actualStartTime) {
      const liveSession = sessions.find(s =>
        (item.sessionId && s.id === item.sessionId) ||
        (s.stationId === item.stationId && ['active', 'paused'].includes(s.status))
      );
      if (liveSession) {
        setTransferSession(liveSession);
        return;
      }
    }
    setTransferBooking(item);
  };

  const handleStartAllAvailable = async (items: BookingRecord[]) => {
    const toStart = items.filter(
      item => item.status !== 'ACTIVE' && item.status !== 'COMPLETED' && item.status !== 'CANCELLED' && !(item as any)?.actualStartTime
    );
    if (toStart.length === 0) return;

    setIsStartingAll(true);
    let firstConflictBooking: BookingRecord | null = null;
    let firstConflictData: any = null;
    const errors: string[] = [];
    let startedCount = 0;

    try {
      for (const booking of toStart) {
        try {
          await startScheduledBookingApi(booking.id);
          startedCount++;
        } catch (err: any) {
          if (err.isConflict && err.conflictData) {
            if (!firstConflictBooking) {
              firstConflictBooking = booking;
              firstConflictData = err.conflictData;
            }
          } else {
            errors.push(`${booking.stationName}: ${err?.message || 'Failed to start'}`);
          }
        }
      }
    } finally {
      setIsStartingAll(false);
      loadData(true);

      if (firstConflictBooking && firstConflictData) {
        setConflictTargetBooking(firstConflictBooking);
        setConflictData(firstConflictData);
        setConflictModalOpen(true);
      } else if (errors.length > 0) {
        alert(
          startedCount > 0
            ? `Started ${startedCount} setup(s). The following could not start:\n` + errors.join('\n')
            : errors.join('\n')
        );
      }
    }
  };

  // Cancel Confirmation Modal State
  const [cancelTarget, setCancelTarget] = useState<{
    id?: string;
    ids?: string[];
    title: string;
    setupName: string;
    slot: string;
    isGroup?: boolean;
  } | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  const confirmCancelBooking = async () => {
    if (!cancelTarget) return;
    setIsCancelling(true);
    try {
      if (cancelTarget.ids && cancelTarget.ids.length > 0) {
        for (const id of cancelTarget.ids) {
          await cancelBookingApi(id);
        }
      } else if (cancelTarget.id) {
        await cancelBookingApi(cancelTarget.id);
      }
      setCancelTarget(null);
      setExpandedKey(null);
      await loadData(true);
    } catch (err: any) {
      alert(err?.message || 'Failed to cancel booking');
    } finally {
      setIsCancelling(false);
    }
  };

  const fmtTime = (iso?: string) => formatClockTime12(iso);

  return (
    <div className="bookings-page">

      {/* Top Action Bar */}
      <section className="bookings-hero">
        <div className="bookings-hero-copy">
          <span className="bookings-eyebrow">TODAY'S RESERVATION DESK</span>
          <div className="bookings-title-row">
            <div className="bookings-title-icon"><Calendar size={21} /></div>
            <h1>Advance bookings</h1>
            <span className="bookings-date-pill">{todayBadgeText}</span>
          </div>
          <p>Reserve the right setup, start on time, and manage each guest group from one clear operational queue.</p>
          <div className="bookings-summary-inline">
          {activeSummary.ready > 0 && (
            <span className="bookings-summary-chip is-ready">
              {activeSummary.ready} ready to start
            </span>
          )}
          {activeSummary.scheduled > 0 && (
            <span className="bookings-summary-chip">
              {activeSummary.scheduled} upcoming
            </span>
          )}
          {activeSummary.active > 0 && (
            <span className="bookings-summary-chip is-active">
              {activeSummary.active} in play
            </span>
          )}
        </div>
        </div>

        <div className="bookings-hero-actions">
          <div className="bookings-filter-set" role="tablist" aria-label="Filter advance bookings">
            {['ALL','SCHEDULED','READY','ACTIVE'].map(f => (
              <button key={f}
                type="button"
                role="tab"
                aria-selected={statusFilter === f}
                className={'bookings-filter ' + (statusFilter === f ? 'is-active' : '')}
                onClick={() => { setStatusFilter(f); setExpandedKey(null); }}
              >{f}</button>
            ))}
          </div>

          <button
            id="btn-next-available-bookings"
            type="button"
            className="btn btn-secondary bookings-next-available-btn"
            onClick={() => setIsNextAvailableOpen(true)}
            title="Find Next Available Slot Instantly (Quick Booking Mode)"
          >
            <Zap size={15} />
            <span>Next Available</span>
          </button>

          <button id="btn-new-advance-booking" type="button" className="btn btn-action-primary bookings-new-button"
            onClick={() => onNavigate && onNavigate('new-booking')}
          >
            <Plus size={16} /><span>New Booking</span>
          </button>
        </div>
      </section>

      {/* Booking Table with Inline Accordion Expand */}
      {loading && groupedBookings.length === 0 ? (
        <div className="bookings-loading railway-board-card" style={{ display: 'flex', alignItems: 'center',
          justifyContent: 'center', gap: '0.65rem', padding: '3rem', color: 'var(--text-muted)' }}>
          <RefreshCw size={18} />
          <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Loading bookings…</span>
        </div>
      ) : groupedBookings.length === 0 ? (
        <div className="bookings-empty railway-board-card" style={{ display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', padding: '4rem 2rem', textAlign: 'center',
          border: '1px dashed var(--border-subtle)' }}>
          <Calendar size={40} color="var(--text-muted)" style={{ marginBottom: '1rem', opacity: 0.5 }} />
          <h3 style={{ margin: '0 0 0.5rem', fontWeight: 800, fontSize: '1.2rem', color: '#fff' }}>
            NO ADVANCE BOOKINGS
          </h3>
          <p style={{ margin: '0 0 1.5rem', color: 'var(--text-muted)', fontSize: '0.85rem', maxWidth: '400px' }}>
            No operational reservations for today. Create the first booking when a guest calls or arrives.
          </p>
          <button
            type="button"
            className="btn btn-action-primary"
            onClick={() => onNavigate && onNavigate('new-booking')}
          >
            <Plus size={16} /> Create advance booking
          </button>
        </div>
      ) : (
        <div className="bookings-board railway-board-card">
          {/* Table Header */}
          <div className="bookings-board-header railway-header-row" style={{
            gridTemplateColumns: '150px 1.8fr 1.6fr 80px 110px 30px', gap: '0.65rem',
            padding: '0.6rem 1.25rem',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.06em', color: 'var(--text-muted)',
          }}>
            <span>TIME</span>
            <span>GROUP / CUSTOMER</span>
            <span>SETUP(S)</span>
            <span style={{ textAlign: 'center' }}>PLAYERS</span>
            <span style={{ textAlign: 'center' }}>STATUS</span>
            <span />
          </div>

          {/* Rows */}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {groupedBookings.map((g) => {
              const isExpanded = expandedKey === g.key;
              const sc = getStatusColor(g.status);
              const isGroup = g.totalSetups > 1;
              const singleItem = g.items[0];
              const setupsLabel = g.items.map(i => i.stationName).join(' • ');
              const movableGroupItems = g.items.filter((item) => (
                item.status !== 'ACTIVE' && item.status !== 'COMPLETED' && item.status !== 'CANCELLED'
              ));
              const unstartedGroupItems = g.items.filter((item) => (
                item.status !== 'ACTIVE' && item.status !== 'COMPLETED' && item.status !== 'CANCELLED' && !(item as any)?.actualStartTime
              ));

              return (
                <React.Fragment key={g.key}>
                  {/* Summary Row (Clicking toggles accordion) */}
                  <div
                    id={`booking-row-${g.key}`}
                    className={'bookings-board-row railway-session-row ' + (isExpanded ? 'is-expanded' : '')}
                    onClick={() => handleToggleExpand(g.key)}
                    style={{
                      borderBottom: isExpanded ? 'none' : '1px solid var(--border-subtle)',
                      cursor: 'pointer',
                      background: isExpanded ? 'rgba(56,189,248,0.06)' : 'transparent',
                      borderLeft: isExpanded ? '4px solid var(--accent-cyan)' : '4px solid transparent',
                      transition: 'background 0.15s ease',
                    }}
                  >
                    {/* Desktop View (hidden on handsets via CSS) */}
                    <div
                      className="bookings-desktop-cells"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '150px 1.8fr 1.6fr 80px 110px 30px',
                        gap: '0.65rem',
                        alignItems: 'center',
                        width: '100%',
                        padding: '0.85rem 1.25rem',
                      }}
                    >
                      {/* 1. TIME */}
                      <div>
                        <span style={{ fontWeight: 700, fontSize: '0.85rem', color: '#fff', fontFamily: 'monospace' }}>
                          {g.bookedSlot}
                        </span>
                      </div>

                      {/* 2. GROUP / CUSTOMER */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden' }}>
                          <span style={{ fontWeight: 800, fontSize: '0.92rem', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {g.groupName}
                          </span>
                          {g.tokenDisplay && (
                            <span style={{
                              fontSize: '0.68rem',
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
                              {g.tokenDisplay}
                            </span>
                          )}
                          {isGroup && (
                            <span style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--accent-purple)', background: 'rgba(169, 176, 199, 0.15)', padding: '0.1rem 0.35rem', borderRadius: '3px', flexShrink: 0 }}>
                              GROUP
                            </span>
                          )}
                        </div>
                      </div>

                      {/* 3. SETUP(S) */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                        <span style={{ fontWeight: 700, fontSize: '0.82rem', color: isGroup ? 'var(--accent-purple)' : 'var(--text-primary)' }}>
                          {isGroup ? `${g.totalSetups} Setups` : (singleItem?.stationName ?? '—')}
                        </span>
                        {isGroup && (
                          <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {setupsLabel}
                          </span>
                        )}
                      </div>

                      {/* 4. PLAYERS */}
                      <div style={{ textAlign: 'center' }}>
                        <span className="player-pill" style={{ fontSize: '0.75rem' }}>{g.totalPlayers}P</span>
                      </div>

                      {/* 5. STATUS */}
                      <div style={{ textAlign: 'center' }}>
                        <span style={{
                          display: 'inline-block', padding: '0.2rem 0.5rem', borderRadius: '5px',
                          fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.05em',
                          background: sc.bg, border: `1px solid ${sc.border}`, color: sc.text,
                        }}>
                          {g.status}
                        </span>
                      </div>

                      {/* 6. Toggle chevron */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {isExpanded
                          ? <ChevronUp size={16} color="var(--accent-cyan)" />
                          : <ChevronDown size={16} color="var(--text-muted)" />}
                      </div>
                    </div>

                    {/* Mobile Card Summary (visible on handsets via CSS) */}
                    <div className="bookings-mobile-summary">
                      {/* Row 1: Time slot + Status pill */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                        <span style={{ fontWeight: 800, fontSize: '0.86rem', color: '#fff', fontFamily: 'monospace' }}>
                          {g.bookedSlot}
                        </span>
                        <span style={{
                          display: 'inline-block', padding: '0.18rem 0.45rem', borderRadius: '4px',
                          fontSize: '0.64rem', fontWeight: 800, letterSpacing: '0.04em',
                          background: sc.bg, border: `1px solid ${sc.border}`, color: sc.text,
                        }}>
                          {g.status}
                        </span>
                      </div>

                      {/* Row 2: Customer Name + Phone + Group Tag + Chevron */}
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', width: '100%', gap: '0.5rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem', minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: '0.96rem', fontWeight: 800, color: '#fff', lineHeight: 1.25 }}>
                              {g.groupName}
                            </strong>
                            {g.tokenDisplay && (
                              <span style={{
                                fontSize: '0.68rem',
                                fontWeight: 700,
                                letterSpacing: '0.03em',
                                color: '#38bdf8',
                                background: 'rgba(56, 189, 248, 0.12)',
                                border: '1px solid rgba(56, 189, 248, 0.25)',
                                padding: '1px 5px',
                                borderRadius: '3px',
                                flexShrink: 0
                              }}>
                                {g.tokenDisplay}
                              </span>
                            )}
                            {isGroup && (
                              <span style={{ fontSize: '0.62rem', fontWeight: 800, color: 'var(--accent-purple)', background: 'rgba(169, 176, 199, 0.15)', padding: '0.1rem 0.35rem', borderRadius: '3px', flexShrink: 0 }}>
                                GROUP
                              </span>
                            )}
                          </div>
                          {g.customerPhone && (
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'monospace', fontWeight: 600 }}>
                              {g.customerPhone}
                            </span>
                          )}
                        </div>
                        <div style={{ color: isExpanded ? 'var(--accent-cyan)' : 'var(--text-muted)', flexShrink: 0, marginTop: '2px' }}>
                          {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                      </div>

                      {/* Row 3: Setup Count + Players & Clean multi-line wrapping setup badges */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', width: '100%', paddingTop: '0.1rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                          <span style={{ fontSize: '0.82rem', color: isGroup ? 'var(--accent-purple)' : 'var(--accent-cyan)', fontWeight: 800 }}>
                            {isGroup ? `${g.totalSetups} Setups` : (singleItem?.stationName ?? '—')}
                          </span>
                          <span className="player-pill" style={{ fontSize: '0.72rem', flexShrink: 0 }}>
                            {g.totalPlayers}P
                          </span>
                        </div>
                        {isGroup && (
                          <div style={{
                            fontSize: '0.76rem',
                            color: 'var(--text-secondary)',
                            fontWeight: 600,
                            lineHeight: 1.4,
                            wordBreak: 'normal',
                            overflowWrap: 'break-word',
                          }}>
                            {setupsLabel}
                          </div>
                        )}
                      </div>

                      {/* Row 4: Expand / Collapse hint */}
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '0.4rem', marginTop: '0.1rem' }}>
                        <span>{isExpanded ? 'Tap to collapse' : 'Tap to view setups & manage'}</span>
                        <span style={{ color: 'var(--accent-cyan)', fontWeight: 700 }}>{isExpanded ? '▲' : '▼'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Inline Expanded Panel (NO close/X button, toggled via row click) */}
                  {isExpanded && (
                    <div className="bookings-expanded-panel" style={{
                      background: 'rgba(15,23,42,0.75)',
                      borderLeft: '4px solid var(--accent-cyan)',
                      borderBottom: '1px solid var(--border-subtle)',
                      padding: '1.25rem 1.5rem',
                    }}>
                      {!isGroup ? (
                        /* SINGLE BOOKING EXPANDED VIEW: Clean vertical label/value hierarchy + action buttons */
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
                            <span style={{ fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.08em', color: 'var(--accent-cyan)' }}>
                              SINGLE RESERVATION DETAILS
                            </span>
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              Tap row above to collapse
                            </span>
                          </div>

                          <div className="bookings-single-detail-grid" style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                            gap: '0.85rem',
                            background: 'var(--bg-primary)',
                            padding: '1rem 1.25rem',
                            borderRadius: '8px',
                            border: '1px solid var(--border-subtle)',
                            marginBottom: '1rem',
                          }}>
                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>BOOKED SLOT</div>
                              <div style={{ fontSize: '0.92rem', fontWeight: 800, color: 'var(--accent-cyan)', fontFamily: 'monospace', marginTop: '0.25rem' }}>
                                {g.bookedSlot}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>ACTUAL START</div>
                              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: (singleItem?.status === 'ACTIVE' || (singleItem as any)?.actualStartTime) ? '#a9c8b2' : 'var(--text-secondary)', marginTop: '0.25rem' }}>
                                {((singleItem as any)?.actualStartTime ? fmtTime((singleItem as any).actualStartTime) : (singleItem?.status === 'ACTIVE' ? 'Started (Live)' : 'Not started'))}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>CUSTOMER / GROUP</div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '0.25rem' }}>
                                <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#fff' }}>
                                  {g.groupName}
                                </span>
                                {g.tokenDisplay && (
                                  <span style={{
                                    fontSize: '0.68rem',
                                    fontWeight: 700,
                                    color: '#38bdf8',
                                    background: 'rgba(56, 189, 248, 0.12)',
                                    border: '1px solid rgba(56, 189, 248, 0.25)',
                                    padding: '1px 5px',
                                    borderRadius: '3px',
                                  }}>
                                    {g.tokenDisplay}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>PHONE</div>
                              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                                {g.customerPhone || '—'}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>SETUP</div>
                              <div style={{ fontSize: '0.92rem', fontWeight: 800, color: 'var(--accent-purple)', marginTop: '0.25rem' }}>
                                {singleItem?.stationName}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>PLAYERS</div>
                              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: '#fff', marginTop: '0.25rem' }}>
                                {singleItem?.playerCount}P
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>START METHOD</div>
                              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: (singleItem as any)?.startMethod === 'AUTO' ? '#d19a6d' : 'var(--text-secondary)', marginTop: '0.25rem' }}>
                                {(singleItem?.status === 'ACTIVE' || (singleItem as any)?.actualStartTime) ? ((singleItem as any)?.startMethod === 'AUTO' ? 'AUTO START' : 'MANUAL') : 'Manual'}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>MODE</div>
                              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                                FIXED ({formatDurationHuman(singleItem?.durationMinutes || 60)})
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>STATUS</div>
                              <div style={{ marginTop: '0.25rem' }}>
                                <span style={{
                                  display: 'inline-block',
                                  padding: '0.18rem 0.55rem',
                                  borderRadius: '4px',
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  background: sc.bg,
                                  border: `1px solid ${sc.border}`,
                                  color: sc.text,
                                }}>
                                  {singleItem?.status || g.status}
                                </span>
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>PAYMENT STATUS</div>
                              <div style={{ marginTop: '0.25rem', fontSize: '0.88rem', fontWeight: 800, color: singleItem?.paymentStatus === 'PAID' ? '#9ebca8' : '#d19a6d' }}>
                                {formatBookingPaymentStatusLabel(singleItem?.paymentStatus)}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>AMOUNT RECEIVED</div>
                              <div style={{ marginTop: '0.25rem', fontSize: '0.88rem', fontWeight: 800, color: '#fff' }}>
                                {formatBookingAmountDisplay(singleItem?.paidAmountInr)}
                              </div>
                            </div>
                          </div>

                          {singleItem && normalizeBookingFoodSelections(singleItem.foodItems).length > 0 && (
                            <div className="bookings-food-card" style={{ marginBottom: '1rem' }}>
                              <div className="bookings-food-card-title">FOOD ORDER (QUANTITY ONLY)</div>
                              <table className="booking-food-summary-table" aria-label="Booked food items">
                                <thead>
                                  <tr>
                                    <th>Food item</th>
                                    <th className="is-qty">Quantity</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {normalizeBookingFoodSelections(singleItem.foodItems).map((item) => (
                                    <tr key={item.itemId}>
                                      <td>{item.name}</td>
                                      <td className="is-qty">{item.quantity}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}

                          {/* Action Buttons for Single Booking */}
                          {singleItem && (
                            <div className="bookings-single-actions-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', marginTop: '0.5rem' }}>
                              <div className="bookings-single-actions-primary" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                {!(singleItem as any)?.actualStartTime && singleItem.status !== 'ACTIVE' && singleItem.status !== 'COMPLETED' && singleItem.status !== 'CANCELLED' && (
                                  <>
                                    <button
                                      id={`btn-start-booking-${singleItem.id}`}
                                      type="button"
                                      className="btn btn-action-primary bookings-btn-start"
                                      style={{
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem',
                                        fontSize: '0.82rem', fontWeight: 800,
                                        background: 'var(--accent-green)', color: '#000', padding: '0.5rem 1.15rem',
                                        minHeight: '40px', flex: '1 1 auto',
                                      }}
                                      onClick={e => { e.stopPropagation(); handleStartTimer(singleItem); }}
                                    >
                                      <Play size={14} fill="#000" />
                                      <span>START TIMER</span>
                                    </button>

                                    <button
                                      id={`btn-edit-booking-${singleItem.id}`}
                                      type="button"
                                      className="btn btn-secondary"
                                      style={{
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                                        fontSize: '0.8rem', fontWeight: 700, padding: '0.5rem 1rem', minHeight: '40px', flex: '1 1 auto',
                                      }}
                                      onClick={e => {
                                        e.stopPropagation();
                                        setEditRelatedBookings(undefined);
                                        setEditBookingTarget(singleItem);
                                      }}
                                    >
                                      <Edit3 size={14} />
                                      <span>EDIT</span>
                                    </button>

                                    <button
                                      id={`btn-transfer-booking-${singleItem.id}`}
                                      type="button"
                                      className="btn btn-secondary bookings-btn-transfer"
                                      style={{
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                                        fontSize: '0.8rem',
                                        fontWeight: 700,
                                        padding: '0.5rem 1rem',
                                        color: 'var(--accent-purple, #a78bfa)',
                                        borderColor: 'rgba(167, 139, 250, 0.3)',
                                        minHeight: '40px', flex: '1 1 auto',
                                      }}
                                      onClick={e => {
                                        e.stopPropagation();
                                        setTransferBooking(singleItem);
                                      }}
                                    >
                                      <ArrowRightLeft size={14} />
                                      <span>TRANSFER</span>
                                    </button>

                                    <button
                                      type="button"
                                      className="btn btn-secondary"
                                      style={{ fontSize: '0.8rem', fontWeight: 700, padding: '0.5rem 1rem', minHeight: '40px', flex: '1 1 auto' }}
                                      onClick={e => { e.stopPropagation(); openReschedule([singleItem]); }}
                                    >
                                      RESCHEDULE
                                    </button>
                                  </>
                                )}

                                <button
                                  id={`btn-print-booking-${singleItem.id}`}
                                  type="button"
                                  className="btn btn-secondary"
                                  style={{
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                                    fontSize: '0.8rem', fontWeight: 700, padding: '0.5rem 1rem', minHeight: '40px', flex: '0 1 auto',
                                  }}
                                  onClick={e => {
                                    e.stopPropagation();
                                    void printerService.printBookingTicket(singleItem);
                                  }}
                                >
                                  <Printer size={14} />
                                  <span>PRINT</span>
                                </button>

                                {(singleItem.status === 'ACTIVE' || Boolean((singleItem as any)?.actualStartTime)) && (
                                  <>
                                    <button
                                      id={`btn-transfer-booking-${singleItem.id}`}
                                      type="button"
                                      className="btn btn-secondary"
                                      style={{
                                        fontSize: '0.8rem',
                                        padding: '0.5rem 1.1rem',
                                        color: 'var(--accent-purple, #a78bfa)',
                                        borderColor: 'rgba(167, 139, 250, 0.3)',
                                        minHeight: '40px', flex: '1 1 auto',
                                      }}
                                      onClick={e => { e.stopPropagation(); handleTransferItem(singleItem); }}
                                    >
                                      <span>TRANSFER</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-secondary"
                                      style={{
                                        display: 'flex', alignItems: 'center', gap: '0.45rem',
                                        fontSize: '0.8rem', color: 'var(--accent-cyan)', padding: '0.5rem 1.1rem',
                                        minHeight: '40px', flex: '1 1 auto',
                                      }}
                                      onClick={e => { e.stopPropagation(); onNavigate && onNavigate('sessions'); }}
                                    >
                                      <ExternalLink size={14} />
                                      <span>Manage in Active Sessions →</span>
                                    </button>
                                  </>
                                )}
                              </div>

                              {singleItem.status !== 'ACTIVE' && singleItem.status !== 'COMPLETED' && singleItem.status !== 'CANCELLED' && (
                                <div className="bookings-single-actions-secondary" style={{ width: '100%' }}>
                                  <button
                                    type="button"
                                    className="btn btn-secondary"
                                    style={{
                                      fontSize: '0.8rem', fontWeight: 700, padding: '0.5rem 1rem',
                                      color: '#e1a09a', borderColor: 'rgba(209, 123, 118, 0.3)',
                                      width: '100%', minHeight: '38px',
                                    }}
                                    id={`btn-cancel-booking-${singleItem.id}`}
                                    onClick={e => {
                                      e.stopPropagation();
                                      setCancelTarget({
                                        id: singleItem.id,
                                        title: g.groupName,
                                        setupName: singleItem.stationName,
                                        slot: g.bookedSlot
                                      });
                                    }}
                                  >
                                    CANCEL
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        /* GROUP BOOKINGS EXPANDED VIEW: Preferred clean hierarchy with individual setup cards */
                        <div>
                          <div className="bookings-group-allocations-header" style={{ marginBottom: '1rem' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                              <span style={{ fontSize: '0.75rem', fontWeight: 800, letterSpacing: '0.08em', color: 'var(--accent-purple)' }}>
                                GROUP ALLOCATIONS
                              </span>
                              <div style={{ fontSize: '0.88rem', color: '#fff', fontWeight: 700 }}>
                                {g.totalSetups} setup{g.totalSetups > 1 ? 's' : ''} · {g.totalPlayers} total player{g.totalPlayers > 1 ? 's' : ''}
                              </div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--accent-cyan)', fontFamily: 'monospace', fontWeight: 700 }}>
                                {g.bookedSlot}
                              </div>
                            </div>
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              [Tap row above to collapse]
                            </span>
                          </div>

                          {/* Child Setups listed vertically one by one */}
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginBottom: '1rem' }}>
                            {g.items.map((item, idx) => {
                              const itemStarted = item.status === 'ACTIVE' || Boolean((item as any)?.actualStartTime);
                              const itemCancelled = item.status === 'CANCELLED';
                              const itemCompleted = item.status === 'COMPLETED';
                              const itemSc = getStatusColor(item.status);

                              return (
                                <div
                                  key={item.id}
                                  className="bookings-group-item"
                                  style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    padding: '0.85rem 1rem',
                                    background: 'var(--bg-primary)',
                                    border: itemStarted ? '1px solid rgba(16,185,129,0.4)' : '1px solid var(--border-subtle)',
                                    borderRadius: '8px',
                                    gap: '0.65rem',
                                  }}
                                >
                                  {/* Line 1: [01] 32 C PS4    1P */}
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                      <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                        [{String(idx + 1).padStart(2, '0')}]
                                      </span>
                                      <strong style={{ fontWeight: 800, fontSize: '0.96rem', color: '#fff' }}>
                                        {item.stationName}
                                      </strong>
                                    </div>
                                    <span className="player-pill" style={{ fontSize: '0.74rem', flexShrink: 0 }}>
                                      {item.playerCount}P
                                    </span>
                                  </div>

                                  {/* Line 2: Slot • Mode • Status */}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: '0.82rem', color: 'var(--accent-cyan)', fontFamily: 'monospace', fontWeight: 700 }}>
                                      {formatSlot12(item.scheduledStartTime, item.scheduledEndTime)}
                                    </span>
                                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                                      FIXED ({formatDurationHuman(item.durationMinutes)})
                                    </span>
                                    <span style={{
                                      padding: '0.15rem 0.5rem', borderRadius: '4px',
                                      fontSize: '0.68rem', fontWeight: 800,
                                      background: itemSc.bg, border: `1px solid ${itemSc.border}`, color: itemSc.text,
                                    }}>
                                      {item.status}
                                    </span>
                                  </div>

                                  {/* Line 3: Action Controls for this child station [ START TIMER ] [ TRANSFER ] [ CANCEL ] */}
                                  <div className="bookings-child-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', paddingTop: '0.2rem' }}>
                                    {!itemStarted && !itemCancelled && !itemCompleted && (
                                      <>
                                        <button
                                          id={`btn-start-booking-${item.id}`}
                                          type="button"
                                          className="btn btn-action-primary bookings-btn-start"
                                          style={{
                                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                                            fontSize: '0.78rem', fontWeight: 800,
                                            background: 'var(--accent-green)', color: '#000', padding: '0.45rem 0.9rem',
                                            minHeight: '38px',
                                          }}
                                          onClick={e => { e.stopPropagation(); handleStartTimer(item); }}
                                        >
                                          <Play size={12} fill="#000" />
                                          <span>START TIMER</span>
                                        </button>

                                        <button
                                          id={`btn-transfer-booking-${item.id}`}
                                          type="button"
                                          className="btn btn-secondary bookings-btn-transfer"
                                          style={{
                                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.3rem',
                                            fontSize: '0.75rem', fontWeight: 700,
                                            padding: '0.45rem 0.85rem',
                                            color: 'var(--accent-purple, #a78bfa)',
                                            borderColor: 'rgba(167, 139, 250, 0.3)',
                                            minHeight: '38px',
                                          }}
                                          onClick={e => {
                                            e.stopPropagation();
                                            setTransferBooking(item);
                                          }}
                                        >
                                          <ArrowRightLeft size={12} />
                                          <span>TRANSFER</span>
                                        </button>

                                        <button
                                          id={`btn-cancel-booking-${item.id}`}
                                          type="button"
                                          className="btn btn-secondary"
                                          style={{
                                            fontSize: '0.75rem', fontWeight: 700,
                                            padding: '0.45rem 0.85rem',
                                            color: '#e1a09a',
                                            borderColor: 'rgba(209, 123, 118, 0.3)',
                                            minHeight: '38px'
                                          }}
                                          onClick={e => {
                                            e.stopPropagation();
                                            setCancelTarget({
                                              id: item.id,
                                              title: `${g.groupName} — ${item.stationName}`,
                                              setupName: item.stationName,
                                              slot: formatSlot12(item.scheduledStartTime, item.scheduledEndTime)
                                            });
                                          }}
                                        >
                                          CANCEL
                                        </button>
                                      </>
                                    )}
                                    {itemStarted && (
                                      <>
                                        <button
                                          id={`btn-transfer-booking-${item.id}`}
                                          type="button"
                                          className="btn btn-secondary"
                                          style={{
                                            fontSize: '0.75rem', padding: '0.45rem 0.85rem',
                                            color: 'var(--accent-purple, #a78bfa)', borderColor: 'rgba(167, 139, 250, 0.3)',
                                            minHeight: '38px'
                                          }}
                                          onClick={e => { e.stopPropagation(); handleTransferItem(item); }}
                                        >
                                          TRANSFER
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn-secondary"
                                          style={{ fontSize: '0.75rem', padding: '0.45rem 0.85rem', color: 'var(--accent-cyan)', minHeight: '38px' }}
                                          onClick={e => { e.stopPropagation(); onNavigate && onNavigate('sessions'); }}
                                        >
                                          Manage Session →
                                        </button>
                                      </>
                                    )}
                                    {itemCancelled && (
                                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Cancelled</span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {/* Group-Level Food & Payment Summary */}
                          {(() => {
                            const groupLead = selectCanonicalGroupBookingLead(g.items);
                            const groupFood = normalizeBookingFoodSelections(groupLead?.foodItems);
                            return (
                              <div className="bookings-group-enhancements" style={{ marginBottom: '0.75rem' }}>
                                <div className="bookings-group-payment-strip">
                                  <div>
                                    <span style={{ color: 'var(--text-muted)' }}>Payment Status: </span>
                                    <strong style={{ color: groupLead?.paymentStatus === 'PAID' ? '#9ebca8' : '#d19a6d' }}>
                                      {formatBookingPaymentStatusLabel(groupLead?.paymentStatus)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span style={{ color: 'var(--text-muted)' }}>Amount Received: </span>
                                    <strong style={{ color: '#fff' }}>
                                      {formatBookingAmountDisplay(groupLead?.paidAmountInr)}
                                    </strong>
                                  </div>
                                </div>
                                {groupFood.length > 0 && (
                                  <div className="bookings-food-card" style={{ marginTop: '0.55rem' }}>
                                    <div className="bookings-food-card-title">FOOD ORDER (QUANTITY ONLY)</div>
                                    <table className="booking-food-summary-table" aria-label="Group food selections">
                                      <thead>
                                        <tr>
                                          <th>Food item</th>
                                          <th className="is-qty">Quantity</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {groupFood.map((item) => (
                                          <tr key={item.itemId}>
                                            <td>{item.name}</td>
                                            <td className="is-qty">{item.quantity}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {/* Group-Level Details & Actions */}
                          <div className="bookings-group-footer" style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '0.85rem 1rem',
                            background: 'var(--bg-card)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: '6px',
                            flexWrap: 'wrap',
                            gap: '1rem',
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
                              <div><span style={{ color: 'var(--text-muted)' }}>Group: </span><strong style={{ color: '#fff' }}>{g.groupName}</strong></div>
                              {g.tokenDisplay && <div><span style={{ color: 'var(--text-muted)' }}>Token: </span><strong style={{ color: '#38bdf8' }}>{g.tokenDisplay}</strong></div>}
                              <div><span style={{ color: 'var(--text-muted)' }}>Phone: </span><strong style={{ color: 'var(--text-secondary)' }}>{g.customerPhone || '—'}</strong></div>
                              <div><span style={{ color: 'var(--text-muted)' }}>Slot: </span><strong style={{ color: 'var(--accent-cyan)', fontFamily: 'monospace' }}>{g.bookedSlot}</strong></div>
                              <div><span style={{ color: 'var(--text-muted)' }}>Total: </span><strong style={{ color: '#fff' }}>{g.totalSetups} Setups ({g.totalPlayers} Players)</strong></div>
                            </div>

                            <div className="bookings-group-footer-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                              {unstartedGroupItems.length > 0 && (
                                <button
                                  id={`btn-start-all-group-${g.groupName.replace(/\s+/g, '-').toLowerCase()}`}
                                  type="button"
                                  className="btn btn-action-primary"
                                  disabled={isStartingAll}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.4rem',
                                    fontSize: '0.75rem',
                                    fontWeight: 800,
                                    background: 'var(--accent-green)',
                                    color: '#000',
                                    padding: '0.4rem 0.85rem',
                                  }}
                                  onClick={e => {
                                    e.stopPropagation();
                                    handleStartAllAvailable(unstartedGroupItems);
                                  }}
                                >
                                  <Play size={12} fill="#000" />
                                  <span>{isStartingAll ? 'Starting...' : 'Start All Available'}</span>
                                </button>
                              )}
                              {movableGroupItems.length > 0 && (
                                <button
                                  type="button"
                                  className="btn btn-secondary"
                                  style={{ fontSize: '0.75rem', padding: '0.4rem 0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                                  onClick={e => {
                                    e.stopPropagation();
                                    setEditRelatedBookings(movableGroupItems);
                                    setEditBookingTarget(movableGroupItems[0]);
                                  }}
                                >
                                  <Edit3 size={12} />
                                  <span>Edit Details</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-secondary"
                                style={{ fontSize: '0.75rem', padding: '0.4rem 0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                                onClick={e => {
                                  e.stopPropagation();
                                  void printerService.printBookingTicket(g.items);
                                }}
                              >
                                <Printer size={12} />
                                <span>Print</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary"
                                style={{
                                  fontSize: '0.75rem',
                                  padding: '0.4rem 0.8rem',
                                  opacity: movableGroupItems.length ? 1 : 0.48,
                                  cursor: movableGroupItems.length ? 'pointer' : 'not-allowed',
                                }}
                                disabled={movableGroupItems.length === 0}
                                title={movableGroupItems.length ? 'Reschedule all movable linked setups together' : 'This group has no movable bookings'}
                                onClick={e => {
                                  e.stopPropagation();
                                  openReschedule(movableGroupItems);
                                }}
                              >
                                Reschedule Group
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary"
                                style={{ fontSize: '0.75rem', padding: '0.4rem 0.8rem', color: '#e1a09a' }}
                                id={`btn-cancel-group-${g.groupName.replace(/\s+/g, '-').toLowerCase()}`}
                                onClick={e => {
                                  e.stopPropagation();
                                  const activeChildIds = g.items
                                    .filter(i => i.status !== 'ACTIVE' && i.status !== 'COMPLETED' && i.status !== 'CANCELLED')
                                    .map(i => i.id);
                                  if (activeChildIds.length > 0) {
                                    setCancelTarget({
                                      ids: activeChildIds,
                                      title: g.groupName,
                                      setupName: `${activeChildIds.length} Setups (${g.items.map(i => i.stationName).join(', ')})`,
                                      slot: g.bookedSlot,
                                      isGroup: true
                                    });
                                  }
                                }}
                              >
                                Cancel Group
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      )}





      {/* Dedicated Cancel Booking Confirmation Modal */}
      {cancelTarget && (
        <div
          id="cancel-booking-modal"
          className="modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '1rem',
          }}
          onClick={() => !isCancelling && setCancelTarget(null)}
        >
          <div
            className="modal-content"
            style={{
              background: 'var(--bg-card)',
              border: '1px solid rgba(209, 123, 118, 0.4)',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.6), 0 0 30px rgba(209, 123, 118, 0.12)',
              borderRadius: '12px',
              width: '100%',
              maxWidth: '440px',
              padding: '1.75rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1.25rem',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.9rem' }}>
              <div style={{
                width: '42px',
                height: '42px',
                borderRadius: '10px',
                background: 'rgba(209, 123, 118, 0.15)',
                border: '1px solid rgba(209, 123, 118, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}>
                <AlertCircle size={22} color="#e1a09a" />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#fff', letterSpacing: '-0.01em' }}>
                  CANCEL BOOKING?
                </h2>
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#e5b4af', fontWeight: 500 }}>
                  This will release the reserved setup.
                </p>
              </div>
            </div>

            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '8px',
              padding: '0.85rem 1rem',
              fontSize: '0.82rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.45rem',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-muted)' }}>Customer / Group:</span>
                <strong style={{ color: '#fff' }}>{cancelTarget.title}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-muted)' }}>Setup:</span>
                <strong style={{ color: 'var(--accent-purple)' }}>{cancelTarget.setupName}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-muted)' }}>Time Slot:</span>
                <strong style={{ color: 'var(--accent-cyan)', fontFamily: 'monospace' }}>{cancelTarget.slot}</strong>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '0.25rem' }}>
              <button
                id="btn-keep-booking"
                type="button"
                className="btn btn-secondary"
                disabled={isCancelling}
                onClick={() => setCancelTarget(null)}
                style={{ padding: '0.6rem 1.1rem', fontWeight: 700, fontSize: '0.82rem' }}
              >
                KEEP BOOKING
              </button>
              <button
                id="btn-confirm-cancel-booking"
                type="button"
                className="btn btn-danger"
                disabled={isCancelling}
                onClick={confirmCancelBooking}
                style={{
                  padding: '0.6rem 1.25rem',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  background: '#d17b76',
                  color: '#171a1f',
                  border: '1px solid #d17b76',
                  boxShadow: '0 0 15px rgba(209, 123, 118, 0.2)',
                  cursor: isCancelling ? 'not-allowed' : 'pointer',
                }}
              >
                {isCancelling ? 'CANCELLING...' : 'CANCEL BOOKING'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Late Start Conflict Modal */}
      <LateStartConflictModal
        isOpen={conflictModalOpen}
        onClose={() => setConflictModalOpen(false)}
        booking={conflictTargetBooking}
        conflictData={conflictData}
        onStartAdjusted={adjMin => {
          if (conflictTargetBooking) handleStartTimer(conflictTargetBooking, { adjustedDurationMinutes: adjMin, overrideConflict: true });
        }}
        onOverride={() => {
          if (conflictTargetBooking) handleStartTimer(conflictTargetBooking, { overrideConflict: true });
        }}
        onNavigateToConflicts={() => onNavigate && onNavigate('conflicts')}
      />

      {/* Reschedule Modal */}
      <RescheduleModal
        isOpen={rescheduleOpen}
        onClose={() => {
          setRescheduleOpen(false);
          setRescheduleBooking(null);
          setRescheduleBookings([]);
        }}
        booking={rescheduleBooking}
        relatedBookings={rescheduleBookings}
        stations={stations}
        onSuccess={() => {
          setRescheduleOpen(false);
          setRescheduleBooking(null);
          setRescheduleBookings([]);
          loadData(true);
        }}
      />

      {/* Transfer Setup Modal (supports both active sessions and pre-start scheduled bookings) */}
      {(transferSession || transferBooking) && (
        <TransferModal
          session={transferSession}
          booking={transferBooking}
          onClose={() => {
            setTransferSession(null);
            setTransferBooking(null);
          }}
          onSuccess={() => {
            setTransferSession(null);
            setTransferBooking(null);
            loadData(true);
          }}
        />
      )}

      <NextAvailableModal
        isOpen={isNextAvailableOpen}
        onClose={() => setIsNextAvailableOpen(false)}
        onBookingConfirmed={() => loadData(true)}
        onSessionStarted={() => {
          loadData(true);
          if (onNavigate) onNavigate('sessions');
        }}
      />

      <EditBookingModal
        booking={editBookingTarget}
        relatedBookings={editRelatedBookings}
        onClose={() => {
          setEditBookingTarget(null);
          setEditRelatedBookings(undefined);
        }}
        onSuccess={() => loadData(true)}
      />
    </div>
  );
};

