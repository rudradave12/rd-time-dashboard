import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useState } from 'react';
import { Calendar, ArrowRight } from 'lucide-react';
import { BookingRecord, getPublicSetupName } from '@rd-dashboard/shared';
import { BookingDetailModal } from './BookingDetailModal.tsx';

interface DashboardUpcomingPreviewProps {
  bookings: BookingRecord[];
  onNavigateToBookings: () => void;
}

export function DashboardUpcomingPreview({ bookings, onNavigateToBookings }: DashboardUpcomingPreviewProps) {
  const [selectedBooking, setSelectedBooking] = useState<BookingRecord | null>(null);

  const formatTime = (iso: string) => formatClockTime12(iso);
  // Only take up to 4 upcoming bookings to keep dashboard short
  const previewList = bookings.slice(0, 4);

  return (
    <>
      <div className="section-box" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        {/* Header */}
        <div className="section-header" style={{ marginBottom: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Calendar size={18} color="var(--accent-purple)" />
            <h2 className="section-title">Upcoming Bookings</h2>
            <span className="badge badge-neutral" style={{ fontSize: '0.75rem', fontWeight: 800 }}>
              {bookings.length} QUEUE
            </span>
          </div>
          <button
            className="btn btn-ghost"
            style={{ fontSize: '0.8125rem', color: 'var(--accent-purple)', display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.3rem 0.6rem' }}
            onClick={onNavigateToBookings}
          >
            <span>View All</span>
            <ArrowRight size={14} />
          </button>
        </div>

        {/* Short List */}
        {bookings.length === 0 ? (
          <div className="empty-state-box" style={{ flex: 1, padding: '2.5rem 1rem' }}>
            <Calendar size={36} color="var(--text-muted)" style={{ opacity: 0.5, marginBottom: '0.75rem' }} />
            <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              No Upcoming Bookings
            </div>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
              No advance reservations scheduled for today.
            </span>
          </div>
        ) : (
          <div className="dashboard-upcoming-board" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {/* Header row */}
            <div
              className="railway-header-row"
              style={{
                display: 'grid',
                gridTemplateColumns: '90px 140px 1fr',
                gap: '0.75rem',
                padding: '0.5rem 0.85rem',
                borderBottom: '1px solid rgba(255,255,255,0.08)',
                fontSize: '0.72rem',
                fontWeight: 800,
                color: 'var(--text-muted)',
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
              }}
            >
              <span>Time</span>
              <span>Setup</span>
              <span style={{ textAlign: 'right' }}>Duration</span>
            </div>

            {/* Rows */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.4rem' }}>
              {previewList.map((booking) => {
                const displayName = getPublicSetupName(booking.stationId, booking.stationName);
                return (
                  <div
                    key={booking.id}
                    className="railway-row dashboard-upcoming-row"
                    onClick={() => setSelectedBooking(booking)}
                    title="Tap to view reservation details"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '90px 140px 1fr',
                      gap: '0.75rem',
                      alignItems: 'center',
                      padding: '0.65rem 0.85rem',
                      background: 'rgba(255,255,255,0.025)',
                      border: '1px solid rgba(255,255,255,0.05)',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {/* Time */}
                    <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: '0.875rem', color: 'var(--accent-purple)' }}>
                      {formatTime(booking.scheduledStartTime)}
                    </span>

                    {/* Setup */}
                    <span style={{ fontWeight: 800, color: 'var(--text-primary)', fontSize: '0.9rem', textTransform: 'uppercase' }}>
                      {displayName}
                    </span>

                    {/* Duration / Players */}
                    <div style={{ textAlign: 'right' }}>
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        {booking.durationMinutes}m · {booking.playerCount}P
                      </span>
                    </div>

                    {/* A dedicated handset row avoids squeezing a desktop
                        table into a narrow phone card. */}
                    <div className="dashboard-upcoming-mobile-row">
                      <div className="dashboard-upcoming-mobile-heading">
                        <strong>{displayName}</strong>
                        <span>{booking.playerCount}P</span>
                      </div>
                      <div className="dashboard-upcoming-mobile-metrics">
                        <span><small>START</small><b>{formatTime(booking.scheduledStartTime)}</b></span>
                        <span><small>END</small><b>{formatTime(booking.scheduledEndTime)}</b></span>
                        <span><small>DURATION</small><b>{booking.durationMinutes} MIN</b></span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Bottom Action */}
            <div style={{ marginTop: '0.85rem', paddingTop: '0.75rem', borderTop: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
              <button
                className="btn btn-ghost"
                style={{ width: '100%', fontSize: '0.8125rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
                onClick={onNavigateToBookings}
              >
                <span>VIEW ALL BOOKINGS →</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Booking Detail Modal */}
      <BookingDetailModal
        booking={selectedBooking}
        onClose={() => setSelectedBooking(null)}
        onNavigateToBookings={() => {
          setSelectedBooking(null);
          onNavigateToBookings();
        }}
      />
    </>
  );
}
