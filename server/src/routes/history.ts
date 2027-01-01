import { Router, Request, Response } from 'express';
import { 
  getHistoryFromDb, 
  getHistorySummaryFromDb, 
  getHistoryDetailFromDb, 
  getRecentActivityFromDb 
} from '@rd-dashboard/database';
import { requireRole } from '../middleware/auth.js';
import { HistoryFilterParams } from '@rd-dashboard/shared';

export const historyRouter = Router();
historyRouter.use(requireRole(['admin', 'staff']));

// GET /api/history
historyRouter.get('/', (req: Request, res: Response) => {
  try {
    const params: HistoryFilterParams = {
      dateRange: (req.query.dateRange as any) || 'today',
      startDate: req.query.startDate as string,
      endDate: req.query.endDate as string,
      stationId: req.query.stationId as string,
      mode: req.query.mode as any,
      status: req.query.status as any,
      customer: req.query.customer as string,
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 10,
    };

    const response = getHistoryFromDb(params);
    res.json(response);
  } catch (error: any) {
    console.error('[API] Error fetching history:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch history' });
  }
});

// GET /api/history/summary
historyRouter.get('/summary', (req: Request, res: Response) => {
  try {
    const params: HistoryFilterParams = {
      dateRange: (req.query.dateRange as any) || 'today',
      startDate: req.query.startDate as string,
      endDate: req.query.endDate as string,
      stationId: req.query.stationId as string,
      mode: req.query.mode as any,
      status: req.query.status as any,
      customer: req.query.customer as string,
    };

    const summary = getHistorySummaryFromDb(params);
    res.json(summary);
  } catch (error: any) {
    console.error('[API] Error fetching history summary:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch history summary' });
  }
});

// GET /api/history/recent
historyRouter.get('/recent', (req: Request, res: Response) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 5;
    const items = getRecentActivityFromDb(limit);
    res.json(items);
  } catch (error: any) {
    console.error('[API] Error fetching recent activity:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch recent activity' });
  }
});

// GET /api/history/:id
historyRouter.get('/:id', (req: Request, res: Response) => {
  try {
    const record = getHistoryDetailFromDb(String(req.params.id));
    res.json(record);
  } catch (error: any) {
    const safeId = String(req.params.id || '').slice(0, 80);
    console.error('[API] Error fetching history detail:', safeId, error instanceof Error ? error.message : 'Unknown error');
    res.status(404).json({ error: error.message || 'History record not found' });
  }
});
