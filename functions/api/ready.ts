import {
  jsonResponse,
  type PagesHandler,
  probeCapabilitiesEdge,
} from '../_lib/edgeSession';

export const onRequestGet: PagesHandler = async (context) => {
  const probe = await probeCapabilitiesEdge(context.env);
  const warnings: string[] = [];

  if (!probe.supabaseBackendConfigured) {
    warnings.push('SUPABASE_URL or SUPABASE_SECRET_KEY is not configured in Cloudflare Pages.');
  } else if (!probe.deviceSessionsPersistentReady) {
    warnings.push(probe.deviceSessionDetail);
  }
  if (!probe.revocationConfigured) {
    if (probe.revocationReason === 'PROJECT_MISMATCH') {
      warnings.push(
        `Firebase Admin service-account credentials belong to a different GCP project than ${probe.cfg.firebaseProjectId}.`,
      );
    } else if (probe.revocationReason === 'ADMIN_SDK_NOT_CONFIGURED') {
      warnings.push('FIREBASE_ADMIN_REVOCATION_ENABLED is not enabled on Cloudflare Pages.');
    } else if (probe.revocationReason === 'INVALID_CREDENTIAL_CONFIG') {
      warnings.push('Firebase Admin service-account credential configuration is invalid or corrupted.');
    } else {
      warnings.push('Firebase Admin token revocation credentials are not configured on Cloudflare Pages.');
    }
  }

  const ready = probe.productionReady && probe.revocationConfigured;
  return jsonResponse(
    {
      ready,
      deviceSessionsPersistent: probe.deviceSessionsPersistent,
      deviceSessionsPersistentReady: probe.deviceSessionsPersistentReady,
      deviceSessionsUnavailable: !probe.deviceSessionsPersistent,
      firebaseAdminRevocationConfigured: probe.revocationConfigured,
      walletSplitSupported: probe.walletSplitSupported,
      firebaseAuthEnabled: true,
      globalDeploymentGeneration: probe.globalDeploymentGeneration,
      deploymentInvalidatedAtIso: probe.deploymentInvalidatedAtIso,
      warnings,
    },
    ready ? 200 : 503,
  );
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
