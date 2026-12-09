import { formatClockTime12 } from '../../utils/timeFormat.js';
import { GameSession } from '@rd-dashboard/shared';
import { getSessionTiming, formatSessionDuration } from '../../utils/sessionTiming.ts';

interface TVSessionCardProps {
  session: GameSession;
  now: number;
}

export function TVSessionCard({ session, now }: TVSessionCardProps) {
  const timing = getSessionTiming(session, now);
  const playedSeconds = timing.elapsedSeconds;
  const remainingSeconds = Math.max(0, timing.remainingSeconds ?? 0);
  const plannedSec = timing.totalProgressSeconds;

  const formatDigits = (totalSec: number) => formatSessionDuration(totalSec);

  const formatTime = (iso: string) => formatClockTime12(iso);
  // Progress bar counts DOWN from 100% to 0%
  const remainingPercent = Math.max(0, Math.min(100, (remainingSeconds / plannedSec) * 100));
  const isTimeUp = (timing.remainingSeconds ?? 0) <= 0 && !session.isPaused;

  return (
    <div 
      className={`tv-session-card ${isTimeUp ? 'time-up' : session.isPaused ? 'paused' : ''}`}
      style={{
        borderColor: session.isPaused ? 'var(--accent-amber)' : undefined
      }}
    >
      {/* Card Header: Station & Players */}
      <div className="tv-card-header">
        <div className="tv-card-station-box">
          <span className="tv-card-station-name">{session.stationName}</span>
          <span className="tv-card-setup-title">{session.setupTitle}</span>
        </div>
        <div className="tv-card-player-badge">
          {session.playerCount}P
        </div>
      </div>

      {/* Card Body: Customer & Live Timers */}
      <div className="tv-card-body">
        <div className="tv-card-customer">
          <span className="tv-customer-label">PLAYER / GROUP</span>
          <span className="tv-customer-name">{session.customerName}</span>
        </div>

        {/* Live Timer Section */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginTop: '0.5rem', marginBottom: '0.75rem' }}>
          <div>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.05em' }}>
              PLAYED TIME
            </span>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '1.5rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              {formatDigits(playedSeconds)}
            </div>
          </div>

          <div>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.05em' }}>
              REMAINING TIME
            </span>
            <div style={{ 
              fontFamily: 'var(--font-mono)', 
              fontSize: '1.5rem', 
              fontWeight: 800, 
              color: isTimeUp ? 'var(--accent-rose)' : session.isPaused ? 'var(--accent-amber)' : 'var(--accent-cyan)' 
            }}>
              {formatDigits(remainingSeconds)}
            </div>
          </div>
        </div>

        {/* Progress Bar (Counts Down) */}
        <div className="tv-progress-track">
          <div 
            className="tv-progress-fill" 
            style={{ 
              width: `${remainingPercent}%`,
              backgroundColor: isTimeUp ? 'var(--accent-rose)' : session.isPaused ? 'var(--accent-amber)' : 'var(--accent-cyan)',
              transition: session.isPaused ? 'none' : 'width 1s linear'
            }} 
          />
        </div>
      </div>

      {/* Card Footer: Started, Ends, Status / PAUSED */}
      <div className="tv-card-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
          {formatTime(timing.isAdvanceBooking ? session.startTime : (session.actualStartTime || session.startTime))} - {formatTime(session.currentEndTime || session.endTime)}
        </span>

        {session.isPaused ? (
          <span className="badge badge-warning" style={{ fontWeight: 800, padding: '0.35rem 0.75rem', fontSize: '0.85rem' }}>
            ⏸ PAUSED
          </span>
        ) : isTimeUp ? (
          <span className="badge badge-danger" style={{ fontWeight: 800 }}>TIME UP</span>
        ) : (
          <span className="badge badge-success">
            <span className="pulse-dot" />
            IN PLAY
          </span>
        )}
      </div>
    </div>
  );
}
