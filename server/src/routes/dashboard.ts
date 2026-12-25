import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { getDashboardSummaryFromDb, getAllStationsFromDb } from '@rd-dashboard/database';

export const dashboardRouter = Router();
dashboardRouter.use(requireRole(['admin', 'staff']));

dashboardRouter.get('/summary', (_req: Request, res: Response) => {
  try {
    const summary = getDashboardSummaryFromDb();
    res.json(summary);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to retrieve dashboard summary' });
  }
});

dashboardRouter.get('/setups', (_req: Request, res: Response) => {
  try {
    const stations = getAllStationsFromDb();
    res.json(stations);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to retrieve setups list' });
  }
});
