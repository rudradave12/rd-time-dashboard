import { Router, Request, Response } from 'express';
import { isDatabaseHealthy } from '@rd-dashboard/database';
import { HealthCheckResponse } from '@rd-dashboard/shared';
import { config, getLocalIps, getServerProtocol } from '../config/index.js';
import { getConnectedClientsCount } from '../sockets/index.js';
import { getGoogleSheetsMirrorStatus } from '../services/googleSheetsSync.js';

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

healthRouter.get('/health', (req: Request, res: Response) => {
  const dbHealth = isDatabaseHealthy();
  const googleSheets = getGoogleSheetsMirrorStatus();
  const protocol = getRequestProtocol(req);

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
  };

  res.status(dbHealth.healthy ? 200 : 503).json(response);
});
