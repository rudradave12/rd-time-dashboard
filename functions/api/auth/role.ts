import {
  callSupabaseRpcWithCallerToken,
  DEPLOYMENT_INVALIDATED_MESSAGE,
  fetchDeploymentSessionStateEdge,
  jsonResponse,
  type PagesHandler,
  parseStaffRolePayload,
  readJsonObjectBody,
  resolveBackendConfig,
  verifyFirebaseJwtEdge,
} from '../../_lib/edgeSession';

function parseVerifiedRole(raw: unknown): 'admin' | 'staff' | null {
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'admin' || normalized === 'staff') return normalized;
  }
  return null;
}

/**
 * Same-origin role-verification relay for Cloudflare Pages.
 * Validates the Firebase ID token against Google JWKS first, then forwards it
 * to Supabase PostgREST RPCs without exposing service-role privileges or
 * relaxing fail-closed allowlist checks.
 */
export const onRequestPost: PagesHandler = async (context) => {
  try {
    const authHeader = context.request.headers.get('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return jsonResponse(
        { code: 'AUTH_TOKEN_MISSING', error: 'Missing Firebase ID token.' },
        401,
      );
    }

    const parsedBody = await readJsonObjectBody(context.request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const cfg = resolveBackendConfig(context.env);
    if (!cfg.supabaseUrl || !cfg.publishableKey) {
      return jsonResponse(
        { code: 'SUPABASE_NOT_CONFIGURED', error: 'Supabase role verification backend is not configured.' },
        503,
      );
    }

    const jwtCheck = await verifyFirebaseJwtEdge(token, cfg.firebaseProjectId, cfg.jwksUrl);
    if (!jwtCheck.ok) {
      if (jwtCheck.unavailable) {
        return jsonResponse(
          {
            allowed: false,
            role: null,
            code: 'ROLE_VERIFICATION_UNAVAILABLE',
            error: 'Firebase signing keys could not be fetched for token verification. Please try again.',
          },
          503,
        );
      }
      return jsonResponse(
        {
          allowed: false,
          role: null,
          code: 'TOKEN_INVALID_OR_EXPIRED',
          backendCode: jwtCheck.expired ? 'PGRST303' : 'PGRST301',
          error: jwtCheck.expired
            ? 'Your Firebase sign-in token expired. Please sign in again.'
            : 'Your sign-in session could not be verified. Please sign in again.',
        },
        401,
      );
    }

    const deploymentCutoffState = cfg.serviceRoleKey
      ? await fetchDeploymentSessionStateEdge(context.env)
      : null;

    if (
      deploymentCutoffState
      && deploymentCutoffState.ok
      && deploymentCutoffState.supported
      && deploymentCutoffState.state.minAuthTimeEpoch > 0
      && jwtCheck.identity.authTime < deploymentCutoffState.state.minAuthTimeEpoch
    ) {
      return jsonResponse(
        {
          allowed: false,
          role: null,
          code: 'DEPLOYMENT_INVALIDATED',
          error: DEPLOYMENT_INVALIDATED_MESSAGE,
          globalDeploymentGeneration: deploymentCutoffState.state.generation,
          minAuthTimeEpoch: deploymentCutoffState.state.minAuthTimeEpoch,
        },
        401,
      );
    }

    const roleRpc = await callSupabaseRpcWithCallerToken<unknown>(
      'rd_get_current_firebase_role',
      token,
      context.env,
    );

    if (roleRpc.ok) {
      const parsed = parseStaffRolePayload(roleRpc.data);
      if (parsed.status === 'INACTIVE') {
        return jsonResponse(
          { allowed: false, role: null, code: 'ACCOUNT_INACTIVE', error: 'This staff account is currently inactive.' },
          403,
        );
      }
      if (parsed.status === 'VALID') {
        return jsonResponse({ allowed: true, role: parsed.role }, 200);
      }

      return jsonResponse(
        {
          allowed: false,
          role: null,
          code: 'ACCOUNT_NOT_AUTHORIZED',
          error: 'This account is not approved for RD Game Zone dashboard access. Contact an administrator.',
        },
        403,
      );
    }

    if (roleRpc.backendCode === '42501') {
      const adminRpc = await callSupabaseRpcWithCallerToken<boolean>(
        'is_rd_firebase_admin',
        token,
        context.env,
      );
      if (adminRpc.ok && adminRpc.data === true) {
        return jsonResponse({ allowed: true, role: 'admin' }, 200);
      }

      const staffRpc = await callSupabaseRpcWithCallerToken<boolean>(
        'is_rd_firebase_staff',
        token,
        context.env,
      );
      if (staffRpc.ok && staffRpc.data === true) {
        return jsonResponse({ allowed: true, role: 'staff' }, 200);
      }

      if (adminRpc.ok && staffRpc.ok) {
        return jsonResponse(
          {
            allowed: false,
            role: null,
            code: 'ACCOUNT_NOT_AUTHORIZED',
            error: 'This account is not approved for RD Game Zone dashboard access. Contact an administrator.',
          },
          403,
        );
      }
    }

    return jsonResponse(
      {
        allowed: false,
        role: null,
        code: roleRpc.code,
        backendCode: roleRpc.backendCode,
        error: roleRpc.error,
      },
      roleRpc.status >= 400 ? roleRpc.status : 503,
    );
  } catch {
    return jsonResponse(
      {
        allowed: false,
        role: null,
        code: 'INTERNAL_FUNCTION_ERROR',
        error: 'Role verification encountered an unexpected server error.',
      },
      500,
    );
  }
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
