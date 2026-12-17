import { useMemo, useState } from 'react';
import { ArrowRight, Plus, RefreshCw } from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { formatClockTime12, isShopClosed } from '../../utils/timeFormat.ts';
import {
  buildSessionCardPresentation,
  countHomeSessionFilters,
  filterHomeSessions,
  type HomeSessionFilter,
} from '../../utils/dashboardModel.ts';
import {
  EmptyStateIllustration,
  StationIllustration,
  resolveStationVisualKind,
} from '../common/RdIllustrations.tsx';

interface DashboardLiveOperationsProps {
  sessions: GameSession[];
  now: number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onNavigateToSessions: (sessionId?: string) => void;
  onStartSession?: () => void;
}

export function DashboardLiveOperations({
  sessions,
  now,
  loading = false,
  error = null,
  onRetry,
  onNavigateToSessions,
  onStartSession,
}: DashboardLiveOperationsProps) {
  const [activeFilter, setActiveFilter] = useState<HomeSessionFilter>('all');

  const filterCounts = useMemo(() => countHomeSessionFilters(sessions, now), [sessions, now]);
  const filteredSessions = useMemo(
    () => filterHomeSessions(sessions, now, activeFilter),
    [sessions, now, activeFilter],
  );

  const visibleSessions = filteredSessions.slice(0, 6);
  const closed = isShopClosed(now);

  return (
    <section className="rd-hd-live-section" aria-labelledby="rd-hd-live-heading">
      <div className="rd-hd-section-head">
        <div>
          <h2 id="rd-hd-live-heading" className="rd-hd-section-title">
            Live Operations
          </h2>
          <p className="rd-hd-section-sub tabular-nums">
            {sessions.length === 0
              ? 'Floor clear · ready for players'
              : `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'} running now`}
          </p>
        </div>

        <button
          type="button"
          className="rd-hd-text-link"
          onClick={() => onNavigateToSessions()}
        >
          <span>View All Sessions</span>
          <ArrowRight size={15} />
        </button>
      </div>

      {/* Compact Interactive Filter Tabs (shown only when sessions exist) */}
      {sessions.length > 0 && (
        <div className="rd-hd-filter-strip" role="tablist" aria-label="Filter active sessions">
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'all'}
            className={`rd-hd-filter-chip ${activeFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => setActiveFilter('all')}
          >
            <span>All</span>
            <span className="rd-hd-filter-count tabular-nums">({filterCounts.all})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'running'}
            className={`rd-hd-filter-chip ${activeFilter === 'running' ? 'is-active' : ''}`}
            onClick={() => setActiveFilter('running')}
          >
            <span>Running</span>
            <span className="rd-hd-filter-count tabular-nums">({filterCounts.running})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'attention'}
            className={`rd-hd-filter-chip ${activeFilter === 'attention' ? 'is-active' : ''}`}
            onClick={() => setActiveFilter('attention')}
          >
            <span>Attention</span>
            <span className="rd-hd-filter-count tabular-nums">({filterCounts.attention})</span>
          </button>
        </div>
      )}

      {error ? (
        <div className="rd-hd-state-card is-error" role="alert">
          <div className="rd-hd-state-copy">
            <strong>Unable to sync live sessions</strong>
            <p>{error}</p>
          </div>
          {onRetry && (
            <button type="button" className="btn btn-secondary compact" onClick={onRetry}>
              <RefreshCw size={14} />
              <span>Retry</span>
            </button>
          )}
        </div>
      ) : loading && sessions.length === 0 ? (
        <div className="rd-hd-session-stack" aria-busy="true" aria-label="Loading active sessions">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="rd-hd-session-skeleton" />
          ))}
        </div>
      ) : sessions.length === 0 ? (
        <div className="rd-hd-empty-card">
          <EmptyStateIllustration variant="sessions" />
          <h3>{closed ? 'Lounge is currently closed' : 'All 16 gaming stations are open'}</h3>
          <p>
            {closed
              ? 'Operating hours are 10:00 AM – 11:30 PM.'
              : 'No active sessions on the floor right now.'}
          </p>
          {!closed && onStartSession && (
            <button type="button" className="btn btn-action-primary compact" onClick={onStartSession}>
              <Plus size={15} />
              <span>Start New Session</span>
            </button>
          )}
        </div>
      ) : visibleSessions.length === 0 ? (
        <div className="rd-hd-empty-card is-filtered">
          <h3>No stations in this filter</h3>
          <p>
            {activeFilter === 'attention'
              ? 'No sessions are ending soon, paused, or overdue right now.'
              : 'All currently active sessions need attention or are paused.'}
          </p>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => setActiveFilter('all')}
          >
            <span>Show All ({filterCounts.all})</span>
          </button>
        </div>
      ) : (
        <div className="rd-hd-session-stack" data-testid="home-live-sessions-list">
          {visibleSessions.map((session) => {
            const displayName = getPublicSetupName(session.stationId, session.stationName);
            const card = buildSessionCardPresentation(session, now);
            const visualKind = resolveStationVisualKind(session.stationName || session.stationId);
            const startIso = session.bookingId
              ? session.startTime
              : session.actualStartTime || session.startTime;
            const endIso = session.currentEndTime || session.endTime;
            const accent =
              card.tone === 'overdue'
                ? 'red'
                : card.tone === 'warning' || card.tone === 'paused'
                  ? 'amber'
                  : 'orange';
            const playerLabel =
              session.playerCount === 1 ? '1 player' : `${session.playerCount} players`;
            const customerDisplay = session.customerName?.trim() || 'Walk-in';

            return (
              <button
                key={session.id}
                type="button"
                className={`rd-hd-session-card is-tone-${card.tone}`}
                onClick={() => onNavigateToSessions(session.id)}
                aria-label={`Open ${displayName} session (${card.statusLabel}, ${card.remainingClockText})`}
              >
                {/* Row 1: Station Identity & Running Status */}
                <div className="rd-hd-session-head">
                  <div className="rd-hd-session-ident">
                    <div className="rd-hd-session-icon">
                      <StationIllustration kind={visualKind} accent={accent} size={38} />
                    </div>
                    <div className="rd-hd-session-title-row">
                      <strong className="rd-hd-station-name">{displayName}</strong>
                      <span className="rd-hd-station-code tabular-nums">{card.stationCode}</span>
                    </div>
                  </div>

                  <span className={`rd-hd-status-tag is-tone-${card.tone}`}>
                    <span className="rd-hd-status-dot" aria-hidden="true" />
                    <span>{card.statusLabel}</span>
                  </span>
                </div>

                {/* Row 2: Prominent Large Remaining-Time Hero + Start/End Window */}
                <div className="rd-hd-timer-hero">
                  <div className="rd-hd-timer-main">
                    <strong className={`rd-hd-timer-clock tabular-nums is-tone-${card.tone}`}>
                      {card.remainingClockText}
                    </strong>
                    <span className="rd-hd-timer-caption">{card.timerSubLabel}</span>
                  </div>

                  <div className="rd-hd-window-col tabular-nums">
                    <span className="rd-hd-window-label">Start → End</span>
                    <strong className="rd-hd-window-range">
                      {formatClockTime12(startIso)} – {card.isOpenTimer ? 'Open' : formatClockTime12(endIso)}
                    </strong>
                  </div>
                </div>

                {/* Row 3: Smooth Session Progress Indicator */}
                <div className="rd-hd-progress-wrap" aria-hidden="true">
                  <div className="rd-hd-progress-track">
                    <div
                      className={`rd-hd-progress-fill is-tone-${card.tone}`}
                      style={{ width: `${card.progressPercent}%` }}
                    >
                      <span className="rd-hd-progress-thumb" />
                    </div>
                  </div>
                </div>

                {/* Row 4: Clear, Readable Elapsed · Players · Customer Line */}
                <div className="rd-hd-session-meta-foot tabular-nums">
                  <span>Elapsed: {card.elapsedLabel}</span>
                  <span className="rd-hd-meta-sep" aria-hidden="true">·</span>
                  <span>{playerLabel}</span>
                  <span className="rd-hd-meta-sep" aria-hidden="true">·</span>
                  <span className="rd-hd-meta-customer">{customerDisplay}</span>
                </div>
              </button>
            );
          })}

          {filteredSessions.length > visibleSessions.length && (
            <button
              type="button"
              className="rd-hd-list-more-btn"
              onClick={() => onNavigateToSessions()}
            >
              <span>View all {filteredSessions.length} active sessions</span>
              <ArrowRight size={15} />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
