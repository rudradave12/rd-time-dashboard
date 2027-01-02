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
  SESSION_TAKEOVER_REAUTH_MESSAGE,
  SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
} from '../../../_lib/edgeSession';

interface RpcCheckResult {
  readonly status: string;
  readonly sessionId?: string;
  readonly sessionVersion?: number;
  readonly message?: string;
  readonly globalDeploymentGeneration?: number;
  readonly minAuthTimeEpoch?: number;
}

interface RpcTakeoverResult {
  readonly status: 'ACTIVE' | 'DEPLOYMENT_INVALIDATED';
  readonly sessionId?: string;
  readonly sessionVersion?: number;
  readonly previousSessionId?: string | null;
  readonly deviceLabel?: string;
  readonly lastActiveAtIso?: string;
  readonly expiresAtIso?: string;
  readonly replayed?: boolean;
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
  const rawIdem =
    typeof parsedBody.body.idempotencyKey === 'string' && parsedBody.body.idempotencyKey.trim()
      ? parsedBody.body.idempotencyKey.trim()
      : context.request.headers.get('idempotency-key')?.trim() || null;
  const cfg = resolveBackendConfig(context.env);

  // Inspect existing session first so conflict takeover never proceeds without revocation
  const checkRes = await callServiceRoleRpc<RpcCheckResult>(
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

  if (!checkRes.ok) {
    return jsonResponse({ code: checkRes.code, error: checkRes.error }, checkRes.status);
  }

  if (checkRes.data.status === 'DEPLOYMENT_INVALIDATED') {
    return jsonResponse(
      {
        ...checkRes.data,
        code: 'DEPLOYMENT_INVALIDATED',
        error: checkRes.data.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      },
      401,
    );
  }

  if (checkRes.data.status === 'CONFLICT') {
    const preNextVersion =
      typeof checkRes.data.sessionVersion === 'number' && checkRes.data.sessionVersion >= 1
        ? checkRes.data.sessionVersion + 1
        : undefined;
    const revocation = await revokeAndUpdateFirebaseSessionClaimEdge(
      auth.uid,
      { revokeTokens: true, sessionVersion: preNextVersion },
      context.env,
    );
    if (!revocation.revoked) {
      return jsonResponse(
        {
          status: 'REVOCATION_UNAVAILABLE',
          code: 'TAKEOVER_UNAVAILABLE',
          error: SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
          message: SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
          revocation,
        },
        503,
      );
    }

    const takeoverRes = await callServiceRoleRpc<RpcTakeoverResult>(
      'rd_backend_takeover_staff_session',
      {
        p_firebase_uid: auth.uid,
        p_session_id: sessionId,
        p_device_id: deriveDeviceId(sessionId),
        p_device_label: deviceLabel,
        p_idempotency_key: rawIdem,
        p_ttl_hours: cfg.ttlHours,
        p_auth_time_epoch: auth.authTime,
      },
      context.env,
    );

    if (!takeoverRes.ok) {
      return jsonResponse({ code: takeoverRes.code, error: takeoverRes.error }, takeoverRes.status);
    }

    if (takeoverRes.data.status === 'DEPLOYMENT_INVALIDATED') {
      return jsonResponse(
        {
          ...takeoverRes.data,
          code: 'DEPLOYMENT_INVALIDATED',
          error: takeoverRes.data.message || DEPLOYMENT_INVALIDATED_MESSAGE,
        },
        401,
      );
    }

    if (
      typeof takeoverRes.data.sessionVersion === 'number'
      && takeoverRes.data.sessionVersion !== preNextVersion
    ) {
      context.waitUntil(
        revokeAndUpdateFirebaseSessionClaimEdge(
          auth.uid,
          { revokeTokens: false, sessionVersion: takeoverRes.data.sessionVersion },
          context.env,
        ).then(() => undefined),
      );
    }

    return jsonResponse(
      {
        ...takeoverRes.data,
        reauthRequired: true,
        message: SESSION_TAKEOVER_REAUTH_MESSAGE,
        revocation,
      },
      200,
    );
  }

  const takeoverRes = await callServiceRoleRpc<RpcTakeoverResult>(
    'rd_backend_takeover_staff_session',
    {
      p_firebase_uid: auth.uid,
      p_session_id: sessionId,
      p_device_id: deriveDeviceId(sessionId),
      p_device_label: deviceLabel,
      p_idempotency_key: rawIdem,
      p_ttl_hours: cfg.ttlHours,
      p_auth_time_epoch: auth.authTime,
    },
    context.env,
  );

  if (!takeoverRes.ok) {
    return jsonResponse({ code: takeoverRes.code, error: takeoverRes.error }, takeoverRes.status);
  }

  if (takeoverRes.data.status === 'DEPLOYMENT_INVALIDATED') {
    return jsonResponse(
      {
        ...takeoverRes.data,
        code: 'DEPLOYMENT_INVALIDATED',
        error: takeoverRes.data.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      },
      401,
    );
  }

  if (cfg.revocationEnabled && typeof takeoverRes.data.sessionVersion === 'number') {
    context.waitUntil(
      revokeAndUpdateFirebaseSessionClaimEdge(
        auth.uid,
        { revokeTokens: false, sessionVersion: takeoverRes.data.sessionVersion },
        context.env,
      ).then(() => undefined),
    );
  }

  return jsonResponse(
    {
      ...takeoverRes.data,
      revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
    },
    200,
  );
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
