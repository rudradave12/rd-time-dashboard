import {
  ArrowRightLeft,
  Clock,
  Pause,
  Pencil,
  Play,
  Square,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { getSessionTiming } from '../../utils/sessionTiming.ts';
import { getSegmentTimingSnapshot } from '../../utils/transferSplitEngine.ts';
import { formatClockTime12, formatHHMMSS, formatMMSS } from '../../utils/timeFormat.js';
import { computeTimerRingMetrics } from '../../utils/timerRing.ts';

export interface IndividualRunningTimerModalProps {
  session: GameSession;
  now: number;
  hasUpcomingBooking?: boolean;
  isActionLoading?: boolean;
  onClose: () => void;
  onTogglePause: () => void;
  onOpenExtend: () => void;
  onOpenPlayers: () => void;
  onOpenEditTime: () => void;
  onOpenTransfer: () => void;
  onOpenFood: () => void;
  onOpenEnd: () => void;
}

export function IndividualRunningTimerModal({
  session,
  now,
  hasUpcomingBooking = false,
  isActionLoading = false,
  onClose,
  onTogglePause,
  onOpenExtend,
  onOpenPlayers,
  onOpenEditTime,
  onOpenTransfer,
  onOpenFood,
  onOpenEnd,
}: IndividualRunningTimerModalProps) {
  const timing = getSessionTiming(session, now);
  const segmentTiming = getSegmentTimingSnapshot(session, now);
  const setupName = getPublicSetupName(session.stationId, session.stationName);
  const isOpenTimer = timing.isOpenTimer;

  const progressPercent = isOpenTimer
    ? Math.min(100, Math.max(4, (timing.elapsedSeconds / (6 * 3600)) * 100))
    : timing.isOverdue
    ? 100
    : Math.min(100, Math.max(0, (timing.progressElapsedSeconds / Math.max(1, timing.totalProgressSeconds)) * 100));

  const ring = computeTimerRingMetrics({
    radius: 92,
    progressPercent,
    isPaused: timing.isPaused,
    isOverdue: timing.isOverdue,
    isOpenTimer,
  });

  const primaryClock = isOpenTimer
    ? formatHHMMSS(timing.elapsedSeconds)
    : timing.isOverdue
    ? `+${formatMMSS(timing.visibleOverdueSeconds)}`
    : formatHHMMSS(Math.max(0, timing.remainingSeconds ?? 0));

  const primaryClockLabel = isOpenTimer
    ? 'Elapsed Time'
    : timing.isOverdue
    ? 'Overdue'
    : 'Remaining';

  return (
    <div
      className="rd-timer-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rd-running-timer-title"
      onClick={onClose}
    >
      <div className="rd-timer-modal-card" onClick={(event) => event.stopPropagation()}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem' }}>
          <div>
            <span
              style={{
                display: 'inline-block',
                fontSize: '0.7rem',
                fontWeight: 800,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#FFAA65',
              }}
            >
              {ring.statusLabel} · {session.playerCount}P
              {session.tokenDisplay ? ` · ${session.tokenDisplay}` : ''}
            </span>
            <h2
              id="rd-running-timer-title"
              style={{ margin: '0.2rem 0 0', fontSize: '1.35rem', fontWeight: 900, color: '#FFFFFF' }}
            >
              {setupName}
            </h2>
            <span style={{ fontSize: '0.82rem', color: 'rgba(255, 246, 238, 0.72)' }}>
              {session.customerName || 'Walk-in Customer'}
            </span>
          </div>

          <button
            type="button"
            className="rd-timer-dark-btn"
            style={{ width: 40, minHeight: 40, padding: 0, borderRadius: 12 }}
            onClick={onClose}
            aria-label="Close live timer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Circular SVG Ring + Tabular Readout */}
        <div className="rd-timer-ring-stage">
          <svg className="rd-timer-ring-svg" viewBox="0 0 216 216" aria-hidden="true">
            <circle
              cx="108"
              cy="108"
              r="92"
              fill="none"
              stroke="rgba(255, 255, 255, 0.1)"
              strokeWidth="12"
            />
            <circle
              cx="108"
              cy="108"
              r="92"
              fill="none"
              stroke={ring.strokeColor}
              strokeWidth="12"
              strokeLinecap="round"
              strokeDasharray={ring.circumference}
              strokeDashoffset={ring.strokeDashoffset}
              style={{ transition: 'stroke-dashoffset 0.35s ease' }}
            />
          </svg>
          <div className="rd-timer-ring-center">
            <span
              style={{
                fontSize: '0.7rem',
                fontWeight: 800,
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                color: 'rgba(255, 246, 238, 0.7)',
              }}
            >
              {primaryClockLabel}
            </span>
            <span className="rd-timer-digits">{primaryClock}</span>
            <span style={{ fontSize: '0.74rem', color: 'rgba(255, 246, 238, 0.65)', marginTop: '0.2rem' }}>
              Elapsed {formatHHMMSS(timing.elapsedSeconds)}
            </span>
            {segmentTiming.hasPriorTransferSegment && (
              <span style={{ fontSize: '0.7rem', color: '#FFAA65', marginTop: '0.1rem' }}>
                This Setup {formatHHMMSS(segmentTiming.segmentElapsedSeconds)}
              </span>
            )}
          </div>
        </div>

        {/* Time Tiles */}
        <div className="rd-timer-meta-grid">
          <div className="rd-timer-meta-tile">
            <span>Start</span>
            <strong>{formatClockTime12(session.bookingId ? session.startTime : session.actualStartTime || session.startTime)}</strong>
          </div>
          <div className="rd-timer-meta-tile">
            <span>End</span>
            <strong>{isOpenTimer ? 'Open' : formatClockTime12(session.currentEndTime || session.endTime)}</strong>
          </div>
          <div className="rd-timer-meta-tile">
            <span>Food Items</span>
            <strong>{session.foodOrders?.length ?? 0}</strong>
          </div>
        </div>

        {/* Action Grid */}
        <div className="rd-timer-actions-grid">
          <button
            type="button"
            className="rd-timer-dark-btn is-primary"
            onClick={onTogglePause}
            disabled={isActionLoading}
          >
            {session.status === 'paused' ? <Play size={15} /> : <Pause size={15} />}
            <span>{session.status === 'paused' ? 'Resume Timer' : 'Pause Timer'}</span>
          </button>

          <button
            type="button"
            className="rd-timer-dark-btn"
            onClick={onOpenExtend}
            disabled={isOpenTimer || hasUpcomingBooking}
            title={
              isOpenTimer
                ? 'Open timer sessions run until closed manually'
                : hasUpcomingBooking
                ? 'Upcoming reservation blocks extension'
                : 'Extend session'
            }
          >
            <Clock size={15} />
            <span>{isOpenTimer ? 'Open Mode' : hasUpcomingBooking ? 'Blocked' : 'Extend Time'}</span>
          </button>

          <button type="button" className="rd-timer-dark-btn" onClick={onOpenPlayers}>
            <Users size={15} />
            <span>Players ({session.playerCount}P)</span>
          </button>

          <button type="button" className="rd-timer-dark-btn" onClick={onOpenFood}>
            <Utensils size={15} />
            <span>Food &amp; Bill</span>
          </button>

          <button type="button" className="rd-timer-dark-btn" onClick={onOpenEditTime}>
            <Pencil size={15} />
            <span>Edit Start</span>
          </button>

          <button type="button" className="rd-timer-dark-btn" onClick={onOpenTransfer}>
            <ArrowRightLeft size={15} />
            <span>Transfer</span>
          </button>

          <button type="button" className="rd-timer-dark-btn is-danger" onClick={onOpenEnd}>
            <Square size={15} />
            <span>End Session &amp; Bill</span>
          </button>
        </div>
      </div>
    </div>
  );
}
