import { formatClockTime12 } from '../../utils/timeFormat.js';
import React from 'react';
import { GameSession, PublicSetupDef } from '@rd-dashboard/shared';
import { getSessionTiming } from '../../utils/sessionTiming.ts';

interface RailwayRowProps {
  setup: PublicSetupDef;
  session?: GameSession;
  now: number;
}

function formatHHMMSS(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
}

function formatMMSS(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return [m, s].map(v => String(v).padStart(2, '0')).join(':');
}

function formatClockTime(isoString: string): string { return formatClockTime12(isoString); }

export const RailwayRow: React.FC<RailwayRowProps> = ({ setup, session, now }) => {
  if (!session) {
    return (
      <tr className="railway-row available" id={`station-row-${setup.id}`}>
        <td className="col-setup">
          <span className="setup-name">{setup.name}</span>
        </td>
        <td className="col-players">—</td>
        <td className="col-start">—</td>
        <td className="col-end">—</td>
        <td className="col-running">—</td>
        <td className="col-remaining">
          <div className="remaining-cell">
            <span className="status-available">AVAILABLE</span>
          </div>
        </td>
      </tr>
    );
  }

  // Active or Paused session
  const timing = getSessionTiming(session, now);
  const isAdvanceBooking = Boolean(session.bookingId);
  const isPaused = Boolean(session.isPaused);
  const isTimeOver = timing.isOverdue;

  // Running time counts UP from authoritative progressStartMs
  const runningFormatted = formatHHMMSS(timing.elapsedSeconds);

  let progressPercent = 0;
  let remainingText = '';
  let rowClass = 'railway-row active';

  if (timing.isOpenTimer) {
    progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / 21600) * 100));
    remainingText = 'OPEN TIMER';
    if (isPaused) {
      rowClass = 'railway-row paused';
    }
  } else if (isTimeOver) {
    rowClass = 'railway-row time-over';
    // Progress bar stays visible in exact position, but is completely empty (0%)
    progressPercent = 0;

    // Visible overtime: public counter increases up to +10:00 (exact auto-end limit, no hidden 2m)
    remainingText = `TIME OVER +${formatMMSS(timing.visibleOverdueSeconds)}`;
  } else {
    // Normal active play: progress bar represents remaining percentage
    const plannedDurationSec = Math.max(1, timing.totalProgressSeconds);
    progressPercent = Math.min(100, Math.max(0, (timing.progressElapsedSeconds / plannedDurationSec) * 100));
    
    // Format remaining time MM:SS or HH:MM:SS
    const remSec = timing.remainingSeconds ?? 0;
    if (remSec >= 3600) {
      remainingText = formatHHMMSS(remSec);
    } else {
      remainingText = formatMMSS(remSec);
    }

    if (isPaused) {
      rowClass = 'railway-row paused';
    } else if (remSec <= 600) {
      rowClass = 'railway-row ending-soon';
    }
  }

  return (
    <tr className={rowClass} id={`station-row-${setup.id}`}>
      <td className="col-setup">
        <span className="setup-name">{setup.name}</span>
      </td>
      <td className="col-players">
        <span className="players-tag">{session.playerCount} P</span>
      </td>
      <td className="col-start">
        <span className="mono-time">{formatClockTime(isAdvanceBooking ? session.startTime : (session.actualStartTime || session.startTime))}</span>
      </td>
      <td className="col-end">
        <span className="mono-time">{formatClockTime(session.currentEndTime || session.endTime)}</span>
      </td>
      <td className="col-running">
        <span className="mono-time running-time">{runningFormatted}</span>
      </td>
      <td className="col-remaining">
        <div className="remaining-cell">
          <div className="railway-progress-track">
            <div
              className="railway-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <div className="remaining-info">
            {isPaused && <span className="paused-badge">⏸ PAUSED</span>}
            <span className={`mono-time ${isTimeOver ? 'time-over-text' : 'remaining-time'}`}>
              {remainingText}
            </span>
          </div>
        </div>
      </td>
    </tr>
  );
};
