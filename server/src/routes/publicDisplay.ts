import { Request, Response, Router } from 'express';
import {
  getActiveSessionsFromDb,
  getDisplayProfileFromDb,
  getUpcomingBookingsFromDb,
} from '@rd-dashboard/database';

export const publicDisplayRouter = Router();

function removeCustomerPhone<T extends { customerPhone?: string }>(record: T): T {
  const { customerPhone: _customerPhone, ...safeRecord } = record;
  return safeRecord as T;
}

/**
 * The customer TV is intentionally public. These endpoints expose only the
 * read-only data it already renders, and omit customer phone numbers.
 */
publicDisplayRouter.get('/sessions/active', (_request: Request, response: Response) => {
  try {
    response.json(getActiveSessionsFromDb().map(removeCustomerPhone));
  } catch (error: any) {
    response.status(500).json({ error: error?.message || 'Failed to fetch display sessions' });
  }
});

publicDisplayRouter.get('/bookings/upcoming', (_request: Request, response: Response) => {
  try {
    response.json(getUpcomingBookingsFromDb().map(removeCustomerPhone));
  } catch (error: any) {
    response.status(500).json({ error: error?.message || 'Failed to fetch display bookings' });
  }
});

publicDisplayRouter.get('/display/profile', (request: Request, response: Response) => {
  try {
    const profileId = String(request.query.id || 'default');
    response.json(getDisplayProfileFromDb(profileId));
  } catch (error: any) {
    response.status(500).json({ error: error?.message || 'Failed to fetch display profile' });
  }
});
