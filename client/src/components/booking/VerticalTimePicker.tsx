import React, { useMemo, useEffect, useState } from 'react';
import { Clock, Infinity as InfinityIcon, AlertCircle, CheckCircle2, Zap } from 'lucide-react';
import {
  formatDurationHuman,
  getOperatingDayLimits,
} from '@rd-dashboard/shared';

export interface VerticalTimePickerProps {
  mode: 'FIXED' | 'OPEN_TIMER';
  startIso: string;
  endIso?: string;
  onChange: (newStartIso: string, newEndIso: string, durationMinutes: number) => void;
  accentColor?: string;
  targetDate?: Date;
  hideStartSelector?: boolean;
}

const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

function to24(h12: number, ampm: 'AM' | 'PM'): number {
  if (ampm === 'AM') return h12 === 12 ? 0 : h12;
  return h12 === 12 ? 12 : h12 + 12;
}

function to12(h24: number): { h12: number; ampm: 'AM' | 'PM' } {
  if (h24 === 0) return { h12: 12, ampm: 'AM' };
  if (h24 < 12) return { h12: h24, ampm: 'AM' };
  if (h24 === 12) return { h12: 12, ampm: 'PM' };
  return { h12: h24 - 12, ampm: 'PM' };
}

function nextHour(h12: number, dir: 1 | -1): number {
  const idx = HOURS_12.indexOf(h12);
  const ni = (idx + dir + 12) % 12;
  return HOURS_12[ni];
}

function fmtH12(h12: number): string {
  return String(h12).padStart(2, '0');
}
function fmtMin(m: number): string {
  return String(m).padStart(2, '0');
}
function fmtClock12(h12: number, min: number, ampm: 'AM' | 'PM'): string {
  return `${fmtH12(h12)}:${fmtMin(min)} ${ampm}`;
}

