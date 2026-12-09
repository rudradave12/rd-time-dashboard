export interface SetupStation {
  id: string;
  name: string;
  type: string; // 'PC' | 'PS5' | 'VR' | 'SIMULATOR'
  status: 'available' | 'active' | 'reserved' | 'maintenance';
}

export interface ActiveSession {
  id: string;
  stationId: string;
  stationName: string;
  stationType: string;
  customerName: string;
  customerPhone?: string;
  gameTitle?: string;
  playersCount: number;
  startTime: string;
  endTime?: string;
  durationMinutes: number;
  remainingMinutes: number;
  status: 'active' | 'paused' | 'ending_soon';
}

export interface UpcomingBooking {
  id: string;
  customerName: string;
  stationName: string;
  startTime: string;
  durationMinutes: number;
  status: 'confirmed' | 'pending';
}

export interface DashboardSummary {
  activeSessionsCount: number;
  upcomingBookingsCount: number;
  availableSetupsCount: number;
  totalSetupsCount: number;
  lastUpdated: string;
}
