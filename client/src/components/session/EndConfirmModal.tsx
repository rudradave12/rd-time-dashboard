import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import { GameSession } from '@rd-dashboard/shared';
import { endSessionApi } from '../../services/api.ts';

interface EndConfirmModalProps {
  session: GameSession | null;
  now?: number;
  onClose: () => void;
  onSuccess: () => void;
}

export function EndConfirmModal({ session, now = Date.now(), onClose, onSuccess }: EndConfirmModalProps) {
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  if (!session) return null;

  const startMs = new Date(session.actualStartTime || session.startTime).getTime();
  const totalElapsedSec = Math.max(0, Math.floor((now - startMs) / 1000));
  const netPlayedSec = Math.max(0, totalElapsedSec - (session.totalPauseSeconds || 0));

  const formatDigits = (totalSec: number) => {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleEnd = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await endSessionApi(session.id);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to end session');
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <div className="apple-sheet" style={{ maxWidth: '440px' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ textAlign: 'center', padding: '1rem 0 0.5rem' }}>
          <div style={{ 
            background: 'rgba(209, 123, 118, 0.15)', 
            color: 'var(--accent-rose)', 
            width: '48px', 
            height: '48px', 
            borderRadius: '50%', 
            display: 'inline-flex', 
            alignItems: 'center', 
            justifyContent: 'center',
            marginBottom: '0.75rem'
          }}>
            <AlertTriangle size={24} />
          </div>
          <h3 style={{ fontSize: '1.2rem', fontWeight: 800, marginBottom: '0.35rem' }}>
            END SESSION?
          </h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
            Free up <strong>{session.stationName}</strong> for upcoming bookings.
          </p>
        </div>

        {/* Operational Session Summary */}
        <div className="booking-summary-card" style={{ margin: '0.5rem 1.25rem' }}>
          <div className="summary-card-row">
            <span className="summary-card-label">Customer / Group:</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span className="summary-card-value">{session.customerName}</span>
              {session.tokenDisplay && (
                <span style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  color: '#38bdf8',
                  background: 'rgba(56, 189, 248, 0.12)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  padding: '1px 6px',
                  borderRadius: '4px',
                }}>
                  {session.tokenDisplay}
                </span>
              )}
            </div>
          </div>
          <div className="summary-card-row">
            <span className="summary-card-label">Station:</span>
            <span className="summary-card-value">{session.stationName}</span>
          </div>
          <div className="summary-card-row">
            <span className="summary-card-label">Players:</span>
            <span className="summary-card-value">{session.playerCount} Players</span>
          </div>
          <div className="summary-card-row">
            <span className="summary-card-label">Started:</span>
            <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>
              {formatTime(session.actualStartTime || session.startTime)}
            </span>
          </div>
          <div className="summary-card-row">
            <span className="summary-card-label">Current Time:</span>
            <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>
              {formatTime(new Date(now).toISOString())}
            </span>
          </div>
          <div className="summary-card-row">
            <span className="summary-card-label">Active Time Played:</span>
            <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
              {formatDigits(netPlayedSec)}
            </span>
          </div>
          {session.totalPauseSeconds > 0 && (
            <div className="summary-card-row">
              <span className="summary-card-label">Total Paused Time:</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-amber)' }}>
                {formatDigits(session.totalPauseSeconds)}
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="apple-error-banner" style={{ margin: '0.75rem 1.25rem' }}>
            <span>{error}</span>
          </div>
        )}

        <div className="apple-sheet-actions" style={{ padding: '0 1.25rem 1.25rem', marginTop: '0.5rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1 }}
            onClick={onClose}
            disabled={isSubmitting}
          >
            CANCEL
          </button>
          <button
            id="btn-confirm-end-submit"
            type="button"
            className="btn btn-action-danger"
            style={{ flex: 1 }}
            onClick={handleEnd}
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Ending...' : 'END SESSION'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
