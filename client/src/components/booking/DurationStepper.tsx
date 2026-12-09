import React from 'react';
import { formatDurationHuman } from '../../utils/timeFormat.js';

export interface DurationStepperProps {
  value: number; // in minutes (60, 90, 120, ..., 300)
  onChange: (val: number) => void;
  maxAllowedMinutes?: number; // based on shop closing time (11:30 PM closing)
  accentColor?: string;
}

export const DurationStepper: React.FC<DurationStepperProps> = ({ 
  value, 
  onChange,
  maxAllowedMinutes = 300, // default up to 5 hours (300m)
  accentColor = 'var(--accent-purple)'
}) => {
  // Normal selectable range is 60m to 300m, capped at maxAllowedMinutes before 11:30 PM closing
  const effectiveMax = Math.min(300, Math.max(60, maxAllowedMinutes));

  // Current hours and minutes
  const hours = Math.floor(value / 60);
  const minutes = value % 60;

  const handleHourDelta = (delta: number) => {
    const nextHours = Math.max(1, Math.min(5, hours + delta));
    let nextTotal = nextHours * 60 + minutes;

    // Minimum is 1 HOUR (60 min)
    if (nextTotal < 60) {
      nextTotal = 60;
    }

    // Cap at effectiveMax
    if (nextTotal > effectiveMax) {
      nextTotal = effectiveMax;
    }

    onChange(nextTotal);
  };

  const handleMinuteToggle = () => {
    // If at 5 hours (300m), minutes cannot toggle to 30m (exceeds 5h maximum)
    if (hours >= 5 && minutes === 0) {
      return;
    }

    const nextMin = minutes === 0 ? 30 : 0;
    let nextTotal = hours * 60 + nextMin;

    // Minimum is 1 HOUR (60 min)
    if (nextTotal < 60) {
      nextTotal = 60;
    }

    // Cap at effectiveMax
    if (nextTotal > effectiveMax) {
      nextTotal = effectiveMax;
    }

    onChange(nextTotal);
  };

  const isAtMax = value >= effectiveMax;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      {/* Physical-style dials container */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.85rem',
        background: 'rgba(255,255,255,0.03)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '10px',
        padding: '0.75rem 1rem',
      }}>
        {/* HOURS COLUMN */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem' }}>
          <span style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em' }}>
            HOURS
          </span>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => handleHourDelta(1)}
            disabled={hours >= 5 || value + 60 > effectiveMax}
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Increase Hours"
          >
            ▲
          </button>
          <div style={{
            width: '50px', height: '40px', background: 'rgba(255,255,255,0.08)',
            border: '1px solid rgba(255,255,255,0.12)', borderRadius: '6px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '1.25rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff',
          }}>
            {String(hours).padStart(2, '0')}
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => handleHourDelta(-1)}
            disabled={hours <= 1 || value - 60 < 60}
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Decrease Hours"
          >
            ▼
          </button>
        </div>

        {/* COLON SEPARATOR */}
        <div style={{ display: 'flex', alignItems: 'center', height: '40px', paddingTop: '16px' }}>
          <span style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-muted)', userSelect: 'none' }}>:</span>
        </div>

        {/* MINUTES COLUMN */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem' }}>
          <span style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em' }}>
            MINUTES
          </span>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={handleMinuteToggle}
            disabled={minutes === 30 || hours >= 5 || value + 30 > effectiveMax}
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Toggle Minutes"
          >
            ▲
          </button>
          <div style={{
            width: '50px', height: '40px', background: 'rgba(255,255,255,0.08)',
            border: '1px solid rgba(255,255,255,0.12)', borderRadius: '6px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '1.25rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff',
          }}>
            {String(minutes).padStart(2, '0')}
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={handleMinuteToggle}
            disabled={minutes === 0 || value - 30 < 60}
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Toggle Minutes"
          >
            ▼
          </button>
        </div>
      </div>

      {/* SELECTED DURATION DISPLAY (IMMEDIATE & PROMINENT) */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: `color-mix(in srgb, ${accentColor} 12%, rgba(0,0,0,0.3))`,
        border: `1px solid color-mix(in srgb, ${accentColor} 30%, transparent)`,
        borderRadius: '8px',
        padding: '0.45rem 0.85rem',
      }}>
        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.04em' }}>
          SELECTED:
        </span>
        <span style={{
          fontSize: '1.05rem',
          fontWeight: 900,
          color: '#ffffff',
          letterSpacing: '0.04em',
        }}>
          {formatDurationHuman(value)}
        </span>
      </div>

      {/* CLOSING BOUNDARY WARNING IF CAPPED */}
      {effectiveMax < 300 && isAtMax && (
        <div style={{
          background: 'rgba(209, 154, 109, 0.12)',
          border: '1px solid rgba(209, 154, 109, 0.35)',
          borderRadius: '6px',
          padding: '0.35rem 0.65rem',
          fontSize: '0.72rem',
          color: '#dcb680',
          fontWeight: 700,
          textAlign: 'center',
        }}>
          Maximum duration before 11:30 PM closing: {formatDurationHuman(effectiveMax)}
        </div>
      )}
    </div>
  );
};

