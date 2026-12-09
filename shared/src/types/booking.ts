export type BookingStatus = 'SCHEDULED' | 'READY' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export interface BookingStationItem {
  stationId: string;
  stationName: string;
  stationLabel: string;
  setupTypeId: string;
  setupTitle: string;
  platform: string;
  playerCount: number;
}

export interface BookingRecord {
  id: string;
  groupId?: string | null;
  groupName?: string | null;
  stationId: string;
  stationName: string;
  stationLabel: string;
  setupTypeId: string;
  setupTitle: string;
  platform: string;
  playerCount: number;
  customerName: string;
  customerPhone?: string;
  scheduledDate: string;        // YYYY-MM-DD
  scheduledStartTime: string;   // ISO 8601
  scheduledEndTime: string;     // ISO 8601
  durationMinutes: number;      // 60, 90, 120, 150, 180, 210, 240, 270, 300
  status: BookingStatus;
  mode?: 'FIXED' | 'OPEN_TIMER';
  actualStartTime?: string | null;
  startMethod?: 'MANUAL' | 'AUTO';
  sessionId?: string | null;
  tokenNumber?: number;
  tokenDisplay?: string;
  businessDate?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBookingStationDTO {
  stationId: string;
  playerCount: number;
}

export interface CreateBookingGroupDTO {
  customerName: string;
  customerPhone?: string;
  scheduledDate: string;        // YYYY-MM-DD
  scheduledStartTime: string;   // ISO 8601 or HH:mm
  durationMinutes: number;      // 60, 90, 120, 150, 180, 210, 240, 270, 300
  stations: CreateBookingStationDTO[];
  allowConflict?: boolean;
}

export interface CreateBookingDTO {
  stationId: string;
  setupTypeId: string;
  playerCount: number;
  customerName: string;
  customerPhone?: string;
  scheduledStartTime: string;
  durationMinutes: number;
  groupId?: string;
}

export interface UpdateBookingDTO {
  stationId?: string;
  scheduledStartTime?: string;
  durationMinutes?: number;
  customerName?: string;
  customerPhone?: string;
  playerCount?: number;
}

export interface TransferBookingDTO {
  targetStationId: string;
  overrideConflict?: boolean;
}

export interface TimelineItem {
  id: string;
  type: 'SESSION' | 'BOOKING';
  stationId: string;
  stationName: string;
  customerName: string;
  startTime: string;
  endTime: string;
  status: string;
  playerCount: number;
}



