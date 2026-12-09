import React from 'react';
import { ChevronUp, ChevronDown, Clock } from 'lucide-react';

interface TimePicker12HProps {
  hour12: number; // 1 - 12
  minute: number; // 0, 5, 10, ..., 55
  amPm: 'AM' | 'PM';
  onChange: (time: { hour12: number; minute: number; amPm: 'AM' | 'PM' }) => void;
  disabled?: boolean;
  className?: string;
  label?: string;
}

const MINUTES_STEP_5 = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

/**
 * Validates whether a 12-hour time falls within RD Game Zone operating window (10:00 AM – 11:30 PM).
 */
export function isWithinOperatingHours(hour12: number, minute: number, amPm: 'AM' | 'PM'): boolean {
  let h24 = hour12 % 12;
  if (amPm === 'PM') h24 += 12;

  const totalMinutes = h24 * 60 + minute;
  const openMinutes = 10 * 60; // 10:00 AM = 600
  const closeMinutes = 23 * 60 + 30; // 11:30 PM = 1410

  return totalMinutes >= openMinutes && totalMinutes <= closeMinutes;
}

/**
 * Get the default operational start time for today:
 * - Before 10:00 AM: 10:00 AM
 * - During hours: round UP to next 5-minute increment (e.g. 8:13 PM -> 8:15 PM)
 * - At or after 11:30 PM: 11:30 PM (marked closed)
 */
export function getDefaultOperationalTime(now = new Date()): {
  hour12: number;
  minute: number;
  amPm: 'AM' | 'PM';
  isPastClosing: boolean;
} {
  const h24 = now.getHours();
  const m = now.getMinutes();
  const totalMin = h24 * 60 + m;

  if (totalMin < 10 * 60) {
    return { hour12: 10, minute: 0, amPm: 'AM', isPastClosing: false };
  }

  if (totalMin >= 23 * 60 + 30) {
    return { hour12: 11, minute: 30, amPm: 'PM', isPastClosing: true };
  }

  // Round up to next 5-minute boundary
  const rem = m % 5;
  const roundedMin = rem === 0 ? m : m + (5 - rem);

  const finalDate = new Date(now);
  finalDate.setMinutes(roundedMin, 0, 0);

  const finalH24 = finalDate.getHours();
  const finalM = finalDate.getMinutes();

  if (finalH24 * 60 + finalM > 23 * 60 + 30) {
    return { hour12: 11, minute: 30, amPm: 'PM', isPastClosing: true };
  }

  const hour12 = finalH24 % 12 || 12;
  const amPm: 'AM' | 'PM' = finalH24 >= 12 ? 'PM' : 'AM';

  return { hour12, minute: finalM, amPm, isPastClosing: false };
}

export const TimePicker12H: React.FC<TimePicker12HProps> = ({
  hour12,
  minute,
  amPm,
  onChange,
  disabled = false,
  className = '',
  label = 'START TIME',
}) => {
  const handleHourStep = (delta: number) => {
    if (disabled) return;
    let nextH = hour12 + delta;
    if (nextH > 12) nextH = 1;
    if (nextH < 1) nextH = 12;

    if (isWithinOperatingHours(nextH, minute, amPm)) {
      onChange({ hour12: nextH, minute, amPm });
    } else {
      // If switching hours makes it out of bounds, check if AM/PM flip makes it valid
      const altAmPm = amPm === 'AM' ? 'PM' : 'AM';
      if (isWithinOperatingHours(nextH, minute, altAmPm)) {
        onChange({ hour12: nextH, minute, amPm: altAmPm });
      }
    }
  };

  const handleMinuteStep = (delta: number) => {
    if (disabled) return;
    const currentIndex = MINUTES_STEP_5.indexOf(minute);
    const validIndex = currentIndex >= 0 ? currentIndex : 0;
    let nextIndex = validIndex + delta;
    if (nextIndex >= MINUTES_STEP_5.length) nextIndex = 0;
    if (nextIndex < 0) nextIndex = MINUTES_STEP_5.length - 1;

    const nextM = MINUTES_STEP_5[nextIndex];
    if (isWithinOperatingHours(hour12, nextM, amPm)) {
      onChange({ hour12, minute: nextM, amPm });
    }
  };

  const handleAmPmToggle = (targetAmPm: 'AM' | 'PM') => {
    if (disabled || targetAmPm === amPm) return;
    if (isWithinOperatingHours(hour12, minute, targetAmPm)) {
      onChange({ hour12, minute, amPm: targetAmPm });
    }
  };

  const formattedHour = String(hour12).padStart(2, '0');
  const formattedMinute = String(minute).padStart(2, '0');
  const isOperating = isWithinOperatingHours(hour12, minute, amPm);

  return (
    <div className={`apple-timepicker-container ${className}`}>
      {label && (
        <div className="timepicker-label-row">
          <Clock size={14} className="timepicker-icon" />
          <span className="timepicker-label">{label}</span>
          {!isOperating && (
            <span className="timepicker-warning">Closed (10:00 AM – 11:30 PM only)</span>
          )}
        </div>
      )}

      <div className="timepicker-controls-row">
        {/* HOUR COLUMN */}
        <div className="timepicker-col">
          <button
            type="button"
            className="timepicker-step-btn"
            onClick={() => handleHourStep(1)}
            disabled={disabled}
            aria-label="Increment hour"
          >
            <ChevronUp size={20} />
          </button>
          <div className="timepicker-display-box" title="Selected Hour">
            <span className="timepicker-digit">{formattedHour}</span>
          </div>
          <button
            type="button"
            className="timepicker-step-btn"
            onClick={() => handleHourStep(-1)}
            disabled={disabled}
            aria-label="Decrement hour"
          >
            <ChevronDown size={20} />
          </button>
        </div>

        <span className="timepicker-colon">:</span>

        {/* MINUTE COLUMN (5-min steps) */}
        <div className="timepicker-col">
          <button
            type="button"
            className="timepicker-step-btn"
            onClick={() => handleMinuteStep(1)}
            disabled={disabled}
            aria-label="Increment minute (5m)"
          >
            <ChevronUp size={20} />
          </button>
          <div className="timepicker-display-box" title="Selected Minute (5-min intervals)">
            <span className="timepicker-digit">{formattedMinute}</span>
          </div>
          <button
            type="button"
            className="timepicker-step-btn"
            onClick={() => handleMinuteStep(-1)}
            disabled={disabled}
            aria-label="Decrement minute (5m)"
          >
            <ChevronDown size={20} />
          </button>
        </div>

        {/* AM / PM SELECTOR */}
        <div className="timepicker-ampm-group">
          <button
            type="button"
            className={`timepicker-ampm-btn ${amPm === 'AM' ? 'is-active' : ''}`}
            onClick={() => handleAmPmToggle('AM')}
            disabled={disabled || !isWithinOperatingHours(hour12, minute, 'AM')}
          >
            AM
          </button>
          <button
            type="button"
            className={`timepicker-ampm-btn ${amPm === 'PM' ? 'is-active' : ''}`}
            onClick={() => handleAmPmToggle('PM')}
            disabled={disabled || !isWithinOperatingHours(hour12, minute, 'PM')}
          >
            PM
          </button>
        </div>
      </div>
    </div>
  );
};
