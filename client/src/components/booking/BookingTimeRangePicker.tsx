import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  RotateCcw,
} from 'lucide-react';
import {
  computeTimeRangeProgressMetrics,
  formatBookingDurationReadable,
  type EditableTimeField,
} from '../../utils/bookingTimeEditorModel.ts';

export interface BookingTimeRangePickerProps {
  dateLabel: string;
  startTimeLabel: string;
  endTimeLabel: string;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  valid: boolean;
  isManual: boolean;
  shiftedDueToConflict?: boolean;
  statusNote?: string;
  errorReason?: string | null;
  disabled?: boolean;
  nextAvailable?: {
    valid: boolean;
    startMs: number;
    endMs: number;
    startTimeLabel: string;
    endTimeLabel: string;
  } | null;
  onOpenField: (field: EditableTimeField) => void;
  onUseNextAvailable?: () => void;
  onResetAutomatic?: () => void;
}

export const BookingTimeRangePicker: React.FC<BookingTimeRangePickerProps> = ({
  dateLabel,
  startTimeLabel,
  endTimeLabel,
  startMs,
  endMs,
  durationMinutes,
  valid,
  isManual,
  shiftedDueToConflict = false,
  statusNote,
  errorReason,
  disabled = false,
  nextAvailable,
  onOpenField,
  onUseNextAvailable,
  onResetAutomatic,
}) => {
  const { durationMinutes: computedMinutes, durationRatio } = computeTimeRangeProgressMetrics(
    startMs,
    endMs,
  );
  const displayMinutes = computedMinutes > 0 ? computedMinutes : durationMinutes;
  const durationLabel = formatBookingDurationReadable(displayMinutes);

  const progressPercent = Math.round(Math.max(16, Math.min(100, durationRatio * 100)));

  const showNextAvailableAction =
    !disabled &&
    Boolean(nextAvailable?.valid) &&
    Boolean(onUseNextAvailable) &&
    (!valid ||
      (isManual &&
        nextAvailable &&
        Math.abs(nextAvailable.startMs - startMs) >= 60_000));

  return (
    <div
      className={`rd-bk-time-panel ${!valid ? 'is-invalid' : ''} ${isManual ? 'is-manual' : ''} ${shiftedDueToConflict ? 'is-shifted' : ''}`}
      data-testid="booking-time-range-picker"
    >
      {/* Top Meta Bar: Date + Reference-2 Inspired Progress Duration Badge */}
      <div className="rd-bk-time-panel-top">
        <div className="rd-bk-time-date-wrap">
          <span className="rd-bk-time-date-pill">
            <Clock size={13} />
            <span>{dateLabel} · IST</span>
          </span>
          <span
            className={`rd-bk-time-mode-tag ${isManual ? 'is-manual' : 'is-auto'}`}
            data-testid="booking-time-mode-badge"
          >
            {isManual ? 'Custom Time' : shiftedDueToConflict ? 'Next Open Slot' : 'Auto Slot'}
          </span>
        </div>

        <div
          className={`rd-bk-duration-frame ${!valid ? 'is-invalid' : ''}`}
          aria-label={`Selected duration ${durationLabel}`}
          data-testid="booking-calculated-duration"
        >
          <svg
            className="rd-bk-duration-ring"
            viewBox="0 0 120 34"
            aria-hidden="true"
            preserveAspectRatio="none"
          >
            <rect
              x="1.5"
              y="1.5"
              width="117"
              height="31"
              rx="10"
              vectorEffect="non-scaling-stroke"
              className="rd-bk-duration-ring-track"
            />
            <rect
              x="1.5"
              y="1.5"
              width="117"
              height="31"
              rx="10"
              pathLength={100}
              vectorEffect="non-scaling-stroke"
              className="rd-bk-duration-ring-fill"
              strokeDasharray="100"
              strokeDashoffset={valid ? 100 - progressPercent : 75}
            />
          </svg>
          <span className="rd-bk-duration-frame-text tabular-nums">{durationLabel}</span>
        </div>
      </div>

      {/* Directly Clickable START TIME and END TIME Cards (No Edit Buttons) */}
      <div className="rd-bk-time-cards-row">
        <button
          type="button"
          className="rd-bk-time-card"
          disabled={disabled}
          onClick={() => onOpenField('START')}
          aria-label={`Start time ${startTimeLabel}. Tap to change start time`}
          data-testid="booking-start-time-card"
        >
          <span className="rd-bk-time-card-eyebrow">START TIME</span>
          <strong className="rd-bk-time-card-value tabular-nums">{startTimeLabel}</strong>
          <span className="rd-bk-time-card-sub">
            {disabled ? 'Locked for group' : 'Tap to set'}
          </span>
        </button>

        <span className="rd-bk-time-cards-arrow" aria-hidden="true">
          <ArrowRight size={17} strokeWidth={2.5} />
        </span>

        <button
          type="button"
          className="rd-bk-time-card is-end"
          disabled={disabled}
          onClick={() => onOpenField('END')}
          aria-label={`End time ${endTimeLabel}. Tap to change end time`}
          data-testid="booking-end-time-card"
        >
          <span className="rd-bk-time-card-eyebrow">END TIME</span>
          <strong className="rd-bk-time-card-value tabular-nums">{endTimeLabel}</strong>
          <span className="rd-bk-time-card-sub">
            {disabled
              ? 'Locked for group'
              : displayMinutes < 60 || displayMinutes % 30 !== 0
                ? '5m prep buffer slot'
                : 'Min 1 hour'}
          </span>
        </button>
      </div>

      {/* Inline Validation / Status + Single Clean Dynamic Next Available Action */}
      <div
        className={`rd-bk-time-panel-foot ${!valid ? 'is-invalid' : ''}`}
        role={!valid ? 'alert' : 'status'}
      >
        <div className="rd-bk-time-status-copy">
          {valid ? (
            <CheckCircle2 size={15} className="rd-bk-time-status-ico is-valid" />
          ) : (
            <AlertTriangle size={15} className="rd-bk-time-status-ico is-error" />
          )}
          <p className="rd-bk-time-status-text">
            {valid
              ? statusNote || `${startTimeLabel} to ${endTimeLabel} (${durationLabel})`
              : errorReason || 'Please choose a valid booking window (minimum 1 hour).'}
          </p>
        </div>

        <div className="rd-bk-time-foot-actions">
          {showNextAvailableAction && nextAvailable && onUseNextAvailable && (
            <button
              type="button"
              className="rd-bk-next-avail-btn"
              data-testid="booking-apply-next-available"
              onClick={onUseNextAvailable}
            >
              <Clock size={13} />
              <span>Next Available · {nextAvailable.startTimeLabel}</span>
            </button>
          )}
          {isManual && !disabled && onResetAutomatic && (
            <button
              type="button"
              className="rd-bk-reset-time-btn"
              data-testid="booking-reset-auto-time"
              onClick={onResetAutomatic}
            >
              <RotateCcw size={13} />
              <span>Auto</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
