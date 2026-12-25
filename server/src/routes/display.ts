import { requireRole } from '../middleware/auth.js';
import { Router, Request, Response } from 'express';
import { getDisplayProfileFromDb, saveDisplayProfileInDb } from '@rd-dashboard/database';
import { getIO } from '../sockets/index.js';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';

export const displayRouter = Router();

// GET display profile
displayRouter.get('/profile', requireRole(['admin', 'staff']), (req: Request, res: Response) => {
  try {
    const profileId = String(req.query.id || 'default');
    const profile = getDisplayProfileFromDb(profileId);
    res.json(profile);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch display profile' });
  }
});

// POST update display profile
displayRouter.post('/profile', requireRole(['admin']), (req: Request, res: Response) => {
  try {
    const updated = saveDisplayProfileInDb(req.body);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.DISPLAY_PROFILE_UPDATED, updated);
    } catch (socketErr) {
      console.warn('Socket broadcast error:', socketErr);
    }

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to save display profile' });
  }
});

