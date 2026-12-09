import { useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, X, AlertTriangle } from 'lucide-react';
import { BookingRecord } from '@rd-dashboard/shared';
import { cancelBookingApi } from '../../services/api.ts';
import { formatClockTime12 } from '../../utils/timeFormat.js';

interface CancelBookingModalProps {
  booking: BookingRecord | null;
  onClose: () => void;
  onSuccess: () => void;
}

export function CancelBookingModal({ booking, onClose, onSuccess }: CancelBookingModalProps) {
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  if (!booking) return null;

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleCancel = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await cancelBookingApi(booking.id);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel booking');
    } finally {
      setIsSubmitting(false);
    }
  };

  const slotDisplay = booking.scheduledEndTime
    ? `${formatTime(booking.scheduledStartTime)} → ${formatTime(booking.scheduledEndTime)}`
    : formatTime(booking.scheduledStartTime);

  return createPortal(
    <div 
      className="apple-sheet-backdrop" 
      data-scroll-lock-overlay="true"
      onClick={onClose}
      role="presentation"
    >
      <div 
        className="apple-sheet cancel-booking-sheet" 
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-booking-title"
        data-scrollable="true"
        style={{ maxWidth: '440px' }} 
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header" style={{ paddingBottom: '0.5rem' }}>
          <div>
            <span className="apple-sheet-eyebrow" style={{ color: '#e1a09a' }}>RESERVATION ACTION</span>
            <h2 id="cancel-booking-title" className="apple-sheet-title" style={{ color: '#fff' }}>
              Cancel Booking?
            </h2>
          </div>
          <button 
            type="button" 
            className="apple-close-btn" 
            onClick={onClose} 
            aria-label="Close cancellation sheet"
            disabled={isSubmitting}
          >
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" style={{ gap: '1rem', paddingTop: '0.25rem' }}>
          {error && (
            <div className="apple-error-banner" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {/* Consequence Banner */}
          <div style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.75rem',
            padding: '0.8rem 0.95rem',
            borderRadius: '10px',
            background: 'rgba(209, 123, 118, 0.12)',
            border: '1px solid rgba(209, 123, 118, 0.35)',
            color: '#e5b4af',
          }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px', color: '#e1a09a' }} />
            <div style={{ fontSize: '0.8rem', lineHeight: 1.45 }}>
              <strong style={{ color: '#fff', display: 'block', marginBottom: '0.15rem' }}>This releases the reserved setup</strong>
              The station will immediately be made available for walk-ins and other reservations.
            </div>
          </div>

          {/* Booking Summary Box */}
          <div className="booking-summary-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div className="summary-card-row">
              <span className="summary-card-label">Customer / Group:</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <strong className="summary-card-value" style={{ color: '#fff' }}>{booking.customerName}</strong>
                {booking.tokenDisplay && (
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
                    {booking.tokenDisplay}
                  </span>
                )}
              </div>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Reserved Setup:</span>
              <strong className="summary-card-value" style={{ color: 'var(--accent-purple)' }}>{booking.stationName}</strong>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Scheduled Slot:</span>
              <strong className="summary-card-value" style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>
                {slotDisplay}
              </strong>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Duration:</span>
              <strong className="summary-card-value">{booking.durationMinutes} min ({booking.playerCount}P)</strong>
            </div>
          </div>

          {/* Actions */}
          <div className="apple-sheet-actions" style={{ marginTop: '0.5rem' }}>
            <button
              id="btn-keep-booking"
              type="button"
              className="btn btn-secondary"
              disabled={isSubmitting}
              onClick={onClose}
              style={{ flex: 1, minHeight: '44px', fontWeight: 700 }}
            >
              Keep booking
            </button>
            <button
              id="btn-confirm-cancel-booking"
              type="button"
              className="btn btn-danger"
              disabled={isSubmitting}
              onClick={handleCancel}
              style={{
                flex: 1.25,
                minHeight: '44px',
                fontWeight: 800,
                background: '#d17b76',
                color: '#171a1f',
                border: '1px solid #d17b76',
                boxShadow: '0 0 16px rgba(209, 123, 118, 0.25)',
                cursor: isSubmitting ? 'not-allowed' : 'pointer',
              }}
            >
              {isSubmitting ? 'Cancelling...' : 'Cancel booking'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
