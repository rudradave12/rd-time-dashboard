import { useState, useEffect } from 'react';
import { Plus, Tv, ExternalLink, Clock, Zap } from 'lucide-react';
import { SummaryCards } from '../dashboard/SummaryCards.tsx';
import { DashboardLiveOperations } from '../dashboard/DashboardLiveOperations.tsx';
import { DashboardUpcomingPreview } from '../dashboard/DashboardUpcomingPreview.tsx';
import { useDashboardSummary } from '../../hooks/useDashboardSummary.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import { fetchConflictsApi } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import { NavItem } from '../layout/Sidebar.tsx';
import { isShopClosed } from '../../utils/timeFormat.ts';
import { getSessionTiming } from '../../utils/sessionTiming.ts';
import { ShopClosedBanner } from '../common/ShopClosedBanner.tsx';
import { NextAvailableModal } from '../booking/NextAvailableModal.tsx';

interface DashboardViewProps {
  systemStatus: SystemStatusState;
  onNavigate: (view: NavItem | 'new-session' | 'new-booking') => void;
  onOpenBooking?: (stationId?: string) => void;
}

export function DashboardView({ onNavigate }: DashboardViewProps) {
  const { summary } = useDashboardSummary();
  const { sessions, now } = useLiveSessions({ enableClockTick: true });
  const { upcomingBookings } = useBookings();
  const [conflictsCount, setConflictsCount] = useState<number>(0);
  const [isNextAvailableOpen, setIsNextAvailableOpen] = useState<boolean>(false);

  const endingSoonCount = sessions.filter(s => {
    if (s.status !== 'active' && s.status !== 'paused') return false;
    if (s.mode === 'OPEN_TIMER') return false;
    const timing = getSessionTiming(s, now);
    return timing.isOverdue || (timing.remainingSeconds !== null && timing.remainingSeconds <= 600);
  }).length;

  useEffect(() => {
    const loadConflicts = async () => {
      try {
        const list = await fetchConflictsApi();
        setConflictsCount(list.length);
      } catch {}
    };
    loadConflicts();

    const socket = getSocket();
    const handleConflictsSync = (list: any[]) => {
      if (Array.isArray(list)) {
        setConflictsCount(list.length);
      } else {
        loadConflicts();
      }
    };

    socket.on(SOCKET_EVENTS.CONFLICTS_SYNC, handleConflictsSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, loadConflicts);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, loadConflicts);

    return () => {
      socket.off(SOCKET_EVENTS.CONFLICTS_SYNC, handleConflictsSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, loadConflicts);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, loadConflicts);
    };
  }, []);

  return (
    <div className="dashboard-content" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* 1. Operations introduction and quick actions */}
      <div className="dashboard-command-bar">
        <div className="dashboard-intro">
          <span className="dashboard-kicker">OPERATIONS OVERVIEW</span>
          <h2 className="dashboard-title">Everything happening, clearly in view.</h2>
          <p className="dashboard-subtitle">Monitor live play, reservations, and attention items from one calm workspace.</p>
        </div>

        <div className="top-bar-secondary-actions">
          {isShopClosed() ? (
            <div
              className="dashboard-status-pill closed"
              title="Shop is closed outside 10:00 AM – 11:30 PM operating hours"
            >
              <Clock size={13} style={{ flexShrink: 0 }} />
              <span>SHOP CLOSED · OPENS 10:00 AM</span>
            </div>
          ) : (
            <>
              <button
                id="btn-next-available-top"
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
                <Zap size={16} fill="#38bdf8" color="#38bdf8" />
                <span>Next Available</span>
              </button>

              <button
                id="btn-new-booking-top"
                className="btn btn-action-primary"
                onClick={() => onNavigate('new-session')}
                title="Start New Game Session"
              >
                <Plus size={18} />
                <span>New Session</span>
              </button>
            </>
          )}

          <a
            id="btn-open-display"
            href="/display"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary"
            title="Open Customer TV Display in New Window / Monitor"
          >
            <ExternalLink size={15} />
            <span>Open TV Screen</span>
          </a>

          <button
            id="btn-config-display"
            className="btn btn-secondary"
            onClick={() => onNavigate('display')}
            title="Open Customer TV Display Settings"
          >
            <Tv size={15} />
            <span>Configure TV</span>
          </button>
        </div>
      </div>

      {/* Shop Closed Status Component */}
      {isShopClosed() && <ShopClosedBanner compact />}

      {/* Top Warning Banner if Conflicts Exist */}
      {conflictsCount > 0 && (
        <div 
          onClick={() => onNavigate('conflicts')}
          style={{
            background: 'rgba(209, 123, 118, 0.12)',
            border: '1px solid rgba(209, 123, 118, 0.4)',
            borderRadius: 'var(--radius-md)',
            padding: '0.85rem 1.25rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer',
            transition: 'all 0.15s ease'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div style={{
              width: '32px',
              height: '32px',
              borderRadius: '6px',
              background: 'rgba(209, 123, 118, 0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#d17b76'
            }}>
              ⚠️
            </div>
            <div>
              <span style={{ fontWeight: 800, color: '#e1a09a', fontSize: '0.9rem', display: 'block' }}>
                {conflictsCount} BOOKING {conflictsCount === 1 ? 'CONFLICT' : 'CONFLICTS'} REQUIRE ATTENTION
              </span>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                Overlapping station reservations or late start overruns detected.
              </span>
            </div>
          </div>
          <span style={{ fontSize: '0.8rem', fontWeight: 800, color: '#e1a09a', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            RESOLVE CONFLICTS →
          </span>
        </div>
      )}

      {/* 2. Compact Summary Blocks (ACTIVE NOW, ENDING SOON, UPCOMING, AVAILABLE) */}
      <SummaryCards
        summary={summary}
        endingSoonCount={endingSoonCount}
        onNavigate={onNavigate}
      />

      {/* 3. Short Operational Snapshot: Today's Live Operations (60%) & Upcoming Bookings (40%) */}
      <div className="dashboard-operations-split" style={{ alignItems: 'stretch' }}>
        <div className="operations-primary-column">
          <DashboardLiveOperations
            sessions={sessions}
            now={now}
            onNavigateToSessions={() => onNavigate('sessions')}
          />
        </div>

        <div className="operations-secondary-column">
          <DashboardUpcomingPreview
            bookings={upcomingBookings}
            onNavigateToBookings={() => onNavigate('bookings')}
          />
        </div>
      </div>

      <NextAvailableModal
        isOpen={isNextAvailableOpen}
        onClose={() => setIsNextAvailableOpen(false)}
        onSessionStarted={() => onNavigate('sessions')}
        onBookingConfirmed={() => onNavigate('bookings')}
      />
    </div>
  );
}
