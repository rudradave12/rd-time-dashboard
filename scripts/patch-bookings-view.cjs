const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../client/src/components/views/BookingsView.tsx');
let code = fs.readFileSync(filePath, 'utf8');

// 1. Imports: add transferBookingApi, getSocket, SOCKET_EVENTS
code = code.replace(
  "import { fetchAllBookings, fetchSetupsList, cancelBookingApi, startScheduledBookingApi } from '../../services/api';",
  "import { fetchAllBookings, fetchSetupsList, cancelBookingApi, startScheduledBookingApi, transferBookingApi } from '../../services/api.ts';\nimport { getSocket } from '../../services/socket.ts';\nimport { SOCKET_EVENTS, DURATION_OPTIONS } from '@rd-dashboard/shared';"
);

// If imports used .ts or slightly different syntax:
code = code.replace(
  "import { fetchAllBookings, fetchSetupsList, cancelBookingApi, startScheduledBookingApi } from '../../services/api.ts';",
  "import { fetchAllBookings, fetchSetupsList, cancelBookingApi, startScheduledBookingApi, transferBookingApi } from '../../services/api.ts';\nimport { getSocket } from '../../services/socket.ts';\nimport { SOCKET_EVENTS, DURATION_OPTIONS } from '@rd-dashboard/shared';"
);

// 2. Filter tabs: remove COMPLETED and CANCELLED
code = code.replace(
  "['ALL','SCHEDULED','READY','ACTIVE','COMPLETED','CANCELLED'].map(f => (",
  "['ALL','SCHEDULED','READY','ACTIVE'].map(f => ("
);

// 3. Replace setInterval polling with Socket.IO synchronization
const oldUseEffect = `  useEffect(() => {
    loadData();
    const iv = setInterval(() => loadData(true), 5000);
    return () => clearInterval(iv);
  }, [statusFilter]);`;

const newUseEffect = `  useEffect(() => {
    loadData();
    const socket = getSocket();
    const handleSync = () => loadData(true);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_STARTED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_TRANSFERRED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    return () => {
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_STARTED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_TRANSFERRED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    };
  }, [statusFilter]);`;

if (code.includes(oldUseEffect)) {
  code = code.replace(oldUseEffect, newUseEffect);
  console.log('Replaced BookingsView polling with Socket.IO');
} else {
  console.warn('oldUseEffect in BookingsView not matched');
}

// 4. Add Transfer Modal state in BookingsView
const stateHookTarget = "const [rescheduleBooking, setRescheduleBooking] = useState<BookingRecord | null>(null);";
const transferStateCode = `const [rescheduleBooking, setRescheduleBooking] = useState<BookingRecord | null>(null);
  const [transferBooking, setTransferBooking] = useState<BookingRecord | null>(null);
  const [isTransferOpen, setIsTransferOpen] = useState<boolean>(false);
  const [targetStationId, setTargetStationId] = useState<string>('');
  const [transferSubmitting, setTransferSubmitting] = useState<boolean>(false);
  const [transferError, setTransferError] = useState<string | null>(null);`;

code = code.replace(stateHookTarget, transferStateCode);

// 5. Add Transfer button to each child card
const oldCardActions = `<button type="button" className="btn btn-secondary"
                                  style={{ flex: 1, fontSize: '0.68rem', padding: '0.35rem 0.4rem' }}
                                  onClick={() => { setRescheduleBooking(item); setRescheduleOpen(true); }}>
                                  Reschedule
                                </button>
                                <button type="button" className="btn btn-secondary"
                                  style={{ flex: 1, fontSize: '0.68rem', padding: '0.35rem 0.4rem', color: '#f87171' }}
                                  onClick={() => handleCancelBooking(item.id, item.customerName)}>
                                  Cancel
                                </button>`;

