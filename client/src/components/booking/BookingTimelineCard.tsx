import React from 'react';
import { ArrowRight, Clock, Gamepad2, PauseCircle } from 'lucide-react';
import type {
  BookingTimeProgressModel,
  LiveBookingTimerState,
} from '../../utils/bookingsModel.ts';

export interface BookingTimelineCardProps {
  progress: BookingTimeProgressModel;
  liveTimer?: LiveBookingTimerState | null;
  setupLabel: string;
  playerCount: number;
  variant?: 'card' | 'compact';
}

/**
 * Dual-mode reservation schedule & live session timer display:
 * - Before session start (SCHEDULED / READY / COMPLETED / CANCELLED):
 *   Prominent, large, bold START → END time typography with honest countdown/status.
 * - Once timer is started (ACTIVE):
 *   Transforms into a live 1-second ticking TIME REMAINING display synchronized
 *   with the running GameSession, plus Actual Start / Expected End / Elapsed / Duration on detail views.
 */
export const BookingTimelineCard: React.FC<BookingTimelineCardProps> = ({
  progress,
  liveTimer = null,
  setupLabel,
  playerCount,
  variant = 'card',
}) => {
  const isCompact = variant === 'compact';
  const isLiveRunning = Boolean(liveTimer?.isRunning && progress.phase === 'ACTIVE');
  const fillPercent = Math.max(
    0,
    Math.min(100, isLiveRunning && liveTimer ? liveTimer.progressPercent : progress.progressPercent),
  );
  const phaseClass = `is-${progress.phase.toLowerCase()}`;

  if (isLiveRunning && liveTimer) {
    const toneClass = liveTimer.isOverdue
      ? 'is-overdue'
      : liveTimer.isPaused
        ? 'is-paused'
        : 'is-live';

    return (
      <div
        className={`rd-bk-timeline-card is-active is-live-timer ${toneClass} ${isCompact ? 'is-compact' : ''}`}
        data-testid="booking-live-timer"
      >
        {/* Top Live Status Row */}
        <div className="rd-bk-live-top">
          <span className={`rd-bk-live-pill ${toneClass}`}>
            {liveTimer.isPaused ? (
              <PauseCircle size={13} />
            ) : (
              <span className="rd-bk-live-pulse" aria-hidden="true" />
            )}
            <span>
              {liveTimer.statusBadgeText} · {setupLabel}
            </span>
          </span>
          <span className="rd-bk-live-window tabular-nums">
            {liveTimer.actualStartLabel} → {liveTimer.expectedEndLabel}
          </span>
        </div>

        {/* Dominant 1-Second Live Remaining Countdown */}
        <div className="rd-bk-live-clock-row">
          <div className="rd-bk-live-clock-main">
            <span className="rd-bk-live-kicker">
              {liveTimer.isOverdue ? 'OVERTIME ELAPSED' : 'TIME REMAINING'}
            </span>
            <strong className="rd-bk-live-clock tabular-nums" aria-live="off">
              {liveTimer.remainingClockText}
            </strong>
          </div>
          <div className="rd-bk-live-clock-side">
            <span className="rd-bk-live-kicker">ELAPSED</span>
            <strong className="rd-bk-live-elapsed tabular-nums">{liveTimer.elapsedClockText}</strong>
          </div>
        </div>

        {/* Illuminated RD Orange Progress Track */}
        <div
          className="rd-bk-progress-track"
          role="progressbar"
          aria-label={`Live session remaining time ${liveTimer.remainingClockText}`}
          aria-valuenow={fillPercent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`rd-bk-progress-fill is-live-orange ${liveTimer.isOverdue ? 'is-overdue' : ''}`}
            style={{ width: `${Math.max(8, fillPercent)}%` }}
          >
            {fillPercent >= 16 && (
              <span className="rd-bk-progress-thumb" aria-hidden="true">
                <Gamepad2 size={13} />
              </span>
            )}
          </div>
          <span
            className={`rd-bk-progress-right-label tabular-nums ${fillPercent >= 62 ? 'is-on-fill' : ''}`}
          >
            {liveTimer.overtimeLabel ? liveTimer.overtimeLabel : `${fillPercent}% played`}
          </span>
        </div>

        {/* Extended Telemetry Grid for Booking Details Page */}
        {!isCompact && (
          <div className="rd-bk-live-stats-grid">
            <div className="rd-bk-live-stat">
              <span>Actual Start</span>
              <strong className="tabular-nums">{liveTimer.actualStartLabel}</strong>
            </div>
            <div className="rd-bk-live-stat">
              <span>Expected End</span>
              <strong className="tabular-nums">{liveTimer.expectedEndLabel}</strong>
            </div>
            <div className="rd-bk-live-stat">
              <span>Total Duration</span>
              <strong className="tabular-nums">{liveTimer.totalDurationLabel}</strong>
            </div>
            <div className="rd-bk-live-stat">
              <span>Players</span>
              <strong className="tabular-nums">
                {playerCount} {playerCount === 1 ? 'Player' : 'Players'}
              </strong>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`rd-bk-timeline-card ${phaseClass} ${isCompact ? 'is-compact' : ''}`}>
      {/* Prominent Side-by-Side START → END Time Grid */}
      <div className="rd-bk-timeline-schedule">
        <div className="rd-bk-timeline-endpoint is-start">
          <span className="rd-bk-timeline-kicker">Start</span>
          <strong className="rd-bk-timeline-time tabular-nums">{progress.startTimeLabel}</strong>
          <span className="rd-bk-timeline-sub">{progress.dateLabel}</span>
        </div>

        <div className="rd-bk-timeline-connector" aria-hidden="true">
          <span className="rd-bk-timeline-line" />
          <span className="rd-bk-timeline-arrow">
            <ArrowRight size={isCompact ? 16 : 19} strokeWidth={2.5} />
          </span>
          <span className="rd-bk-timeline-line" />
        </div>

        <div className="rd-bk-timeline-endpoint is-end">
          <span className="rd-bk-timeline-kicker">End</span>
          <strong className="rd-bk-timeline-time tabular-nums">{progress.endTimeLabel}</strong>
          <span className="rd-bk-timeline-sub">{progress.durationLabel}</span>
        </div>
      </div>

      {/* Compact Status & Arrival Info Strip */}
      <div className="rd-bk-timeline-status-bar">
        <div className="rd-bk-timeline-status-left">
          <span className="rd-bk-timeline-callout-label">{progress.statusHeadline}</span>
          {!isCompact && (
            <span className="rd-bk-timeline-callout-meta">
              {setupLabel} · {playerCount} {playerCount === 1 ? 'Player' : 'Players'}
            </span>
          )}
        </div>
        <strong className="rd-bk-timeline-callout-value tabular-nums">{progress.countdownLabel}</strong>
      </div>

      {/* Illuminated Progress Track */}
      <div
        className="rd-bk-progress-track"
        role="progressbar"
        aria-label={`${progress.statusHeadline}: ${progress.countdownLabel}`}
        aria-valuenow={fillPercent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`rd-bk-progress-fill ${phaseClass}`}
          style={{ width: `${fillPercent}%` }}
        >
          {fillPercent >= 16 && (
            <span className="rd-bk-progress-thumb" aria-hidden="true">
              <Clock size={13} />
            </span>
          )}
        </div>
        <span
          className={`rd-bk-progress-right-label tabular-nums ${fillPercent >= 62 ? 'is-on-fill' : ''}`}
        >
          {progress.rightMetaLabel}
        </span>
      </div>
    </div>
  );
};