export const VerticalTimePicker: React.FC<VerticalTimePickerProps> = ({
  mode,
  startIso,
  endIso,
  onChange,
  accentColor = 'var(--accent-purple)',
  targetDate = new Date(),
  hideStartSelector = false,
}) => {
  const isFixed = mode === 'FIXED';

  // Parse start ISO
  const initialStartDate = useMemo(() => {
    const d = startIso ? new Date(startIso) : new Date();
    return isNaN(d.getTime()) ? new Date() : d;
  }, [startIso]);

  const [startHour12, setStartHour12] = useState<number>(() => {
    return to12(initialStartDate.getHours()).h12;
  });
  const [startMinute, setStartMinute] = useState<number>(() => {
    return initialStartDate.getMinutes();
  });
  const [startAmpm, setStartAmpm] = useState<'AM' | 'PM'>(() => {
    return to12(initialStartDate.getHours()).ampm;
  });

  // Duration hours & minutes (1h to 5h range)
  const [durHour, setDurHour] = useState<number>(() => {
    if (!endIso) return 1;
    const s = new Date(startIso).getTime();
    const e = new Date(endIso).getTime();
    const diff = Math.max(60, Math.round((e - s) / 60000));
    return Math.max(1, Math.min(5, Math.floor(diff / 60)));
  });
  const [durMin, setDurMin] = useState<number>(() => {
    if (!endIso) return 0;
    const s = new Date(startIso).getTime();
    const e = new Date(endIso).getTime();
    const diff = Math.max(60, Math.round((e - s) / 60000));
    return diff % 60 >= 30 ? 30 : 0;
  });

  // If hideStartSelector (Regular Booking mode), keep start time dynamically ticking with current local time
  useEffect(() => {
    if (!hideStartSelector) return;
    const updateTick = () => {
      const now = new Date();
      const parsed = to12(now.getHours());
      setStartHour12(parsed.h12);
      setStartMinute(now.getMinutes());
      setStartAmpm(parsed.ampm);

      const sIso = now.toISOString();
      if (!isFixed) {
        onChange(sIso, '', 0);
      } else {
        const minMins = 60;
        const durTotal = Math.max(minMins, durHour * 60 + durMin);
        const newEnd = new Date(now.getTime() + durTotal * 60000);
        onChange(sIso, newEnd.toISOString(), durTotal);
      }
    };
    updateTick();
    const timer = setInterval(updateTick, 1000);
    return () => clearInterval(timer);
  }, [hideStartSelector, isFixed, durHour, durMin]);

  // Sync state if startIso changes externally when manual selector is enabled
  useEffect(() => {
    if (!hideStartSelector && startIso) {
      const d = new Date(startIso);
      if (!isNaN(d.getTime())) {
        const parsed = to12(d.getHours());
        setStartHour12(parsed.h12);
        setStartMinute(d.getMinutes());
        setStartAmpm(parsed.ampm);
      }
    }
  }, [startIso, hideStartSelector]);

  // Operating limits for selected date
  const { openTime, closeMidnight } = useMemo(() => getOperatingDayLimits(targetDate), [targetDate]);

  // Total duration in minutes (minimum 60m / 1 hour)
  const totalDurationMinutes = useMemo(() => {
    if (!isFixed) return 0;
    const minMins = 60;
    const total = durHour * 60 + durMin;
    return Math.max(minMins, total);
  }, [isFixed, durHour, durMin]);

  // Construct start date object
  const startDate = useMemo(() => {
    const h24 = to24(startHour12, startAmpm);
    const base = targetDate || new Date();
    return new Date(base.getFullYear(), base.getMonth(), base.getDate(), h24, startMinute, 0, 0);
  }, [startHour12, startMinute, startAmpm, targetDate]);

  // Construct end date object
  const endDate = useMemo(() => {
    if (!isFixed) return null;
    return new Date(startDate.getTime() + totalDurationMinutes * 60000);
  }, [isFixed, startDate, totalDurationMinutes]);

  // Maximum allowed duration from current start time until 11:30 PM closing
  const maxAllowedMinutes = useMemo(() => {
    const diff = Math.max(0, Math.floor((closeMidnight.getTime() - startDate.getTime()) / 60000));
    return diff;
  }, [closeMidnight, startDate]);

  // Validation
  const validation = useMemo(() => {
    if (startDate < openTime) {
      return { isValid: false, message: 'Start time is before operating hours (10:00 AM).' };
    }
    if (startDate >= closeMidnight) {
      return { isValid: false, message: 'Start time is at or after closing time (11:30 PM).' };
    }
    if (isFixed && endDate) {
      if (endDate.getTime() > closeMidnight.getTime()) {
        return {
          isValid: false,
          message: `Booking cannot extend beyond 11:30 PM closing. Max allowed duration is ${formatDurationHuman(maxAllowedMinutes)}.`,
        };
      }
      if (hideStartSelector) {
        if (totalDurationMinutes < 60) {
          return { isValid: false, message: 'Session duration must be at least 1 hour (60 minutes).' };
        }
        if (totalDurationMinutes > 300) {
          return { isValid: false, message: 'Session duration cannot exceed 5 hours (300 minutes).' };
        }
        if (totalDurationMinutes % 30 !== 0) {
          return { isValid: false, message: 'Session duration must be in 30-minute intervals.' };
        }
      }
    }
    return { isValid: true, message: null };
  }, [startDate, endDate, openTime, closeMidnight, isFixed, hideStartSelector, totalDurationMinutes, maxAllowedMinutes]);

  // Emit change to parent
  const emitUpdate = (
    newH12: number,
    newMin: number,
    newAmpm: 'AM' | 'PM',
    newDurH: number,
    newDurM: number
  ) => {
    const h24 = to24(newH12, newAmpm);
    const base = targetDate || new Date();
    const newStart = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h24, newMin, 0, 0);
    const sIso = newStart.toISOString();

    if (!isFixed) {
      onChange(sIso, '', 0);
      return;
    }

    const minMins = 30;
    const durTotal = Math.max(minMins, newDurH * 60 + newDurM);
    const newEnd = new Date(newStart.getTime() + durTotal * 60000);
    onChange(sIso, newEnd.toISOString(), durTotal);
  };

  // Start Time handlers
  const handleStartHourStep = (dir: 1 | -1) => {
    const nextH = nextHour(startHour12, dir);
    setStartHour12(nextH);
    emitUpdate(nextH, startMinute, startAmpm, durHour, durMin);
  };

  const handleStartMinuteStep = (dir: 1 | -1) => {
    let nextM = startMinute + dir * 1;
    if (nextM > 59) nextM = 0;
    if (nextM < 0) nextM = 59;
    setStartMinute(nextM);
    emitUpdate(startHour12, nextM, startAmpm, durHour, durMin);
  };

  const handleStartMinuteToggle30 = () => {
    const nextM = startMinute >= 30 ? 0 : 30;
    setStartMinute(nextM);
    emitUpdate(startHour12, nextM, startAmpm, durHour, durMin);
  };

  const handleStartAmpmChange = (val: 'AM' | 'PM') => {
    setStartAmpm(val);
    emitUpdate(startHour12, startMinute, val, durHour, durMin);
  };

  // Duration handlers (1 hour to 5 hours in 30-min steps)
  const handleDurHourStep = (dir: 1 | -1) => {
    let nextH = durHour + dir;
    if (nextH < 1) nextH = 1;
    if (nextH > 5) nextH = 5;
    let nextM = durMin;
    if (nextH === 5 && nextM > 0) {
      nextM = 0;
      setDurMin(0);
    }
    setDurHour(nextH);
    emitUpdate(startHour12, startMinute, startAmpm, nextH, nextM);
  };

  const handleDurMinuteToggle = () => {
    if (durHour === 5) {
      return;
    }
    const nextM = durMin === 0 ? 30 : 0;
    let nextH = durHour;
    if (nextH < 1) {
      nextH = 1;
      setDurHour(1);
    }
    setDurMin(nextM);
    emitUpdate(startHour12, startMinute, startAmpm, nextH, nextM);
  };

  // Styles
  const stepperBtnStyle: React.CSSProperties = {
    width: '46px',
    height: '34px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    fontSize: '1rem',
    fontWeight: 800,
    borderRadius: '8px',
    cursor: 'pointer',
    border: '1px solid rgba(255, 255, 255, 0.12)',
    background: 'rgba(255, 255, 255, 0.06)',
    color: '#ffffff',
    userSelect: 'none',
    WebkitTapHighlightColor: 'transparent',
    transition: 'background 0.15s ease',
  };

  const digitCellStyle: React.CSSProperties = {
    width: '54px',
    height: '46px',
    background: 'rgba(255, 255, 255, 0.08)',
    border: '1px solid rgba(255, 255, 255, 0.15)',
    borderRadius: '8px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '1.45rem',
    fontWeight: 800,
    fontFamily: 'monospace',
    color: '#ffffff',
    userSelect: 'none',
  };

  const ampmBtnStyle = (val: 'AM' | 'PM'): React.CSSProperties => {
    const isSelected = startAmpm === val;
    return {
      flex: 1,
      padding: '0.45rem 0.5rem',
      borderRadius: '8px',
      border: isSelected ? `2px solid ${accentColor}` : '1px solid rgba(255, 255, 255, 0.12)',
      background: isSelected
        ? `color-mix(in srgb, ${accentColor} 22%, rgba(0,0,0,0.3))`
        : 'rgba(255, 255, 255, 0.04)',
      color: isSelected ? '#ffffff' : 'var(--text-secondary)',
      fontWeight: isSelected ? 800 : 600,
      fontSize: '0.85rem',
      cursor: 'pointer',
      letterSpacing: '0.04em',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    };
  };

  // Format end time label
  const endFormatted = useMemo(() => {
    if (!isFixed || !endDate) return '—';
    const e12 = to12(endDate.getHours());
    return fmtClock12(e12.h12, endDate.getMinutes(), e12.ampm);
  }, [isFixed, endDate]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {/* Operating Hours Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.4rem 0.75rem',
          borderRadius: '8px',
          background: 'rgba(255, 255, 255, 0.03)',
          border: '1px solid var(--border-subtle)',
          fontSize: '0.72rem',
          color: 'var(--text-muted)',
          fontWeight: 600,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <Clock size={13} color="var(--accent-cyan)" />
          OPERATING HOURS
        </span>
        <span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#ffffff' }}>
          10:00 AM → 11:30 PM
        </span>
      </div>

      {hideStartSelector ? (
        /* ================= REGULAR BOOKING (IMMEDIATE START, NO MANUAL CLOCK) ================= */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {/* Immediate Start Badge */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0.65rem 1rem',
              borderRadius: '10px',
              background: 'rgba(143, 179, 157, 0.08)',
              border: '1px solid rgba(143, 179, 157, 0.25)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Zap size={16} color="var(--accent-emerald)" />
              <div>
                <div style={{ fontSize: '0.68rem', fontWeight: 800, color: 'var(--accent-emerald)', letterSpacing: '0.06em' }}>
                  ACTUAL START (IMMEDIATE)
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Customer physically present · Starts at current shop time
                </div>
              </div>
            </div>
            <div
              id="disp-start-live"
              style={{
                fontSize: '1.25rem',
                fontWeight: 800,
                color: '#ffffff',
                fontFamily: 'monospace',
                letterSpacing: '0.04em',
                padding: '0.2rem 0.65rem',
                borderRadius: '6px',
                background: 'rgba(0, 0, 0, 0.35)',
                border: '1px solid rgba(143, 179, 157, 0.35)',
              }}
            >
              {fmtClock12(startHour12, startMinute, startAmpm)}
            </div>
          </div>

          {/* Fixed Duration Picker (Hours 01-12, Minutes 00/30) */}
          {isFixed && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '0.5rem',
                padding: '0.85rem',
                borderRadius: '12px',
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  color: 'var(--text-muted)',
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                }}
              >
                SELECT DURATION (1 HOUR – 5 HOURS)
              </div>

              {/* Spinners Row */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.75rem',
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '12px',
                  padding: '0.65rem 1rem',
                  width: '100%',
                  maxWidth: '260px',
                }}
              >
                {/* Duration Hours Column */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                  <button
                    type="button"
                    id="btn-dur-hour-up"
                    style={stepperBtnStyle}
                    onClick={() => handleDurHourStep(1)}
                    aria-label="Duration Hours Up"
                  >
                    ▲
                  </button>
                  <div style={digitCellStyle} id="disp-dur-hour">{fmtH12(durHour)}</div>
                  <button
                    type="button"
                    id="btn-dur-hour-down"
                    style={stepperBtnStyle}
                    onClick={() => handleDurHourStep(-1)}
                    aria-label="Duration Hours Down"
                  >
                    ▼
                  </button>
                </div>

                {/* Colon */}
                <div style={{ display: 'flex', alignItems: 'center', height: '46px' }}>
                  <span style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--text-muted)', userSelect: 'none' }}>:</span>
                </div>

                {/* Duration Minutes Column (00 / 30) */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                  <button
                    type="button"
                    id="btn-dur-min-up"
                    style={stepperBtnStyle}
                    onClick={handleDurMinuteToggle}
                    aria-label="Duration Minutes Up"
                  >
                    ▲
                  </button>
                  <div
                    style={{ ...digitCellStyle, cursor: 'pointer' }}
                    onClick={handleDurMinuteToggle}
                    title="Toggle :00 / :30"
                    id="disp-dur-min"
                  >
                    {fmtMin(durMin)}
                  </div>
                  <button
                    type="button"
                    id="btn-dur-min-down"
                    style={stepperBtnStyle}
                    onClick={handleDurMinuteToggle}
                    aria-label="Duration Minutes Down"
                  >
                    ▼
                  </button>
                </div>
              </div>

              {/* Formatted Duration Display */}
              <div
                id="disp-dur-formatted"
                style={{
                  fontSize: '1.05rem',
                  fontWeight: 800,
                  color: '#ffffff',
                  fontFamily: 'monospace',
                  letterSpacing: '0.04em',
                  padding: '0.25rem 0.85rem',
                  borderRadius: '6px',
                  background: `color-mix(in srgb, ${accentColor} 15%, rgba(0,0,0,0.3))`,
                  border: `1px solid color-mix(in srgb, ${accentColor} 30%, transparent)`,
                }}
              >
                {formatDurationHuman(totalDurationMinutes)}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ================= ADVANCE BOOKING (MANUAL START & DURATION COLUMNS) ================= */
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isFixed ? 'repeat(auto-fit, minmax(220px, 1fr))' : '1fr',
            gap: '1rem',
          }}
        >
          {/* Left Column: Start Time Stepper */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
            <div
              style={{
                fontSize: '0.72rem',
                fontWeight: 800,
                color: 'var(--text-muted)',
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
              }}
            >
              START TIME
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.6rem',
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '12px',
                padding: '0.65rem 0.85rem',
                width: '100%',
                maxWidth: '240px',
              }}
            >
              {/* Hour Column */}
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                <button
                  type="button"
                  id="btn-start-hour-up"
                  style={stepperBtnStyle}
                  onClick={() => handleStartHourStep(1)}
                  aria-label="Start Hour Up"
                >
                  ▲
                </button>
                <div style={digitCellStyle} id="disp-start-hour">{fmtH12(startHour12)}</div>
                <button
                  type="button"
                  id="btn-start-hour-down"
                  style={stepperBtnStyle}
                  onClick={() => handleStartHourStep(-1)}
                  aria-label="Start Hour Down"
                >
                  ▼
                </button>
              </div>

              {/* Colon */}
              <div style={{ display: 'flex', alignItems: 'center', height: '46px' }}>
                <span style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--text-muted)', userSelect: 'none' }}>:</span>
              </div>

              {/* Minute Column */}
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                <button
                  type="button"
                  id="btn-start-min-up"
                  style={stepperBtnStyle}
                  onClick={() => handleStartMinuteStep(1)}
                  aria-label="Start Minute Up"
                >
                  ▲
                </button>
                <div
                  style={{ ...digitCellStyle, cursor: 'pointer' }}
                  onClick={handleStartMinuteToggle30}
                  title="Click to toggle :00 / :30"
                  id="disp-start-min"
                >
                  {fmtMin(startMinute)}
                </div>
                <button
                  type="button"
                  id="btn-start-min-down"
                  style={stepperBtnStyle}
                  onClick={() => handleStartMinuteStep(-1)}
                  aria-label="Start Minute Down"
                >
                  ▼
                </button>
              </div>
            </div>

            {/* AM / PM Toggle */}
            <div style={{ display: 'flex', gap: '0.4rem', width: '100%', maxWidth: '240px' }}>
              <button
                type="button"
                id="btn-start-am"
                style={ampmBtnStyle('AM')}
                onClick={() => handleStartAmpmChange('AM')}
              >
                AM
              </button>
              <button
                type="button"
                id="btn-start-pm"
                style={ampmBtnStyle('PM')}
                onClick={() => handleStartAmpmChange('PM')}
              >
                PM
              </button>
            </div>

            {/* Formatted Start Preview */}
            <div
              id="disp-start-formatted"
              style={{
                fontSize: '1.05rem',
                fontWeight: 800,
                color: '#ffffff',
                fontFamily: 'monospace',
                letterSpacing: '0.04em',
                padding: '0.2rem 0.65rem',
                borderRadius: '6px',
                background: `color-mix(in srgb, ${accentColor} 15%, rgba(0,0,0,0.3))`,
                border: `1px solid color-mix(in srgb, ${accentColor} 30%, transparent)`,
              }}
            >
              {fmtClock12(startHour12, startMinute, startAmpm)}
            </div>
          </div>

          {/* Right Column: Duration Section (Fixed Only) */}
          {isFixed && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
              <div
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  color: 'var(--text-muted)',
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                }}
              >
                DURATION
              </div>

              {/* Spinners Row */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.6rem',
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '12px',
                  padding: '0.65rem 0.85rem',
                  width: '100%',
                  maxWidth: '240px',
                }}
              >
                {/* Duration Hours Column */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                  <button
                    type="button"
                    id="btn-dur-hour-up"
                    style={stepperBtnStyle}
                    onClick={() => handleDurHourStep(1)}
                    aria-label="Duration Hours Up"
                  >
                    ▲
                  </button>
                  <div style={digitCellStyle} id="disp-dur-hour">{fmtH12(durHour)}</div>
                  <button
                    type="button"
                    id="btn-dur-hour-down"
                    style={stepperBtnStyle}
                    onClick={() => handleDurHourStep(-1)}
                    aria-label="Duration Hours Down"
                  >
                    ▼
                  </button>
                </div>

                {/* Colon */}
                <div style={{ display: 'flex', alignItems: 'center', height: '46px' }}>
                  <span style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--text-muted)', userSelect: 'none' }}>:</span>
                </div>

                {/* Duration Minutes Column (00 / 30) */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                  <button
                    type="button"
                    id="btn-dur-min-up"
                    style={stepperBtnStyle}
                    onClick={handleDurMinuteToggle}
                    aria-label="Duration Minutes Up"
                  >
                    ▲
                  </button>
                  <div
                    style={{ ...digitCellStyle, cursor: 'pointer' }}
                    onClick={handleDurMinuteToggle}
                    title="Toggle :00 / :30"
                    id="disp-dur-min"
                  >
                    {fmtMin(durMin)}
                  </div>
                  <button
                    type="button"
                    id="btn-dur-min-down"
                    style={stepperBtnStyle}
                    onClick={handleDurMinuteToggle}
                    aria-label="Duration Minutes Down"
                  >
                    ▼
                  </button>
                </div>
              </div>

              {/* Formatted Duration Display */}
              <div
                id="disp-dur-formatted"
                style={{
                  fontSize: '1.05rem',
                  fontWeight: 800,
                  color: '#ffffff',
                  fontFamily: 'monospace',
                  letterSpacing: '0.04em',
                  padding: '0.2rem 0.65rem',
                  borderRadius: '6px',
                  background: `color-mix(in srgb, ${accentColor} 15%, rgba(0,0,0,0.3))`,
                  border: `1px solid color-mix(in srgb, ${accentColor} 30%, transparent)`,
                }}
              >
                {formatDurationHuman(totalDurationMinutes)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Validation Warning / Error Banner */}
      {!validation.isValid && validation.message && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.65rem 0.85rem',
            borderRadius: '8px',
            background: 'rgba(209, 123, 118, 0.15)',
            border: '1px solid rgba(209, 123, 118, 0.4)',
            color: '#e1a09a',
            fontSize: '0.78rem',
            fontWeight: 700,
          }}
        >
          <AlertCircle size={16} />
          <span>{validation.message}</span>
        </div>
      )}

      {/* ================= SMART SUMMARY PANEL ================= */}
      <div
        id="panel-selected-summary"
        style={{
          background: 'rgba(255, 255, 255, 0.04)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '10px',
          padding: '0.75rem 1rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.35rem',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.7rem',
            fontWeight: 800,
            color: 'var(--text-muted)',
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
          }}
        >
          <span>SUMMARY</span>
          {isFixed ? (
            <span style={{ color: validation.isValid ? 'var(--accent-emerald)' : '#e1a09a', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              {validation.isValid ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
              {validation.isValid ? 'VALID' : 'INVALID'}
            </span>
          ) : (
            <span style={{ color: '#ffffff', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              <InfinityIcon size={13} />
              OPEN TIMER
            </span>
          )}
        </div>

        {isFixed ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.5rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)' }}>START</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ffffff', fontFamily: 'monospace' }} id="summary-start">
                {fmtClock12(startHour12, startMinute, startAmpm)}
              </div>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', margin: '0 0.25rem' }}>→</div>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)' }}>END</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ffffff', fontFamily: 'monospace' }} id="summary-end">
                {endFormatted}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.4rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)' }}>TOTAL</div>
              <div
                id="summary-total"
                style={{
                  fontSize: '0.95rem',
                  fontWeight: 800,
                  color: accentColor,
                  letterSpacing: '0.03em',
                }}
              >
                {formatDurationHuman(totalDurationMinutes)}
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.5rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)' }}>START</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ffffff', fontFamily: 'monospace' }} id="summary-start">
                {fmtClock12(startHour12, startMinute, startAmpm)}
              </div>
            </div>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
              NO FIXED END · RUNS UNTIL STOPPED · 6-HOUR VISUAL REFERENCE
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
