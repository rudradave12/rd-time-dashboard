import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Clock3, LockKeyhole, Minus, Plus, X } from 'lucide-react';
import type { GameSession } from '@rd-dashboard/shared';
import { editSessionStartTimeApi } from '../../services/api.ts';
import { formatClockTime12 } from '../../utils/timeFormat.js';

interface EditStartTimeModalProps {
  session: GameSession;
  onClose: () => void;
  onSuccess: () => void;
}

const INDIA_TIME_ZONE = 'Asia/Kolkata';
const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MINUTE_PRESETS = [0, 15, 30, 45];

function indiaParts(value: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { year: read('year'), month: read('month'), day: read('day'), hour: read('hour'), minute: read('minute') };
}

function to12(hour24: number): { hour: number; period: 'AM' | 'PM' } {
  if (hour24 === 0) return { hour: 12, period: 'AM' };
  if (hour24 < 12) return { hour: hour24, period: 'AM' };
  if (hour24 === 12) return { hour: 12, period: 'PM' };
  return { hour: hour24 - 12, period: 'PM' };
}

function to24(hour12: number, period: 'AM' | 'PM'): number {
  if (period === 'AM') return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

function toIndiaIso(source: string, hour12: number, minute: number, period: 'AM' | 'PM'): string {
  const sourceParts = indiaParts(source);
  // IST has a fixed +05:30 offset. Construct the UTC instant directly so the
  // selected operational time never depends on a tablet's local timezone.
  return new Date(
    Date.UTC(sourceParts.year, sourceParts.month - 1, sourceParts.day, to24(hour12, period), minute)
      - (5.5 * 60 * 60 * 1000),
  ).toISOString();
}

function formatSelectedDigits(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function EditStartTimeModal({ session, onClose, onSuccess }: EditStartTimeModalProps) {
  const initial = useMemo(() => indiaParts(session.actualStartTime || session.startTime), [session.actualStartTime, session.startTime]);
  const initialClock = to12(initial.hour);
  const [hour, setHour] = useState(initialClock.hour);
  const [minute, setMinute] = useState(initial.minute);
  const [period, setPeriod] = useState<'AM' | 'PM'>(initialClock.period);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isAdvance = Boolean(session.bookingId);
  const isPaused = Boolean(session.isPaused || session.status === 'paused');
  const selectedDigits = formatSelectedDigits(hour, minute);
  const shiftMinute = (amount: number) => {
    setMinute((value) => (value + amount + 60) % 60);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (isPaused) {
      setError('Resume this session before correcting its start time.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await editSessionStartTimeApi(
        session.id,
        toIndiaIso(session.actualStartTime || session.startTime, hour, minute, period),
        session.version,
      );
      onSuccess();
      onClose();
    } catch (reason: any) {
      setError(reason?.message || 'Could not update the session start time.');
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose} role="presentation">
      <div
        className="apple-sheet edit-start-time-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-start-time-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">TIME CORRECTION</span>
            <h2 id="edit-start-time-title" className="apple-sheet-title">Correct actual start</h2>
          </div>
          <button type="button" className="apple-close-btn" onClick={onClose} aria-label="Close start-time editor">
            <X size={18} />
          </button>
        </div>

        <form className="apple-sheet-body edit-start-time-body" data-scrollable="true" onSubmit={handleSave}>
          {error && (
            <div className="apple-error-banner" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          <div className="edit-time-landscape-container">
            {/* Left Column (Landscape): Context + Clock Hero + Note */}
            <div className="edit-time-col-left">
              <div className="edit-start-time-context">
                <div className="edit-context-item">
                  <span className="edit-context-label">SETUP</span>
                  <strong className="edit-context-value">{session.stationName}</strong>
                </div>
                <div className="edit-context-item">
                  <span className="edit-context-label">MODE</span>
                  <strong className="edit-context-value">
                    {session.mode === 'OPEN_TIMER' ? 'Open timer' : isAdvance ? 'Advance booking' : 'Fixed time'}
                  </strong>
                </div>
              </div>

              <div className="edit-time-clock-box">
                <div className="edit-time-picker-heading">
                  <span>ACTUAL START · INDIA TIME (IST)</span>
                  <strong><Clock3 size={13} /> {selectedDigits} {period}</strong>
                </div>

                <div className="edit-time-hero-row">
                  <output className="edit-time-selected" aria-live="polite" aria-label={`Selected actual start time ${selectedDigits} ${period}`}>
                    <span className="edit-time-digits">{selectedDigits}</span>
                    <span className="edit-time-zone-label">IST</span>
                  </output>

                  <div className="edit-time-period-toggle" role="group" aria-label="AM or PM">
                    {(['AM', 'PM'] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={`edit-period-btn ${period === value ? 'is-selected' : ''}`}
                        onClick={() => setPeriod(value)}
                        disabled={saving || isPaused}
                        aria-pressed={period === value}
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {isAdvance ? (
                <div className="edit-start-time-note locked">
                  <LockKeyhole size={14} />
                  <span>
                    Booked window locked: <strong>{formatClockTime12(session.startTime)} → {formatClockTime12(session.currentEndTime || session.endTime)}</strong>. Countdown ends at scheduled end.
                  </span>
                </div>
              ) : session.mode === 'OPEN_TIMER' ? (
                <div className="edit-start-time-note">
                  Running elapsed time recalculates from this start. Open timer sessions have no fixed end.
                </div>
              ) : (
                <div className="edit-start-time-note">
                  Duration stays unchanged. Remaining time and completion recalculate from this start.
                </div>
              )}

              {isPaused && (
                <div className="edit-start-time-note warning">
                  Resume session first to preserve pause interval accuracy.
                </div>
              )}
            </div>

            {/* Right Column (Landscape): Hours + Minutes + Presets + Actions */}
            <div className="edit-time-col-right">
              <div className="edit-time-choice-grid">
                <div className="edit-time-choice-group edit-time-hour-group">
                  <span className="edit-time-choice-label">HOUR (12-HR)</span>
                  <div className="edit-time-hour-grid" role="group" aria-label="Select hour">
                    {HOURS_12.map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={`edit-hour-btn ${hour === value ? 'is-selected' : ''}`}
                        onClick={() => setHour(value)}
                        disabled={saving || isPaused}
                        aria-pressed={hour === value}
                      >
                        {String(value).padStart(2, '0')}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="edit-time-choice-group edit-time-minute-group">
                  <span className="edit-time-choice-label">MINUTE</span>
                  <div className="edit-time-minute-stepper" role="group" aria-label="Adjust minute">
                    <button
                      type="button"
                      className="edit-step-btn"
                      onClick={() => shiftMinute(-1)}
                      disabled={saving || isPaused}
                      aria-label="Decrease minute by one"
                    >
                      <Minus size={16} />
                    </button>
                    <output className="edit-minute-display" aria-label={`Minute ${minute}`}>
                      :{String(minute).padStart(2, '0')}
                    </output>
                    <button
                      type="button"
                      className="edit-step-btn"
                      onClick={() => shiftMinute(1)}
                      disabled={saving || isPaused}
                      aria-label="Increase minute by one"
                    >
                      <Plus size={16} />
                    </button>
                  </div>

                  <div className="edit-time-minute-presets" aria-label="Quick minute selection">
                    {MINUTE_PRESETS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={`edit-preset-btn ${minute === value ? 'is-selected' : ''}`}
                        onClick={() => setMinute(value)}
                        disabled={saving || isPaused}
                        aria-pressed={minute === value}
                      >
                        :{String(value).padStart(2, '0')}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="apple-sheet-actions edit-start-time-actions">
                <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-action-primary" disabled={saving || isPaused}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
