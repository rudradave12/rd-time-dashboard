const fs = require('fs');

// 1. ActiveSessionsView.tsx
let asv = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/ActiveSessionsView.tsx', 'utf8');
asv = asv.replace(
  "{session.mode === 'OPEN_TIMER' ? '' : formatTime(session.currentEndTime || session.endTime)}",
  "{session.mode === 'OPEN_TIMER' ? '—' : formatTime(session.currentEndTime || session.endTime)}"
);
asv = asv.replace(
  `{timer.isOpenTimer ? (
                      timer.isPaused ? (
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f59e0b' }}>
                          PAUSED
                        </span>
                      ) : null
                    )`,
  `{timer.isOpenTimer ? (
                      timer.isPaused ? (
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f59e0b' }}>
                          PAUSED
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>—</span>
                      )
                    )`
);
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/ActiveSessionsView.tsx', asv, 'utf8');
console.log('Updated ActiveSessionsView.tsx with em-dash');

// 2. DashboardLiveOperations.tsx
let dlo = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/dashboard/DashboardLiveOperations.tsx', 'utf8');
dlo = dlo.replace(
  "{session.mode === 'OPEN_TIMER' ? '' : formatTime(session.currentEndTime || session.endTime)}",
  "{session.mode === 'OPEN_TIMER' ? '—' : formatTime(session.currentEndTime || session.endTime)}"
);
dlo = dlo.replace(
  `{timer.isOpenTimer ? (
                      timer.isPaused ? (
                        <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.75rem', color: 'var(--accent-amber)' }}>
                          PAUSED
                        </span>
                      ) : null
                    )`,
  `{timer.isOpenTimer ? (
                      timer.isPaused ? (
                        <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.75rem', color: 'var(--accent-amber)' }}>
                          PAUSED
                        </span>
                      ) : (
                        <span style={{ fontFamily: 'monospace', fontSize: '0.8rem', color: 'var(--text-muted)' }}>—</span>
                      )
                    )`
);
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/dashboard/DashboardLiveOperations.tsx', dlo, 'utf8');
console.log('Updated DashboardLiveOperations.tsx with em-dash');

// 3. LiveSessionCard.tsx (Customer TV)
let lsc = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/display/LiveSessionCard.tsx', 'utf8');
lsc = lsc.replace(
  "<span className=\"tv-time-mono\">{isOpenTimer ? '' : formatClockTime(session.currentEndTime || session.endTime)}</span>",
  "<span className=\"tv-time-mono\">{isOpenTimer ? '—' : formatClockTime(session.currentEndTime || session.endTime)}</span>"
);
lsc = lsc.replace(
  `{isOpenTimer ? (
          isPaused ? <span className="tv-timer-val paused">PAUSED</span> : null
        )`,
  `{isOpenTimer ? (
          isPaused ? <span className="tv-timer-val paused">PAUSED</span> : <span className="tv-timer-val" style={{ color: 'var(--text-muted)' }}>—</span>
        )`
);
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/display/LiveSessionCard.tsx', lsc, 'utf8');
console.log('Updated LiveSessionCard.tsx with em-dash');
