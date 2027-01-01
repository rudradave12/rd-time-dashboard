import { formatClockTime12 } from '../../utils/timeFormat.js';
import React from 'react';
import { AlertTriangle, X, ArrowRight, ShieldAlert } from 'lucide-react';
import { BookingRecord } from '@rd-dashboard/shared';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';

interface LateStartConflictModalProps {
  isOpen: boolean;
  onClose: () => void;
  booking: BookingRecord | null;
  conflictData: {
    stationId: string;
    stationName: string;
    plannedDurationMinutes: number;
    maxAvailableMinutes: number;
    nextBooking: BookingRecord;
  } | null;
  onStartAdjusted: (adjustedMinutes: number) => void;
  onOverride: () => void;
  onNavigateToConflicts?: () => void;
  canOverride?: boolean;
}

export const LateStartConflictModal: React.FC<LateStartConflictModalProps> = ({
  isOpen,
  onClose,
  booking,
  conflictData,
  onStartAdjusted,
  onOverride,
  onNavigateToConflicts,
  canOverride,
}) => {
  const { isAdmin } = useVerifiedAccountRole();
  const allowOverrideAction = canOverride ?? isAdmin;
  if (!isOpen || !conflictData || !booking) return null;

  const nextStartTime = formatClockTime12(conflictData.nextBooking.scheduledStartTime);

  return (
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div 
        className="apple-sheet" 
        style={{ maxWidth: '540px', border: '1px solid rgba(209, 123, 118, 0.4)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '8px',
              background: 'rgba(209, 123, 118, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#e1a09a'
            }}>
              <ShieldAlert size={20} />
            </div>
            <div>
              <span className="apple-sheet-eyebrow" style={{ color: '#e1a09a' }}>TIMING CONFLICT DETECTED</span>
              <h2 className="apple-sheet-title" style={{ fontSize: '1.25rem' }}>Late Arrival Conflict</h2>
            </div>
          </div>
          <button className="apple-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{
            background: 'rgba(209, 123, 118, 0.08)',
            border: '1px solid rgba(209, 123, 118, 0.25)',
            borderRadius: '10px',
            padding: '0.85rem 1rem',
            fontSize: '0.85rem',
            lineHeight: 1.4,
            color: 'var(--text-secondary)'
          }}>
            <p style={{ margin: 0, fontWeight: 600, color: '#fff' }}>
              Station: <span style={{ color: 'var(--accent-cyan)' }}>{conflictData.stationName}</span>
            </p>
            <p style={{ margin: '0.35rem 0 0' }}>
              Customer <strong>{booking.customerName}</strong> arrived late. Running the full planned duration of{' '}
              <strong>{conflictData.plannedDurationMinutes} min</strong> will overlap with the upcoming reservation for{' '}
              <strong style={{ color: '#e1a09a' }}>{conflictData.nextBooking.customerName}</strong> at <strong>{nextStartTime}</strong>.
            </p>
          </div>

          <div style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '0.75rem',
            background: 'var(--bg-card)',
            padding: '0.85rem',
            borderRadius: '8px',
            border: '1px solid var(--border-subtle)',
            fontSize: '0.8rem'
          }}>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.7rem' }}>CURRENT TIME SLOT</span>
              <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                {conflictData.maxAvailableMinutes} min free until next booking
              </span>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.7rem' }}>NEXT RESERVATION</span>
              <span style={{ fontWeight: 700, color: 'var(--accent-purple)' }}>
                {conflictData.nextBooking.customerName} ({nextStartTime})
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.25rem' }}>
            <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
              OPERATIONAL CHOICES
            </span>

            {conflictData.maxAvailableMinutes >= 15 && (
              <button
                type="button"
                className="btn btn-action-primary"
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: 'rgba(159, 181, 201, 0.15)',
                  border: '1px solid var(--accent-cyan)',
                  color: 'var(--accent-cyan)',
                  padding: '0.75rem 1rem'
                }}
                onClick={() => onStartAdjusted(conflictData.maxAvailableMinutes)}
              >
                <div style={{ textAlign: 'left' }}>
                  <span style={{ fontWeight: 700, display: 'block' }}>
                    Adjust Duration to {conflictData.maxAvailableMinutes} Min
                  </span>
                  <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>
                    Session will end cleanly at {nextStartTime} before next customer
                  </span>
                </div>
                <ArrowRight size={18} />
              </button>
            )}

            {allowOverrideAction ? (
              <button
                type="button"
                className="btn btn-secondary"
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '0.75rem 1rem',
                  border: '1px solid rgba(209, 123, 118, 0.4)',
                  color: '#e1a09a'
                }}
                onClick={onOverride}
              >
                <div style={{ textAlign: 'left' }}>
                  <span style={{ fontWeight: 700, display: 'block' }}>
                    Override & Start Full {conflictData.plannedDurationMinutes} Min
                  </span>
                  <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>
                    Manual override — overlaps next booking by {conflictData.plannedDurationMinutes - conflictData.maxAvailableMinutes} min
                  </span>
                </div>
                <AlertTriangle size={18} />
              </button>
            ) : (
              <div
                style={{
                  padding: '0.65rem 0.85rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(209, 123, 118, 0.25)',
                  background: 'rgba(209, 123, 118, 0.06)',
                  fontSize: '0.76rem',
                  color: 'var(--text-secondary)',
                }}
              >
                Only Owners or Admins can override a reservation overlap. Adjust the duration or reschedule from Conflict Management.
              </div>
            )}

            {onNavigateToConflicts && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.8rem',
                  padding: '0.6rem'
                }}
                onClick={() => {
                  onClose();
                  onNavigateToConflicts();
                }}
              >
                Go to Conflict Management & Reschedule
              </button>
            )}
          </div>
        </div>

        <div className="apple-sheet-actions" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '0.85rem' }}>
          <button type="button" className="btn btn-secondary" style={{ width: '100%' }} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
