import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X, UserPlus, UserMinus, AlertCircle } from 'lucide-react';
import { GameSession, getPublicSetupName } from '@rd-dashboard/shared';
import { addPlayersApi, removePlayersApi } from '../../services/api.ts';

interface PlayerChangeModalProps {
  session: GameSession | null;
  onClose: () => void;
  onSuccess: () => void;
}

export function PlayerChangeModal({ session, onClose, onSuccess }: PlayerChangeModalProps) {
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  if (!session) return null;

  const displayName = getPublicSetupName(session.stationId, session.stationName);

  // Exact station capacity rules:
  // 32" PS4 -> 1P
  // 50" PS5 -> 2P
  // 65" PS5 -> 4P
  // PC -> 1P
  let maxPlayers = 1;
  if (session.setupTypeId === 'tv50_ps5' || session.stationId.startsWith('50-ps5')) {
    maxPlayers = 2;
  } else if (session.setupTypeId === 'tv65_ps5' || session.stationId.startsWith('65-ps5')) {
    maxPlayers = 4;
  } else {
    maxPlayers = 1; // 32" PS4 and PC
  }

  const isAtMaxCapacity = session.playerCount >= maxPlayers;

  const handleAdd = async (count: number) => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await addPlayersApi(session.id, count);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to add players');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemove = async (count: number) => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await removePlayersApi(session.id, count);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to remove players');
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <div className="apple-sheet" style={{ maxWidth: '440px' }} onClick={(e) => e.stopPropagation()}>
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">PLAYER ADJUSTMENT</span>
            <h2 className="apple-sheet-title">Add / Remove Players</h2>
          </div>
          <button className="apple-close-btn" onClick={onClose} aria-label="Close modal">
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" data-scrollable="true">
          {error && (
            <div className="apple-error-banner" style={{ marginBottom: '1rem' }}>
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {/* Current Session Recap */}
          <div className="booking-summary-card" style={{ marginBottom: '1.25rem' }}>
            <div style={{ fontWeight: 700, fontSize: '1rem', marginBottom: '0.25rem' }}>
              {displayName} • {session.customerName}
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
              Currently: <strong style={{ color: 'var(--accent-cyan)' }}>{session.playerCount} {session.playerCount === 1 ? 'Player' : 'Players'}</strong> (Max: {maxPlayers} {maxPlayers === 1 ? 'Player' : 'Players'})
            </div>
            {isAtMaxCapacity && (
              <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: 'var(--accent-amber)', fontWeight: 600 }}>
                Station is at maximum capacity ({maxPlayers}P). Cannot add more players.
              </div>
            )}
          </div>

          {/* Add Players Section */}
          <div className="booking-field-group">
            <label className="booking-field-label">ADD ARRIVING PLAYERS</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
              <button
                type="button"
                id="btn-add-1-player"
                className="btn btn-action-primary"
                disabled={submitting || session.playerCount + 1 > maxPlayers}
                onClick={() => handleAdd(1)}
              >
                <UserPlus size={15} />
                <span>+1 Player</span>
              </button>
              <button
                type="button"
                id="btn-add-2-players"
                className="btn btn-action-primary"
                disabled={submitting || session.playerCount + 2 > maxPlayers}
                onClick={() => handleAdd(2)}
              >
                <UserPlus size={15} />
                <span>+2 Players</span>
              </button>
            </div>
          </div>

          {/* Remove Players Section */}
          <div className="booking-field-group" style={{ marginTop: '1.25rem' }}>
            <label className="booking-field-label">REMOVE DEPARTING PLAYERS</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
              <button
                type="button"
                id="btn-remove-1-player"
                className="btn btn-action-secondary"
                disabled={submitting || session.playerCount <= 1}
                onClick={() => handleRemove(1)}
              >
                <UserMinus size={15} />
                <span>-1 Player</span>
              </button>
              <button
                type="button"
                id="btn-remove-2-players"
                className="btn btn-action-secondary"
                disabled={submitting || session.playerCount <= 2}
                onClick={() => handleRemove(2)}
              >
                <UserMinus size={15} />
                <span>-2 Players</span>
              </button>
            </div>
          </div>

          <div style={{ marginTop: '1.5rem', textAlign: 'center' }}>
            <button type="button" className="btn btn-secondary" style={{ width: '100%' }} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
