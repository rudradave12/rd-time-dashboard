const fs = require('fs');
let s = fs.readFileSync('server/src/index.ts', 'utf8');

if (!s.includes('checkAndAutoStartDueBookingsInDb')) {
  s = s.replace(
    "import { initDatabase } from '@rd-dashboard/database';",
    "import { initDatabase, checkAndAutoStartDueBookingsInDb, getActiveSessionsFromDb, getUpcomingBookingsFromDb, getAllConflictsFromDb } from '@rd-dashboard/database';\nimport { getIO } from './sockets/index.js';\nimport { SOCKET_EVENTS } from '@rd-dashboard/shared';"
  );

  const workerCode = `
    // 5. Six-Minute Auto Start Worker for Advance Bookings (PART C & AJ)
    const AUTO_START_INTERVAL_MS = 10000;
    setInterval(() => {
      try {
        const autoStarted = checkAndAutoStartDueBookingsInDb();
        if (autoStarted.length > 0) {
          const io = getIO();
          for (const res of autoStarted) {
            io.emit(SOCKET_EVENTS.BOOKING_STARTED, res.booking);
            io.emit(SOCKET_EVENTS.SESSION_STARTED, res.session);
            io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: res.session.stationId, status: 'active' });
          }
          io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
          io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
          io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
        }
      } catch (err) {
        console.error('[AutoStart Worker Error]:', err);
      }
    }, AUTO_START_INTERVAL_MS);
    console.log('[AutoStart] 6-minute Advance Booking auto-start worker active.');
`;

  s = s.replace(
    "console.log('====================================================\\n');",
    workerCode + "\n    console.log('====================================================\\n');"
  );

  fs.writeFileSync('server/src/index.ts', s, 'utf8');
  console.log('Successfully updated server/src/index.ts');
}
