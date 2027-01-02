import { Router, Request, Response } from 'express';
import { 
  getActiveSessionsFromDb, 
  startSessionInDb, 
  pauseSessionInDb,
  resumeSessionInDb,
  extendSessionInDb, 
  addPlayerToSessionInDb,
  removePlayerFromSessionInDb,
  transferSessionInDb,
  endSessionInDb,
  checkUpcomingBookingConflict,
  getUpcomingBookingsFromDb,
  getAllConflictsFromDb,
} from '@rd-dashboard/database';
import { getIO } from '../sockets/index.js';
import { SOCKET_EVENTS, isShopClosed } from '@rd-dashboard/shared';
import { requireRole, requireStaffMode, type RoleScopedRequest } from '../middleware/auth.js';
import { scheduleGoogleSheetsMirror } from '../services/googleSheetsSync.js';

export const sessionsRouter = Router();
sessionsRouter.use(requireRole(['admin', 'staff']));

function rejectNonAdminConflictOverride(req: RoleScopedRequest, res: Response): boolean {
  if (Boolean(req.body?.overrideConflict) && req.userRole !== 'admin') {
    res.status(403).json({
      error: 'Administrator permission is required to override booking conflicts.',
      code: 'ROLE_FORBIDDEN',
    });
    return true;
  }
  return false;
}

// GET active sessions
sessionsRouter.get('/active', (_req: Request, res: Response) => {
  try {
    const sessions = getActiveSessionsFromDb();
    res.json(sessions);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch active sessions' });
  }
});

// POST start session (manual staff click, supports single or multi-setup)
sessionsRouter.post(
  '/',
  requireStaffMode((req) => (req.body?.mode === 'OPEN_ENDED' ? 'openTimer' : 'fixedTimer')),
  (req: Request, res: Response) => {
  try {
    if (isShopClosed()) {
      return res.status(403).json({ error: 'Shop is closed. Operating hours: 10:00 AM – 11:30 PM IST.' });
    }
    const io = getIO();
    const serverNowIso = new Date().toISOString();

    // Check if multi-setup payload is provided: { stations: [{ stationId, playerCount }], mode, plannedDurationMinutes, customerName, notes }
    if (Array.isArray(req.body.stations) && req.body.stations.length > 0) {
      const createdSessions = [];

      for (const st of req.body.stations) {
        const sessionPayload = {
          ...req.body,
          stationId: st.stationId,
          playerCount: st.playerCount || 1,
          startTime: serverNowIso,
        };
        const session = startSessionInDb(sessionPayload);
        createdSessions.push(session);

        try {
          io.emit(SOCKET_EVENTS.SESSION_STARTED, session);
          io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: session.stationId, status: 'active' });
        } catch (socketErr) {
          console.warn('Socket broadcast warning:', socketErr);
        }
      }

      try {
        io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
      } catch (socketErr) {
        console.warn('Socket sync warning:', socketErr);
      }

      scheduleGoogleSheetsMirror('session_started');

      return res.status(201).json({
        success: true,
        count: createdSessions.length,
        sessions: createdSessions,
        session: createdSessions[0],
      });
    }

    // Single station creation fallback
    const sessionPayload = {
      ...req.body,
      startTime: req.body.startTime || serverNowIso,
    };
    const session = startSessionInDb(sessionPayload);

    try {
      io.emit(SOCKET_EVENTS.SESSION_STARTED, session);
      io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: session.stationId, status: 'active' });
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_started');

    res.status(201).json(session);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to start session' });
  }
});

// POST pause session
sessionsRouter.post('/:id/pause', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const session = pauseSessionInDb(sessionId);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_PAUSED, session);
      io.emit(SOCKET_EVENTS.SESSION_UPDATED, session);
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_paused');

    res.json(session);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to pause session' });
  }
});

// POST resume session
sessionsRouter.post('/:id/resume', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const session = resumeSessionInDb(sessionId);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_RESUMED, session);
      io.emit(SOCKET_EVENTS.SESSION_UPDATED, session);
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_resumed');

    res.json(session);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to resume session' });
  }
});

// GET check extension conflict
sessionsRouter.get('/:id/check-conflict', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const addedMinutes = Number(req.query.addedMinutes || 30);
    const active = getActiveSessionsFromDb().find(s => s.id === sessionId);
    if (!active) {
      return res.status(404).json({ error: 'Active session not found' });
    }

    const currentEndMs = new Date(active.currentEndTime).getTime();
    const proposedEndIso = new Date(currentEndMs + addedMinutes * 60000).toISOString();
    const conflict = checkUpcomingBookingConflict(active.stationId, proposedEndIso, active.bookingId || undefined);

    res.json(conflict);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to check conflict' });
  }
});

// POST extend session
sessionsRouter.post('/:id/extend', (req: Request, res: Response) => {
  try {
    if (rejectNonAdminConflictOverride(req as RoleScopedRequest, res)) return;
    if (isShopClosed()) {
      return res.status(403).json({ error: 'Shop is closed. Operating hours: 10:00 AM – 11:30 PM IST.' });
    }
    const sessionId = String(req.params.id);
    const addedMinutes = Number(req.body.addedMinutes || 30);
    const overrideConflict = Boolean(req.body.overrideConflict);

    const updatedSession = extendSessionInDb(sessionId, addedMinutes, overrideConflict);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_EXTENDED, updatedSession);
      io.emit(SOCKET_EVENTS.SESSION_UPDATED, updatedSession);
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_extended');

    res.json(updatedSession);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to extend session' });
  }
});

// POST add players
sessionsRouter.post('/:id/players/add', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const count = Number(req.body.count || 1);
    const updated = addPlayerToSessionInDb(sessionId, count);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_PLAYER_ADDED, updated);
      io.emit(SOCKET_EVENTS.SESSION_UPDATED, updated);
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_players_changed');

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to add players' });
  }
});

// POST remove players
sessionsRouter.post('/:id/players/remove', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const count = Number(req.body.count || 1);
    const updated = removePlayerFromSessionInDb(sessionId, count);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_PLAYER_REMOVED, updated);
      io.emit(SOCKET_EVENTS.SESSION_UPDATED, updated);
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_players_changed');

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to remove players' });
  }
});

// POST transfer setup
sessionsRouter.post('/:id/transfer', (req: Request, res: Response) => {
  try {
    if (rejectNonAdminConflictOverride(req as RoleScopedRequest, res)) return;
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

// POST end session
sessionsRouter.post('/:id/end', (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.id);
    const endedSession = endSessionInDb(sessionId);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.SESSION_ENDED, endedSession);
      io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: endedSession.stationId, status: 'available' });
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
      io.emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, endedSession);
      io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
      io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast warning:', socketErr);
    }

    scheduleGoogleSheetsMirror('session_ended');

    res.json(endedSession);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to end session' });
  }
});


