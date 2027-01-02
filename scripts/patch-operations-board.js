const fs = require('fs');

const opCode = `import React, { useState, useEffect } from 'react';
import { 
  Calendar, 
  ExternalLink,
  RefreshCw,
  Clock
} from 'lucide-react';
import { 
  PhysicalStationInfo, 
  ActiveSessionViewRecord, 
  BookingRecord, 
  SOCKET_EVENTS,
  getPublicSetupName 
} from '@rd-dashboard/shared';
import { fetchSetupsList, fetchActiveSessions, fetchAllBookings } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';

interface OperationsBoardViewProps {
  onNavigate?: (nav: string, focusedId?: string) => void;
}

export const OperationsBoardView: React.FC<OperationsBoardViewProps> = ({ onNavigate }) => {
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [sessions, setSessions] = useState<ActiveSessionViewRecord[]>([]);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [now, setNow] = useState<number>(Date.now());
  const [activeCategory, setActiveCategory] = useState<'ALL' | 'PS4' | 'PS5' | 'PC'>('ALL');

  const loadData = async () => {
    try {
      setLoading(true);
      const [stList, sessList, bkList] = await Promise.all([
        fetchSetupsList(),
        fetchActiveSessions(),
        fetchAllBookings()
      ]);
      setStations(stList);
      setSessions(sessList);
      // Only keep upcoming/active/ready bookings
      setBookings(bkList.filter(b => b.status === 'SCHEDULED' || b.status === 'READY' || b.status === 'ACTIVE'));
    } catch (err) {
      console.error('Failed to load Operations Board data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();

    // 1-second interval for responsive running time calculations
    const timer = setInterval(() => setNow(Date.now()), 1000);

    const socket = getSocket();
    const handleSync = () => {
      loadData();
    };

    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.CONFLICTS_SYNC, handleSync);

    return () => {
      clearInterval(timer);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.CONFLICTS_SYNC, handleSync);
    };
  }, []);

  const formatTime = (iso: string) => {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
    } catch {
      return '—';
    }
  };

  const getSessionTimer = (session: ActiveSessionViewRecord) => {
    const isOpenTimer = session.mode === 'OPEN_TIMER';
    const isPaused = session.status === 'paused';
    const startMs = new Date(session.actualStartTime || session.startTime).getTime();
    
    // Running time calculation (accounting for pause intervals)
    let elapsedSec = Math.max(0, Math.floor((now - startMs) / 1000));
    if (session.pauseIntervals && session.pauseIntervals.length > 0) {
      let totalPausedSec = 0;
      session.pauseIntervals.forEach(interval => {
        const pStart = new Date(interval.pausedAt).getTime();
        const pEnd = interval.resumedAt ? new Date(interval.resumedAt).getTime() : now;
        totalPausedSec += Math.max(0, Math.floor((pEnd - pStart) / 1000));
      });
      elapsedSec = Math.max(0, elapsedSec - totalPausedSec);
    }

    const runH = Math.floor(elapsedSec / 3600);
    const runM = Math.floor((elapsedSec % 3600) / 60);
    const runS = elapsedSec % 60;
    const runningStr = \`\${String(runH).padStart(2, '0')}:\${String(runM).padStart(2, '0')}:\${String(runS).padStart(2, '0')}\`;

    let remainingStr = '—';
    let isOverdue = false;
    let progressPct = 0;
    let barColor = 'var(--accent-cyan)';

    if (isOpenTimer) {
      // Open Timer: 6-hour visual reference scale (21600 seconds)
      const sixHoursSec = 21600;
      progressPct = Math.min(100, Math.max(0, (elapsedSec / sixHoursSec) * 100));
      barColor = '#ffffff'; // Dedicated WHITE progress bar
      remainingStr = '—';
    } else {
      // Fixed Duration Session
      const totalDurationSec = (session.plannedDurationMinutes || 60) * 60;
      const endMs = session.currentEndTime 
        ? new Date(session.currentEndTime).getTime() 
        : (session.endTime ? new Date(session.endTime).getTime() : startMs + totalDurationSec * 1000);

      const remainingSec = Math.floor((endMs - now) / 1000);

      if (remainingSec < 0) {
        // Time Over: cap public overrun counter at +10:00 (600 seconds)
        isOverdue = true;
        const overrunSec = Math.min(600, Math.abs(remainingSec));
        const ovM = Math.floor(overrunSec / 60);
        const ovS = overrunSec % 60;
        remainingStr = \`+\${String(ovM).padStart(2, '0')}:\${String(ovS).padStart(2, '0')}\`;
        progressPct = 0;
        barColor = '#ef4444';
      } else {
        const remH = Math.floor(remainingSec / 3600);
        const remM = Math.floor((remainingSec % 3600) / 60);
        const remS = remainingSec % 60;
        remainingStr = remH > 0 
          ? \`\${String(remH).padStart(2, '0')}:\${String(remM).padStart(2, '0')}:\${String(remS).padStart(2, '0')}\`
          : \`\${String(remM).padStart(2, '0')}:\${String(remS).padStart(2, '0')}\`;
        progressPct = Math.min(100, Math.max(0, (elapsedSec / totalDurationSec) * 100));
        barColor = session.bookingId ? 'var(--accent-purple)' : 'var(--accent-cyan)';
      }
    }

    return {
      runningStr,
      remainingStr,
      isOverdue,
      isOpenTimer,
      isPaused,
      progressPct,
      barColor
    };
  };

  // Filter stations based on selected category
  const visibleStations = stations.filter(station => {
    if (activeCategory === 'ALL') return true;
    if (activeCategory === 'PS4') return station.category === 'PS4';
    if (activeCategory === 'PS5') return station.category === 'PS5';
    if (activeCategory === 'PC') return station.category === 'PC';
    return true;
  });

  return (
    <div className="view-container animate-fade-in" style={{ padding: '1rem 1.25rem', maxWidth: '1440px', margin: '0 auto' }}>
      {/* 1. Header & Filters */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <h1 style={{ fontSize: '1.25rem', fontWeight: 800, color: '#fff', margin: 0, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Calendar size={20} color="var(--accent-cyan)" />
            OPERATIONS BOARD
          </h1>
          <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0.2rem 0 0 0' }}>
            Read-only complete operational schedule: live play status and upcoming bookings for all 16 physical stations.
          </p>
        </div>

        {/* Category Pills */}
        <div style={{ display: 'flex', gap: '0.4rem', background: 'var(--bg-card)', padding: '0.25rem', borderRadius: '8px', border: '1px solid var(--border-subtle)' }}>
          {(['ALL', 'PS4', 'PS5', 'PC'] as const).map(cat => (
            <button
              key={cat}
              type="button"
              className={'filter-pill ' + (activeCategory === cat ? 'active' : '')}
              onClick={() => setActiveCategory(cat)}
              style={{
                padding: '0.25rem 0.65rem',
                fontSize: '0.75rem',
                fontWeight: 700,
                border: 'none',
                borderRadius: '5px',
                background: activeCategory === cat ? 'rgba(56, 189, 248, 0.18)' : 'transparent',
                color: activeCategory === cat ? 'var(--accent-cyan)' : 'var(--text-muted)',
                cursor: 'pointer',
              }}
            >
              {cat === 'ALL' ? 'All 16 Setups' : cat}
            </button>
          ))}
        </div>
      </div>

      {/* 2. Operations Board Schedule Table (Section 35) */}
      <div className="railway-board-card" style={{ background: 'var(--bg-card)', borderRadius: '8px', border: '1px solid var(--border-subtle)', overflow: 'hidden' }}>
        {/* Table Column Headers: SETUP | CURRENT | PLAYERS | CURRENT TIME | NEXT BOOKING | JUMP TO */}
        <div
          className="railway-header-row"
          style={{
            display: 'grid',
            gridTemplateColumns: '130px 105px 75px 1.4fr 1.6fr 95px',
            gap: '0.75rem',
            alignItems: 'center',
            padding: '0.65rem 1rem',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: '0.7rem',
            fontWeight: 800,
            color: 'var(--text-muted)',
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
          }}
        >
          <span>SETUP</span>
          <span>CURRENT</span>
          <span style={{ textAlign: 'center' }}>PLAYERS</span>
          <span>CURRENT TIME</span>
          <span>NEXT BOOKING</span>
          <span style={{ textAlign: 'right' }}>JUMP TO</span>
        </div>

        {/* 16 Station Rows */}
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {visibleStations.map(station => {
            const activeSession = sessions.find(s => s.stationId === station.id && (s.status === 'active' || s.status === 'paused'));
            
            // Filter future upcoming bookings on this station
            const stationBookings = bookings
              .filter(b => b.stationId === station.id && (b.status === 'SCHEDULED' || b.status === 'READY'))
              .sort((a, b) => new Date(a.scheduledStartTime).getTime() - new Date(b.scheduledStartTime).getTime());

            const nextBooking = stationBookings[0] || null;

            // Determine status: ACTIVE, BOOKED (starting in < 15m), or AVAILABLE
            let statusLabel: 'ACTIVE' | 'BOOKED' | 'AVAILABLE' = 'AVAILABLE';
            let statusColor = 'var(--accent-emerald)';
            let statusBg = 'rgba(16, 185, 129, 0.12)';

            if (activeSession) {
              statusLabel = 'ACTIVE';
              statusColor = 'var(--accent-cyan)';
              statusBg = 'rgba(56, 189, 248, 0.12)';
            } else if (nextBooking) {
              const diffToStartMin = (new Date(nextBooking.scheduledStartTime).getTime() - now) / 60000;
              if (diffToStartMin <= 15) {
                statusLabel = 'BOOKED';
                statusColor = '#f59e0b';
                statusBg = 'rgba(245, 158, 11, 0.12)';
              }
            }

            const timer = activeSession ? getSessionTimer(activeSession) : null;
            const displayName = getPublicSetupName(station.id, station.name);

            return (
              <div
                key={station.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '130px 105px 75px 1.4fr 1.6fr 95px',
                  gap: '0.75rem',
                  alignItems: 'center',
                  padding: '0.65rem 1rem',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: activeSession ? 'rgba(56, 189, 248, 0.02)' : 'transparent',
                }}
              >
                {/* 1. SETUP */}
                <div>
                  <span style={{ fontWeight: 800, fontSize: '0.92rem', color: '#fff', display: 'block' }}>
                    {displayName}
                  </span>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    {station.category} Gaming Station
                  </span>
                </div>

                {/* 2. CURRENT */}
                <div>
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    padding: '0.2rem 0.55rem',
                    borderRadius: '4px',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    letterSpacing: '0.04em',
                    background: statusBg,
                    color: statusColor,
                    border: \`1px solid \${statusColor}33\`,
                  }}>
                    <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: statusColor }} />
                    {statusLabel}
                  </span>
                </div>

                {/* 3. PLAYERS */}
                <div style={{ textAlign: 'center' }}>
                  {activeSession ? (
                    <span className="player-pill" style={{ fontSize: '0.75rem' }}>
                      {activeSession.playerCount}P
                    </span>
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>—</span>
                  )}
                </div>

                {/* 4. CURRENT TIME */}
                <div>
                  {activeSession && timer ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem' }}>
                        <span style={{ color: '#fff', fontWeight: 600, maxWidth: '100px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {activeSession.customerName || 'Customer'}
                        </span>
                        <span style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                          Start: {formatTime(activeSession.actualStartTime || activeSession.startTime)}
                        </span>
                        <span style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                          End: {activeSession.mode === 'OPEN_TIMER' ? '—' : formatTime(activeSession.currentEndTime || activeSession.endTime)}
                        </span>
                      </div>

                      {/* Running & Remaining + Progress Bar */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: '0.82rem', color: timer.barColor }}>
                          {timer.runningStr}
                        </span>

                        {timer.isOpenTimer ? (
                          timer.isPaused ? (
                            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f59e0b' }}>PAUSED</span>
                          ) : (
                            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>—</span>
                          )
                        ) : (
                          <span style={{
                            fontFamily: 'monospace', fontWeight: 700, fontSize: '0.78rem',
                            color: timer.isOverdue ? '#ef4444' : timer.isPaused ? '#f59e0b' : 'var(--text-secondary)'
                          }}>
                            {timer.isOverdue ? \`TIME OVER \${timer.remainingStr}\` : \`\${timer.remainingStr} left\`}
                          </span>
                        )}

                        {/* Visual Progress Bar */}
                        <div style={{
                          flex: 1,
                          height: '4px',
                          background: 'rgba(255,255,255,0.08)',
                          borderRadius: '2px',
                          overflow: 'hidden',
                          maxWidth: '120px',
                        }}>
                          <div style={{
                            width: \`\${timer.progressPct}%\`,
                            height: '100%',
                            backgroundColor: timer.barColor,
                            transition: 'width 0.3s linear',
                          }} />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem', fontFamily: 'monospace' }}>—</span>
                  )}
                </div>

                {/* 5. NEXT BOOKING */}
                <div>
                  {nextBooking ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: '0.8rem', color: 'var(--accent-purple)' }}>
                          {formatTime(nextBooking.scheduledStartTime)}–{formatTime(nextBooking.scheduledEndTime)}
                        </span>
                        <span className="player-pill" style={{ fontSize: '0.65rem', padding: '0.05rem 0.3rem' }}>
                          {nextBooking.playerCount}P
                        </span>
                      </div>
                      <span style={{ fontSize: '0.74rem', color: '#fff', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {nextBooking.customerName}
                      </span>
                    </div>
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>—</span>
                  )}
                </div>

                {/* 6. JUMP TO */}
                <div style={{ textAlign: 'right' }}>
                  {activeSession ? (
                    <button
                      type="button"
                      className="btn btn-secondary compact"
                      onClick={() => onNavigate && onNavigate('sessions', activeSession.id)}
                      style={{ fontSize: '0.72rem', padding: '0.25rem 0.5rem', gap: '0.25rem' }}
                    >
                      <span>Manage</span>
                      <ExternalLink size={11} />
                    </button>
                  ) : nextBooking ? (
                    <button
                      type="button"
                      className="btn btn-secondary compact"
                      onClick={() => onNavigate && onNavigate('bookings')}
                      style={{ fontSize: '0.72rem', padding: '0.25rem 0.5rem', gap: '0.25rem' }}
                    >
                      <span>Bookings</span>
                      <ExternalLink size={11} />
                    </button>
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>—</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
`;

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/OperationsBoardView.tsx', opCode, 'utf8');
console.log('Successfully updated OperationsBoardView.tsx with Section 35 table columns');
