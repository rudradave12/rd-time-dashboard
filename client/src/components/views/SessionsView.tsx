import { useState } from 'react';
import { Gamepad2, ArrowLeft, Play } from 'lucide-react';
import { NavItem } from '../layout/Sidebar.tsx';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { ActiveSessionCard } from '../session/ActiveSessionCard.tsx';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import { SessionCompletionToast } from '../session/SessionCompletionToast.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';
import type { GameSession } from '@rd-dashboard/shared';

interface SessionsViewProps {
  onNavigate: (view: NavItem) => void;
  onOpenBooking?: () => void;
}

export function SessionsView({ onNavigate, onOpenBooking }: SessionsViewProps) {
  const { sessions, now, refreshSessions } = useLiveSessions({ enableClockTick: true });
  const [selectedSessionForExtend, setSelectedSessionForExtend] = useState<GameSession | null>(null);
  const [selectedSessionForEnd, setSelectedSessionForEnd] = useState<GameSession | null>(null);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);

  return (
    <div className="card view-container">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <button className="btn btn-secondary" onClick={() => onNavigate('dashboard')} style={{ marginBottom: '0.75rem' }}>
            <ArrowLeft size={16} />
            <span>Back to Dashboard</span>
          </button>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 800 }}>Live Gaming Sessions</h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
            Monitor real-time station timers, extend durations, or end sessions.
          </p>
        </div>
        <button className="btn btn-action-primary" onClick={onOpenBooking || (() => onNavigate('dashboard'))}>
          <Play size={16} />
          <span>Start Walk-in Session</span>
        </button>
      </div>

      {sessions.length === 0 ? (
        <div className="empty-state-box" style={{ padding: '3.5rem 1.5rem' }}>
          <div className="empty-state-icon">
            <Gamepad2 size={36} color="var(--accent-cyan)" />
          </div>
          <h3 className="empty-state-title">No Live Sessions Active</h3>
          <p className="empty-state-description">
            Active sessions display real-time countdown progress, player counts, and station numbers.
          </p>
        </div>
      ) : (
        <div className="active-sessions-feed" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1rem' }}>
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
        onSuccess={refreshSessions}
      />

      {/* End Session Confirmation Modal */}
      <EndConfirmModal
        session={selectedSessionForEnd}
        now={now}
        onClose={() => setSelectedSessionForEnd(null)}
        onSuccess={refreshSessions}
        onFinalizedBill={(outcome) => {
          setCompletionToast(
            buildSessionCompletionToast({
              bill: outcome.bill,
              printStatus: outcome.printStatus,
              errorMessage: outcome.errorMessage,
            }),
          );
          onNavigate('dashboard');
        }}
      />

      <SessionCompletionToast
        toast={completionToast}
        onDismiss={() => setCompletionToast(null)}
      />
    </div>
  );
}
