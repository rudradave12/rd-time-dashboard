import { Server as SocketIOServer, Socket } from 'socket.io';
import { Server as HttpServer } from 'http';
import { Server as HttpsServer } from 'https';
import { SOCKET_EVENTS, PingPayload, PongPayload, SystemStatusPayload } from '@rd-dashboard/shared';
import { config } from '../config/index.js';
import {
  isDashboardAccessRequired,
  isFirebaseAuthenticationEnabled,
  verifyAuthorizedFirebaseUser,
  verifyDashboardAccessToken,
} from '../middleware/dashboardAccess.js';
import {
  deviceSessionRegistry,
  sanitizeSessionId,
  SESSION_SUPERSEDED_MESSAGE,
} from '../services/deviceSessionService.js';

let ioInstance: SocketIOServer | null = null;

function broadcastSystemStatus(io: SocketIOServer): void {
  io.emit(SOCKET_EVENTS.SYSTEM_STATUS, {
    connectedClients: io.engine.clientsCount,
    timestamp: new Date().toISOString(),
  } satisfies SystemStatusPayload);
}

export function initSockets(httpServer: HttpServer | HttpsServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      // Devices use a same-origin Socket.IO path. Only explicit trusted
      // cross-origin hosts are granted a CORS response.
      origin: config.allowedOrigins.length > 0 ? config.allowedOrigins : false,
      methods: ['GET', 'POST'],
      credentials: false,
    },
  });

  ioInstance = io;

  io.use(async (socket, next) => {
    if (!isDashboardAccessRequired()) {
      next();
      return;
    }

    const token = socket.handshake.auth?.accessToken;
    if (isFirebaseAuthenticationEnabled()) {
      const identity = await verifyAuthorizedFirebaseUser(token);
      if (!identity || !identity.role) {
        next(new Error('Approved Firebase staff or admin account is required.'));
        return;
      }

      const clientSessionId = sanitizeSessionId(socket.handshake.auth?.deviceSessionId);
      if (clientSessionId || deviceSessionRegistry.getActiveSession(identity.uid)) {
        const sessionCheck = await deviceSessionRegistry.verifyActiveRequestSession(
          identity.uid,
          clientSessionId,
        );
        if (!sessionCheck.valid) {
          next(new Error(sessionCheck.message || SESSION_SUPERSEDED_MESSAGE));
          return;
        }
      }

      socket.data.firebaseUid = identity.uid;
      socket.data.userRole = identity.role;
      if (clientSessionId) {
        socket.data.deviceSessionId = clientSessionId;
      }
      next();
      return;
    }

    if (verifyDashboardAccessToken(token)) {
      next();
      return;
    }
    next(new Error('Dashboard authentication is required.'));
  });

  io.on('connection', (socket: Socket) => {
    // Handle Ping from client for connection latency verification
    socket.on(SOCKET_EVENTS.CLIENT_PING, (payload: PingPayload) => {
      const pong: PongPayload = {
        clientTime: payload?.clientTime || Date.now(),
        serverTime: Date.now(),
        uptimeSeconds: Math.floor(process.uptime()),
      };
      socket.emit(SOCKET_EVENTS.SERVER_PONG, pong);
    });

    // Every device sees the current connection count as clients join or leave.
    broadcastSystemStatus(io);

    socket.on('disconnect', () => {
      broadcastSystemStatus(io);
    });
  });

  return io;
}

export function getIO(): SocketIOServer {
  if (!ioInstance) {
    throw new Error('Socket.IO has not been initialized yet.');
  }
  return ioInstance;
}

export function getConnectedClientsCount(): number {
  return ioInstance?.engine.clientsCount || 0;
}
