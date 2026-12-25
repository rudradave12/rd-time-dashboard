export type SessionStatus =
  | 'active'
  | 'paused'
  | 'ending_soon'
  | 'time_up'
  | 'completed'
  | 'cancelled';

export interface SessionPauseIntervalRecord {
  id: string;
  sessionId: string;
  pausedAt: string;     // ISO 8601
  resumedAt?: string | null; // ISO 8601
  durationSeconds: number;
  createdAt: string;
}

export interface SessionExtensionRecord {
  id: string;
  sessionId: string;
  addedMinutes: number;
  createdAt: string;
}

export interface SessionPlayerChangeRecord {
  id: string;
  sessionId: string;
  delta: number;          // e.g. +1, +2, -1
  newPlayerCount: number;
  timestamp: string;      // ISO 8601
  createdAt: string;
}

export interface SessionTransferRecord {
  id: string;
  sessionId: string;
  sourceSessionId?: string | null;
  targetSessionId?: string | null;
  fromStationId: string;
  fromStationName: string;
  toStationId: string;
  toStationName: string;
  transferredPlayerCount?: number;
  transferredPlayerSlots?: string[];
  segmentElapsedSeconds?: number;
  previousVersion?: number | null;
  newVersion?: number | null;
  actorUid?: string | null;
  reason: string;
  markSourceOutOfService?: boolean;
  transferredAt: string; // ISO 8601
  createdAt: string;
}

export interface GameSession {
  id: string;
  stationId: string;
  stationName: string;
  stationLabel: string;
  setupTypeId: string;
  setupTitle: string;
  platform: string;
  playerCount: number;
  initialPlayerCount: number;
  assignedPlayerSlots?: string[];
  originSessionId?: string | null;
  parentSessionId?: string | null;
  segmentStartTime?: string | null;
  segmentPauseSeconds?: number;
  actualStartTime: string;
  startTime: string;
  endTime: string;
  plannedDurationMinutes: number;
  durationMinutes: number;
  mode: 'FIXED' | 'OPEN_TIMER';
  currentEndTime: string;         // ISO 8601 - null/empty or dummy for OPEN_TIMER
  finalEndTime?: string | null;   // ISO 8601 - recorded on session completion
  isPaused: boolean;
  currentPauseStart?: string | null; // ISO 8601
  totalPauseSeconds: number;
  status: SessionStatus;
  customerName: string;
  customerPhone?: string;
  memberId?: string | null;
  memberCode?: string | null;
  startMethod?: 'MANUAL' | 'AUTO';
  bookingId?: string | null;
  groupId?: string | null;
  extensions: SessionExtensionRecord[];
  playerChanges: SessionPlayerChangeRecord[];
  pauseIntervals: SessionPauseIntervalRecord[];
  transfers?: SessionTransferRecord[];
  tokenNumber?: number;
  tokenDisplay?: string;
  businessDate?: string;
  version?: number;
  foodOrders?: import('./sessionBilling.js').SessionFoodOrder[];
  billingDraft?: import('./sessionBilling.js').SessionBillingDraft | null;
  sessionBill?: import('./sessionBilling.js').SessionBill | null;
  pendingFoodBill?: import('./sessionBilling.js').SessionPendingFoodBill | null;
  hasUnbilledFood?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StationAllocationDTO {
  stationId: string;
  playerCount: number;
  setupTypeId?: string;
}

export interface CreateSessionDTO {
  setupTypeId?: string;
  stationId?: string;
  playerCount?: number;
  stations?: StationAllocationDTO[]; // Multi-setup regular booking
  mode?: 'FIXED' | 'OPEN_TIMER';
  plannedDurationMinutes?: number; // Strictly 1h to 5h in 60-min increments: 60, 120, 180, 240, 300
  startTime?: string; // ISO 8601 - if omitted, server current timestamp is used
  customerName?: string;
  customerPhone?: string;
  memberId?: string | null;
  memberCode?: string | null;
  bookingId?: string;
  groupId?: string;
  overrideConflict?: boolean;
}

export interface ExtendSessionDTO {
  addedMinutes: number; // 5, 10, 30, 60, 90, 120, 150, 180
  overrideConflict?: boolean;
}

export interface PlayerChangeDTO {
  count: number; // +1, +2, -1, -2
}

export interface TransferSessionDTO {
  targetStationId: string;
  reason: string;
  markSourceOutOfService?: boolean;
  overrideConflict?: boolean;
}

export interface SessionTransferDestinationInput {
  stationId: string;
  playerCount: number;
  playerSlots?: string[];
}

export interface TransferSessionGroupDTO {
  sessionId: string;
  destinations: SessionTransferDestinationInput[];
  reason: string;
  markSourceOutOfService?: boolean;
  overrideConflict?: boolean;
  expectedVersion?: number;
  mutationId?: string;
}

export interface TransferSessionGroupResult {
  session: GameSession;
  updatedSessions: GameSession[];
  createdSessions: GameSession[];
  scenario: string;
  transferIds: string[];
  summaryText?: string;
}
