const fs = require('fs');

// 1. ActiveSessionsView.tsx
let asv = fs.readFileSync('client/src/components/views/ActiveSessionsView.tsx', 'utf8');

// Fix overdue progressPercent: 100 -> progressPercent: 0
asv = asv.replace(
  "progressPercent: 100,\n        progressColor: '#ef4444',",
  "progressPercent: 0,\n        progressColor: '#ef4444',"
);

// Add start details in expanded view
if (!asv.includes('START METHOD:')) {
  asv = asv.replace(
    "<div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', fontSize: '0.75rem' }}>\n                      <span style={{ color: 'var(--text-muted)' }}>\n                        Customer: <strong style={{ color: '#fff' }}>{session.customerName || 'Customer'}</strong>\n                      </span>",
    `<div style={{ display: 'flex', alignItems: 'center', gap: '1rem', fontSize: '0.75rem', flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--text-muted)' }}>
                        Customer: <strong style={{ color: '#fff' }}>{session.customerName || 'Customer'}</strong>
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        Actual Start: <strong style={{ color: '#34d399', fontFamily: 'monospace' }}>{formatTime(session.actualStartTime || session.startTime)}</strong>
                      </span>
                      {session.bookingId && (
                        <span style={{ color: 'var(--text-muted)' }}>
                          Booked Slot: <strong style={{ color: 'var(--accent-purple)', fontFamily: 'monospace' }}>{formatTime(session.startTime)} → {formatTime(session.endTime)}</strong>
                        </span>
                      )}
                      <span style={{ color: 'var(--text-muted)' }}>
                        Start: <strong style={{ color: session.startMethod === 'AUTO' ? '#f59e0b' : 'var(--text-secondary)' }}>{session.startMethod === 'AUTO' ? 'AUTO START' : 'MANUAL'}</strong>
                      </span>`
  );
}
fs.writeFileSync('client/src/components/views/ActiveSessionsView.tsx', asv, 'utf8');
console.log('Patched ActiveSessionsView.tsx');

// 2. BookingsView.tsx
let bv = fs.readFileSync('client/src/components/views/BookingsView.tsx', 'utf8');
if (!bv.includes('START METHOD')) {
  bv = bv.replace(
    `<div>
                              <div style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.05em' }}>MODE</div>`,
    `<div>
                              <div style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.05em' }}>START METHOD</div>
                              <div style={{ fontSize: '0.85rem', fontWeight: 700, color: (singleItem as any)?.startMethod === 'AUTO' ? '#f59e0b' : 'var(--text-secondary)', marginTop: '0.2rem' }}>
                                {(singleItem?.status === 'ACTIVE' || (singleItem as any)?.actualStartTime) ? ((singleItem as any)?.startMethod === 'AUTO' ? 'AUTO START' : 'MANUAL') : '—'}
                              </div>
                            </div>

                            <div>
                              <div style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.05em' }}>MODE</div>`
  );
}
fs.writeFileSync('client/src/components/views/BookingsView.tsx', bv, 'utf8');
console.log('Patched BookingsView.tsx');

// 3. HistoryTable.tsx
let ht = fs.readFileSync('client/src/components/history/HistoryTable.tsx', 'utf8');
if (!ht.includes('START METHOD')) {
  ht = ht.replace(
    `<div>
                            <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.68rem' }}>START TIME</span>
                            <strong style={{ color: '#fff' }}>{formatTime(child.actualStartTime || child.startTime)}</strong>
                          </div>`,
    `{child.scheduledStartTime && (
                            <div>
                              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.68rem' }}>BOOKED START</span>
                              <strong style={{ color: 'var(--accent-purple)' }}>{formatTime(child.scheduledStartTime)}</strong>
                            </div>
                          )}

                          <div>
                            <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.68rem' }}>ACTUAL START</span>
                            <strong style={{ color: '#fff' }}>{formatTime(child.actualStartTime || child.startTime)}</strong>
                          </div>

                          <div>
                            <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.68rem' }}>START METHOD</span>
                            <strong style={{ color: child.startMethod === 'AUTO' ? '#f59e0b' : 'var(--text-secondary)' }}>
                              {child.startMethod === 'AUTO' ? 'AUTO START' : 'MANUAL'}
                            </strong>
                          </div>`
  );
}
fs.writeFileSync('client/src/components/history/HistoryTable.tsx', ht, 'utf8');
console.log('Patched HistoryTable.tsx');
