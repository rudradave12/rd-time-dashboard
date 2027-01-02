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

export interface HealthCapabilitiesInfo {
  authProvider: 'firebase-email-password' | 'legacy-password' | 'none';
  deviceSessionStore: 'supabase' | 'memory';
  deviceSessionsPersistent: boolean;
  deviceSessionsPersistentReady?: boolean;
  firebaseAdminRevocationConfigured: boolean;
  supabaseBackendConfigured: boolean;
  walletSplitOperatorEnabled?: boolean;
  walletSplitSupported: boolean;
  corsConfigured: boolean;
  productionReady: boolean;
  globalDeploymentGeneration?: number;
  deploymentInvalidatedAtIso?: string | null;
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
  capabilities?: HealthCapabilitiesInfo;
}
