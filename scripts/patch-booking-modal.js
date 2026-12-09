const fs = require('fs');
let content = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/booking/BookingModal.tsx', 'utf8');

// 1. Add DurationStepper import
if (!content.includes('DurationStepper')) {
  content = content.replace(
    "import { fetchSetupsList, createSessionApi } from '../../services/api.ts';",
    "import { fetchSetupsList, createSessionApi } from '../../services/api.ts';\nimport { DurationStepper } from './DurationStepper.tsx';"
  );
}

// 2. Replace the 10 button grid with DurationStepper
const oldGrid = `<div className="booking-field-group" style={{ marginBottom: '1.25rem' }}>
                <label className="booking-field-label">INITIAL DURATION (10 OPTIONS)</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '0.35rem' }}>
                  {DURATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.minutes}
                      type="button"
                      id={\`btn-dur-\${opt.minutes}\`}
                      className={\`duration-chip \${durationMinutes === opt.minutes ? 'selected' : ''}\`}
                      onClick={() => setDurationMinutes(opt.minutes)}
                      style={{ padding: '0.45rem 0.2rem', fontSize: '0.72rem', textAlign: 'center' }}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>`;

const newGrid = `<div className="booking-field-group" style={{ marginBottom: '1.25rem' }}>
                <label className="booking-field-label">DURATION SELECTOR (30M TO 5H)</label>
                <DurationStepper
                  value={durationMinutes}
                  onChange={setDurationMinutes}
                  accentColor="var(--accent-cyan)"
                />
              </div>`;

if (content.includes(oldGrid)) {
  content = content.replace(oldGrid, newGrid);
  console.log('Replaced BookingModal duration grid with DurationStepper');
} else {
  console.log('BookingModal oldGrid not matched, trying regex');
  const durRegex = /<div className="booking-field-group" style=\{\{ marginBottom: '1.25rem' \}\}>[\s\S]*?<label className="booking-field-label">INITIAL DURATION[\s\S]*?<\/div>\s*<\/div>/;
  content = content.replace(durRegex, newGrid);
  console.log('Replaced via regex');
}

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/booking/BookingModal.tsx', content, 'utf8');
console.log('Updated BookingModal.tsx');
