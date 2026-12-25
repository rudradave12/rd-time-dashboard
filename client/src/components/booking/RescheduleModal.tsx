import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Layers, X } from 'lucide-react';
import { BookingRecord, PhysicalStationInfo } from '@rd-dashboard/shared';
import { getSnapshot, rescheduleBookingApi, rescheduleBookingGroupApi } from '../../services/api';
import { formatClockTime12, formatDurationHuman, getOperatingDayLimits } from '../../utils/timeFormat.js';
import {
  checkSlotAvailability,
  getUpcomingBookingGapConstraint,
} from '../../utils/availabilityEngine.ts';
import { VerticalTimePicker } from './VerticalTimePicker.tsx';

interface RescheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  booking: BookingRecord | null;
  /** All movable children when this is a linked multi-setup reservation. */
  relatedBookings?: BookingRecord[];
  stations: PhysicalStationInfo[];
  onSuccess: () => void;
}

export const RescheduleModal: React.FC<RescheduleModalProps> = ({
  isOpen,
  onClose,
  booking,
  relatedBookings,
  stations,
  onSuccess,
}) => {
  const targetBookings = useMemo(() => {
    if (!booking) return [];
    return relatedBookings?.length ? relatedBookings : [booking];
  }, [booking, relatedBookings]);
  const bookingSignature = targetBookings.map((item) => `${item.id}:${item.stationId}`).join('|');
  const isGroupReschedule = targetBookings.length > 1;

  const [timeHour12, setTimeHour12] = useState<number>(6);
  const [timeMinute, setTimeMinute] = useState<number>(0);
  const [timeAmPm, setTimeAmPm] = useState<'AM' | 'PM'>('PM');
  const [newDuration, setNewDuration] = useState<number>(60);
  const [stationAssignments, setStationAssignments] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!booking) return;

    setStationAssignments(Object.fromEntries(targetBookings.map((item) => [item.id, item.stationId])));
    setNewDuration(booking.durationMinutes || 60);

    const start = new Date(booking.scheduledStartTime);
    const rawHours = start.getHours();
    setTimeHour12(rawHours % 12 || 12);
    const isCustomShortGap = booking.durationMinutes < 60 || booking.durationMinutes % 30 !== 0;
    setTimeMinute(isCustomShortGap ? start.getMinutes() : start.getMinutes() >= 30 ? 30 : 0);
    setTimeAmPm(rawHours >= 12 ? 'PM' : 'AM');
    setError(null);
  }, [booking, bookingSignature]);

  const setAssignment = (bookingId: string, stationId: string) => {
    setStationAssignments((previous) => ({ ...previous, [bookingId]: stationId }));
  };

  const compatibleStations = (target: BookingRecord) => stations.filter((station) => {
    const allowedCounts = station.allowedPlayerCounts || [];
    const supportsPlayerCount = allowedCounts.length === 0 || allowedCounts.includes(target.playerCount);
    // Keep the booking's current setup visible if it is under maintenance so the
    // assignment is never silently cleared, but do not offer maintenance setups
    // as new reschedule destinations.
    const availableForAssignment = station.status !== 'maintenance' || station.id === target.stationId;
    return supportsPlayerCount && availableForAssignment;
  });

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading || !booking || targetBookings.length === 0) return;

    setLoading(true);
    setError(null);

    try {
      let hour24 = timeHour12 % 12;
      if (timeAmPm === 'PM') hour24 += 12;

      if (hour24 < 10) {
        setError('Operating hours are 10:00 AM to 11:30 PM. Bookings cannot start before 10:00 AM.');
        return;
      }

      const now = new Date();
      const targetStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour24, timeMinute, 0, 0);
      const { closeMidnight: closingTime } = getOperatingDayLimits(targetStart);
      const targetEnd = new Date(targetStart.getTime() + newDuration * 60_000);
      if (targetEnd.getTime() > closingTime.getTime()) {
        setError('Rescheduled booking extends past 11:30 PM closing time. Please choose an earlier time or reduce duration.');
        return;
      }

      const assignments = targetBookings.map((item) => ({
        bookingId: item.id,
        stationId: stationAssignments[item.id] || '',
      }));
      if (assignments.some((assignment) => !assignment.stationId)) {
        setError('Choose a setup for every booking before rescheduling.');
        return;
      }
      if (new Set(assignments.map((assignment) => assignment.stationId)).size !== assignments.length) {
        setError('Each linked booking needs a different setup.');
        return;
      }

      const snapshot = await getSnapshot();
      const ignoreBookingIds = assignments.map((a) => a.bookingId);
      const stationIds = assignments.map((a) => a.stationId);
      const isCustomDuration = newDuration < 60 || newDuration % 30 !== 0;
      const gapConstraint = getUpcomingBookingGapConstraint({
        stationIds,
        startMs: targetStart.getTime(),
        bookings: snapshot.bookings,
        ignoreBookingIds,
      });
      for (const assignment of assignments) {
        const targetItem = targetBookings.find((item) => item.id === assignment.bookingId);
        const check = checkSlotAvailability(
          assignment.stationId,
          targetStart.getTime(),
          targetEnd.getTime(),
          snapshot.sessions,
          snapshot.bookings,
          assignment.bookingId,
          targetItem?.playerCount ?? booking.playerCount,
          false,
          Date.now(),
          isCustomDuration,
          {
            hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
            ignoreBookingIds,
            enforceUpcomingFiveMinBuffer: true,
          },
        );
        if (!check.available) {
          setError(check.reason || 'RESCHEDULE NOT AVAILABLE');
          return;
        }
      }

      const change = {
        scheduledStartTime: targetStart.toISOString(),
        durationMinutes: newDuration,
      };
      if (isGroupReschedule) {
        await rescheduleBookingGroupApi(assignments, change);
      } else {
        await rescheduleBookingApi(booking.id, { ...change, stationId: assignments[0].stationId });
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      const raw = err?.message || '';
      if (err?.isConflict || raw.includes('RESCHEDULE NOT AVAILABLE') || raw.toLowerCase().includes('overlap') || raw.toLowerCase().includes('conflict')) {
        setError('RESCHEDULE NOT AVAILABLE');
      } else {
        setError(raw || 'Failed to reschedule booking');
      }
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen || !booking) return null;

  return createPortal(
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div className="apple-sheet reschedule-sheet" style={{ maxWidth: '560px' }} onClick={(event) => event.stopPropagation()}>
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">RESERVATION ADJUSTMENT</span>
            <h2 className="apple-sheet-title">{isGroupReschedule ? 'Reschedule Linked Setups' : 'Reschedule Booking'}</h2>
          </div>
          <button className="apple-close-btn" type="button" onClick={onClose} aria-label="Close reschedule booking">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="apple-sheet-body reschedule-sheet-body">
          {error && (
            <div className="apple-error-banner" style={{ marginBottom: '1rem' }} role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          <div className="reschedule-summary">
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <p className="reschedule-summary-name" style={{ margin: 0 }}>{booking.customerName}</p>
                {booking.tokenDisplay && (
                  <span style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    letterSpacing: '0.03em',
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
              <p className="reschedule-summary-copy">
                Current: {formatClockTime12(booking.scheduledStartTime)} · {formatDurationHuman(booking.durationMinutes)}
              </p>
            </div>
            {isGroupReschedule && (
              <span className="reschedule-group-count"><Layers size={14} /> {targetBookings.length} setups</span>
            )}
          </div>

          <div className="booking-field-group reschedule-assignments">
            <label className="booking-field-label">
              {isGroupReschedule ? 'MAP EACH LINKED BOOKING TO A SETUP' : 'ASSIGNED SETUP'}
            </label>
            {isGroupReschedule && (
              <p className="reschedule-assignment-help">Each setup is selected independently. The update is saved together, so no linked booking is left behind.</p>
            )}
            <div className="reschedule-assignment-list">
              {targetBookings.map((target, index) => (
                <div className="reschedule-assignment-row" key={target.id}>
                  <div className="reschedule-assignment-booking">
                    {isGroupReschedule && <span className="reschedule-assignment-index">{String(index + 1).padStart(2, '0')}</span>}
                    <span>
                      <strong>{target.stationName}</strong>
                      <small>{target.playerCount} player{target.playerCount === 1 ? '' : 's'} · {target.platform}</small>
                    </span>
                  </div>
                  <select
                    className="apple-input reschedule-station-select"
                    value={stationAssignments[target.id] || ''}
                    onChange={(event) => setAssignment(target.id, event.target.value)}
                    aria-label={`Setup for ${target.stationName}`}
                  >
                    {compatibleStations(target).map((station) => (
                      <option key={station.id} value={station.id}>
                        {station.name} ({station.platform}){station.status === 'maintenance' ? ' — maintenance' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="reschedule-time-picker">
            <VerticalTimePicker
              mode="FIXED"
              startIso={(() => {
                let hour24 = timeHour12 % 12;
                if (timeAmPm === 'PM') hour24 += 12;
                const now = new Date();
                return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour24, timeMinute, 0, 0).toISOString();
              })()}
              endIso={(() => {
                let hour24 = timeHour12 % 12;
                if (timeAmPm === 'PM') hour24 += 12;
                const now = new Date();
                const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour24, timeMinute, 0, 0);
                return new Date(start.getTime() + newDuration * 60_000).toISOString();
              })()}
              onChange={(newStartIso, _newEndIso, updatedDuration) => {
                const date = new Date(newStartIso);
                const hour = date.getHours();
                setTimeHour12(hour % 12 || 12);
                setTimeMinute(date.getMinutes());
                setTimeAmPm(hour >= 12 ? 'PM' : 'AM');
                setNewDuration(updatedDuration);
              }}
              accentColor="var(--accent-cyan)"
            />
          </div>

          <div className="apple-sheet-actions reschedule-sheet-actions" style={{ marginTop: '1.5rem' }}>
            <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose} disabled={loading}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-action-primary"
              style={{ flex: 2, background: 'var(--accent-cyan)', color: '#000', fontWeight: 800 }}
              disabled={loading}
            >
              {loading ? 'Rescheduling…' : isGroupReschedule ? 'Confirm Linked Reschedule' : 'Confirm Reschedule'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
