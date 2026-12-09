import { formatClockTime12, formatDurationHuman, formatHHMMSS, formatMMSS, isShopClosed } from '../../utils/timeFormat.js';
import { PlayCircle, Monitor, ArrowRight } from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { getSessionTiming } from '../../utils/sessionTiming.ts';

interface DashboardLiveOperationsProps {
  sessions: GameSession[];
  now: number;
  onNavigateToSessions: (sessionId?: string) => void;
}

export function DashboardLiveOperations({
  sessions,
  now,
  onNavigateToSessions,
}: DashboardLiveOperationsProps) {
  
  const formatTime = (iso?: string) => formatClockTime12(iso);

  const getSessionTimer = (session: GameSession) => {
    const timing = getSessionTiming(session, now);
    const runningStr = formatHHMMSS(timing.elapsedSeconds);
    const isOpenTimer = timing.isOpenTimer;

    const isAdvance = Boolean(session.bookingId || session.groupId);
    let progressColor = '#b9c9b6';
    if (isAdvance) {
      progressColor = '#a9b0c7';
    } else if (isOpenTimer) {
      progressColor = '#ffffff'; // White
    }

    if (isOpenTimer) {
      const openMaxSec = 6 * 3600;
      const progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / openMaxSec) * 100));

      return {
        runningStr,
        remainingStr: '—',
        isOverdue: false,
        isPaused: timing.isPaused,
        isOpenTimer: true,
        progressPercent,
        progressColor,
      };
    }

    const totalDurationSec = timing.totalProgressSeconds;
    const diffSec = timing.remainingSeconds ?? 0;

    if (diffSec < 0) {
      return {
        runningStr,
        remainingStr: timing.isInHiddenAutoEnd ? 'AUTO-ENDING' : `+${formatMMSS(timing.visibleOverdueSeconds)}`,
        isOverdue: true,
        isPaused: false,
        isOpenTimer: false,
        progressPercent: 100,
        progressColor: timing.isInHiddenAutoEnd ? '#8b3a2e' : '#d47e72',
      };
    }

    const progressPercent = Math.min(100, Math.max(0, (timing.progressElapsedSeconds / totalDurationSec) * 100));

    return {
      runningStr,
      remainingStr: timing.isPaused
        ? `⏸ ${formatDurationHuman(Math.ceil(diffSec / 60))}`
        : formatDurationHuman(Math.ceil(diffSec / 60)),
      isOverdue: false,
      isPaused: timing.isPaused,
      isOpenTimer: false,
      progressPercent,
      progressColor,
    };
  };


  return (
    <div className="section-box" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <div className="section-header live-operations-header" style={{ marginBottom: '0.85rem' }}>
        <div className="live-operations-heading-group">
          <PlayCircle size={18} color="var(--accent-cyan)" className="live-operations-icon" style={{ flexShrink: 0 }} />
          <h2 className="section-title" style={{ margin: 0 }}>Today's Live Operations</h2>
          <span className="badge badge-neutral live-operations-badge">
            {sessions.length} ACTIVE
          </span>
        </div>
        <button
          className="btn btn-ghost live-operations-cta"
          onClick={() => onNavigateToSessions()}
        >
          <span>View Active Sessions</span>
          <ArrowRight size={14} />
        </button>
      </div>

      {/* Railway Style Live Table */}
      {sessions.length === 0 ? (
        <div className="empty-state-box" style={{ flex: 1, padding: '2.5rem 1rem' }}>
          <Monitor size={36} color="var(--text-muted)" style={{ opacity: 0.5, marginBottom: '0.75rem' }} />
          <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {isShopClosed(now) ? 'Shop Closed' : 'No Live Sessions'}
          </div>
          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            {isShopClosed(now) ? 'Opens at 10:00 AM · Operating window 10:00 AM – 11:30 PM' : 'All 16 gaming stations are currently available.'}
          </span>
        </div>
      ) : (
        <div className="dashboard-live-board" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Table Header */}
          <div
            className="railway-header-row"
            style={{
              display: 'grid',
              gridTemplateColumns: '1.4fr 60px 85px 85px 1fr 1fr',
              gap: '0.65rem',
              alignItems: 'center',
              padding: '0.45rem 0.85rem',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              fontSize: '0.7rem',
              fontWeight: 800,
              color: 'var(--text-muted)',
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}
          >
            <span>Setup</span>
            <span>Players</span>
            <span>Start</span>
            <span>End</span>
            <span>Remaining</span>
            <span style={{ textAlign: 'right' }}>Progress</span>
          </div>

          {/* Table Rows */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.4rem', overflowY: 'auto' }}>
            {sessions.map((session) => {
              const displayName = getPublicSetupName(session.stationId, session.stationName);
              const timer = getSessionTimer(session);
              const mobileStatus = timer.isOverdue
                ? timer.remainingStr
                : timer.isPaused
                  ? 'PAUSED'
                  : timer.isOpenTimer
                  ? 'OPEN'
                  : timer.remainingStr;
              const mobileProgressPercent = timer.isOverdue ? 0 : timer.progressPercent;

              return (
                <div
                  key={session.id}
                  className="railway-row dashboard-live-row"
                  onClick={() => onNavigateToSessions(session.id)}
                  title="Tap to manage this session"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.4fr 60px 85px 85px 1fr 1fr',
                    gap: '0.65rem',
                    alignItems: 'center',
                    padding: '0.55rem 0.85rem',
                    background: 'rgba(255,255,255,0.025)',
                    border: '1px solid rgba(255,255,255,0.05)',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  {/* Setup */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden' }}>
                    <span style={{ fontWeight: 800, color: 'var(--text-primary)', fontSize: '0.88rem', textTransform: 'uppercase', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {displayName}
                    </span>
                    {session.tokenDisplay && (
                      <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '1px 5px',
                        borderRadius: '3px',
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.03em',
                        background: 'rgba(56, 189, 248, 0.12)',
                        color: '#38bdf8',
                        border: '1px solid rgba(56, 189, 248, 0.25)',
                        flexShrink: 0
                      }}>
                        {session.tokenDisplay}
                      </span>
                    )}
                  </div>

                  {/* Players */}
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 'fit-content',
                      padding: '0.1rem 0.4rem',
                      borderRadius: '4px',
                      background: 'rgba(255,255,255,0.06)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {session.playerCount}P
                  </span>

                  {/* Start — show scheduled slot start for bookings */}
                  <span style={{ fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    {formatTime(session.bookingId ? session.startTime : (session.actualStartTime || session.startTime))}
                  </span>

                  {/* End (BLANK for Open Timer) */}
                  <span style={{ fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    {session.mode === 'OPEN_TIMER' ? '—' : formatTime(session.currentEndTime || session.endTime)}
                  </span>

                  {/* Remaining / Time Over (BLANK for Open Timer unless paused) */}
                  <div>
                    {timer.isOpenTimer ? (
                      timer.isPaused ? (
                        <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.75rem', color: 'var(--accent-amber)' }}>
                          PAUSED
                        </span>
                      ) : (
                        <span style={{ fontFamily: 'monospace', fontSize: '0.8rem', color: 'var(--text-muted)' }}>—</span>
                      )
                    ) : timer.isOverdue ? (
                      <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.78rem', color: '#d17b76' }}>
                        TIME OVER {timer.remainingStr}
                      </span>
                    ) : (
                      <span style={{
                        fontFamily: 'monospace',
                        fontWeight: 700,
                        fontSize: '0.78rem',
                        color: timer.isPaused ? 'var(--accent-amber)' : 'var(--accent-cyan)',
                      }}>
                        {timer.remainingStr}
                      </span>
                    )}
                  </div>

                  {/* Progress Bar */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                    <div style={{ width: '100%', maxWidth: '90px', height: '4px', background: 'rgba(255,255,255,0.1)', borderRadius: '2px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${timer.progressPercent}%`,
                          height: '100%',
                          backgroundColor: timer.progressColor,
                          boxShadow: timer.progressColor === '#ffffff' ? '0 0 6px rgba(255,255,255,0.7)' : undefined,
                        }}
                      />
                    </div>
                  </div>

                  {/* A handset-specific information row keeps all live facts
                      visible without compressing the desktop table columns. */}
                  <div className="dashboard-live-mobile-row">
                    <div className="dashboard-live-mobile-heading">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <strong>{displayName}</strong>
                        {session.tokenDisplay && (
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            padding: '1px 4px',
                            borderRadius: '3px',
                            fontSize: '9px',
                            fontWeight: 700,
                            background: 'rgba(56, 189, 248, 0.12)',
                            color: '#38bdf8',
                            border: '1px solid rgba(56, 189, 248, 0.25)',
                          }}>
                            {session.tokenDisplay}
                          </span>
                        )}
                      </div>
                      <span>{session.playerCount}P</span>
                    </div>
                    <div className="dashboard-live-mobile-metrics">
                      <span><small>START</small><b>{formatTime(session.bookingId ? session.startTime : (session.actualStartTime || session.startTime))}</b></span>
                      <span><small>END</small><b>{timer.isOpenTimer ? 'OPEN' : formatTime(session.currentEndTime || session.endTime)}</b></span>
                      <span><small>RUN</small><b>{timer.runningStr}</b></span>
                      <span><small>{timer.isOverdue ? 'OVER' : timer.isOpenTimer || timer.isPaused ? 'STATUS' : 'LEFT'}</small><b>{mobileStatus}</b></span>
                    </div>
                    <div className="dashboard-live-mobile-progress" aria-label={`Session progress ${Math.round(mobileProgressPercent)} percent`}>
                      <span style={{ width: `${mobileProgressPercent}%`, background: timer.progressColor }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Bottom Action */}
          <div style={{ marginTop: '0.75rem', paddingTop: '0.6rem', borderTop: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
            <button
              className="btn btn-ghost"
              style={{ width: '100%', fontSize: '0.8rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem' }}
              onClick={() => onNavigateToSessions()}
            >
              <span>VIEW ACTIVE SESSIONS</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
