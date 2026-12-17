import { ArrowRight, Calendar, Plus } from 'lucide-react';
import { BookingRecord, getPublicSetupName } from '@rd-dashboard/shared';
import { formatClockTime12 } from '../../utils/timeFormat.ts';
import {
  StationIllustration,
  resolveStationVisualKind,
} from '../common/RdIllustrations.tsx';

interface DashboardUpcomingPreviewProps {
  bookings: BookingRecord[];
  onNavigateToBookings: () => void;
  onNewBooking?: () => void;
}

export function DashboardUpcomingPreview({
  bookings,
  onNavigateToBookings,
  onNewBooking,
}: DashboardUpcomingPreviewProps) {
  const previewList = bookings.slice(0, 3);

  // Conditional minimal empty strip — never a large empty white panel
  if (bookings.length === 0) {
    return (
      <section className="rd-hd-booking-empty-strip" aria-labelledby="rd-hd-bookings-heading">
        <div className="rd-hd-empty-strip-left">
          <span className="rd-hd-empty-strip-icon" aria-hidden="true">
            <Calendar size={18} />
          </span>
          <div className="rd-hd-empty-strip-copy">
            <h2 id="rd-hd-bookings-heading">No upcoming bookings</h2>
            <p>Reserve a setup ahead of peak hours.</p>
          </div>
        </div>
        {onNewBooking && (
          <button
            type="button"
            className="rd-hd-empty-strip-btn"
            onClick={onNewBooking}
          >
            <Plus size={14} />
            <span>New Booking</span>
          </button>
        )}
      </section>
    );
  }

  return (
    <section className="rd-hd-panel" aria-labelledby="rd-hd-bookings-heading">
      <div className="rd-hd-section-head">
        <div>
          <h2 id="rd-hd-bookings-heading" className="rd-hd-section-title">
            Upcoming Bookings
          </h2>
          <p className="rd-hd-section-sub tabular-nums">
            {bookings.length} {bookings.length === 1 ? 'reservation' : 'reservations'} scheduled
          </p>
        </div>
        <button
          type="button"
          className="rd-hd-text-link"
          onClick={onNavigateToBookings}
        >
          <span>View All</span>
          <ArrowRight size={15} />
        </button>
      </div>

      <div className="rd-hd-booking-stack">
        {previewList.map((booking) => {
          const displayName = getPublicSetupName(booking.stationId, booking.stationName);
          const visualKind = resolveStationVisualKind(booking.stationName || booking.stationId);
          const statusLabel =
            booking.status === 'READY'
              ? 'Ready'
              : booking.status === 'ACTIVE'
                ? 'Checked In'
                : booking.status === 'CANCELLED'
                  ? 'Cancelled'
                  : 'Scheduled';
          const playerLabel =
            booking.playerCount === 1 ? '1 player' : `${booking.playerCount} players`;

          return (
            <button
              key={booking.id}
              type="button"
              className="rd-hd-booking-card"
              onClick={onNavigateToBookings}
              aria-label={`Open Bookings for ${booking.customerName || 'Guest'} on ${displayName}`}
            >
              <div className="rd-hd-booking-left">
                <div className="rd-hd-booking-icon">
                  <StationIllustration kind={visualKind} accent="orange" size={34} />
                </div>
                <div className="rd-hd-booking-copy">
                  <strong className="rd-hd-booking-title">{displayName}</strong>
                  <span className="rd-hd-booking-meta">
                    {booking.customerName || 'Booked Guest'} · {playerLabel} · {booking.durationMinutes}m
                  </span>
                </div>
              </div>

              <div className="rd-hd-booking-right tabular-nums">
                <strong>{formatClockTime12(booking.scheduledStartTime)}</strong>
                <span className={`rd-hd-booking-status ${booking.status === 'CANCELLED' ? 'is-danger' : ''}`}>
                  {statusLabel}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
