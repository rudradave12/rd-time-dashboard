import React from 'react';
import { Pause, Play, Plus, Users, Square, Clock, Pencil } from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { formatClockTime12, formatHHMMSS, formatMMSS } from '../../utils/timeFormat.ts';
import { getSessionTiming } from '../../utils/sessionTiming.ts';

interface MobileSessionCardProps {
  session: GameSession;
  nowMs: number;
  onTogglePause: (session: GameSession) => void;
  onOpenExtend: (session: GameSession) => void;
  onOpenPlayerChange: (session: GameSession) => void;
  onOpenEndConfirm: (session: GameSession) => void;
  onOpenEditStart: (session: GameSession) => void;
  isLoading?: boolean;
}

export const MobileSessionCard: React.FC<MobileSessionCardProps> = ({
  session,
  nowMs,
  onTogglePause,
  onOpenExtend,
  onOpenPlayerChange,
  onOpenEndConfirm,
  onOpenEditStart,
  isLoading = false,
}) => {
  const displayName = getPublicSetupName(session.stationId, session.stationName);
  const timing = getSessionTiming(session, nowMs);

  const isPaused = timing.isPaused;
  const isOverdue = timing.isOverdue;
  const isOpenTimer = timing.isOpenTimer;
  const isInHiddenAutoEnd = timing.isInHiddenAutoEnd;

  // Status badge label and style
  let statusLabel = 'ACTIVE';
  let statusClass = 'mobile-session-status--active';
  if (isInHiddenAutoEnd) {
    statusLabel = 'AUTO-ENDING';
    statusClass = 'mobile-session-status--autoend';
  } else if (isOverdue) {
    statusLabel = 'TIME OVER';
    statusClass = 'mobile-session-status--overdue';
  } else if (isPaused) {
    statusLabel = 'PAUSED';
    statusClass = 'mobile-session-status--paused';
  } else if (isOpenTimer) {
    statusLabel = 'OPEN TIMER';
    statusClass = 'mobile-session-status--open';
  }

  // Timer values
  const runningStr = formatHHMMSS(timing.elapsedSeconds);

  // Format remaining time prioritized text (Requirement 29)
  let remainingPrioritizedText = '';
  if (isOpenTimer) {
    remainingPrioritizedText = isPaused ? 'Paused (Open Timer)' : `Open Timer • ${runningStr}`;
  } else if (isInHiddenAutoEnd) {
    remainingPrioritizedText = 'Auto-ending session…';
  } else if (isOverdue) {
    remainingPrioritizedText = `Overtime +${formatMMSS(timing.visibleOverdueSeconds)}`;
  } else {
    const diffSec = timing.remainingSeconds ?? 0;
    const mins = Math.ceil(diffSec / 60);
    remainingPrioritizedText = isPaused
      ? `Paused • ${formatMMSS(diffSec)} remaining`
      : `${mins} min remaining (${formatMMSS(diffSec)})`;
  }

  // Time window: e.g. 4:00 PM → 5:00 PM
  const startStr = formatClockTime12(session.actualStartTime || session.startTime);
  const endStr = isOpenTimer ? 'Running' : formatClockTime12(session.currentEndTime || session.endTime);

  return (
    <article className="mobile-session-card" aria-label={`Active session for ${displayName}`}>
      {/* Top Row: Setup & Status Badge */}
      <div className="mobile-session-header">
        <div className="mobile-session-title-wrap">
          <h3 className="mobile-session-setup-name">{displayName}</h3>
          <div className="mobile-session-cust-row">
            <span className="mobile-session-customer-name">
              {session.customerName || 'Customer'}
            </span>
            <span className="mobile-session-dot">•</span>
            <span className="mobile-session-players-text">
              {session.playerCount} Player{session.playerCount > 1 ? 's' : ''}
            </span>
          </div>
        </div>
        <span className={`mobile-session-status-badge ${statusClass}`}>
          {statusLabel}
        </span>
      </div>

      {/* Priority: Remaining Time Display */}
      <div className="mobile-session-priority-timer">
        <div className={`mobile-session-remaining-main ${isOverdue ? 'is-overdue' : ''} ${isPaused ? 'is-paused' : ''}`}>
          <Clock size={16} />
          <span>{remainingPrioritizedText}</span>
        </div>
        <div className="mobile-session-window-line">
          <span>{startStr} → {endStr}</span>
        </div>
      </div>

      {/* Action Buttons: [Pause/Resume] [Extend] [End] */}
      <div className="mobile-session-compact-actions">
        <button
          type="button"
          className={`btn ${isPaused ? 'btn-secondary' : 'btn-secondary'} compact mobile-act-btn`}
          onClick={() => onTogglePause(session)}
          disabled={isLoading}
          aria-label={isPaused ? 'Resume session' : 'Pause session'}
        >
          {isPaused ? <Play size={14} /> : <Pause size={14} />}
          <span>{isPaused ? 'Resume' : 'Pause'}</span>
        </button>

        <button
          type="button"
          className="btn btn-secondary compact mobile-act-btn"
          onClick={() => onOpenExtend(session)}
          disabled={isLoading || isOpenTimer}
          aria-label="Extend session duration"
        >
          <Plus size={14} />
          <span>Extend</span>
        </button>

        <button
          type="button"
          className="btn btn-danger compact mobile-act-btn"
          onClick={() => onOpenEndConfirm(session)}
          disabled={isLoading}
          aria-label="End session"
        >
          <Square size={14} />
          <span>End</span>
        </button>

        <button
          type="button"
          className="btn btn-secondary compact mobile-act-btn-icon"
          onClick={() => onOpenPlayerChange(session)}
          disabled={isLoading}
          title="Change players"
        >
          <Users size={14} />
        </button>
      </div>

      {/* Subtle Edit Start Time Option */}
      <div className="mobile-session-footer-micro">
        <button
          type="button"
          className="mobile-session-edit-start-link"
          onClick={() => onOpenEditStart(session)}
        >
          <Pencil size={11} />
          <span>Edit Start Time</span>
        </button>
        {session.startMethod === 'AUTO' && (
          <span className="mobile-session-autostart-pill">Auto-Started</span>
        )}
      </div>
    </article>
  );
};
