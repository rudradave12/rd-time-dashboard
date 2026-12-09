const fs = require('fs');

const code = `import React from 'react';

const DURATION_CHOICES = [30, 60, 90, 120, 150, 180, 210, 240, 270, 300];

export interface DurationStepperProps {
  value: number; // in minutes
  onChange: (val: number) => void;
  accentColor?: string;
}

export const DurationStepper: React.FC<DurationStepperProps> = ({ 
  value, 
  onChange,
  accentColor = 'var(--accent-purple)'
}) => {
  const hours = Math.floor(value / 60);
  const minutes = value % 60;

  const handleHourChange = (delta: number) => {
    const nextHours = Math.max(0, Math.min(5, hours + delta));
    let nextTotal = nextHours * 60 + minutes;
    if (nextTotal < 30) nextTotal = 30;
    if (nextTotal > 300) nextTotal = 300;
    
    if (DURATION_CHOICES.includes(nextTotal)) {
      onChange(nextTotal);
    } else {
      const closest = DURATION_CHOICES.reduce((prev, curr) => 
        Math.abs(curr - nextTotal) < Math.abs(prev - nextTotal) ? curr : prev
      );
      onChange(closest);
    }
  };

  const handleMinuteToggle = () => {
    const nextMinutes = minutes === 0 ? 30 : 0;
    let nextTotal = hours * 60 + nextMinutes;
    if (nextTotal < 30) nextTotal = 30;
    if (nextTotal > 300) nextTotal = 300;
    
    if (DURATION_CHOICES.includes(nextTotal)) {
      onChange(nextTotal);
    } else {
      onChange(30);
    }
  };

  const formatLabel = (totalMin: number) => {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h === 0) return \`\${m} MIN\`;
    if (m === 0) return \`\${h} \${h === 1 ? 'HOUR' : 'HOURS'}\`;
    return \`\${h} HR \${m} MIN\`;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '1.25rem',
        background: 'rgba(255,255,255,0.03)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '8px',
        padding: '0.65rem 1rem',
      }}>
        {/* HOURS */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem' }}>
          <span style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.05em' }}>
            HOURS
          </span>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => handleHourChange(1)}
            disabled={value >= 300}
            style={{ width: '40px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.75rem' }}
          >
            ▲
          </button>
          <div style={{
            width: '46px', height: '36px', background: 'rgba(255,255,255,0.08)',
            borderRadius: '6px', display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '1.1rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff',
          }}>
            {String(hours).padStart(2, '0')}
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={() => handleHourChange(-1)}
            disabled={hours <= 0 && minutes <= 30}
            style={{ width: '40px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.75rem' }}
          >
            ▼
          </button>
        </div>

        <span style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-muted)' }}>:</span>

        {/* MINUTES */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem' }}>
          <span style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.05em' }}>
            MINUTES
          </span>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={handleMinuteToggle}
            style={{ width: '40px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.75rem' }}
          >
            ▲
          </button>
          <div style={{
            width: '46px', height: '36px', background: 'rgba(255,255,255,0.08)',
            borderRadius: '6px', display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '1.1rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff',
          }}>
            {String(minutes).padStart(2, '0')}
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            onClick={handleMinuteToggle}
            style={{ width: '40px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, fontSize: '0.75rem' }}
          >
            ▼
          </button>
        </div>
      </div>

      {/* RESULT BADGE */}
      <div style={{ textAlign: 'center' }}>
        <span style={{
          display: 'inline-block',
          background: \`color-mix(in srgb, \${accentColor} 18%, transparent)\`,
          color: accentColor,
          border: \`1px solid color-mix(in srgb, \${accentColor} 35%, transparent)\`,
          borderRadius: '6px',
          padding: '0.2rem 0.75rem',
          fontSize: '0.8rem',
          fontWeight: 800,
          letterSpacing: '0.04em',
        }}>
          Duration: {formatLabel(value)}
        </span>
      </div>
    </div>
  );
};
`;

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/booking/DurationStepper.tsx', code, 'utf8');
console.log('Successfully wrote DurationStepper.tsx');
