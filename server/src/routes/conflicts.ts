import { Router, Request, Response } from 'express';
import { getAllConflictsFromDb } from '@rd-dashboard/database';

export const conflictsRouter = Router();

// GET all conflicts
conflictsRouter.get('/', (_req: Request, res: Response) => {
  try {
    const conflicts = getAllConflictsFromDb();
    res.json(conflicts);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch conflicts' });
  }
});
