import React from 'react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { formatClockTime12 } from '../../utils/timeFormat.js';
import { formatSessionDuration, formatSessionMinutesSeconds, getSessionTiming } from '../../utils/sessionTiming.ts';

interface LiveSessionCardProps {
  session: GameSession;
  index: number;
  now: number;
}

function formatClockTime(isoString?: string): string { return formatClockTime12(isoString); }

export const LiveSessionCard: React.FC<LiveSessionCardProps> = React.memo(({ session, index, now }) => {
  const setupPublicName = getPublicSetupName(session.stationId, session.stationName);
  const timing = getSessionTiming(session, now);
  const isOpenTimer = timing.isOpenTimer;
  const isAdvance = Boolean(session.bookingId);
  const isPaused = timing.isPaused;
  // For bookings, show the scheduled slot start so the display matches the timer anchor.
  const startTime = isAdvance
    ? formatClockTime(session.startTime)                        // scheduled slot start for bookings
    : formatClockTime(session.actualStartTime || session.startTime); // actual start for walk-ins
  const runningFormatted = formatSessionDuration(timing.elapsedSeconds);
  const endTime = isOpenTimer ? '—' : formatClockTime(session.currentEndTime || session.endTime);

  let progressPercent = 0;
  let remainingText = '';
  let rowStateClass = 'tv-row-active';
  let progressColor = '#9fb5c9';
  let isTimeOver = false;

  if (isOpenTimer) {
    // Open Timer: 6-hour visual reference scale (21600 seconds)
    // Starts completely EMPTY (0%). Fills linearly. Stays at 100% after 6h without ending.
    progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / 21600) * 100));
    progressColor = '#dfe7ef';
    if (isPaused) {
      rowStateClass = 'tv-row-paused';
    }
  } else {
    // Fixed Time Mode
    const diffSec = timing.remainingSeconds ?? 0;
    const plannedDurationSec = timing.totalProgressSeconds;
    isTimeOver = diffSec < 0;

    // Reservations receive a subdued slate-indigo rail; walk-ins use steel.
    progressColor = isAdvance ? '#a9b0c7' : '#9fb5c9';

    if (isTimeOver) {
      rowStateClass = 'tv-row-timeover';
      progressPercent = 0; // Empty progress bar on time over
      progressColor = '#d17b76';
      remainingText = timing.isInHiddenAutoEnd ? 'AUTO-ENDING' : `+${formatSessionMinutesSeconds(timing.visibleOverdueSeconds)}`;
    } else {
      progressPercent = Math.min(100, Math.max(0, (timing.progressElapsedSeconds / plannedDurationSec) * 100));

      if (diffSec >= 3600) {
        remainingText = formatSessionDuration(diffSec);
      } else {
        remainingText = formatSessionMinutesSeconds(diffSec);
      }

      if (isPaused) {
        rowStateClass = 'tv-row-paused';
      } else if (diffSec <= 600) {
        rowStateClass = 'tv-row-endingsoon';
      }
    }
  }

  return (
    <div className={`tv-session-row ${rowStateClass}`} id={`tv-session-${session.id}`}>
      {/* 1. Index # */}
      <div className="tv-cell col-index">
        <span className="tv-index-val">{String(index).padStart(2, '0')}</span>
      </div>

      {/* 2. Setup */}
      <div className="tv-cell col-setup">
        <span className="tv-setup-title">{setupPublicName}</span>
      </div>

      {/* 3. Players */}
      <div className="tv-cell col-players">
        <span className="tv-players-pill">{session.playerCount}P</span>
      </div>

      {/* 4. Session window — keeps scheduled context readable without squeezing the timers. */}
      <div className="tv-cell col-window">
        <div
          className="tv-session-window"
          aria-label={isOpenTimer
            ? `Started at ${startTime}. This session has no fixed end time.`
            : `Started at ${startTime}. Ends at ${endTime}.`}
        >
          <div className="tv-window-item tv-window-start">
            <span>START TIME</span>
            <strong>{startTime}</strong>
          </div>
          <div className={`tv-window-item tv-window-end${isOpenTimer ? ' is-open' : ''}`}>
            <span>END TIME</span>
            <strong>{endTime}</strong>
            {isOpenTimer && <small>NO FIXED END</small>}
          </div>
        </div>
      </div>

      {/* 5. Running time is deliberately prominent for reception viewing. */}
      <div className="tv-cell col-running">
        <span className="tv-timer-caption">RUNNING TIME</span>
        <span className="tv-running-value">{runningFormatted}</span>
      </div>

      {/* 6. Remaining / Time Over */}
      <div className="tv-cell col-remaining">
        <span className="tv-timer-caption">
          {isOpenTimer ? 'SESSION STATUS' : isTimeOver ? 'SESSION STATUS' : 'TIME LEFT'}
        </span>
        {isOpenTimer ? (
          isPaused ? <span className="tv-remaining-value paused">PAUSED</span> : <span className="tv-remaining-value open">OPEN TIMER</span>
        ) : isTimeOver ? (
          <span className="tv-remaining-value timeover" style={{ color: '#e1a09a', fontWeight: 800 }}>
            TIME OVER {remainingText}
          </span>
        ) : isPaused ? (
          <span className="tv-remaining-value paused">PAUSED {remainingText}</span>
        ) : (
          <span className={`tv-remaining-value ${progressColor === '#a9b0c7' ? 'advance' : 'remaining'}`} style={{ color: progressColor }}>
            {remainingText}
          </span>
        )}
      </div>

      {/* 7. Segmented progress rail */}
      <div className="tv-cell col-progress">
        <div className="tv-progress-track">
          <div
            className="tv-progress-fill"
            style={{
              width: `${progressPercent}%`,
              background: progressColor === '#dfe7ef'
                ? '#dfe7ef'
                : progressColor === '#a9b0c7'
                  ? 'linear-gradient(90deg, #7f8ca8 0%, #a9b0c7 100%)'
                  : progressColor === '#d17b76'
                    ? '#d17b76'
                    : 'linear-gradient(90deg, #718ca7 0%, #9fb5c9 100%)',
            }}
          />
        </div>
      </div>
    </div>
  );
});
