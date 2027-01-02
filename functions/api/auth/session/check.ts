import {
  authenticateStaffRequestEdge,
  callServiceRoleRpc,
  DEPLOYMENT_INVALIDATED_MESSAGE,
  deriveDeviceId,
  jsonResponse,
  type PagesHandler,
  readJsonObjectBody,
  resolveBackendConfig,
  revokeAndUpdateFirebaseSessionClaimEdge,
  sanitizeDeviceLabel,
  sanitizeSessionId,
} from '../../../_lib/edgeSession';

interface RpcCheckResult {
  readonly status: string;
  readonly sessionId?: string;
  readonly sessionVersion?: number;
  readonly activeDeviceLabel?: string;
  readonly lastActiveAtIso?: string;
  readonly expiresAtIso?: string;
  readonly message?: string;
  readonly globalDeploymentGeneration?: number;
  readonly minAuthTimeEpoch?: number;
}

export const onRequestPost: PagesHandler = async (context) => {
  const auth = await authenticateStaffRequestEdge(context.request, context.env);
  if (!auth.ok) return auth.response;

  const parsedBody = await readJsonObjectBody(context.request);
  if (!parsedBody.ok) return parsedBody.response;

  const sessionId =
    sanitizeSessionId(parsedBody.body.sessionId)
    ?? `sess_${crypto.randomUUID().replace(/-/g, '')}`;
  const deviceLabel = sanitizeDeviceLabel(parsedBody.body.deviceLabel);
  const cfg = resolveBackendConfig(context.env);

  const rpcRes = await callServiceRoleRpc<RpcCheckResult>(
    'rd_backend_check_or_claim_staff_session',
    {
      p_firebase_uid: auth.uid,
      p_session_id: sessionId,
      p_device_id: deriveDeviceId(sessionId),
      p_device_label: deviceLabel,
      p_ttl_hours: cfg.ttlHours,
      p_auth_time_epoch: auth.authTime,
    },
    context.env,
  );

  if (!rpcRes.ok) {
    return jsonResponse({ code: rpcRes.code, error: rpcRes.error }, rpcRes.status);
  }

  if (rpcRes.data.status === 'DEPLOYMENT_INVALIDATED') {
    return jsonResponse(
      {
        ...rpcRes.data,
        code: 'DEPLOYMENT_INVALIDATED',
        error: rpcRes.data.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      },
      401,
    );
  }

  // Keep `session_ver` Firebase custom claim synchronized without revoking when claimed cleanly
  let refreshIdToken = false;
  if (
    cfg.revocationEnabled
    && (rpcRes.data.status === 'CLAIMED' || rpcRes.data.status === 'ACTIVE_SAME_DEVICE')
    && typeof rpcRes.data.sessionVersion === 'number'
  ) {
    const claimMatches = auth.sessionVerClaim === rpcRes.data.sessionVersion;
    if (!claimMatches) {
      const claimSync = await revokeAndUpdateFirebaseSessionClaimEdge(
        auth.uid,
        { revokeTokens: false, sessionVersion: rpcRes.data.sessionVersion },
        context.env,
      );
      if (claimSync.revoked) {
        refreshIdToken = true;
      }
    }
  }

  return jsonResponse(
    refreshIdToken ? { ...rpcRes.data, refreshIdToken: true } : rpcRes.data,
    200,
  );
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
