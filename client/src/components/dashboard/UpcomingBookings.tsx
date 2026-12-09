import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useState } from 'react';
import { Calendar, Clock, Play, X, Users, AlertCircle } from 'lucide-react';
import { BookingRecord } from '@rd-dashboard/shared';
import { startScheduledBookingApi, cancelBookingApi } from '../../services/api.ts';

interface UpcomingBookingsProps {
  bookings: BookingRecord[];
  onBookingStarted?: () => void;
  onBookingCancelled?: () => void;
}

export function UpcomingBookings({ bookings, onBookingStarted, onBookingCancelled }: UpcomingBookingsProps) {
  const [startingId, setStartingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleStartTimer = async (bookingId: string) => {
    setStartingId(bookingId);
    setError(null);
    try {
      await startScheduledBookingApi(bookingId);
      if (onBookingStarted) onBookingStarted();
    } catch (err: any) {
      setError(err?.message || 'Failed to start booking');
    } finally {
      setStartingId(null);
    }
  };

  const handleCancel = async (bookingId: string) => {
    if (!window.confirm('Cancel this reservation?')) return;
    setCancellingId(bookingId);
    setError(null);
    try {
      await cancelBookingApi(bookingId);
      if (onBookingCancelled) onBookingCancelled();
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel booking');
    } finally {
      setCancellingId(null);
    }
  };

  const formatTime = (iso: string) => formatClockTime12(iso);
  return (
    <div className="dashboard-section card" style={{ marginTop: '1rem' }}>
      <div className="section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <Calendar size={18} color="var(--accent-purple)" />
          <h2 className="section-title">UPCOMING BOOKINGS</h2>
        </div>
        <span className={`badge ${bookings.length > 0 ? 'badge-purple' : 'badge-neutral'}`}>
          {bookings.length} Scheduled
        </span>
      </div>

      {error && (
        <div className="apple-error-banner" style={{ margin: '0.5rem 0' }}>
          <AlertCircle size={15} />
          <span>{error}</span>
        </div>
      )}

      {bookings.length === 0 ? (
        <div className="empty-state-box">
          <div className="empty-state-icon">
            <Calendar size={32} color="var(--accent-purple)" />
          </div>
          <h3 className="empty-state-title">No Upcoming Bookings</h3>
          <p className="empty-state-description">
            Future reservations scheduled for today will appear here in chronological order.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.75rem' }}>
          {bookings.map((b) => {
            const isReady = b.status === 'READY';
            return (
              <div 
                key={b.id}
                id={`booking-item-${b.id}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: 'var(--bg-primary)',
                  padding: '0.75rem 1rem',
                  borderRadius: 'var(--radius-sm)',
                  borderLeft: isReady ? '3px solid var(--accent-emerald)' : '3px solid var(--accent-purple)',
                  flexWrap: 'wrap',
                  gap: '0.5rem'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.95rem' }}>{b.customerName}</span>
                    <span className="badge badge-neutral" style={{ fontSize: '0.7rem' }}>
                      <Users size={11} style={{ marginRight: '2px' }} />
                      {b.stationName} · {b.playerCount}P
                    </span>
                    {isReady ? (
                      <span className="badge badge-success" style={{ fontSize: '0.7rem', fontWeight: 700 }}>
                        READY
                      </span>
                    ) : (
                      <span className="badge badge-purple" style={{ fontSize: '0.7rem' }}>
                        SCHEDULED
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.2rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                    <span><Clock size={12} style={{ display: 'inline', marginRight: '3px' }} />{formatTime(b.scheduledStartTime)} ({b.durationMinutes}m)</span>
                    {b.groupName && <span>Group: {b.groupName}</span>}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <button
                    id={`btn-start-booking-${b.id}`}
                    className="btn btn-action-primary compact"
                    onClick={() => handleStartTimer(b.id)}
                    disabled={startingId === b.id}
                  >
                    <Play size={12} fill="currentColor" />
                    <span>{startingId === b.id ? 'Starting...' : 'START TIMER'}</span>
                  </button>
                  <button
                    className="btn btn-action-secondary compact"
                    onClick={() => handleCancel(b.id)}
                    disabled={cancellingId === b.id}
                    title="Cancel Booking"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
