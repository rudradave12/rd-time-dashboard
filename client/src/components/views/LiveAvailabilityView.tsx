import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { BookingRecord, GameSession, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { fetchActiveSessions, fetchUpcomingBookings } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { SETUP_CAPACITY_REGISTRY } from '../../utils/availabilityEngine.ts';
import { isShopClosed } from '../../utils/timeFormat.ts';
import {
  type LiveSetupMetricRow,
  type LiveSetupCardInfo,
  evaluateLiveSetupCard,
} from '../../utils/liveSetupCard.ts';

export {
  type LiveSetupMetricRow,
  type LiveSetupCardInfo,
  evaluateLiveSetupCard,
};

interface LiveAvailabilityViewProps {
  onNavigate?: (view: string, prefill?: any) => void;
}

const CATEGORY_TABS = [
  { id: 'ALL', label: 'All 16' },
  { id: '32_ps4', label: '32" PS4' },
  { id: '50_ps5', label: '50" PS5' },
  { id: '50_ps4', label: '50" PS4' },
  { id: '65_ps5', label: '65" PS5' },
  { id: 'pc', label: 'PC Arena' },
];

export const LiveAvailabilityView: React.FC<LiveAvailabilityViewProps> = ({ onNavigate: _onNavigate }) => {
  const [sessions, setSessions] = useState<GameSession[]>([]);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [nowMs, setNowMs] = useState<number>(Date.now());

  // Live 1-second clock tick to ensure real-time countdown presentation without DB calls
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Load live data from source of truth
  const loadData = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    else setRefreshing(true);

    try {
      const [sessionList, bookingList] = await Promise.all([
        fetchActiveSessions(),
        fetchUpcomingBookings(),
      ]);
      setSessions(sessionList || []);
      setBookings(bookingList || []);
    } catch (err) {
      console.error('Failed to load availability data:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Supabase Realtime synchronization
  useEffect(() => {
    void loadData();

    const socket = getSocket();
    const handleSync = () => void loadData(true);

    socket.on(SOCKET_EVENTS.SESSION_STARTED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.CONNECT, handleSync);

    return () => {
      socket.off(SOCKET_EVENTS.SESSION_STARTED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.CONNECT, handleSync);
    };
  }, [loadData]);

  // Evaluate all 16 physical setups
  const allSetups = useMemo(() => Object.values(SETUP_CAPACITY_REGISTRY), []);

  const cards = useMemo(() => {
    return allSetups.map((setup) => evaluateLiveSetupCard(setup.id, sessions, bookings, nowMs));
  }, [allSetups, sessions, bookings, nowMs]);

  // Counts for status pills
  const closed = isShopClosed(nowMs);
  const counts = useMemo(() => {
    if (closed) {
      return {
        available: 0,
        active: 0,
        openTimer: 0,
        booked: 0,
        occupied: 16,
      };
    }

    let available = 0;
    let active = 0;
    let openTimer = 0;
    let booked = 0;

    for (const c of cards) {
      if (c.statusKey === 'available') available++;
      else if (c.statusKey === 'active' || c.statusKey === 'time-over') active++;
      else if (c.statusKey === 'open-timer') openTimer++;
      else if (c.statusKey === 'booked') booked++;
    }

    return {
      available,
      active,
      openTimer,
      booked,
      occupied: 16 - available,
    };
  }, [cards, closed]);

  // Filtered by category
  const filteredCards = useMemo(() => {
    if (activeCategory === 'ALL') return cards;
    return cards.filter((c) => c.category === activeCategory);
  }, [cards, activeCategory]);

  return (
    <div className="live-availability-page view-container">
      {/* ─── 1. TOP HEADER: TITLE & STATUS SUMMARY ─── */}
      <header className="avail-compact-header">
        <div className="avail-header-titles">
          <span className="avail-kicker">Floor Overview</span>
          <h1 className="avail-main-title">Live Setup Availability</h1>
          <p className="avail-meta-sub">
            {closed
              ? '16 setups · Lounge closed'
              : `${counts.available} available · ${counts.occupied} occupied · 16 setups`}
          </p>
        </div>

        <div className="avail-header-stats-and-actions">
          <div className="avail-summary-pills">
            {closed ? (
              <span className="summary-pill pill-shop-closed">
                Lounge Closed · Opens 10:00 AM
              </span>
            ) : (
              <>
                <span className="summary-pill pill-available">
                  <strong>{counts.available}</strong> Available
                </span>
                <span className="summary-pill pill-active">
                  <strong>{counts.active}</strong> Active
                </span>
                {counts.openTimer > 0 && (
                  <span className="summary-pill pill-open-timer">
                    <strong>{counts.openTimer}</strong> Open Timer
                  </span>
                )}
                {counts.booked > 0 && (
                  <span className="summary-pill pill-booked">
                    <strong>{counts.booked}</strong> Booked
                  </span>
                )}
              </>
            )}
          </div>

          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => void loadData(true)}
            disabled={refreshing}
            title="Refresh live floor status"
          >
            <RefreshCw size={14} className={refreshing ? 'spinning' : ''} />
            <span>{refreshing ? 'Syncing…' : 'Refresh'}</span>
          </button>
        </div>
      </header>

      {/* ─── 2. CATEGORY FILTER TABS ─── */}
      <div className="avail-category-ribbon">
        {CATEGORY_TABS.map((tab) => {
          const count = tab.id === 'ALL'
            ? cards.length
            : cards.filter((c) => c.category === tab.id).length;
          return (
            <button
              key={tab.id}
              type="button"
              className={`category-pill-tab ${activeCategory === tab.id ? 'is-active' : ''}`}
              onClick={() => setActiveCategory(tab.id)}
            >
              <span>{tab.label}</span>
              <span
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  padding: '2px 7px',
                  borderRadius: '999px',
                  background: activeCategory === tab.id ? 'rgba(255, 255, 255, 0.25)' : 'rgba(241, 107, 54, 0.1)',
                  color: activeCategory === tab.id ? '#FFFFFF' : '#A93800',
                }}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* ─── 3. RESPONSIVE SETUP CARDS GRID ─── */}
      <div className="avail-card-grid">
        {filteredCards.map((card) => (
          <div
            key={card.stationId}
            className={`live-setup-card status-${card.statusKey}`}
          >
            {/* Setup Name & Status Tag */}
            <div className="live-card-header">
              <div className="live-card-title-group">
                <strong className="live-card-name">{card.name}</strong>
                <span className="live-card-platform">
                  {card.platform} · Max {card.maxPlayers}P
                </span>
              </div>
              <span className={`live-status-tag tag-${card.statusKey}`}>
                {card.statusLabel}
              </span>
            </div>

            {/* Line 3: Concise Timing Information */}
            <div
              className="live-card-timing-headline"
              style={{
                fontSize: '0.92rem',
                fontWeight: 800,
                letterSpacing: '0.01em',
                margin: '0.45rem 0 0.6rem 0',
                fontVariantNumeric: 'tabular-nums',
                color:
                  card.statusKey === 'available'
                    ? '#15803D'
                    : card.statusKey === 'active'
                    ? '#A93800'
                    : card.statusKey === 'time-over'
                    ? '#BA1A1A'
                    : card.statusKey === 'open-timer'
                    ? '#B45309'
                    : card.statusKey === 'booked'
                    ? '#006780'
                    : '#58423A',
              }}
            >
              {card.timingText}
            </div>

            {/* Exact Required Operational Metrics */}
            <div className="live-card-metrics">
              {card.rows.map((row, idx) => (
                <div key={idx} className="live-metric-row">
                  <span className="live-metric-label">{row.label}</span>
                  <div className={`live-metric-val ${row.variant ? `val-${row.variant}` : ''}`}>
                    {row.value.includes(' → ') ? (
                      <span className="time-range-wrap">
                        <span>{row.value.split(' → ')[0]}</span>
                        <span className="time-range-arrow">→</span>
                        <span>{row.value.split(' → ')[1]}</span>
                      </span>
                    ) : (
                      row.value
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
