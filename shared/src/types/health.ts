export interface HealthDatabaseStatus {
  status: 'connected' | 'disconnected';
  engine: string;
  walMode: boolean;
  path?: string;
}

export interface HealthNetworkInfo {
  host: string;
  port: number;
  localIps: string[];
  protocol?: 'http' | 'https';
  secure?: boolean;
}

export interface HealthRealtimeStatus {
  connectedClients: number;
}

export interface HealthGoogleSheetsStatus {
  automatic: boolean;
  configured: boolean;
  syncing: boolean;
  includeCustomerPhone: boolean;
  pendingCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  retryAttempts: number;
}

export interface HealthCheckResponse {
  status: 'ok' | 'degraded' | 'error';
  serverName: string;
  version: string;
  uptimeSeconds: number;
  timestamp: string;
  environment: string;
  database: HealthDatabaseStatus;
  network: HealthNetworkInfo;
  realtime: HealthRealtimeStatus;
  googleSheets: HealthGoogleSheetsStatus;
}
