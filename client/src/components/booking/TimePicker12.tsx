import React from 'react';

export interface TimePicker12Props {
  hour12: number;        // 1 - 12
  minute: number;        // 0 or 30
  ampm: 'AM' | 'PM';
  onChange: (hour12: number, minute: number, ampm: 'AM' | 'PM') => void;
  accentColor?: string;
  showOperatingWarning?: boolean;
}

export const TimePicker12: React.FC<TimePicker12Props> = ({
  hour12,
  minute,
  ampm,
  onChange,
  accentColor = 'var(--accent-purple)',
  showOperatingWarning = true,
}) => {
  // Cycle hours 1 to 12
  const handleHourDelta = (delta: number) => {
    let next = hour12 + delta;
    if (next > 12) next = 1;
    if (next < 1) next = 12;
    onChange(next, minute, ampm);
  };

  // Toggle minutes 00 <-> 30
  const handleMinuteToggle = () => {
    const nextMin = minute === 0 ? 30 : 0;
    onChange(hour12, nextMin, ampm);
  };

  // Toggle AM / PM
  const handleAmPm = (val: 'AM' | 'PM') => {
    if (val !== ampm) {
      onChange(hour12, minute, val);
    }
  };

  // Check 10:00 AM -> 11:30 PM operating window
  // 24-hour conversion
  let h24 = hour12 % 12;
  if (ampm === 'PM') h24 += 12;
  // Valid start times: 10:00 (10:00 AM) to 23:30 (11:30 PM)
  const isWithinOperatingHours = (h24 > 10 || (h24 === 10 && minute >= 0)) && (h24 < 23 || (h24 === 23 && minute <= 30));

  const formattedSelected = `${String(hour12).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${ampm}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      {/* Physical-style time dials container */}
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
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Increase Hour"
          >
            ▲
          </button>
          <div style={{
            width: '50px', height: '40px', background: 'rgba(255,255,255,0.08)',
            border: '1px solid rgba(255,255,255,0.12)', borderRadius: '6px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '1.25rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff',
          }}>
            {String(hour12).padStart(2, '0')}
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => handleHourDelta(-1)}
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Decrease Hour"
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
            {String(minute).padStart(2, '0')}
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={handleMinuteToggle}
            style={{ width: '44px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.8rem' }}
            aria-label="Toggle Minutes"
          >
            ▼
          </button>
        </div>

        {/* AM / PM SELECTOR */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginLeft: '0.4rem', paddingTop: '16px' }}>
          <button
            type="button"
            onClick={() => handleAmPm('AM')}
            style={{
              padding: '0.35rem 0.65rem',
              borderRadius: '5px',
              border: ampm === 'AM' ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
              background: ampm === 'AM' ? 'rgba(159, 181, 201, 0.2)' : 'rgba(255,255,255,0.04)',
              color: ampm === 'AM' ? '#c4d2df' : 'var(--text-muted)',
              fontSize: '0.8rem',
              fontWeight: 800,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            AM
          </button>
          <button
            type="button"
            onClick={() => handleAmPm('PM')}
            style={{
              padding: '0.35rem 0.65rem',
              borderRadius: '5px',
              border: ampm === 'PM' ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
              background: ampm === 'PM' ? 'rgba(159, 181, 201, 0.2)' : 'rgba(255,255,255,0.04)',
              color: ampm === 'PM' ? '#c4d2df' : 'var(--text-muted)',
              fontSize: '0.8rem',
              fontWeight: 800,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            PM
          </button>
        </div>
      </div>

      {/* SELECTED TIME RESULT DISPLAY (PROMINENT) */}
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
          SELECTED TIME:
        </span>
        <span style={{
          fontSize: '1.05rem',
          fontWeight: 900,
          fontFamily: 'monospace',
          color: '#ffffff',
          letterSpacing: '0.04em',
        }}>
          {formattedSelected}
        </span>
      </div>

      {/* OPERATING HOURS NOTICE / WARNING */}
      {showOperatingWarning && !isWithinOperatingHours && (
        <div style={{
          background: 'rgba(209, 123, 118, 0.15)',
          border: '1px solid rgba(209, 123, 118, 0.35)',
          borderRadius: '6px',
          padding: '0.35rem 0.65rem',
          fontSize: '0.72rem',
          color: '#e5b4af',
          fontWeight: 700,
          textAlign: 'center',
        }}>
          ⚠️ Outside operating hours (10:00 AM – 11:30 PM)
        </div>
      )}
    </div>
  );
};
