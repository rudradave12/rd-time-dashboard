const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../client/src/components/views/ActiveSessionsView.tsx');
let code = fs.readFileSync(filePath, 'utf8');

// 1. Add TransferModal and ArrowRightLeft imports
if (!code.includes('TransferModal')) {
  code = code.replace(
    "import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';",
    "import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';\nimport { TransferModal } from '../session/TransferModal.tsx';"
  );
}

if (!code.includes('ArrowRightLeft')) {
  code = code.replace(
    "  Pencil,",
    "  Pencil,\n  ArrowRightLeft,"
  );
}

// 2. Add isTransferOpen state
if (!code.includes('isTransferOpen')) {
  code = code.replace(
    "const [isEditStartOpen, setIsEditStartOpen] = useState<boolean>(false);",
    "const [isEditStartOpen, setIsEditStartOpen] = useState<boolean>(false);\n  const [isTransferOpen, setIsTransferOpen] = useState<boolean>(false);"
  );
}

// 3. Add SESSION_TRANSFERRED socket listener
if (!code.includes('SOCKET_EVENTS.SESSION_TRANSFERRED')) {
  code = code.replace(
    "socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);",
    "socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);\n    socket.on(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);"
  );
  code = code.replace(
    "socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);",
    "socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);\n      socket.off(SOCKET_EVENTS.SESSION_TRANSFERRED, handleSync);"
  );
}

// 4. Update the expanded action buttons to the 2-column responsive grid:
// [ Pause / Resume ]   [ Players ]
// [ Edit Time ]        [ Extend ]
// [ Transfer Setup ]   [ End Session ]
const oldButtonsPattern = /{\/\* Action Buttons: Touch-friendly buttons \*\/}[\s\S]*?{\/\* Meta details \*\//;

const newButtonsBlock = `{/* Action Buttons: Responsive 2-column compact grid */}
                    <div className="sessions-action-buttons" style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, 1fr)',
                      gap: '0.45rem',
                      width: '100%',
                    }}>
                      {/* [Row 1, Col 1]: Pause / Resume */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={handleTogglePause}
                        disabled={isActionLoading}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '38px' }}
                      >
                        {session.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                        <span>{session.status === 'paused' ? 'Resume' : 'Pause'}</span>
                      </button>

                      {/* [Row 1, Col 2]: Change Players */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => setIsPlayerChangeOpen(true)}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '38px' }}
                      >
                        <Users size={13} />
                        <span>Players</span>
                      </button>

                      {/* [Row 2, Col 1]: Edit Time */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => setIsEditStartOpen(true)}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '38px' }}
                      >
                        <Pencil size={13} />
                        <span>Edit time</span>
                      </button>

                      {/* [Row 2, Col 2]: Extend Duration */}
                      {session.mode !== 'OPEN_TIMER' ? (
                        <button
                          type="button"
                          className={\`btn btn-secondary compact \${upcomingBooking ? 'is-blocked' : ''}\`}
                          onClick={() => setIsExtendOpen(true)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                            minHeight: '38px',
                            borderColor: upcomingBooking ? 'rgba(209, 154, 109, 0.4)' : undefined,
                            color: upcomingBooking ? 'var(--accent-amber)' : undefined
                          }}
                          title={upcomingBooking ? 'Upcoming booking exists: extension unavailable' : 'Extend session duration'}
                        >
                          <Clock size={13} />
                          <span>{upcomingBooking ? 'Blocked' : 'Extend'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-secondary compact"
                          disabled
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                            minHeight: '38px', opacity: 0.4, cursor: 'not-allowed'
                          }}
                          title="Open timer sessions cannot be extended"
                        >
                          <Clock size={13} />
                          <span>Extend N/A</span>
                        </button>
                      )}

                      {/* [Row 3, Col 1]: Transfer Setup */}
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => setIsTransferOpen(true)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                          minHeight: '40px', borderColor: 'rgba(56, 189, 248, 0.35)', color: 'var(--accent-cyan)'
                        }}
                        title="Transfer session to another eligible setup"
                      >
                        <ArrowRightLeft size={13} />
                        <span>Transfer Setup</span>
                      </button>

                      {/* [Row 3, Col 2]: End Session */}
                      <button
                        type="button"
                        className="btn btn-action-danger compact"
                        onClick={() => setIsEndConfirmOpen(true)}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', minHeight: '40px' }}
                      >
                        <Square size={13} />
                        <span>End Session</span>
                      </button>
                    </div>

                    {/* Meta details */`;

if (oldButtonsPattern.test(code)) {
  code = code.replace(oldButtonsPattern, newButtonsBlock);
}

// 5. Mount TransferModal alongside EditStartTimeModal
if (!code.includes('<TransferModal')) {
  const modalBlock = `          {isTransferOpen && (
            <TransferModal
              session={selectedSession}
              onClose={() => setIsTransferOpen(false)}
              onSuccess={() => {
                refreshSessions();
                setIsTransferOpen(false);
              }}
            />
          )}

          {isEditStartOpen && (`;

  code = code.replace('{isEditStartOpen && (', modalBlock);
}

fs.writeFileSync(filePath, code, 'utf8');
console.log('Successfully updated ActiveSessionsView.tsx with Transfer Setup action and modal');
