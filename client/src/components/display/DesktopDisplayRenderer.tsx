import React from 'react';
import { DisplayLayoutMode, GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { formatClockTime12 } from '../../utils/timeFormat.js';
import { formatSessionDuration, formatSessionMinutesSeconds, getSessionTiming } from '../../utils/sessionTiming.ts';
import { LiveSessionCard } from './LiveSessionCard.tsx';

interface DesktopDisplayRendererProps {
  sessions: GameSession[];
  emptySlotsCount: number;
  currentPage: number;
  sessionsPerPage: number;
  now: number;
  layoutMode: DisplayLayoutMode;
}

function formatClockTime(isoString?: string): string {
  return formatClockTime12(isoString);
}

interface SpotlightCardProps {
  session: GameSession;
  index: number;
  now: number;
  mode: 'spotlight' | 'focus' | 'smart';
}

const DesktopSpotlightCard: React.FC<SpotlightCardProps> = React.memo(({ session, index, now, mode }) => {
  const setupName = getPublicSetupName(session.stationId, session.stationName);
  const timing = getSessionTiming(session, now);
  const isOpenTimer = timing.isOpenTimer;
  const isAdvance = Boolean(session.bookingId);
  const isPaused = timing.isPaused;
  const startTime = isAdvance
    ? formatClockTime(session.startTime)                          // scheduled slot start for bookings
    : formatClockTime(session.actualStartTime || session.startTime); // actual start for walk-ins
  const endTime = isOpenTimer ? '—' : formatClockTime(session.currentEndTime || session.endTime);
  const runningFormatted = formatSessionDuration(timing.elapsedSeconds);

  let progressPercent = 0;
  let remainingText = '';
  let rowStateClass = 'tv-row-active';
  let statusBadgeLabel = 'LIVE';
  let progressColor = '#9fb5c9';
  let isTimeOver = false;

  if (isOpenTimer) {
    progressPercent = Math.min(100, Math.max(0, (timing.elapsedSeconds / 21600) * 100));
    progressColor = '#dfe7ef';
    remainingText = 'OPEN TIMER';
    statusBadgeLabel = isPaused ? 'PAUSED' : 'OPEN TIMER';
    if (isPaused) {
      rowStateClass = 'tv-row-paused';
    }
  } else {
    const diffSec = timing.remainingSeconds ?? 0;
    const plannedDurationSec = Math.max(1, timing.totalProgressSeconds);
    isTimeOver = diffSec < 0;
    progressColor = isAdvance ? '#a9b0c7' : '#9fb5c9';

    if (isTimeOver) {
      rowStateClass = 'tv-row-timeover';
      statusBadgeLabel = timing.isInHiddenAutoEnd ? 'ENDING' : 'TIME OVER';
      progressPercent = 0;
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
        statusBadgeLabel = 'PAUSED';
      } else if (diffSec <= 600) {
        rowStateClass = 'tv-row-endingsoon';
        statusBadgeLabel = 'ENDING SOON';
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

  return (
    <article
      className={`tv-spotlight-card ${rowStateClass} tv-spotlight-mode-${mode}`}
      id={`tv-desktop-card-${session.id}`}
      aria-label={`${setupName} spotlight live card`}
    >
      {/* Top Header: Index, Setup Title, Player Count */}
      <header className="tv-spotlight-header">
        <div className="tv-spotlight-header-left">
          <span className="tv-spotlight-index">{String(index).padStart(2, '0')}</span>
          <h2 className="tv-spotlight-setup-title">{setupName}</h2>
        </div>
        <div className="tv-spotlight-header-right">
          <span className="tv-players-pill">{session.playerCount}P</span>
        </div>
      </header>

      {/* Hero Block: Countdown / Time Remaining is the central hero */}
      <div className="tv-spotlight-hero">
        <div className="tv-spotlight-hero-topline">
          <span className="tv-spotlight-hero-caption">
            {isOpenTimer ? 'SESSION RUNTIME' : isTimeOver ? 'TIME OVERRUN' : 'TIME REMAINING'}
          </span>
          <span className={`tv-spotlight-status-badge ${rowStateClass}`}>
            {statusBadgeLabel}
          </span>
        </div>
        <div className="tv-spotlight-hero-digits">
          {isOpenTimer ? runningFormatted : remainingText}
        </div>
      </div>

      {/* Metadata Sub-Row: Start Time, End Time, Running Time in balanced 3-column layout */}
      <div className="tv-spotlight-meta-grid">
        <div className="tv-spotlight-meta-col">
          <span className="tv-spotlight-meta-label">START TIME</span>
          <strong className="tv-spotlight-meta-val">{startTime}</strong>
        </div>
        <div className="tv-spotlight-meta-col">
          <span className="tv-spotlight-meta-label">END TIME</span>
          <strong className="tv-spotlight-meta-val">{endTime}</strong>
          {isOpenTimer && <small className="tv-spotlight-meta-sub">OPEN END</small>}
        </div>
        <div className="tv-spotlight-meta-col">
          <span className="tv-spotlight-meta-label">RUNNING TIME</span>
          <strong className="tv-spotlight-meta-val">{runningFormatted}</strong>
        </div>
      </div>

      {/* Progress Track */}
      <div className="tv-spotlight-progress-wrap">
        <div className="tv-progress-track">
          <div
            className="tv-progress-fill"
            style={{
              width: `${progressPercent}%`,
              background: progressBarGradient,
            }}
          />
        </div>
      </div>
    </article>
  );
});

export const DesktopDisplayRenderer: React.FC<DesktopDisplayRendererProps> = ({
  sessions,
  emptySlotsCount,
  currentPage,
  sessionsPerPage,
  now,
  layoutMode,
}) => {
  // 1. Premium Spotlight (2 showcase cards)
  if (layoutMode === 'spotlight') {
    return (
      <div className="tv-desktop-spotlight-board" key={`spotlight-page-${currentPage}`}>
        {sessions.map((session, index) => (
          <DesktopSpotlightCard
            key={session.id}
            index={currentPage * sessionsPerPage + index + 1}
            session={session}
            now={now}
            mode="spotlight"
          />
        ))}
        {Array.from({ length: emptySlotsCount }).map((_, emptyIndex) => {
          const slotNum = currentPage * sessionsPerPage + sessions.length + emptyIndex + 1;
          return (
            <div key={`spotlight-empty-${emptyIndex}`} className="tv-spotlight-card tv-row-empty">
              <header className="tv-spotlight-header">
                <span className="tv-spotlight-index">{String(slotNum).padStart(2, '0')}</span>
                <span className="tv-spotlight-setup-title" style={{ opacity: 0.35 }}>AVAILABLE SETUP</span>
              </header>
              <div className="tv-spotlight-hero" style={{ opacity: 0.25 }}>
                <span className="tv-spotlight-hero-caption">READY FOR PLAY</span>
                <div className="tv-spotlight-hero-digits">— : —</div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  // 2. Large Timer Board / Focus (4 cards in 2x2 grid)
  if (layoutMode === 'focus') {
    return (
      <div className="tv-desktop-focus-board" key={`focus-page-${currentPage}`}>
        {sessions.map((session, index) => (
          <DesktopSpotlightCard
            key={session.id}
            index={currentPage * sessionsPerPage + index + 1}
            session={session}
            now={now}
            mode="focus"
          />
        ))}
        {Array.from({ length: emptySlotsCount }).map((_, emptyIndex) => {
          const slotNum = currentPage * sessionsPerPage + sessions.length + emptyIndex + 1;
          return (
            <div key={`focus-empty-${emptyIndex}`} className="tv-spotlight-card tv-row-empty tv-spotlight-mode-focus">
              <header className="tv-spotlight-header">
                <span className="tv-spotlight-index">{String(slotNum).padStart(2, '0')}</span>
                <span className="tv-spotlight-setup-title" style={{ opacity: 0.35 }}>AVAILABLE</span>
              </header>
              <div className="tv-spotlight-hero" style={{ opacity: 0.25 }}>
                <div className="tv-spotlight-hero-digits" style={{ fontSize: '2.5rem' }}>— : —</div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  // 3. Smart Display Panel (4-card adaptive high-impact presentation)
  if (layoutMode === 'smart') {
    return (
      <div className="tv-desktop-smart-board" key={`smart-page-${currentPage}`}>
        {sessions.map((session, index) => (
          <DesktopSpotlightCard
            key={session.id}
            index={currentPage * sessionsPerPage + index + 1}
            session={session}
            now={now}
            mode="smart"
          />
        ))}
        {Array.from({ length: emptySlotsCount }).map((_, emptyIndex) => {
          const slotNum = currentPage * sessionsPerPage + sessions.length + emptyIndex + 1;
          return (
            <div key={`smart-empty-${emptyIndex}`} className="tv-spotlight-card tv-row-empty tv-spotlight-mode-smart">
              <header className="tv-spotlight-header">
                <span className="tv-spotlight-index">{String(slotNum).padStart(2, '0')}</span>
                <span className="tv-spotlight-setup-title" style={{ opacity: 0.45 }}>STATION AVAILABLE</span>
              </header>
              <div className="tv-spotlight-hero" style={{ opacity: 0.35 }}>
                <span className="tv-spotlight-hero-caption">READY FOR NEXT PLAYER</span>
                <div className="tv-spotlight-hero-digits" style={{ fontSize: '2.5rem' }}>00:00:00</div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  // 4. Station Board / Standard (8-row departure board table)
  return (
    <div className="tv-scoreboard-table">
      <div className="tv-col-header">
        <div className="tv-header-cell col-index">#</div>
        <div className="tv-header-cell col-setup">SETUP</div>
        <div className="tv-header-cell col-players">PLAYERS</div>
        <div className="tv-header-cell col-window">SESSION WINDOW</div>
        <div className="tv-header-cell col-running">RUNNING TIME</div>
        <div className="tv-header-cell col-remaining">TIME LEFT / STATUS</div>
        <div className="tv-header-cell col-progress">SESSION PROGRESS</div>
      </div>

      <div className="tv-scoreboard-rows" key={`page-${currentPage}`}>
        {sessions.map((session, index) => (
          <LiveSessionCard
            key={session.id}
            index={currentPage * sessionsPerPage + index + 1}
            session={session}
            now={now}
          />
        ))}

        {Array.from({ length: emptySlotsCount }).map((_, emptyIndex) => {
          const rowNumber = currentPage * sessionsPerPage + sessions.length + emptyIndex + 1;
          return (
            <div key={`tv-empty-${emptyIndex}`} className="tv-session-row tv-row-empty">
              <div className="tv-cell col-index">
                <span className="tv-index-val" style={{ color: 'rgba(255,255,255,0.18)' }}>
                  {String(rowNumber).padStart(2, '0')}
                </span>
              </div>
              <div className="tv-cell col-setup" />
              <div className="tv-cell col-players" />
              <div className="tv-cell col-window" />
              <div className="tv-cell col-running" />
              <div className="tv-cell col-remaining" />
              <div className="tv-cell col-progress" />
            </div>
          );
        })}
      </div>
    </div>
  );
};
