import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { getAllConflictsFromDb } from '@rd-dashboard/database';

export const conflictsRouter = Router();
conflictsRouter.use(requireRole(['admin', 'staff']));

// GET all conflicts
conflictsRouter.get('/', (_req: Request, res: Response) => {
  try {
    const conflicts = getAllConflictsFromDb();
    res.json(conflicts);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch conflicts' });
  }
});
