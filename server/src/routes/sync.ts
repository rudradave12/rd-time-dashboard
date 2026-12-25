import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { getGoogleSheetsMirrorStatus } from '../services/googleSheetsSync.js';

export const syncRouter = Router();
syncRouter.use(requireRole(['admin', 'staff']));

// Read-only operational status.  The local dashboard never accepts booking
// writes through a spreadsheet or this endpoint.
syncRouter.get('/status', (_req: Request, res: Response) => {
  res.json(getGoogleSheetsMirrorStatus());
});
