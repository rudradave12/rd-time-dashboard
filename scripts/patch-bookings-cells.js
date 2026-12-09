const fs = require('fs');
let bv = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', 'utf8');

// Replace the 7 row cells with the 6 matching header columns:
// TIME | GROUP / CUSTOMER | SETUP(S) | PLAYERS | STATUS | CHEVRON
const oldRowBlock = `                    {/* # */}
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

const newRowBlock = `                    {/* 1. TIME */}
                    <div>
                      <span style={{ fontWeight: 700, fontSize: '0.85rem',
                        color: '#fff', fontFamily: 'monospace' }}>
                        {g.bookedSlot}
                      </span>
                    </div>

                    {/* 2. GROUP / CUSTOMER */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem', minWidth: 0 }}>
                      <span style={{ fontWeight: 800, fontSize: '0.92rem', color: '#fff',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {g.groupName}
                        {g.totalSetups > 1 && (
                          <span style={{ marginLeft: '0.45rem', fontSize: '0.64rem', fontWeight: 800,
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

                    {/* 3. SETUP(S) */}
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

                    {/* 4. PLAYERS */}
                    <div style={{ textAlign: 'center' }}>
                      <span className="player-pill" style={{ fontSize: '0.75rem' }}>{g.totalPlayers}P</span>
                    </div>`;

// Check if oldRowBlock exists or if character encoding caused slight difference
let replaced = false;
if (bv.includes('{/* # */}')) {
  const startIdx = bv.indexOf('{/* # */}');
  const endMarker = '{/* Status */}';
  const endIdx = bv.indexOf(endMarker, startIdx);
  if (startIdx !== -1 && endIdx !== -1) {
    bv = bv.substring(0, startIdx) + newRowBlock + '\n\n                    ' + bv.substring(endIdx);
    console.log('Replaced row cells via substring indexing');
    replaced = true;
  }
}

if (!replaced) {
  console.log('Warning: could not find row cells block');
}

// Add Transfer Slot button into the individual setup actions inside expanded panel if not there
if (!bv.includes('handleTransferBooking')) {
  // Check how transfer is opened
  bv = bv.replace(
    `{canAct && (
                            <>
                              <button type="button" className="btn btn-secondary"`,
    `{canAct && (
                            <>
                              <button type="button" className="btn btn-secondary"
                                style={{ fontSize: '0.72rem', padding: '0.3rem 0.65rem' }}
                                onClick={e => {
                                  e.stopPropagation();
                                  const t = g.items.find(i => i.status !== 'ACTIVE' && i.status !== 'COMPLETED' && i.status !== 'CANCELLED') ?? g.items[0];
                                  if (t) { setTransferBooking(t); setIsTransferOpen(true); }
                                }}>
                                Transfer Slot
                              </button>
                              <button type="button" className="btn btn-secondary"`
  );
  console.log('Added Transfer Slot button to expanded actions');
}

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', bv, 'utf8');
console.log('Successfully updated BookingsView.tsx');
