export type ConflictType = 
  | 'BOOKING_VS_BOOKING'
  | 'SESSION_VS_BOOKING'
  | 'EXTENSION_VS_BOOKING'
  | 'LATE_START_VS_BOOKING';

export interface ConflictEntity {
  id: string;
  type: 'BOOKING' | 'SESSION';
  name: string; // Customer or group name
  phone?: string;
  stationId: string;
  stationName: string;
  timeRange: string; // e.g. "06:00 PM – 07:00 PM"
  startTime: string; // ISO
  endTime: string; // ISO
  playerCount: number;
  status: string;
  isLate?: boolean;
}

export interface BookingConflictRecord {
  id: string;
  stationId: string;
  stationName: string;
  stationLabel: string;
  conflictType: ConflictType;
  entityA: ConflictEntity;
  entityB: ConflictEntity;
  overlapMinutes: number;
  warning: string;
  createdAt: string;
}
