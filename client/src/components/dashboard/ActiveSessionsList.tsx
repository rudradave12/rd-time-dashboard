import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useState } from 'react';
import { Gamepad2, Plus, Pause, Play, UserPlus, StopCircle, Clock, Users } from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { pauseSessionApi, resumeSessionApi } from '../../services/api.ts';
import { VISIBLE_OVERTIME_SECONDS } from '../../utils/sessionTiming.ts';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { PlayerChangeModal } from '../session/PlayerChangeModal.tsx';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import { SessionCompletionToast } from '../session/SessionCompletionToast.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';

interface ActiveSessionsListProps {
  sessions: GameSession[];
  now: number;
  onQuickStart: () => void;
  onSessionUpdated: () => void;
}

export function ActiveSessionsList({ sessions, now, onQuickStart, onSessionUpdated }: ActiveSessionsListProps) {
  const [selectedForExtend, setSelectedForExtend] = useState<GameSession | null>(null);
  const [selectedForPlayers, setSelectedForPlayers] = useState<GameSession | null>(null);
  const [selectedForEnd, setSelectedForEnd] = useState<GameSession | null>(null);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  const formatDigits = (totalSeconds: number) => {
    const s = Math.max(0, Math.floor(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  };

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleTogglePause = async (session: GameSession) => {
    setActionLoadingId(session.id);
    try {
      if (session.isPaused) {
        await resumeSessionApi(session.id);
      } else {
        await pauseSessionApi(session.id);
      }
      onSessionUpdated();
    } catch (err) {
      console.error('Failed to toggle pause:', err);
    } finally {
      setActionLoadingId(null);
    }
  };

  return (
    <div className="dashboard-section card" style={{ marginBottom: '1.5rem' }}>
      <div className="section-header">
        <div className="section-title">
          <Gamepad2 size={18} color="var(--accent-cyan)" />
          <span>PLAYING NOW (ACTIVE SESSIONS)</span>
        </div>
        <span className={`badge ${sessions.length > 0 ? 'badge-success' : 'badge-neutral'}`}>
          {sessions.length} Active
        </span>
      </div>

      {sessions.length === 0 ? (
        <div className="empty-state-box">
          <div className="empty-state-icon">
            <Gamepad2 size={32} color="var(--accent-cyan)" />
          </div>
          <h3 className="empty-state-title">No Active Sessions</h3>
          <p className="empty-state-description">
            All 16 physical stations are currently available. Start a walk-in or launch an upcoming booking.
          </p>
          <button className="btn btn-action-primary" onClick={onQuickStart} style={{ marginTop: '0.75rem' }}>
            <Plus size={15} />
            <span>Start Immediate Session</span>
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '0.75rem' }}>
          {sessions.map((s) => {
            const startMs = new Date(s.actualStartTime || s.startTime).getTime();
            const endMs = new Date(s.currentEndTime || s.endTime).getTime();
            const plannedSec = (s.plannedDurationMinutes || 60) * 60;
            const totalPauseSec = s.totalPauseSeconds || 0;

            // If paused, freezing timestamps
            let playedSeconds = 0;
            let remainingSeconds = 0;
            let isOverdue = false;
            let overdueSeconds = 0;

            if (s.isPaused) {
              const pauseStartMs = s.currentPauseStart ? new Date(s.currentPauseStart).getTime() : now;
              playedSeconds = Math.max(0, Math.floor((pauseStartMs - startMs) / 1000) - totalPauseSec);
              const diffSec = Math.floor((endMs - pauseStartMs) / 1000);
              if (diffSec < 0) {
                isOverdue = true;
                overdueSeconds = Math.abs(diffSec);
                remainingSeconds = 0;
              } else {
                remainingSeconds = diffSec;
              }
            } else {
              playedSeconds = Math.max(0, Math.floor((now - startMs) / 1000) - totalPauseSec);
              const diffSec = Math.floor((endMs - now) / 1000);
              if (diffSec < 0) {
                isOverdue = true;
                overdueSeconds = Math.abs(diffSec);
                remainingSeconds = 0;
              } else {
                remainingSeconds = diffSec;
              }
            }

            // Progress bar counts DOWN (remaining / total), 0% when overdue
            const remainingPercent = isOverdue ? 0 : Math.max(0, Math.min(100, (remainingSeconds / plannedSec) * 100));
            const isTimeUp = isOverdue;
            const displayName = getPublicSetupName(s.stationId, s.stationName);

            const cardStateClass = s.isPaused
              ? 'paused'
              : isOverdue
              ? 'time-over'
              : remainingSeconds <= 600
              ? 'ending-soon'
              : '';

            return (
              <div 
                key={s.id}
                id={`active-session-${s.id}`}
                className={`active-session-card ${cardStateClass}`}
              >
                {/* Top Row: Station, Customer, Status */}
                <div className="session-card-top">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <span className="session-setup-badge">
                      {displayName}
                    </span>
                    {s.setupTitle && s.setupTitle !== s.stationName && (
                      <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                        {s.setupTitle}
                      </span>
                    )}
                    <span className="badge badge-neutral" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                      <Users size={12} />
                      {s.playerCount} Players
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    {s.isPaused ? (
                      <span className="badge badge-warning" style={{ fontWeight: 700, padding: '0.25rem 0.6rem' }}>
                        ⏸ PAUSED
                      </span>
                    ) : isOverdue ? (
                      <span className="badge badge-danger" style={{ fontWeight: 800 }}>
                        <span className="pulse-dot" style={{ background: 'var(--accent-rose)' }} />
                        {overdueSeconds > VISIBLE_OVERTIME_SECONDS
                          ? 'AUTO-ENDING'
                          : <>TIME OVER (+{formatDigits(Math.min(VISIBLE_OVERTIME_SECONDS, overdueSeconds))})</>}
                      </span>
                    ) : (
                      <span className="badge badge-success">
                        <span className="pulse-dot" />
                        IN PLAY
                      </span>
                    )}
                  </div>
                </div>

                {/* Customer Group Name */}
                <div className="session-customer-name">
                  {s.customerName}
                </div>

                {/* Timing Grid: STARTED, ENDS, PLAYED (UP), REMAINING (DOWN) */}
                <div className="session-times-grid">
                  <div className="session-time-block">
                    <span className="session-time-label">STARTED</span>
                    <span className="session-time-val">
                      {formatTime(s.actualStartTime || s.startTime)}
                    </span>
                  </div>

                  <div className="session-time-block">
                    <span className="session-time-label">ENDS</span>
                    <span className="session-time-val">
                      {formatTime(s.currentEndTime || s.endTime)}
                    </span>
                  </div>

                  <div className="session-time-block">
                    <span className="session-time-label">PLAYED (UP)</span>
                    <span className="session-time-val running">
                      {formatDigits(playedSeconds)}
                    </span>
                  </div>

                  <div className="session-time-block">
                    <span className="session-time-label" style={{ color: isOverdue ? 'var(--accent-red)' : undefined }}>
                      {isOverdue ? 'TIME OVER' : 'REMAINING (DOWN)'}
                    </span>
                    <span className={`session-time-val ${isOverdue ? 'timeover' : s.isPaused ? 'paused' : 'remaining'}`}>
                      {isOverdue ? `+${formatDigits(overdueSeconds)}` : formatDigits(remainingSeconds)}
                    </span>
                  </div>
                </div>

                {/* Progress Bar (Counts Down) */}
                <div className="session-progress-track">
                  <div 
                    className={`session-progress-fill ${isTimeUp ? 'danger' : s.isPaused ? 'warning' : ''}`}
                    style={{ 
                      width: `${remainingPercent}%`, 
                      transition: s.isPaused ? 'none' : 'width 1s linear'
                    }} 
                  />
                </div>

                {/* Action Buttons: PAUSE/RESUME, EXTEND, ADD/REMOVE PLAYERS, END */}
                <div className="session-action-bar">
                  <div className="session-action-group-left">
                    <button
                      id={`btn-pause-resume-${s.id}`}
                      className={`btn ${s.isPaused ? 'btn-action-primary' : 'btn-action-secondary'} compact`}
                      onClick={() => handleTogglePause(s)}
                      disabled={actionLoadingId === s.id}
                    >
                      {s.isPaused ? <Play size={13} fill="currentColor" /> : <Pause size={13} />}
                      <span>{s.isPaused ? 'RESUME' : 'PAUSE'}</span>
                    </button>

                    <button
                      id={`btn-extend-${s.id}`}
                      className="btn btn-action-secondary compact"
                      onClick={() => setSelectedForExtend(s)}
                    >
                      <Clock size={13} />
                      <span>EXTEND</span>
                    </button>

                    <button
                      id={`btn-players-${s.id}`}
                      className="btn btn-action-secondary compact"
                      onClick={() => setSelectedForPlayers(s)}
                    >
                      <UserPlus size={13} />
                      <span>PLAYERS ({s.playerCount}P)</span>
                    </button>
                  </div>

                  <button
                    id={`btn-end-${s.id}`}
                    className="btn btn-action-danger compact"
                    onClick={() => setSelectedForEnd(s)}
                  >
                    <StopCircle size={13} />
                    <span>END</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modals */}
      <ExtendModal
        session={selectedForExtend}
        onClose={() => setSelectedForExtend(null)}
        onSuccess={() => {
          onSessionUpdated();
          setSelectedForExtend(null);
        }}
      />

      <PlayerChangeModal
        session={selectedForPlayers}
        onClose={() => setSelectedForPlayers(null)}
        onSuccess={() => {
          onSessionUpdated();
          setSelectedForPlayers(null);
        }}
      />

      <EndConfirmModal
        session={selectedForEnd}
        now={now}
        onClose={() => setSelectedForEnd(null)}
        onSuccess={() => {
          onSessionUpdated();
          setSelectedForEnd(null);
        }}
        onFinalizedBill={(outcome) =>
          setCompletionToast(
            buildSessionCompletionToast({
              bill: outcome.bill,
              printStatus: outcome.printStatus,
              errorMessage: outcome.errorMessage,
            }),
          )
        }
      />

      <SessionCompletionToast
        toast={completionToast}
        onDismiss={() => setCompletionToast(null)}
      />
    </div>
  );
}
