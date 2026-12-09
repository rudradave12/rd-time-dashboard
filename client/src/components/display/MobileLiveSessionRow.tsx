import React from 'react';
import { DisplayLayoutMode, GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { formatClockTime12 } from '../../utils/timeFormat.js';
import { formatSessionDuration, formatSessionMinutesSeconds, getSessionTiming } from '../../utils/sessionTiming.ts';

interface MobileLiveSessionRowProps {
  session: GameSession;
  index: number;
  now: number;
  layoutMode?: DisplayLayoutMode;
  isLandscape?: boolean;
}

function formatClockTime(value?: string): string {
  return formatClockTime12(value);
}

export const MobileLiveSessionRow: React.FC<MobileLiveSessionRowProps> = React.memo(({
  session,
  index,
  now,
  layoutMode = 'board',
  isLandscape = false,
}) => {
  const setupName = getPublicSetupName(session.stationId, session.stationName);
  const timing = getSessionTiming(session, now);
  const isOpenTimer = timing.isOpenTimer;
  const isPaused = timing.isPaused;
  const isAdvance = Boolean(session.bookingId);
  const startTime = isAdvance
    ? formatClockTime(session.startTime)                          // scheduled slot start for bookings
    : formatClockTime(session.actualStartTime || session.startTime); // actual start for walk-ins
  const endTime = isOpenTimer ? 'OPEN' : formatClockTime(session.currentEndTime || session.endTime);
  const runningFormatted = formatSessionDuration(timing.elapsedSeconds);

  let progressPercent = 0;
  let progressColor = '#9fb5c9';
  let stateLabel = 'TIME LEFT';
  let stateValue = '—';
  let statusBadgeLabel = 'LIVE';
  let rowStateClass = 'tv-row-active';
  const isCardMode = layoutMode === 'spotlight' || layoutMode === 'focus' || layoutMode === 'smart';

  if (isOpenTimer) {
    progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / 21600) * 100));
    progressColor = '#dfe7ef';
    stateLabel = 'STATUS';
    stateValue = isPaused ? 'PAUSED' : 'OPEN TIMER';
    statusBadgeLabel = isPaused ? 'PAUSED' : 'OPEN';
    if (isPaused) rowStateClass = 'tv-row-paused';
  } else {
    const remainingSeconds = timing.remainingSeconds ?? 0;
    progressColor = isAdvance ? '#a9b0c7' : '#9fb5c9';

    if (remainingSeconds < 0) {
      rowStateClass = 'tv-row-timeover';
      progressPercent = 0;
      progressColor = '#d17b76';
      stateLabel = timing.isInHiddenAutoEnd ? 'ENDING SOON' : 'TIME OVER';
      statusBadgeLabel = timing.isInHiddenAutoEnd ? 'ENDING' : 'TIME OVER';
      stateValue = timing.isInHiddenAutoEnd ? 'AUTO-ENDING' : `+${formatSessionMinutesSeconds(timing.visibleOverdueSeconds)}`;
    } else {
      progressPercent = Math.min(100, Math.max(0, (timing.progressElapsedSeconds / Math.max(1, timing.totalProgressSeconds)) * 100));
      stateValue = remainingSeconds >= 3600
        ? formatSessionDuration(remainingSeconds)
        : formatSessionMinutesSeconds(remainingSeconds);

      if (isPaused) {
        rowStateClass = 'tv-row-paused';
        stateLabel = 'STATUS';
        statusBadgeLabel = 'PAUSED';
        stateValue = 'PAUSED';
      } else if (remainingSeconds <= 600) {
        rowStateClass = 'tv-row-endingsoon';
        statusBadgeLabel = 'ENDING';
      }
    }
  }

  const progressBarGradient = progressColor === '#dfe7ef'
    ? '#dfe7ef'
    : progressColor === '#a9b0c7'
      ? 'linear-gradient(90deg, #7f8ca8 0%, #a9b0c7 100%)'
      : progressColor === '#d17b76'
        ? '#d17b76'
        : 'linear-gradient(90deg, #718ca7 0%, #9fb5c9 100%)';

  // 1. Mobile Large Timer Board Mode ('focus') — Dedicated mobile composition
  if (layoutMode === 'focus') {
    return (
      <article
        className={`tv-phone-card tv-phone-card-focus ${rowStateClass}`}
        id={`tv-phone-card-${session.id}`}
        aria-label={`${setupName} large timer pass`}
      >
        {/* Tier 1: SETUP + PLAYER */}
        <header className="tv-phone-card-header">
          <div className="tv-phone-card-station">
            <span className="tv-phone-index">{String(index).padStart(2, '0')}</span>
            <strong className="tv-phone-card-setup">{setupName}</strong>
          </div>
          <span className="tv-phone-players">{session.playerCount}P</span>
        </header>

        {/* Tier 2: BIG TIME LEFT (Visual Hero) */}
        <div className={`tv-phone-focus-hero ${rowStateClass}`}>
          <div className="tv-phone-focus-hero-label">
            <span>{isOpenTimer ? 'SESSION STATUS' : stateLabel}</span>
            <small>{isOpenTimer ? 'OPEN' : rowStateClass === 'tv-row-timeover' ? 'OVERDUE' : isPaused ? 'PAUSED' : 'REMAINING'}</small>
          </div>
          <div className={`tv-phone-focus-big-digits ${rowStateClass}`}>
            {stateValue}
          </div>
        </div>

        {/* Tier 3: START → END */}
        <div className="tv-phone-card-window-strip">
          <div className="tv-phone-window-pill">
            <span className="tv-phone-window-label">START</span>
            <strong className="tv-phone-window-time">{startTime}</strong>
          </div>
          <span className="tv-phone-window-arrow">→</span>
          <div className="tv-phone-window-pill tv-phone-window-end-pill">
            <span className="tv-phone-window-label">END</span>
            <strong className="tv-phone-window-time">{endTime}</strong>
          </div>
        </div>

        {/* Tier 4: RUNNING + STATUS */}
        <div className="tv-phone-focus-meta-row">
          <div className="tv-phone-focus-meta-item">
            <small>RUNNING TIME</small>
            <b>{runningFormatted}</b>
          </div>
          <div className="tv-phone-focus-meta-item">
            <small>STATUS</small>
            <span className={`tv-phone-status-pill ${rowStateClass}`}>
              <span className="tv-phone-status-dot" />
              {statusBadgeLabel}
            </span>
          </div>
        </div>

        {/* Tier 5: PROGRESS */}
        <div className="tv-phone-progress-wrap">
          <div className="tv-phone-progress" aria-label={`Session progress ${Math.round(progressPercent)} percent`}>
            <span style={{ width: `${progressPercent}%`, background: progressBarGradient }} />
          </div>
        </div>
      </article>
    );
  }

  // 2. Mobile Spotlight & Smart Card Mode (Fintech pass design like Samsung Wallet / GPay / Paytm)
  if (isCardMode) {
    return (
      <article
        className={`tv-phone-card tv-phone-card-${layoutMode} ${rowStateClass}`}
        id={`tv-phone-card-${session.id}`}
        aria-label={`${setupName} mobile session pass`}
      >
        {/* 1. Header: Index + Setup Name + Player Pill + Status Pill */}
        <header className="tv-phone-card-header">
          <div className="tv-phone-card-station">
            <span className="tv-phone-index">{String(index).padStart(2, '0')}</span>
            <strong className="tv-phone-card-setup">{setupName}</strong>
          </div>
          <div className="tv-phone-card-header-tags">
            <span className="tv-phone-players">{session.playerCount}P</span>
            <span className={`tv-phone-status-pill ${rowStateClass}`}>
              <span className="tv-phone-status-dot" />
              {statusBadgeLabel}
            </span>
          </div>
        </header>

        {/* 2. Hero Dual Timer Display: RUNNING TIME & REMAINING TIME */}
        <div className="tv-phone-card-hero">
          {/* Running Time (Extra Large) */}
          <div className="tv-phone-hero-cell tv-phone-hero-running">
            <div className="tv-phone-hero-caption">
              <span>RUNNING TIME</span>
              <small>ELAPSED</small>
            </div>
            <div className="tv-phone-hero-digits tv-phone-running-digits">
              {runningFormatted}
            </div>
          </div>

          <div className="tv-phone-hero-divider" />

          {/* Remaining Time / Time Over / Status (Extra Large) */}
          <div className={`tv-phone-hero-cell tv-phone-hero-remaining ${rowStateClass}`}>
            <div className="tv-phone-hero-caption">
              <span>{isOpenTimer ? 'SESSION STATUS' : stateLabel}</span>
              <small>{isOpenTimer ? 'OPEN' : rowStateClass === 'tv-row-timeover' ? 'OVERDUE' : isPaused ? 'HOLD' : 'LEFT'}</small>
            </div>
            <div className={`tv-phone-hero-digits tv-phone-remaining-digits ${rowStateClass}`}>
              {stateValue}
            </div>
          </div>
        </div>

        {/* 3. Session Window: START TIME → END TIME (Fintech Pass Strip) */}
        <div className="tv-phone-card-window-strip">
          <div className="tv-phone-window-pill">
            <span className="tv-phone-window-label">START</span>
            <strong className="tv-phone-window-time">{startTime}</strong>
          </div>
          <span className="tv-phone-window-arrow">→</span>
          <div className="tv-phone-window-pill tv-phone-window-end-pill">
            <span className="tv-phone-window-label">END</span>
            <strong className="tv-phone-window-time">{endTime}</strong>
          </div>
        </div>

        {/* 4. Session Progress Bar with Glowing Knob */}
        <div className="tv-phone-progress-wrap">
          <div className="tv-phone-progress" aria-label={`Session progress ${Math.round(progressPercent)} percent`}>
            <span style={{ width: `${progressPercent}%`, background: progressBarGradient }} />
          </div>
        </div>
      </article>
    );
  }

  // 3. Mobile Standard Board in Landscape Mode (5 rows per page)
  if (isLandscape) {
    return (
      <article className={`tv-phone-session-row tv-phone-row-landscape ${rowStateClass}`} id={`tv-phone-row-${session.id}`}>
        <div className="tv-phone-landscape-row-inner">
          <div className="tv-phone-landscape-col-setup">
            <span className="tv-phone-index">{String(index).padStart(2, '0')}</span>
            <strong className="tv-phone-setup-name">{setupName}</strong>
          </div>
          <span className="tv-phone-players">{session.playerCount}P</span>

          <div className="tv-phone-landscape-col-window">
            <small>START → END</small>
            <b className="tv-phone-window-val">{startTime} → {endTime}</b>
          </div>

          <div className="tv-phone-landscape-col-run">
            <small>RUNNING TIME</small>
            <b className="tv-phone-timer-val tv-phone-running-val">{runningFormatted}</b>
          </div>

          <div className="tv-phone-landscape-col-remain">
            <small>{stateLabel}</small>
            <b className={`tv-phone-timer-val tv-phone-remain-val ${rowStateClass}`}>{stateValue}</b>
          </div>

          <span className={`tv-phone-status-pill ${rowStateClass}`}>
            <span className="tv-phone-status-dot" />
            {statusBadgeLabel}
          </span>
        </div>
        <div className="tv-phone-progress-wrap">
          <div className="tv-phone-progress" aria-label={`Session progress ${Math.round(progressPercent)} percent`}>
            <span style={{ width: `${progressPercent}%`, background: progressBarGradient }} />
          </div>
        </div>
      </article>
    );
  }

  // 4. Mobile Standard Board in Portrait Mode (6 rows per page)
  // Hierarchy: SETUP + PLAYER + STATUS -> START → END -> RUNNING + TIME LEFT -> PROGRESS
  return (
    <article className={`tv-phone-session-row tv-phone-row-portrait ${rowStateClass}`} id={`tv-phone-row-${session.id}`}>
      {/* ROW 1: SETUP + PLAYER + STATUS */}
      <div className="tv-phone-row-1">
        <div className="tv-phone-row-1-setup">
          <span className="tv-phone-index">{String(index).padStart(2, '0')}</span>
          <strong className="tv-phone-setup-name">{setupName}</strong>
        </div>
        <div className="tv-phone-row-1-badges">
          <span className="tv-phone-players">{session.playerCount}P</span>
          <span className={`tv-phone-status-pill ${rowStateClass}`}>
            <span className="tv-phone-status-dot" />
            {statusBadgeLabel}
          </span>
        </div>
      </div>

      {/* ROW 2: START TIME → END TIME WINDOW */}
      <div className="tv-phone-row-2-window">
        <span className="tv-phone-board-window-tag">START → END</span>
        <span className="tv-phone-window-val">{startTime} → {endTime}</span>
      </div>

      {/* ROW 3: DUAL HERO TIMERS (RUNNING & TIME LEFT) - EXTRA LARGE */}
      <div className="tv-phone-row-3-timers">
        <div className="tv-phone-row-2-item col-run">
          <small>RUNNING TIME</small>
          <b className="tv-phone-timer-val tv-phone-running-val">{runningFormatted}</b>
        </div>
        <div className="tv-phone-row-2-item col-left">
          <small>{stateLabel}</small>
          <b className={`tv-phone-timer-val tv-phone-digits ${rowStateClass}`}>{stateValue}</b>
        </div>
      </div>

      {/* ROW 4: PROGRESS BAR */}
      <div className="tv-phone-progress-wrap">
        <div className="tv-phone-progress" aria-label={`Session progress ${Math.round(progressPercent)} percent`}>
          <span style={{ width: `${progressPercent}%`, background: progressBarGradient }} />
        </div>
      </div>
    </article>
  );
});
