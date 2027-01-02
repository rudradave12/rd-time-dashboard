import { Router, Request, Response } from 'express';
import { 
  createBookingGroupInDb,
  cancelBookingInDb, 
  startScheduledBookingInDb, 
  getUpcomingBookingsFromDb, 
  getAllBookingsFromDb, 
  getTodayTimelineFromDb, 
  checkStationAvailability,
  getActiveSessionsFromDb,
  getAllConflictsFromDb,
  rescheduleBookingInDb,
  transferBookingInDb
} from '@rd-dashboard/database';
import { getIO } from '../sockets/index.js';
import { SOCKET_EVENTS, isShopClosed } from '@rd-dashboard/shared';
import { requireRole, requireStaffMode, type RoleScopedRequest } from '../middleware/auth.js';
import { scheduleGoogleSheetsMirror } from '../services/googleSheetsSync.js';

export const bookingsRouter = Router();
bookingsRouter.use(requireRole(['admin', 'staff']));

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

// GET all bookings (Strictly operational: SCHEDULED, READY, ACTIVE)
bookingsRouter.get('/', (req: Request, res: Response) => {
  try {
    const status = req.query.status ? String(req.query.status) : undefined;
    const bookings = getAllBookingsFromDb(status);
    res.json(bookings);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch bookings' });
  }
});

// GET upcoming bookings (SCHEDULED & READY)
bookingsRouter.get('/upcoming', (_req: Request, res: Response) => {
  try {
    const upcoming = getUpcomingBookingsFromDb();
    res.json(upcoming);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch upcoming bookings' });
  }
});

// GET today timeline
bookingsRouter.get('/timeline', (_req: Request, res: Response) => {
  try {
    const timeline = getTodayTimelineFromDb();
    res.json(timeline);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to fetch timeline' });
  }
});

// GET check station availability
bookingsRouter.get('/check-availability', (req: Request, res: Response) => {
  try {
    const stationId = String(req.query.stationId);
    const startTime = String(req.query.startTime);
    const durationMinutes = Number(req.query.durationMinutes || 60);

    const result = checkStationAvailability(stationId, startTime, durationMinutes);
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to check availability' });
  }
});

// POST create booking (single station or multi-setup group)
bookingsRouter.post('/', requireStaffMode('advancedBooking'), (req: Request, res: Response) => {
  try {
    if (isShopClosed() || isShopClosed(req.body.scheduledStartTime)) {
      return res.status(403).json({ error: 'Shop is closed. Operating hours: 10:00 AM – 11:30 PM IST.' });
    }
    let dto = req.body;
    if (dto.stationId && !dto.stations) {
      dto = {
        customerName: dto.customerName,
        customerPhone: dto.customerPhone,
        scheduledDate: dto.scheduledDate || dto.scheduledStartTime.split('T')[0],
        scheduledStartTime: dto.scheduledStartTime,
        durationMinutes: dto.durationMinutes,
        stations: [{ stationId: dto.stationId, playerCount: dto.playerCount || 1 }]
      };
    }

    const createdBookings = createBookingGroupInDb(dto);

    try {
      const io = getIO();
      for (const b of createdBookings) {
        io.emit(SOCKET_EVENTS.BOOKING_CREATED, b);
      }
      io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
      io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast error:', socketErr);
    }

    scheduleGoogleSheetsMirror('booking_created');

    res.status(201).json(createdBookings.length === 1 ? createdBookings[0] : createdBookings);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to create booking' });
  }
});

// POST cancel booking
bookingsRouter.post('/:id/cancel', requireStaffMode('advancedBooking'), (req: Request, res: Response) => {
  try {
    const bookingId = String(req.params.id);
    const cancelled = cancelBookingInDb(bookingId);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.BOOKING_CANCELLED, cancelled);
      io.emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, cancelled);
      io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
      io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast error:', socketErr);
    }

    scheduleGoogleSheetsMirror('booking_cancelled');

    res.json(cancelled);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to cancel booking' });
  }
});

// POST start scheduled booking -> converts to active session at current timestamp
bookingsRouter.post('/:id/start', requireStaffMode('advancedBooking'), (req: Request, res: Response) => {
  try {
    if (rejectNonAdminConflictOverride(req as RoleScopedRequest, res)) return;
    const bookingId = String(req.params.id);
    const { overrideConflict, adjustedDurationMinutes } = req.body || {};
    const result = startScheduledBookingInDb(bookingId, { overrideConflict, adjustedDurationMinutes });

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.BOOKING_STARTED, result.booking);
      io.emit(SOCKET_EVENTS.SESSION_STARTED, result.session);
      io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: result.session.stationId, status: 'active' });
      io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
      io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
      io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast error:', socketErr);
    }

    scheduleGoogleSheetsMirror('scheduled_booking_started');

    res.json(result);
  } catch (error: any) {
    if (error?.isConflict) {
      res.status(409).json({
        error: error.message,
        isConflict: true,
        conflictData: error.conflictData
      });
    } else {
      res.status(400).json({ error: error?.message || 'Failed to start scheduled booking' });
    }
  }
});

// POST reschedule booking
bookingsRouter.post('/:id/reschedule', requireStaffMode('advancedBooking'), (req: Request, res: Response) => {
  try {
    if (rejectNonAdminConflictOverride(req as RoleScopedRequest, res)) return;
    const bookingId = String(req.params.id);
    const updated = rescheduleBookingInDb(bookingId, req.body);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.BOOKING_RESCHEDULED, updated);
      io.emit(SOCKET_EVENTS.BOOKING_UPDATED, updated);
      io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
      io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast error:', socketErr);
    }

    scheduleGoogleSheetsMirror('booking_rescheduled');

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to reschedule booking' });
  }
});

// POST transfer booking
bookingsRouter.post('/:id/transfer', requireStaffMode('advancedBooking'), (req: Request, res: Response) => {
  try {
    if (rejectNonAdminConflictOverride(req as RoleScopedRequest, res)) return;
    const bookingId = String(req.params.id);
    const updated = transferBookingInDb(bookingId, req.body);

    try {
      const io = getIO();
      io.emit(SOCKET_EVENTS.BOOKING_TRANSFERRED, updated);
      io.emit(SOCKET_EVENTS.BOOKING_UPDATED, updated);
      io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
      io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
    } catch (socketErr) {
      console.warn('Socket broadcast error:', socketErr);
    }

    scheduleGoogleSheetsMirror('booking_transferred');

    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Failed to transfer booking' });
  }
});
