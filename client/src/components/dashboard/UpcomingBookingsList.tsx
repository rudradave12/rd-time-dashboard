import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useState } from 'react';
import { Calendar, Play, Edit, Trash2, Clock, User } from 'lucide-react';
import { BookingRecord } from '@rd-dashboard/shared';
import { EditBookingModal } from '../booking/EditBookingModal.tsx';
import { CancelBookingModal } from '../booking/CancelBookingModal.tsx';
import { startScheduledBookingApi } from '../../services/api.ts';

interface UpcomingBookingsListProps {
  bookings: BookingRecord[];
  onBookingStarted?: () => void;
  onBookingUpdated?: () => void;
}

export function UpcomingBookingsList({ bookings, onBookingStarted, onBookingUpdated }: UpcomingBookingsListProps) {
  const [selectedBookingForEdit, setSelectedBookingForEdit] = useState<BookingRecord | null>(null);
  const [selectedBookingForCancel, setSelectedBookingForCancel] = useState<BookingRecord | null>(null);
  const [isStartingId, setIsStartingId] = useState<string | null>(null);

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleStartSession = async (booking: BookingRecord) => {
    setIsStartingId(booking.id);
    try {
      await startScheduledBookingApi(booking.id);
      if (onBookingStarted) onBookingStarted();
    } catch (err: any) {
      alert(err?.message || 'Failed to start session');
    } finally {
      setIsStartingId(null);
    }
  };

  return (
    <div className="dashboard-section card">
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <Calendar size={18} color="var(--accent-purple)" />
          <h2 className="section-title">UPCOMING BOOKINGS</h2>
        </div>
        <span className={`badge ${bookings.length > 0 ? 'badge-purple' : 'badge-neutral'}`}>
          {bookings.length} Queue
        </span>
      </div>

      {bookings.length === 0 ? (
        <div className="empty-state-box">
          <div className="empty-state-icon" style={{ background: 'rgba(169, 176, 199, 0.12)' }}>
            <Calendar size={32} color="var(--accent-purple)" />
          </div>
          <h3 className="empty-state-title">No Upcoming Bookings</h3>
          <p className="empty-state-description">
            Future reservations scheduled for today will appear here in chronological order.
          </p>
        </div>
      ) : (
        <div className="compact-table-wrapper">
          <table className="compact-table">
            <thead>
              <tr>
                <th>TIME</th>
                <th>STATION</th>
                <th>CUSTOMER</th>
                <th>STATUS</th>
                <th style={{ textAlign: 'right' }}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((b) => {
                const isReady = b.status === 'READY';
                return (
                  <tr key={b.id} className="compact-table-row">
                    <td>
                      <div className="table-time-cell">
                        <Clock size={12} color="var(--accent-purple)" />
                        <span>{formatTime(b.scheduledStartTime)}</span>
                      </div>
                    </td>

                    <td>
                      <span className="table-station-badge">{b.stationName}</span>
                    </td>

                    <td>
                      <div className="table-customer-cell">
                        <User size={12} color="var(--text-muted)" />
                        <span className="table-customer-name">{b.customerName}</span>
                        <span className="table-players-tag">{b.playerCount}P</span>
                      </div>
                    </td>

                    <td>
                      <span className={`badge ${isReady ? 'badge-warning' : 'badge-neutral'}`}>
                        <span className="pulse-dot" />
                        {isReady ? 'READY' : 'SCHEDULED'}
                      </span>
                    </td>

                    <td style={{ textAlign: 'right' }}>
                      <div className="table-actions-cell">
                        <button
                          id={`btn-start-booking-${b.id}`}
                          className="btn btn-action-primary compact"
                          onClick={() => handleStartSession(b)}
                          disabled={isStartingId === b.id}
                          title="Start Live Session Now"
                        >
                          <Play size={11} />
                          <span>Start</span>
                        </button>
                        <button
                          id={`btn-edit-booking-${b.id}`}
                          className="btn btn-action-secondary compact icon-only"
                          onClick={() => setSelectedBookingForEdit(b)}
                          title="Edit Booking"
                        >
                          <Edit size={12} />
                        </button>
                        <button
                          id={`btn-cancel-booking-${b.id}`}
                          className="btn btn-action-danger-subtle compact icon-only"
                          onClick={() => setSelectedBookingForCancel(b)}
                          title="Cancel Booking"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Modals */}
      <EditBookingModal
        booking={selectedBookingForEdit}
        onClose={() => setSelectedBookingForEdit(null)}
        onSuccess={() => {
          if (onBookingUpdated) onBookingUpdated();
        }}
      />

      <CancelBookingModal
        booking={selectedBookingForCancel}
        onClose={() => setSelectedBookingForCancel(null)}
        onSuccess={() => {
          if (onBookingUpdated) onBookingUpdated();
        }}
      />
    </div>
  );
}