const newCardActions = `<button type="button" className="btn btn-secondary"
                                  style={{ flex: 1, fontSize: '0.68rem', padding: '0.35rem 0.4rem' }}
                                  onClick={() => { setRescheduleBooking(item); setRescheduleOpen(true); }}>
                                  Reschedule
                                </button>
                                <button type="button" className="btn btn-secondary"
                                  style={{ flex: 1, fontSize: '0.68rem', padding: '0.35rem 0.4rem', color: 'var(--accent-cyan)' }}
                                  onClick={() => { setTransferBooking(item); setTargetStationId(''); setTransferError(null); setIsTransferOpen(true); }}>
                                  Transfer
                                </button>
                                <button type="button" className="btn btn-secondary"
                                  style={{ flex: 1, fontSize: '0.68rem', padding: '0.35rem 0.4rem', color: '#f87171' }}
                                  onClick={() => handleCancelBooking(item.id, item.customerName)}>
                                  Cancel
                                </button>`;

code = code.replace(oldCardActions, newCardActions);

// 6. Add Transfer Modal HTML before closing tag of BookingsView
const transferModalHtml = `
      {/* Transfer Modal */}
      {isTransferOpen && transferBooking && (
        <div className="apple-sheet-backdrop" onClick={() => setIsTransferOpen(false)}>
          <div className="apple-sheet" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
            <div className="apple-sheet-header">
              <div>
                <span className="apple-sheet-eyebrow">REALLOCATE SETUP</span>
                <h2 className="apple-sheet-title">Transfer Booking Setup</h2>
              </div>
              <button className="apple-close-btn" onClick={() => setIsTransferOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={async (e) => {
              e.preventDefault();
              if (!transferBooking || !targetStationId) return;
              setTransferSubmitting(true);
              setTransferError(null);
              try {
                await transferBookingApi(transferBooking.id, { targetStationId });
                setIsTransferOpen(false);
                setTransferBooking(null);
                loadData(true);
              } catch (err: any) {
                setTransferError(err?.message || 'Failed to transfer booking');
              } finally {
                setTransferSubmitting(false);
              }
            }} className="apple-sheet-body">
              {transferError && (
                <div className="apple-error-banner" style={{ marginBottom: '1rem' }}>
                  <AlertCircle size={16} />
                  <span>{transferError}</span>
                </div>
              )}

              <div style={{
                background: 'var(--bg-primary)', border: '1px solid var(--border-subtle)',
                borderRadius: '8px', padding: '0.85rem', marginBottom: '1.25rem',
              }}>
                <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#fff', marginBottom: '0.25rem' }}>
                  {transferBooking.customerName}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  Current Station: <strong style={{ color: 'var(--accent-purple)' }}>{transferBooking.stationName}</strong> ({transferBooking.playerCount}P)
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Slot: {transferBooking.scheduledStartTime.split('T')[1]?.substring(0, 5)} - {transferBooking.scheduledEndTime.split('T')[1]?.substring(0, 5)} ({transferBooking.durationMinutes}m)
                </div>
              </div>

              <div className="booking-field-group">
                <label className="booking-field-label">SELECT NEW COMPATIBLE STATION</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '0.4rem', maxHeight: '200px', overflowY: 'auto' }}>
                  {stations
                    .filter(s => s.id !== transferBooking.stationId)
                    .filter(s => {
                      const maxP = Math.max(...(s.allowedPlayerCounts || [1]));
                      return maxP >= transferBooking.playerCount;
                    })
                    .map(st => {
                      const isSelected = st.id === targetStationId;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => setTargetStationId(st.id)}
                          style={{
                            padding: '0.55rem',
                            borderRadius: '6px',
                            border: isSelected ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                            background: isSelected ? 'hsla(188, 86%, 53%, 0.15)' : 'var(--bg-card)',
                            color: isSelected ? 'var(--accent-cyan)' : '#fff',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{st.name}</div>
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                            Max {Math.max(...(st.allowedPlayerCounts || [1]))}P
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>

              <div className="apple-sheet-actions" style={{ marginTop: '1.5rem' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ flex: 1 }}
                  onClick={() => setIsTransferOpen(false)}
                  disabled={transferSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-action-primary"
                  style={{ flex: 2, fontWeight: 800 }}
                  disabled={transferSubmitting || !targetStationId}
                >
                  <span>{transferSubmitting ? 'Transferring...' : 'CONFIRM TRANSFER'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
`;

code = code.replace(
  '<LateStartConflictModal',
  transferModalHtml + '\n      <LateStartConflictModal'
);

fs.writeFileSync(filePath, code, 'utf8');
console.log('BookingsView.tsx patched successfully');
