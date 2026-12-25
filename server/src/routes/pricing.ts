import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { getPricingMatrix } from '@rd-dashboard/database';

export const pricingRouter = Router();
pricingRouter.use(requireRole(['admin', 'staff']));

// Static catalog metadata only (disconnected from session/billing workflows)
pricingRouter.get('/', (_req: Request, res: Response) => {
  try {
    const matrix = getPricingMatrix();
    res.json(matrix);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch pricing' });
  }
});
