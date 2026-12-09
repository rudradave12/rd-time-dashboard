export const SOCKET_EVENTS = {
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',
  CLIENT_PING: 'client:ping',
  SERVER_PONG: 'server:pong',
  SYSTEM_STATUS: 'system:status',

  // Session Realtime Events
  SESSION_STARTED: 'session:started',
  SESSION_PAUSED: 'session:paused',
  SESSION_RESUMED: 'session:resumed',
  SESSION_EXTENDED: 'session:extended',
  SESSION_PLAYER_ADDED: 'session:player_added',
  SESSION_PLAYER_REMOVED: 'session:player_removed',
  SESSION_TRANSFERRED: 'session:transferred',
  SESSION_ENDED: 'session:ended',
  SESSION_UPDATED: 'session:updated',
  STATION_STATUS_CHANGED: 'station:status_changed',
  SESSIONS_SYNC: 'sessions:sync',

  // Booking Realtime Events
  BOOKING_CREATED: 'booking:created',
  BOOKING_UPDATED: 'booking:updated',
  BOOKING_CANCELLED: 'booking:cancelled',
  BOOKING_RESCHEDULED: 'booking:rescheduled',
  BOOKING_TRANSFERRED: 'booking:transferred',
  BOOKING_STARTED: 'booking:started',
  BOOKINGS_SYNC: 'bookings:sync',
  CONFLICTS_SYNC: 'conflicts:sync',
  HISTORY_RECORD_ADDED: 'history:record_added',
  DISPLAY_PROFILE_UPDATED: 'display:profile_updated',
} as const;

export interface PingPayload {
  clientTime: number;
}

export interface PongPayload {
  clientTime: number;
  serverTime: number;
  uptimeSeconds: number;
}

export interface SystemStatusPayload {
  connectedClients: number;
  timestamp: string;
}
