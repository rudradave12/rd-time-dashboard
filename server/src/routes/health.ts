import { Router, Request, Response } from 'express';
import { isDatabaseHealthy } from '@rd-dashboard/database';
import { HealthCheckResponse } from '@rd-dashboard/shared';
import { config, getLocalIps, getServerProtocol, getServerSecurityDiagnostics } from '../config/index.js';
import { getConnectedClientsCount } from '../sockets/index.js';
import { getGoogleSheetsMirrorStatus } from '../services/googleSheetsSync.js';
import { getDashboardAuthenticationProvider } from '../middleware/dashboardAccess.js';
import { deviceSessionRegistry } from '../services/deviceSessionService.js';
import {
  probeDeploymentSessionState,
  supabaseCapabilitiesProbe,
} from '../services/supabaseCapabilitiesProbe.js';

export const healthRouter = Router();

function getRequestProtocol(request: Request): 'http' | 'https' {
  // Only honor forwarded headers after the operator has explicitly trusted a
  // reverse proxy. This lets Cloudflare Tunnel report HTTPS correctly without
  // weakening the private-LAN deployment.
  if (config.trustedProxy) {
    const forwarded = request.header('x-forwarded-proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase();
    if (forwarded === 'https') return 'https';
    if (forwarded === 'http') return 'http';
  }
  return getServerProtocol();
}

healthRouter.get('/health', async (req: Request, res: Response) => {
  const dbHealth = isDatabaseHealthy();
  const googleSheets = getGoogleSheetsMirrorStatus();
  const protocol = getRequestProtocol(req);
  const sec = getServerSecurityDiagnostics();
  const [probe, deploymentState] = await Promise.all([
    supabaseCapabilitiesProbe.getSnapshot(),
    sec.supabaseBackendConfigured ? probeDeploymentSessionState() : Promise.resolve(null),
  ]);
  const deviceSessionsPersistentReady = !deviceSessionRegistry.isPersistent || probe.deviceSessions.ready;
  const productionReady = Boolean(
    dbHealth.healthy
    && (!sec.isProduction || (sec.firebaseAuthEnabled && !deviceSessionRegistry.isUnavailable && deviceSessionsPersistentReady)),
  );

  const response: HealthCheckResponse = {
    status: dbHealth.healthy ? 'ok' : 'degraded',
    serverName: 'RD Dashboard Local Server',
    version: '0.1.0',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    environment: config.nodeEnv,
    database: {
      status: dbHealth.healthy ? 'connected' : 'disconnected',
      engine: dbHealth.engine,
      walMode: dbHealth.walMode,
      path: dbHealth.path,
    },
    network: {
      host: config.host,
      port: config.port,
      localIps: getLocalIps(),
      protocol,
      secure: protocol === 'https',
    },
    realtime: {
      connectedClients: getConnectedClientsCount(),
    },
    googleSheets: {
      automatic: googleSheets.automatic,
      configured: googleSheets.configured,
      syncing: googleSheets.syncing,
      includeCustomerPhone: googleSheets.includeCustomerPhone,
      pendingCount: googleSheets.queue.pendingCount,
      lastSyncedAt: googleSheets.queue.lastSyncedAt,
      lastError: googleSheets.queue.lastError,
      retryAttempts: googleSheets.queue.retryAttempts,
    },
    capabilities: {
      authProvider: getDashboardAuthenticationProvider(),
      deviceSessionStore: deviceSessionRegistry.isPersistent ? 'supabase' : 'memory',
      deviceSessionsPersistent: deviceSessionRegistry.isPersistent,
      deviceSessionsPersistentReady,
      firebaseAdminRevocationConfigured: sec.firebaseAdminRevocationConfigured,
      supabaseBackendConfigured: sec.supabaseBackendConfigured,
      walletSplitOperatorEnabled: probe.walletSplit.operatorFlagEnabled,
      walletSplitSupported: probe.walletSplit.supported,
      corsConfigured: sec.corsConfigured,
      productionReady,
      globalDeploymentGeneration: deploymentState?.generation ?? 0,
      deploymentInvalidatedAtIso: deploymentState?.invalidatedAtIso ?? null,
    },
  };

  res.status(dbHealth.healthy ? 200 : 503).json(response);
});

healthRouter.get('/ready', async (_req: Request, res: Response) => {
  const dbHealth = isDatabaseHealthy();
  const sec = getServerSecurityDiagnostics();
  const [probe, deploymentState] = await Promise.all([
    supabaseCapabilitiesProbe.getSnapshot(),
    sec.supabaseBackendConfigured ? probeDeploymentSessionState() : Promise.resolve(null),
  ]);
  const deviceSessionsPersistentReady = !deviceSessionRegistry.isPersistent || probe.deviceSessions.ready;
  const warnings = [...sec.warnings];
  if (deviceSessionRegistry.isPersistent && !probe.deviceSessions.ready) {
    warnings.push(probe.deviceSessions.detail);
  }
  if (probe.walletSplit.operatorFlagEnabled && !probe.walletSplit.supported) {
    warnings.push(probe.walletSplit.detail);
  }

  const ready = Boolean(
    dbHealth.healthy
    && (!sec.isProduction || (sec.firebaseAuthEnabled && !deviceSessionRegistry.isUnavailable && deviceSessionsPersistentReady)),
  );
  res.status(ready ? 200 : 503).json({
    ready,
    databaseHealthy: dbHealth.healthy,
    deviceSessionsPersistent: deviceSessionRegistry.isPersistent,
    deviceSessionsPersistentReady,
    deviceSessionsUnavailable: deviceSessionRegistry.isUnavailable,
    walletSplitSupported: probe.walletSplit.supported,
    firebaseAuthEnabled: sec.firebaseAuthEnabled,
    globalDeploymentGeneration: deploymentState?.generation ?? 0,
    deploymentInvalidatedAtIso: deploymentState?.invalidatedAtIso ?? null,
    warnings,
  });
});
