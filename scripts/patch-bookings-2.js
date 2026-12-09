const fs = require('fs');
let content = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', 'utf8');

// 1. Replace Table Header
const oldH = `            <span>#</span>
            <span>CUSTOMER / GROUP</span>
            <span>SETUPS</span>
            <span style={{ textAlign: 'center' }}>PLAYERS</span>
            <span>BOOKED SLOT</span>
            <span style={{ textAlign: 'center' }}>STATUS</span>
            <span />`;

const newH = `            <span>TIME</span>
            <span>GROUP / CUSTOMER</span>
            <span>SETUP(S)</span>
            <span style={{ textAlign: 'center' }}>PLAYERS</span>
            <span style={{ textAlign: 'center' }}>STATUS</span>
            <span />`;

if (content.includes(oldH)) {
  content = content.replace(oldH, newH);
  console.log('Replaced table header with TIME first');
}

// 2. Replace Row cells
const oldCells = `                    {/* # */}
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'monospace' }}>
                      {String(idx + 1).padStart(2, '0')}
                    </span>

                    {/* Customer */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.95rem', color: '#fff',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {g.groupName}
                        {g.totalSetups > 1 && (
                          <span style={{ marginLeft: '0.5rem', fontSize: '0.63rem', fontWeight: 700,
                            color: 'var(--accent-purple)', letterSpacing: '0.05em' }}>
                            GROUP
                          </span>
                        )}
                      </span>
                      {g.customerPhone && (
                        <span style={{ fontSize: '0.69rem', color: 'var(--text-secondary)',
                          display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
                          <Phone size={9} /> {g.customerPhone}
                        </span>
                      )}
                    </div>

                    {/* Setups */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                      <span style={{ fontWeight: 700, fontSize: '0.82rem',
                        color: g.totalSetups > 1 ? 'var(--accent-purple)' : 'var(--text-primary)' }}>
                        {g.totalSetups > 1 ? \`\${g.totalSetups} Setups\` : (g.items[0]?.stationName ?? '—')}
                      </span>
                      {g.totalSetups > 1 && (
                        <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)',
                          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {setupsLabel}
                        </span>
                      )}
                    </div>

                    {/* Players */}
                    <div style={{ textAlign: 'center' }}>
                      <span className="player-pill" style={{ fontSize: '0.75rem' }}>{g.totalPlayers}P</span>
                    </div>

                    {/* Booked Slot */}
                    <div>
                      <span style={{ fontWeight: 700, fontSize: '0.85rem',
                        color: 'var(--accent-cyan)', fontFamily: 'monospace' }}>
                        {g.bookedSlot}
                      </span>
                    </div>`;

const newCells = `                    {/* 1. Time Slot */}
                    <div>
                      <span style={{ fontWeight: 700, fontSize: '0.85rem',
                        color: '#fff', fontFamily: 'monospace' }}>
                        {g.bookedSlot}
                      </span>
                    </div>

                    {/* 2. Customer / Group */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.92rem', color: '#fff',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {g.groupName}
                        {g.totalSetups > 1 && (
                          <span style={{ marginLeft: '0.45rem', fontSize: '0.65rem', fontWeight: 800,
                            color: 'var(--accent-purple)', background: 'rgba(168, 85, 247, 0.15)', padding: '0.1rem 0.35rem', borderRadius: '3px' }}>
                            GROUP
                          </span>
                        )}
                      </span>
                      {g.customerPhone && (
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)',
                          display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                          <Phone size={10} /> {g.customerPhone}
                        </span>
                      )}
                    </div>

                    {/* 3. Setup(s) */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                      <span style={{ fontWeight: 700, fontSize: '0.84rem',
                        color: g.totalSetups > 1 ? 'var(--accent-purple)' : 'var(--text-primary)',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {g.totalSetups > 1 ? \`\${g.totalSetups} Setups (\${setupsLabel})\` : (g.items[0]?.stationName ?? '—')}
                      </span>
                    </div>

                    {/* 4. Players */}
                    <div style={{ textAlign: 'center' }}>
                      <span className="player-pill" style={{ fontSize: '0.75rem' }}>{g.totalPlayers}P</span>
                    </div>`;

if (content.includes('{/* Booked Slot */}')) {
  content = content.replace(oldCells, newCells);
  console.log('Replaced row cells to match TIME | GROUP | SETUP(S) | PLAYERS');
}

// 3. Replace duration buttons with DurationStepper in modal
const oldDurationBlock = `                <div className="booking-field-group">
                  <label className="booking-field-label">PLANNED DURATION</label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.35rem' }}>
                    {DURATION_OPTIONS.map(opt => (
                      <button key={opt.minutes} type="button"
                        className={'duration-chip ' + (durationMinutes === opt.minutes ? 'selected' : '')}
                        onClick={() => setDurationMinutes(opt.minutes)}
                        style={{ padding: '0.45rem 0.35rem', fontSize: '0.75rem' }}>
                        <Clock size={12} /><span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>`;

const newDurationBlock = `                <div className="booking-field-group">
                  <label className="booking-field-label">DURATION SELECTOR (30M TO 5H)</label>
                  <DurationStepper
                    value={durationMinutes}
                    onChange={setDurationMinutes}
                    accentColor="var(--accent-purple)"
                  />
                </div>`;

if (content.includes(oldDurationBlock)) {
  content = content.replace(oldDurationBlock, newDurationBlock);
  console.log('Replaced duration block with DurationStepper');
}

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', content, 'utf8');
console.log('Updated BookingsView.tsx cleanly');
