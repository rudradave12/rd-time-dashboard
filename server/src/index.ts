import http from 'http';
import https from 'https';
import { createApp } from './app.js';
import { initSockets } from './sockets/index.js';
import { initDatabase, checkAndAutoStartDueBookingsInDb, autoEndMidnightSessionsInDb, getActiveSessionsFromDb, getUpcomingBookingsFromDb, getAllConflictsFromDb } from '@rd-dashboard/database';
import { getIO } from './sockets/index.js';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import {
  config,
  getLocalIps,
  getServerProtocol,
  getServerSecurityDiagnostics,
  getTlsOptions,
  validateAccessConfiguration,
  validateFirebaseAuthenticationConfiguration,
} from './config/index.js';
import { scheduleGoogleSheetsMirror, startGoogleSheetsMirrorWorker } from './services/googleSheetsSync.js';

async function bootstrap() {
  console.log('====================================================');

  validateAccessConfiguration();
  validateFirebaseAuthenticationConfiguration();
  const securityDiagnostics = getServerSecurityDiagnostics();
  console.log('  RD DASHBOARD WEB APP — LOCAL-FIRST SERVER         ');
  console.log('====================================================');
  console.log(
    `[Security] firebaseAuth=${securityDiagnostics.firebaseAuthEnabled} persistentSessions=${securityDiagnostics.supabaseBackendConfigured} adminRevocation=${securityDiagnostics.firebaseAdminRevocationConfigured} walletSplitFlag=${securityDiagnostics.walletSplitOperatorEnabled}`,
  );
  for (const warning of securityDiagnostics.warnings) {
    console.warn(`[Security Warning] ${warning}`);
  }

  // 1. Initialize SQLite Database
  try {
    initDatabase();
    console.log('[Database] SQLite initialized with WAL mode successfully.');
  } catch (error) {
    console.error('[Database] Failed to initialize SQLite:', error);
  }

  // 2. Create Express app and either an HTTP or certificate-backed HTTPS server.
  const app = createApp();
  const tlsOptions = getTlsOptions();
  const server = tlsOptions ? https.createServer(tlsOptions, app) : http.createServer(app);
  const protocol = getServerProtocol();

  // 3. Initialize Socket.IO Realtime engine
  initSockets(server);
  console.log('[Realtime] Socket.IO engine initialized.');

  // 4. Listen on configured host and port
  server.listen(config.port, config.host, () => {
    const localIps = getLocalIps();
    console.log(`[Server] Listening on ${protocol}://localhost:${config.port}`);
    console.log(`[Server] Health Check available at ${protocol}://localhost:${config.port}/api/health`);
    console.log(`[Security] Transport: ${tlsOptions ? 'HTTPS encrypted' : 'HTTP (private LAN / VPN only)'}.`);

    if (localIps.length > 0) {
      console.log('[Local Network] Available on LAN addresses:');
      for (const ip of localIps) {
        console.log(`  - ${protocol}://${ip}:${config.port} (API)`);
      }
    }

    // The cloud mirror is optional and never participates in local booking
    // writes.  If the internet is unavailable it simply retries later.
    startGoogleSheetsMirrorWorker();
    
    // 5. Automatic Midnight Session Termination & 5-Minute Auto-Start Worker
    const WORKER_INTERVAL_MS = 10000;
    const workerInterval = setInterval(() => {
      try {
        // Automatic session closure: strictly terminate sessions at 11:30 PM closing or 10-minute auto-end limit
        const autoEnded = autoEndMidnightSessionsInDb();
        if (autoEnded.length > 0) {
          const io = getIO();
          for (const ended of autoEnded) {
            io.emit(SOCKET_EVENTS.SESSION_ENDED, ended);
            io.emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: ended.stationId, status: 'available' });
            io.emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, ended);
          }
          io.emit(SOCKET_EVENTS.SESSIONS_SYNC, getActiveSessionsFromDb());
          io.emit(SOCKET_EVENTS.BOOKINGS_SYNC, getUpcomingBookingsFromDb());
          io.emit(SOCKET_EVENTS.CONFLICTS_SYNC, getAllConflictsFromDb());
          scheduleGoogleSheetsMirror('session_auto_ended');
          console.log(`[Auto-End Worker] Automatically terminated ${autoEnded.length} session(s) (11:30 PM closing or 10-minute auto-end limit).`);
        }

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
          scheduleGoogleSheetsMirror('scheduled_booking_auto_started');
        }
      } catch (err) {
        console.error('[Background Worker Error]:', err);
      }
    }, WORKER_INTERVAL_MS);
    console.log('[Background Worker] 11:30 PM closure, 10-minute auto-end, and 5-minute Advance Booking worker active.');

    let shuttingDown = false;
    const shutdown = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[Server] Received ${signal}, shutting down gracefully...`);
      clearInterval(workerInterval);
      server.close(() => {
        console.log('[Server] HTTP/HTTPS listener closed.');
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 5000).unref();
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    console.log('====================================================\n');
  });
}

bootstrap().catch((err) => {
  console.error('Fatal bootstrap error:', err);
  process.exit(1);
});
