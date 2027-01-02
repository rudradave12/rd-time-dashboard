import {
  authenticateStaffRequestEdge,
  callServiceRoleRpc,
  DEPLOYMENT_INVALIDATED_MESSAGE,
  jsonResponse,
  type PagesHandler,
  readJsonObjectBody,
  resolveBackendConfig,
  sanitizeSessionId,
  SESSION_SUPERSEDED_MESSAGE,
} from '../../../_lib/edgeSession';

interface RpcVerifyResult {
  readonly status: 'ACTIVE_SAME_DEVICE' | 'REVOKED' | 'DEPLOYMENT_INVALIDATED';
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

  const sessionId = sanitizeSessionId(parsedBody.body.sessionId);
  if (!sessionId) {
    return jsonResponse(
      {
        status: 'REVOKED',
        code: 'SESSION_SUPERSEDED',
        error: SESSION_SUPERSEDED_MESSAGE,
        message: SESSION_SUPERSEDED_MESSAGE,
      },
      409,
    );
  }

  const rawVersion = parsedBody.body.sessionVersion;
  const sessionVersion =
    typeof rawVersion === 'number' && Number.isInteger(rawVersion) && rawVersion >= 1
      ? rawVersion
      : null;
  const cfg = resolveBackendConfig(context.env);

  const rpcRes = await callServiceRoleRpc<RpcVerifyResult>(
    'rd_backend_verify_staff_session',
    {
      p_firebase_uid: auth.uid,
      p_session_id: sessionId,
      p_session_version: sessionVersion,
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

  if (rpcRes.data.status === 'REVOKED') {
    return jsonResponse(
      {
        ...rpcRes.data,
        code: 'SESSION_SUPERSEDED',
        error: rpcRes.data.message || SESSION_SUPERSEDED_MESSAGE,
      },
      409,
    );
  }

  return jsonResponse(rpcRes.data, 200);
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
