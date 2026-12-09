const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../server/src/routes/sessions.ts');
let code = fs.readFileSync(filePath, 'utf8');

if (!code.includes('transferSessionInDb')) {
  code = code.replace(
    /removePlayerFromSessionInDb,(\r?\n)\s*endSessionInDb,/,
    'removePlayerFromSessionInDb,$1  transferSessionInDb,$1  endSessionInDb,'
  );
}

const transferRoute = `// POST transfer setup
sessionsRouter.post('/:id/transfer', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const targetStationId = String(req.body.targetStationId);
    const reason = String(req.body.reason || 'Staff Adjustment');
    const markSourceOutOfService = Boolean(req.body.markSourceOutOfService);
    const overrideConflict = Boolean(req.body.overrideConflict);

    const updatedSession = transferSessionInDb(sessionId, targetStationId, reason, markSourceOutOfService, overrideConflict);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_TRANSFERRED, updatedSession);
      io.emit(SOCKET_EVENTS.SESSION_UPDATED, updatedSession);
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
      io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: targetStationId });
      if (markSourceOutOfService) {
        const lastTransfer = updatedSession.transfers && updatedSession.transfers.length > 0 ? updatedSession.transfers[updatedSession.transfers.length - 1] : null;
        if (lastTransfer) {
          io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: lastTransfer.fromStationId, status: 'maintenance' });
        }
      }
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_transferred');

    res.json(updatedSession);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to transfer session' });
  }
});

`;

if (!code.includes("sessionsRouter.post('/:id/transfer'")) {
  code = code.replace('// POST end session', transferRoute + '// POST end session');
}

fs.writeFileSync(filePath, code, 'utf8');
console.log('Successfully added transfer route to server/src/routes/sessions.ts');
