import { useState, useEffect } from 'react';
import { X, Clock, AlertCircle } from 'lucide-react';
import { BookingRecord, PhysicalStationInfo, DURATION_OPTIONS } from '@rd-dashboard/shared';
import { updateBookingApi, fetchSetupsList } from '../../services/api.ts';

interface EditBookingModalProps {
  booking: BookingRecord | null;
  onClose: () => void;
  onSuccess: () => void;
}

export function EditBookingModal({ booking, onClose, onSuccess }: EditBookingModalProps) {
  const [customerName, setCustomerName] = useState<string>('');
  const [stationId, setStationId] = useState<string>('');
  const [playerCount, setPlayerCount] = useState<number>(1);
  const [startTimeStr, setStartTimeStr] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!booking) return;
    setCustomerName(booking.customerName);
    setStationId(booking.stationId);
    setPlayerCount(booking.playerCount);
    setDurationMinutes(booking.durationMinutes);

    // Convert ISO to datetime-local format
    const d = new Date(booking.scheduledStartTime);
    const pad = (n: number) => String(n).padStart(2, '0');
    const localIso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    setStartTimeStr(localIso);

    fetchSetupsList()
      .then(data => setStations(data))
      .catch(console.error);
  }, [booking]);

  if (!booking) return null;

  const handleUpdate = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      const scheduledStartTime = new Date(startTimeStr).toISOString();
      await updateBookingApi(booking.id, {
        customerName,
        stationId,
        playerCount,
        scheduledStartTime,
        durationMinutes,
      });
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to update booking');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div className="apple-sheet" style={{ maxWidth: '480px' }} onClick={e => e.stopPropagation()}>
        <div className="apple-sheet-header">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="apple-sheet-eyebrow">EDIT RESERVATION</span>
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
            <h2 className="apple-sheet-title">Update Scheduled Booking</h2>
          </div>
          <button className="apple-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body">
          {error && (
            <div className="apple-error-banner">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          <div className="booking-field-group">
            <label className="booking-field-label">CUSTOMER NAME</label>
            <input
              type="text"
              className="apple-input"
              value={customerName}
              onChange={e => setCustomerName(e.target.value)}
            />
          </div>

          <div className="booking-field-group">
            <label className="booking-field-label">SCHEDULED START TIME</label>
            <input
              type="datetime-local"
              className="apple-input"
              value={startTimeStr}
              onChange={e => setStartTimeStr(e.target.value)}
            />
          </div>

          <div className="booking-field-group">
            <label className="booking-field-label">STATION</label>
            <select
              className="apple-input"
              value={stationId}
              onChange={e => setStationId(e.target.value)}
            >
              {stations.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.type})
                </option>
              ))}
            </select>
          </div>

          {'FIXED' === 'FIXED' && (
            <div className="booking-field-group">
              <label className="booking-field-label">DURATION</label>
              <div className="duration-chips-grid">
                {DURATION_OPTIONS.map(opt => (
                  <button
                    key={opt.minutes}
                    type="button"
                    className={`duration-chip ${durationMinutes === opt.minutes ? 'selected' : ''}`}
                    onClick={() => setDurationMinutes(opt.minutes)}
                  >
                    <Clock size={14} />
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="apple-sheet-actions">
            <button
              type="button"
              className="btn btn-secondary"
              style={{ flex: 1 }}
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-action-primary"
              style={{ flex: 2 }}
              onClick={handleUpdate}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
