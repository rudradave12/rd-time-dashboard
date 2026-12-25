import { useState } from 'react';
import { Gamepad2, Plus } from 'lucide-react';
import type { GameSession } from '@rd-dashboard/shared';
import { ActiveSessionCard } from '../session/ActiveSessionCard.tsx';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import { SessionCompletionToast } from '../session/SessionCompletionToast.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';

interface ActiveSessionsProps {
  sessions: GameSession[];
  now: number;
  onQuickStart: () => void;
  onSessionUpdated: () => void;
}

export function ActiveSessions({ sessions, now, onQuickStart, onSessionUpdated }: ActiveSessionsProps) {
  const [selectedSessionForExtend, setSelectedSessionForExtend] = useState<GameSession | null>(null);
  const [selectedSessionForEnd, setSelectedSessionForEnd] = useState<GameSession | null>(null);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);

  return (
    <div className="dashboard-section card">
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <Gamepad2 size={18} color="var(--accent-cyan)" />
          <h2 className="section-title">ACTIVE SESSIONS</h2>
        </div>
        <span className={`badge ${sessions.length > 0 ? 'badge-success' : 'badge-neutral'}`}>
          {sessions.length} Live
        </span>
      </div>

      {sessions.length === 0 ? (
        /* Professional Empty State */
        <div className="empty-state-box">
          <div className="empty-state-icon">
            <Gamepad2 size={32} color="var(--accent-cyan)" />
          </div>
          <h3 className="empty-state-title">No active sessions</h3>
          <p className="empty-state-description">
            Start a booking to see live sessions here. All station timers, remaining time, and player controls will appear live on this board.
          </p>
          <button 
            id="btn-quick-start"
            className="btn btn-action-primary" 
            onClick={onQuickStart} 
            style={{ marginTop: '0.75rem' }}
          >
            <Plus size={16} />
            <span>+ Quick Start Booking</span>
          </button>
        </div>
      ) : (
        /* Live Active Sessions Feed */
        <div className="active-sessions-feed">
          {sessions.map(s => (
            <ActiveSessionCard
              key={s.id}
              session={s}
              now={now}
              onExtend={setSelectedSessionForExtend}
              onEnd={setSelectedSessionForEnd}
            />
          ))}
        </div>
      )}

      {/* Extension Modal */}
      <ExtendModal
        session={selectedSessionForExtend}
        onClose={() => setSelectedSessionForExtend(null)}
        onSuccess={onSessionUpdated}
      />

      {/* End Session Confirmation Modal */}
      <EndConfirmModal
        session={selectedSessionForEnd}
        now={now}
        onClose={() => setSelectedSessionForEnd(null)}
        onSuccess={onSessionUpdated}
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
