import { SessionExtensionRecord, SessionPlayerChangeRecord, SessionPauseIntervalRecord, SessionTransferRecord } from './session.js';

export type HistoryDateRange = 'today' | 'yesterday' | 'last7days' | 'thismonth' | 'custom';

export type HistoryRecordStatus = 'COMPLETED' | 'CANCELLED';

export interface HistoryRecord {
  id: string;
  sessionId: string;
  bookingId?: string | null;
  groupId?: string | null;
  stationId: string;
  stationName: string;
  stationLabel?: string;
  setupTypeId: string;
  setupTitle: string;
  platform: string;
  category: string;
  tier?: string | null;
  customerName: string;
  customerPhone?: string | null;
  playerCount: number;
  initialPlayerCount: number;
  actualStartTime: string;
  startTime: string;
  endTime: string;
  plannedDurationMinutes: number;
  durationMinutes: number;
  mode: string;
  scheduledStartTime?: string;
  scheduledEndTime?: string;
  finalEndTime: string;
  startMethod?: 'MANUAL' | 'AUTO';
  totalPlayedSeconds: number;
  totalPauseSeconds: number;
  tokenNumber?: number;
  tokenDisplay?: string;
  businessDate?: string;
  status: HistoryRecordStatus;
  completedAt: string;
  extensions: SessionExtensionRecord[];
  playerChanges: SessionPlayerChangeRecord[];
  pauseIntervals: SessionPauseIntervalRecord[];
  transfers?: SessionTransferRecord[];
  sessionBill?: import('./sessionBilling.js').SessionBill | null;
  pendingFoodBill?: import('./sessionBilling.js').SessionPendingFoodBill | null;
  hasUnbilledFood?: boolean;
}

export interface HistoryGroupItem {
  id: string;
  groupId?: string | null;
  groupName: string;
  customerPhone?: string | null;
  tokenNumber?: number;
  tokenDisplay?: string;
  businessDate?: string;
  date: string;
  totalSetups: number;
  totalPlayers: number;
  status: HistoryRecordStatus;
  completedAt: string;
  records: HistoryRecord[];
}

export interface HistoryFilterParams {
  dateRange?: HistoryDateRange;
  startDate?: string;
  endDate?: string;
  stationId?: string;
  mode?: string;
  status?: HistoryRecordStatus | 'ALL';
  customer?: string;
  page?: number;
  limit?: number;
}

export interface HistorySummary {
  totalSessions: number;
  completedCount: number;
  cancelledCount: number;
}

export interface PaginatedHistoryResponse {
  groups: HistoryGroupItem[];
  records: HistoryRecord[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface RecentActivityItem {
  id: string;
  completedAt: string;
  timeFormatted: string;
  customerName: string;
  stationName: string;
  durationMinutes: number;
  mode?: string;
}
