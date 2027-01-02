import {
  jsonResponse,
  type PagesHandler,
  probeCapabilitiesEdge,
} from '../_lib/edgeSession';

export const onRequestGet: PagesHandler = async (context) => {
  const probe = await probeCapabilitiesEdge(context.env);

  return jsonResponse({
    status: probe.productionReady ? 'ok' : 'degraded',
    serverName: 'RD Dashboard Cloudflare Pages Functions',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
    environment: 'cloudflare-pages',
    capabilities: {
      authProvider: 'firebase-email-password',
      deviceSessionStore: probe.deviceSessionsPersistent ? 'supabase' : 'unavailable',
      deviceSessionsPersistent: probe.deviceSessionsPersistent,
      deviceSessionsPersistentReady: probe.deviceSessionsPersistentReady,
      firebaseAdminRevocationConfigured: probe.revocationConfigured,
      supabaseBackendConfigured: probe.supabaseBackendConfigured,
      walletSplitOperatorEnabled: probe.cfg.walletSplitOperatorEnabled,
      walletSplitSupported: probe.walletSplitSupported,
      globalDeploymentGeneration: probe.globalDeploymentGeneration,
      deploymentInvalidatedAtIso: probe.deploymentInvalidatedAtIso,
      productionReady: probe.productionReady,
    },
  });
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
