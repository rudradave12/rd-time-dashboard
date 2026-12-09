import { formatClockTime12, getOperatingDayLimits } from '../../utils/timeFormat.js';
import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Clock, AlertTriangle, Info } from 'lucide-react';
import { GameSession } from '@rd-dashboard/shared';
import { extendSessionWithConflictApi, fetchUpcomingBookings } from '../../services/api.ts';
import { checkExtensionAvailability } from '../../utils/availabilityEngine.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';

interface ExtendModalProps {
  session: GameSession | null;
  onClose: () => void;
  onSuccess: () => void;
}

const EXT_OPTIONS = [
  { label: '+30 MIN', minutes: 30 },
  { label: '+1 HOUR', minutes: 60 },
  { label: '+1 HOUR 30 MIN', minutes: 90 },
];

export function ExtendModal({ session, onClose, onSuccess }: ExtendModalProps) {
  const [addedMinutes, setAddedMinutes] = useState<number>(30);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictWarning, setConflictWarning] = useState<string | null>(null);
  const [upcomingBookings, setUpcomingBookings] = useState<any[]>([]);

  const { sessions } = useLiveSessions();

  const currentEndTime = session 
    ? new Date(session.currentEndTime || session.endTime || Date.now()) 
    : new Date();
  const sessionStart = session 
    ? new Date(session.actualStartTime || session.startTime || Date.now()) 
    : new Date();
  const { closeMidnight } = getOperatingDayLimits(sessionStart);
  const maxExtendAllowedMinutes = Math.max(0, Math.floor((closeMidnight.getTime() - currentEndTime.getTime()) / 60000));

  // Fetch upcoming bookings for conflict checking
  useEffect(() => {
    if (!session) return;
    fetchUpcomingBookings()
      .then((list) => setUpcomingBookings(list))
      .catch(() => setUpcomingBookings([]));
  }, [session]);

  // Automatically select an allowed option if current option exceeds window
  useEffect(() => {
    if (addedMinutes > maxExtendAllowedMinutes) {
      const firstAllowed = EXT_OPTIONS.find(o => o.minutes <= maxExtendAllowedMinutes);
      if (firstAllowed) {
        setAddedMinutes(firstAllowed.minutes);
      }
    }
  }, [maxExtendAllowedMinutes, addedMinutes]);

  // Use the centralized availability engine for conflict detection
  const extensionResult = useMemo(() => {
    if (!session) return null;
    return checkExtensionAvailability(session, addedMinutes, sessions, upcomingBookings);
  }, [session, addedMinutes, sessions, upcomingBookings]);

  useEffect(() => {
    if (!extensionResult) {
      setConflictWarning(null);
      return;
    }
    if (!extensionResult.canExtend && extensionResult.conflicts.length > 0) {
      const desc = extensionResult.conflicts.map((c) => c.description).join('; ');
      setConflictWarning(desc);
    } else {
      setConflictWarning(null);
    }
  }, [extensionResult]);

  if (!session) return null;

  const newEnd = new Date(currentEndTime.getTime() + addedMinutes * 60000);
  const maxFromEngine = extensionResult?.maxAdditionalMinutes ?? maxExtendAllowedMinutes;

  const formatTime = (d: Date) => formatClockTime12(d);

  const handleConfirmExtension = async () => {
    if (isSubmitting) return;
    if (conflictWarning || (extensionResult && !extensionResult.canExtend)) {
      setError('Extension is blocked due to an upcoming booking conflict.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await extendSessionWithConflictApi(session.id, addedMinutes, false);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to extend session');
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <div className="apple-sheet" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">SESSION EXTENSION</span>
            <h2 className="apple-sheet-title">Extend Play Time</h2>
          </div>
          <button className="apple-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" data-scrollable="true">
          {error && (
            <div className="apple-error-banner" style={{ marginBottom: '1rem' }}>
              <span>{error}</span>
            </div>
          )}

          {/* Session Overview */}
          <div className="booking-summary-card" style={{ marginBottom: '1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
              <div style={{ fontWeight: 700, fontSize: '1rem' }}>
                {session.stationName} • {session.customerName}
              </div>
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
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Current End Time: <strong style={{ color: 'var(--text-primary)' }}>{formatTime(currentEndTime)}</strong>
            </div>
          </div>

          {/* Max Extension Indicator */}
          {maxFromEngine > 0 && maxFromEngine < 90 && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: '0.45rem',
              background: 'rgba(159, 181, 201, 0.08)', border: '1px solid rgba(159, 181, 201, 0.2)',
              borderRadius: 'var(--radius-md)', padding: '0.6rem 0.85rem', marginBottom: '1rem',
              fontSize: '0.78rem', color: 'var(--text-secondary)',
            }}>
              <Info size={15} style={{ flexShrink: 0, color: 'var(--accent-cyan)' }} />
              <span>
                Max extension available: <strong style={{ color: 'var(--accent-cyan)' }}>{maxFromEngine} min</strong>
                {extensionResult?.nextBooking && (
                  <> — next booking at {formatClockTime12(extensionResult.nextBooking.scheduledStartTime)}</>
                )}
              </span>
            </div>
          )}

          {/* Options: +30 MIN, +1 HOUR, +1 HOUR 30 MIN */}
          <div className="booking-field-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
              <label className="booking-field-label" style={{ margin: 0 }}>SELECT ADDITIONAL TIME</label>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Closing: 11:30 PM</span>
            </div>
            <div className="duration-chips-grid">
              {EXT_OPTIONS.map((opt) => {
                const isBlocked = opt.minutes > maxExtendAllowedMinutes;
                const wouldConflict = opt.minutes > maxFromEngine;
                return (
                  <button
                    key={opt.minutes}
                    type="button"
                    id={`btn-ext-${opt.minutes}`}
                    disabled={isBlocked}
                    className={`duration-chip ${addedMinutes === opt.minutes ? 'selected' : ''} ${wouldConflict && !isBlocked ? 'has-conflict' : ''}`}
                    onClick={() => setAddedMinutes(opt.minutes)}
                    style={{
                      opacity: isBlocked ? 0.3 : 1,
                      cursor: isBlocked ? 'not-allowed' : 'pointer',
                      borderColor: wouldConflict && !isBlocked ? 'rgba(209, 154, 109, 0.5)' : undefined,
                    }}
                    title={isBlocked ? `Cannot extend beyond 11:30 PM closing.` : wouldConflict ? `Conflicts with upcoming booking` : opt.label}
                  >
                    <Clock size={14} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
            {maxExtendAllowedMinutes < 30 && (
              <div style={{ color: 'var(--accent-rose)', fontSize: '0.78rem', marginTop: '0.4rem', fontWeight: 600 }}>
                This session cannot be extended further: game zone closes at 11:30 PM.
              </div>
            )}
          </div>

          {/* Conflict Warning Box */}
          {conflictWarning && (
            <div className="apple-sheet-alert-box" style={{
              background: 'rgba(209, 154, 109, 0.12)',
              border: '1px solid rgba(209, 154, 109, 0.3)',
              borderRadius: 'var(--radius-md)',
              padding: '0.85rem 1rem',
              marginBottom: '1rem'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--accent-amber)', fontWeight: 700, fontSize: '0.85rem' }}>
                <AlertTriangle size={18} />
                <span>EXTENSION UNAVAILABLE</span>
              </div>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginTop: '0.35rem', lineHeight: 1.4 }}>
                {conflictWarning}
              </p>
              <div style={{ fontSize: '0.78rem', color: 'var(--accent-amber)', marginTop: '0.35rem', fontWeight: 600 }}>
                No valid extension is available for this setup. Please allocate another setup or end the session on schedule.
              </div>
            </div>
          )}

          {/* Time Recap */}
          <div className="booking-summary-card">
            <div className="summary-card-row">
              <span className="summary-card-label">New End Time:</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: conflictWarning ? 'var(--accent-amber)' : 'var(--accent-cyan)', fontWeight: 700 }}>
                {formatTime(currentEndTime)} → {formatTime(newEnd)}
              </span>
            </div>
          </div>

          {/* Actions */}
          <div className="apple-sheet-actions" style={{ marginTop: '1.25rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ flex: 1 }}
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            {conflictWarning ? (
              <button
                id="btn-extension-blocked"
                type="button"
                className="btn btn-action-secondary"
                style={{
                  flex: 2,
                  background: 'rgba(209, 154, 109, 0.15)',
                  borderColor: 'rgba(209, 154, 109, 0.4)',
                  color: 'var(--accent-amber)',
                  fontWeight: 700,
                  cursor: 'not-allowed',
                  opacity: 0.8
                }}
                disabled={true}
                title="Extension is blocked due to an upcoming reservation"
              >
                Extension Blocked (Conflict)
              </button>
            ) : (
              <button
                id="btn-confirm-extend-submit"
                type="button"
                className="btn btn-action-primary"
                style={{ flex: 2 }}
                onClick={() => handleConfirmExtension()}
                disabled={isSubmitting || maxExtendAllowedMinutes < 30 || addedMinutes > maxExtendAllowedMinutes}
              >
                {isSubmitting ? 'Extending...' : `Confirm Extension (${addedMinutes === 30 ? '+30 MIN' : addedMinutes === 60 ? '+1 HOUR' : '+1 HOUR 30 MIN'})`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
