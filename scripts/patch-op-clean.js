const fs = require('fs');
let code = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/OperationsBoardView.tsx', 'utf8');

// 1. Replace header grid
const oldHeader = `          <span>Setup</span>
          <span>Status</span>
          <span>Current Play / Timer</span>
          <span>Next Scheduled Booking</span>
          <span style={{ textAlign: 'right' }}>Jump To</span>`;

const newHeader = `          <span>SETUP</span>
          <span>CURRENT</span>
          <span style={{ textAlign: 'center' }}>PLAYERS</span>
          <span>CURRENT TIME</span>
          <span>NEXT BOOKING</span>
          <span style={{ textAlign: 'right' }}>JUMP TO</span>`;

code = code.replace("gridTemplateColumns: '140px 110px 1.4fr 1.6fr 100px'", "gridTemplateColumns: '130px 105px 75px 1.4fr 1.6fr 95px'");
code = code.replace("gridTemplateColumns: '140px 110px 1.4fr 1.6fr 100px'", "gridTemplateColumns: '130px 105px 75px 1.4fr 1.6fr 95px'");
code = code.replace(oldHeader, newHeader);

// 2. Add PLAYERS column in row
const oldRowStart = `{/* 2. Status Pill */}`;
const newPlayersCol = `{/* 3. PLAYERS */}
                <div style={{ textAlign: 'center' }}>
                  {activeSession ? (
                    <span className="player-pill" style={{ fontSize: '0.75rem' }}>
                      {activeSession.playerCount}P
                    </span>
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>—</span>
                  )}
                </div>

                {/* 4. Current Play / Timer */}`;

// Let's replace the whole row content between status pill and jump to
const oldRowBody = `                {/* 3. Current Play / Timer */}
                <div>
                  {activeSession && timer ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.78rem' }}>
                        <span className="player-pill" style={{ fontSize: '0.68rem', padding: '0.05rem 0.35rem' }}>
                          {activeSession.playerCount}P
                        </span>
                        <span style={{ color: '#fff', fontWeight: 600 }}>
                          {activeSession.customerName || 'Customer'}
                        </span>
                        <span style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                          Start: {formatTime(activeSession.actualStartTime || activeSession.startTime)}
                        </span>
                        {activeSession.mode !== 'OPEN_TIMER' && (
                          <span style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                            End: {formatTime(activeSession.currentEndTime || activeSession.endTime)}
                          </span>
                        )}
                      </div>`;

const newRowBody = `                {/* 3. PLAYERS */}
                <div style={{ textAlign: 'center' }}>
                  {activeSession ? (
                    <span className="player-pill" style={{ fontSize: '0.75rem' }}>
                      {activeSession.playerCount}P
                    </span>
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>—</span>
                  )}
                </div>

                {/* 4. CURRENT TIME */}
                <div>
                  {activeSession && timer ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem' }}>
                        <span style={{ color: '#fff', fontWeight: 600, maxWidth: '100px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {activeSession.customerName || 'Customer'}
                        </span>
                        <span style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                          Start: {formatTime(activeSession.actualStartTime || activeSession.startTime)}
                        </span>
                        <span style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                          End: {activeSession.mode === 'OPEN_TIMER' ? '—' : formatTime(activeSession.currentEndTime || activeSession.endTime)}
                        </span>
                      </div>`;

if (code.includes(oldRowBody)) {
  code = code.replace(oldRowBody, newRowBody);
  console.log('Replaced row body with separate PLAYERS and CURRENT TIME columns');
} else {
  console.log('Could not find exact oldRowBody');
}

// Make sure Open Timer displays em-dash for remaining in OperationsBoardView
code = code.replace(
  `{timer.isOpenTimer ? (
                          timer.isPaused ? (
                            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f59e0b' }}>PAUSED</span>
                          ) : null
                        )`,
  `{timer.isOpenTimer ? (
                          timer.isPaused ? (
                            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f59e0b' }}>PAUSED</span>
                          ) : (
                            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>—</span>
                          )
                        )`
);

// If no active session, show em-dash
code = code.replace(
  `<span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontStyle: 'italic' }}>\n                      No active play\n                    </span>`,
  `<span style={{ color: 'var(--text-muted)', fontSize: '0.85rem', fontFamily: 'monospace' }}>—</span>`
);

// If no next booking, show em-dash
code = code.replace(
  `<span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontStyle: 'italic' }}>\n                      No upcoming bookings today\n                    </span>`,
  `<span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>—</span>`
);

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/OperationsBoardView.tsx', code, 'utf8');
console.log('Updated OperationsBoardView.tsx cleanly');
