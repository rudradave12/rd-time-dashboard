import { Clock, Plus, Square, User } from 'lucide-react';
import { GameSession } from '@rd-dashboard/shared';
import { getSessionTiming } from '../../utils/sessionTiming.ts';

interface ActiveSessionCardProps {
  session: GameSession;
  now: number;
  onExtend: (session: GameSession) => void;
  onEnd: (session: GameSession) => void;
}

export function ActiveSessionCard({ session, now, onExtend, onEnd }: ActiveSessionCardProps) {
  const timing = getSessionTiming(session, now);
  const isOpenTimer = timing.isOpenTimer;

  let formattedTime = '00:00:00';
  let isTimeUp = false;
  let isEndingSoon = false;
  let progressPercent = 0;

  if (isOpenTimer) {
    const elapsedSeconds = timing.elapsedSeconds;
    const h = Math.floor(elapsedSeconds / 3600);
    const m = Math.floor((elapsedSeconds % 3600) / 60);
    const s = elapsedSeconds % 60;
    formattedTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  } else if (session.endTime) {
    const totalSeconds = timing.totalProgressSeconds;
    const elapsedSeconds = timing.progressElapsedSeconds;
    const remainingSeconds = Math.max(0, timing.remainingSeconds ?? 0);

    progressPercent = Math.min(100, Math.max(0, (elapsedSeconds / totalSeconds) * 100));
    isTimeUp = remainingSeconds === 0;
    isEndingSoon = remainingSeconds > 0 && remainingSeconds <= 300;

    const h = Math.floor(remainingSeconds / 3600);
    const m = Math.floor((remainingSeconds % 3600) / 60);
    const s = remainingSeconds % 60;
    formattedTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  return (
    <div className={`session-card ${isTimeUp ? 'time-up' : isEndingSoon ? 'ending-soon' : ''}`}>
      <div className="session-card-header">
        <div className="station-info">
          <span className="station-name">{session.stationName}</span>
          <span className="setup-title">{session.setupTitle}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          {session.tokenDisplay && (
            <span className="token-badge" style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '2px 6px',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 700,
              letterSpacing: '0.03em',
              background: 'rgba(56, 189, 248, 0.15)',
              color: '#38bdf8',
              border: '1px solid rgba(56, 189, 248, 0.3)'
            }}>
              {session.tokenDisplay}
            </span>
          )}
          <div className="player-badge">
            <User size={12} />
            <span>{session.playerCount}P</span>
          </div>
        </div>
      </div>

      <div className="session-card-body">
        <div className="customer-info">
          <span className="customer-label">Customer</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span className="customer-name">{session.customerName}</span>
            {session.tokenDisplay && (
              <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-muted)' }}>
                ({session.tokenDisplay})
              </span>
            )}
          </div>
        </div>

        <div className="timer-display">
          <div className="timer-icon">
            <Clock size={16} />
          </div>
          <span className="timer-digits">{formattedTime}</span>
        </div>

        {!isOpenTimer && (
          <div className="progress-bar-container">
            <div 
              className="progress-bar-fill" 
              style={{ 
                width: `${progressPercent}%`,
                backgroundColor: isTimeUp ? 'var(--accent-rose)' : isEndingSoon ? 'var(--accent-amber)' : 'var(--accent-cyan)'
              }} 
            />
          </div>
        )}
      </div>

      <div className="session-card-footer">
        <div className="session-mode-tag">
          {isOpenTimer ? 'OPEN TIMER' : `${session.durationMinutes}m FIXED`}
        </div>

        <div className="session-actions">
          {!isOpenTimer && (
            <button 
              className="btn btn-action-secondary compact" 
              onClick={() => onExtend(session)}
              title="Extend Time"
            >
              <Plus size={14} />
              <span>Extend</span>
            </button>
          )}

          <button 
            className="btn btn-action-danger compact" 
            onClick={() => onEnd(session)}
            title="End Session"
          >
            <Square size={14} />
            <span>End</span>
          </button>
        </div>
      </div>
    </div>
  );
}
