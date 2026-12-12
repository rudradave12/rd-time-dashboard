import { createPortal } from 'react-dom';
import { formatClockTime12 } from '../../utils/timeFormat.js';
import { X, Calendar, Clock, Monitor, Users, User, ArrowRight, Utensils, Wallet } from 'lucide-react';
import { BookingRecord, getPublicSetupName } from '@rd-dashboard/shared';
import {
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  normalizeBookingFoodSelections,
} from '../../utils/bookingEnhancements.ts';

interface BookingDetailModalProps {
  booking: BookingRecord | null;
  onClose: () => void;
  onNavigateToBookings: () => void;
}

export function BookingDetailModal({ booking, onClose, onNavigateToBookings }: BookingDetailModalProps) {
  if (!booking) return null;

  const displayName = getPublicSetupName(booking.stationId, booking.stationName);
  const startDate = new Date(booking.scheduledStartTime);
  const formattedDate = startDate.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const formattedTime = formatClockTime12(startDate);
  const foodItems = normalizeBookingFoodSelections(booking.foodItems);
  const paymentStatusLabel = formatBookingPaymentStatusLabel(booking.paymentStatus);
  const paidAmountLabel = formatBookingAmountDisplay(booking.paidAmountInr);

  return createPortal(
    <div className="apple-sheet-backdrop booking-detail-backdrop" data-scroll-lock-overlay="true" onClick={onClose} role="presentation">
      <section
        className="apple-sheet booking-detail-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="booking-detail-title"
        style={{ maxWidth: '440px', padding: '1.5rem' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                background: 'rgba(159, 181, 201, 0.12)',
                border: '1px solid rgba(159, 181, 201, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent-cyan)',
              }}
            >
              <Calendar size={18} />
            </div>
            <div>
              <h3 id="booking-detail-title" style={{ margin: 0, fontSize: '1.125rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                Upcoming Reservation
              </h3>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Booking Details
              </span>
            </div>
          </div>
          <button className="modal-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Details Grid */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1.5rem' }}>
          {/* Customer / Group */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
              <User size={15} />
              <span>Customer / Group</span>
            </div>
            <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
              {booking.customerName || 'Walk-in Group'}
            </span>
          </div>

          {/* Setup */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
              <Monitor size={15} />
              <span>Setup</span>
            </div>
            <span style={{ fontWeight: 800, color: 'var(--accent-cyan)', fontSize: '0.9rem', textTransform: 'uppercase' }}>
              {displayName}
            </span>
          </div>

          {/* Players */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
              <Users size={15} />
              <span>Players</span>
            </div>
            <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
              {booking.playerCount} {booking.playerCount === 1 ? 'Player' : 'Players'}
            </span>
          </div>

          {/* Date & Time */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
              <Clock size={15} />
              <span>Schedule</span>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.875rem' }}>
                {formattedDate}
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--accent-cyan)', fontFamily: 'monospace', fontWeight: 600 }}>
                {formattedTime} ({booking.durationMinutes} min)
              </div>
            </div>
          </div>

          {/* Status */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.8125rem' }}>Status</span>
            <span className="badge badge-success" style={{ fontSize: '0.75rem' }}>
              {booking.status.toUpperCase()}
            </span>
          </div>

          {/* Payment Information */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', padding: '0.7rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
              <Wallet size={15} />
              <span>Payment Information</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Payment Status</span>
              <strong style={{ color: booking.paymentStatus === 'PAID' ? '#9ebca8' : '#d19a6d' }}>
                {paymentStatusLabel}
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Amount Received</span>
              <strong style={{ color: 'var(--text-primary)' }}>{paidAmountLabel}</strong>
            </div>
          </div>

          {/* Food Order (Quantity Only) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', padding: '0.7rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
              <Utensils size={15} />
              <span>Food Selection</span>
            </div>
            {foodItems.length > 0 ? (
              <table className="booking-food-summary-table" aria-label="Booking food selections">
                <thead>
                  <tr>
                    <th>Food item</th>
                    <th className="is-qty">Quantity</th>
                  </tr>
                </thead>
                <tbody>
                  {foodItems.map((item) => (
                    <tr key={item.itemId}>
                      <td>{item.name}</td>
                      <td className="is-qty">{item.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>No food items selected</span>
            )}
          </div>
        </div>

        {/* Action button: Navigate to Bookings */}
        <div style={{ display: 'flex', gap: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1 }}
            onClick={onClose}
          >
            Close
          </button>
          <button
            type="button"
            className="btn btn-action-primary"
            style={{ flex: 1.4 }}
            onClick={() => {
              onClose();
              onNavigateToBookings();
            }}
          >
            <span>Manage in Bookings</span>
            <ArrowRight size={15} />
          </button>
        </div>
      </section>
    </div>,
    document.body
  );
}
