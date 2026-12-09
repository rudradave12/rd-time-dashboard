/**
 * `spotlight` is the premium replacement for the old dense Compact Board.
 * The client still maps legacy persisted `compact` values to this mode so an
 * already configured TV never falls back to an unexpected layout.
 */
export type DisplayLayoutMode = 'board' | 'spotlight' | 'focus' | 'smart';

export interface DisplayProfile {
  id: string;
  name: string;
  selectedStationIds: string[]; // empty array = show all active stations
  showUpcoming: boolean;
  layoutMode: DisplayLayoutMode;
  updatedAt: string;
}

export interface UpdateDisplayProfileDTO {
  id?: string;
  name?: string;
  selectedStationIds?: string[];
  showUpcoming?: boolean;
  layoutMode?: DisplayLayoutMode;
}


export type TVAlertStage =
  | '10m_warning'
  | '7m_warning'
  | '3m_warning'
  | '1m_warning'
  | 'ended';

export interface TVAlertNotification {
  id: string;
  stage: TVAlertStage;
  title: string;
  setupNames: string[];
  bookedEndFormatted: string;
  timestamp: number;
  durationMs: number;
}
