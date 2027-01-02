export type VerifiedAccountRole = 'admin' | 'staff';

export type RoleVerificationErrorCode =
  | 'CONFIG_MISSING'
  | 'AUTH_TOKEN_MISSING'
  | 'TOKEN_INVALID_OR_EXPIRED'
  | 'DEPLOYMENT_INVALIDATED'
  | 'PERMISSION_DENIED'
  | 'SCHEMA_OR_RPC_MISSING'
  | 'ACCOUNT_NOT_AUTHORIZED'
  | 'ACCOUNT_INACTIVE'
  | 'SERVER_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'ROLE_CHECK_FAILED';

export const DEPLOYMENT_INVALIDATED_AUTH_MESSAGE =
  'A new application version has been deployed. Please sign in again to continue.';

export const UNAUTHORIZED_ACCOUNT_MESSAGE =
  'This account is not approved for RD Game Zone dashboard access. Contact an administrator.';

export const INACTIVE_ACCOUNT_MESSAGE =
  'This account is inactive. Contact an administrator to restore access.';

export const ROLE_CHECK_FAILED_MESSAGE =
  'Could not verify your account role with the server. Please try again.';

export interface RoleResolutionResult {
  readonly allowed: boolean;
  readonly role: VerifiedAccountRole | null;
  readonly error: string | null;
  readonly code?: RoleVerificationErrorCode;
  readonly httpStatus?: number | null;
  readonly backendCode?: string | null;
  readonly retryable?: boolean;
}

/**
 * Strictly validates an application role returned by
 * `public.rd_get_current_firebase_role()`. Never defaults unknown values to
 * `staff` or `admin`.
 */
export function parseVerifiedAccountRole(raw: unknown): VerifiedAccountRole | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'admin') return 'admin';
  if (normalized === 'staff') return 'staff';
  return null;
}

export function getVerifiedRoleLabel(role: VerifiedAccountRole | null): string {
  if (role === 'admin') return 'Admin';
  if (role === 'staff') return 'Staff';
  return 'Unauthorized';
}

export interface ClassifiedRoleError {
  readonly code: RoleVerificationErrorCode;
  readonly message: string;
  readonly backendCode: string | null;
  readonly httpStatus: number | null;
  readonly retryable: boolean;
}

/**
 * Produces a safe, non-sensitive diagnostic tag for HTTP 401/403 `42501`
 * responses so operators can pinpoint which privilege layer failed without
 * exposing table names, SQL bodies, UIDs, or tokens.
 */
function getSafePermissionDeniedTag(rawMessage: string): string {
  if (rawMessage.includes('for schema')) return 'Ref: 42501 · schema';
  if (rawMessage.includes('for table') || rawMessage.includes('for relation')) return 'Ref: 42501 · table';
  if (rawMessage.includes('current_verified_firebase_uid')) return 'Ref: 42501 · uid_helper';
  if (rawMessage.includes('rd_get_current_firebase_role')) return 'Ref: 42501 · role_rpc';
  if (rawMessage.includes('is_rd_firebase_admin')) return 'Ref: 42501 · admin_rpc';
  if (rawMessage.includes('is_rd_firebase_staff')) return 'Ref: 42501 · staff_rpc';
  if (rawMessage.includes('for function')) return 'Ref: 42501 · rpc';
  return 'Ref: 42501 · auth';
}

/**
 * Maps PostgREST / HTTP / network failures from `rd_get_current_firebase_role`
 * to safe, user-friendly messages without leaking database internals or tokens.
 */
export function classifyRoleVerificationError(
  error: unknown,
  httpStatus: number | null = null,
): ClassifiedRoleError {
  const errObj =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null;
  const rawCode =
    errObj && typeof errObj.code === 'string' && errObj.code.trim()
      ? errObj.code.trim().toUpperCase()
      : null;
  const rawMessage =
    errObj && typeof errObj.message === 'string'
      ? errObj.message.toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : '';
  const status =
    typeof httpStatus === 'number' && Number.isFinite(httpStatus)
      ? httpStatus
      : errObj && typeof errObj.status === 'number' && Number.isFinite(errObj.status)
        ? errObj.status
        : null;

  if (
    rawCode === 'DEPLOYMENT_INVALIDATED' ||
    rawMessage.includes('new application version has been deployed')
  ) {
    return {
      code: 'DEPLOYMENT_INVALIDATED',
      message: DEPLOYMENT_INVALIDATED_AUTH_MESSAGE,
      backendCode: rawCode || 'DEPLOYMENT_INVALIDATED',
      httpStatus: status,
      retryable: false,
    };
  }

  if (rawCode === 'SUPABASE_NOT_CONFIGURED') {
    return {
      code: 'CONFIG_MISSING',
      message: 'Cloud role verification is unavailable because Supabase configuration is missing.',
      backendCode: rawCode,
      httpStatus: status,
      retryable: false,
    };
  }

  if (rawCode === 'AUTH_TOKEN_MISSING') {
    return {
      code: 'AUTH_TOKEN_MISSING',
      message: 'Your sign-in session expired before your role could be verified. Please sign in again.',
      backendCode: rawCode,
      httpStatus: status,
      retryable: true,
    };
  }

  if (rawCode === 'ACCOUNT_NOT_AUTHORIZED') {
    return {
      code: 'ACCOUNT_NOT_AUTHORIZED',
      message: UNAUTHORIZED_ACCOUNT_MESSAGE,
      backendCode: rawCode,
      httpStatus: status,
      retryable: false,
    };
  }

  if (rawCode === 'ACCOUNT_INACTIVE') {
    return {
      code: 'ACCOUNT_INACTIVE',
      message: INACTIVE_ACCOUNT_MESSAGE,
      backendCode: rawCode,
      httpStatus: status,
      retryable: false,
    };
  }

  if (rawCode === 'PGRST303' ||
    rawMessage.includes('jwt expired') ||
    rawMessage.includes('issued at future') ||
    rawMessage.includes('token is expired')
  ) {
    return {
      code: 'TOKEN_INVALID_OR_EXPIRED',
      message: 'Your sign-in token expired or is invalid. Please check your device time and sign in again.',
      backendCode: rawCode || 'TOKEN_EXPIRED',
      httpStatus: status,
      retryable: true,
    };
  }

  if (
    rawCode === 'PGRST301' ||
    rawCode === 'TOKEN_INVALID_OR_EXPIRED' ||
    rawMessage.includes('jwt cryptographic') ||
    rawMessage.includes('invalid jwt') ||
    rawMessage.includes('jwk') ||
    rawMessage.includes('issuer') ||
    rawMessage.includes('audience')
  ) {
    return {
      code: 'TOKEN_INVALID_OR_EXPIRED',
      message: 'Your sign-in session could not be verified by the server. Please sign in again or contact an administrator.',
      backendCode: rawCode || 'INVALID_JWT',
      httpStatus: status,
      retryable: false,
    };
  }

  if (
    rawCode === '42501' ||
    rawMessage.includes('permission denied')
  ) {
    const refTag = getSafePermissionDeniedTag(rawMessage);
    return {
      code: 'PERMISSION_DENIED',
      message: `Account role verification was denied by the server (${refTag}). Please sign in again or contact an administrator.`,
      backendCode: rawCode || '42501',
      httpStatus: status,
      retryable: false,
    };
  }

  if (status === 401) {
    return {
      code: 'TOKEN_INVALID_OR_EXPIRED',
      message: 'Your sign-in session could not be verified by the server. Please sign in again or contact an administrator.',
      backendCode: rawCode || 'HTTP_401',
      httpStatus: status,
      retryable: false,
    };
  }

  if (status === 403) {
    return {
      code: 'PERMISSION_DENIED',
      message: UNAUTHORIZED_ACCOUNT_MESSAGE,
      backendCode: rawCode || 'HTTP_403',
      httpStatus: status,
      retryable: false,
    };
  }

  if (
    rawCode === 'PGRST202' ||
    rawCode === '42883' ||
    rawCode === '42P01' ||
    rawCode === '42703' ||
    rawCode === 'SCHEMA_OR_RPC_MISSING' ||
    rawCode === 'METHOD_NOT_ALLOWED' ||
    rawMessage.includes('could not find the function') ||
    rawMessage.includes('does not exist') ||
    status === 404 ||
    status === 405
  ) {
    return {
      code: 'SCHEMA_OR_RPC_MISSING',
      message:
        status === 404 || status === 405
          ? `Staff permission verification endpoint is missing or not routed (HTTP ${status}). Contact an administrator.`
          : 'Account role verification is temporarily unavailable due to a server configuration issue. Contact an administrator.',
      backendCode: rawCode || (status !== null ? `HTTP_${status}` : null),
      httpStatus: status,
      retryable: false,
    };
  }

  if (
    rawCode === 'NETWORK_ERROR' ||
    rawMessage.includes('failed to fetch') ||
    rawMessage.includes('networkerror') ||
    rawMessage.includes('network error') ||
    rawMessage.includes('aborterror') ||
    rawMessage.includes('aborted') ||
    rawMessage.includes('timed out') ||
    status === 0
  ) {
    return {
      code: 'NETWORK_ERROR',
      message: 'Firebase sign-in succeeded, but the staff permission verification service could not be reached. Check your network connection or try again.',
      backendCode: rawCode || 'NETWORK_ERROR',
      httpStatus: status,
      retryable: true,
    };
  }

  if (rawCode === 'INTERNAL_FUNCTION_ERROR' || status === 500) {
    return {
      code: 'SERVER_UNAVAILABLE',
      message: 'Staff permission verification encountered a server configuration or function error (HTTP 500). Contact an administrator.',
      backendCode: rawCode || 'HTTP_500',
      httpStatus: status,
      retryable: false,
    };
  }

  if (
    (status !== null && (status === 429 || status >= 501)) ||
    rawCode === 'PGRST000' ||
    rawCode === 'PGRST001' ||
    rawCode === 'PGRST002' ||
    rawCode === 'PGRST003' ||
    rawCode === 'SERVER_UNAVAILABLE' ||
    rawCode === 'ROLE_VERIFICATION_UNAVAILABLE'
  ) {
    return {
      code: 'SERVER_UNAVAILABLE',
      message: 'Staff permission verification is temporarily unavailable. Please wait a moment and try again.',
      backendCode: rawCode || (status !== null ? `HTTP_${status}` : null),
      httpStatus: status,
      retryable: true,
    };
  }

  return {
    code: 'ROLE_CHECK_FAILED',
    message: ROLE_CHECK_FAILED_MESSAGE,
    backendCode: rawCode,
    httpStatus: status,
    retryable: true,
  };
}

/**
 * Maps Firebase Auth sign-in error codes into clear, accurate messages
 * without exposing raw SDK internals.
 */
export function classifyFirebaseSignInError(reason: unknown): string {
  const code =
    typeof reason === 'object' && reason !== null && 'code' in reason
      ? String((reason as { code?: unknown }).code)
      : '';

  if (code === 'auth/invalid-email') {
    return 'Please enter a valid email address.';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return 'Incorrect email or password.';
  }
  if (code === 'auth/user-disabled') {
    return INACTIVE_ACCOUNT_MESSAGE;
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many sign-in attempts. Please wait a moment before trying again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Could not reach the sign-in service. Check your internet connection and try again.';
  }
  if (
    code === 'auth/user-token-expired' ||
    code === 'auth/id-token-expired' ||
    code === 'auth/id-token-revoked'
  ) {
    return 'Reauthentication is required. Please sign in again.';
  }
  if (reason instanceof Error && !reason.message.startsWith('Firebase:')) {
    return reason.message;
  }
  return 'Secure sign-in could not be completed. Please try again.';
}

export const ROLE_CHECK_TIMEOUT_MS = 12_000;

export type RoleRpcName =
  | 'rd_get_current_firebase_role'
  | 'is_rd_firebase_admin'
  | 'is_rd_firebase_staff';

export interface RpcRoleVerificationArgs {
  readonly supabaseUrl: string;
  readonly publishableKey: string;
  readonly idToken: string | null | undefined;
  readonly refreshToken?: () => Promise<string | null>;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxTransientRetries?: number;
  readonly retryDelayMs?: number;
  readonly sameOriginFallbackPath?: string | null;
  readonly onDiagnostic?: (details: {
    readonly stage: 'role_verification';
    readonly rpc: RoleRpcName;
    readonly category: RoleVerificationErrorCode;
    readonly httpStatus: number | null;
    readonly backendCode: string | null;
    readonly attempt: number;
  }) => void;
}

function resolveFetchImpl(customFetch?: typeof fetch): typeof fetch {
  if (!customFetch) {
    return (input, init) => globalThis.fetch(input, init);
  }
  if (typeof globalThis !== 'undefined' && customFetch === globalThis.fetch) {
    return (input, init) => globalThis.fetch(input, init);
  }
  return (input, init) => customFetch(input, init);
}

async function invokeRoleRpcDirect(args: {
  readonly supabaseUrl: string;
  readonly publishableKey: string;
  readonly idToken: string;
  readonly rpcName?: RoleRpcName;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
}): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: unknown; readonly httpStatus: number | null }
> {
  const rpcName = args.rpcName ?? 'rd_get_current_firebase_role';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), args.timeoutMs);
  const callFetch = resolveFetchImpl(args.fetchImpl);

  try {
    // Always invoke via local binding/wrapper so `Window.prototype.fetch` never receives `args` as `this`.
    const response = await callFetch(
      `${args.supabaseUrl}/rest/v1/rpc/${rpcName}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: args.publishableKey,
          Authorization: `Bearer ${args.idToken}`,
        },
        body: '{}',
        signal: controller.signal,
      },
    );

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        error: payload ?? { message: `HTTP ${response.status}`, status: response.status },
        httpStatus: response.status,
      };
    }

    return { ok: true, data: payload };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: isAbort
        ? { code: 'NETWORK_ERROR', message: 'Request timed out' }
        : {
            code: 'NETWORK_ERROR',
            message: err instanceof Error ? err.message : 'Network error',
          },
      httpStatus: 0,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Pure, runtime-agnostic role resolver calling
 * `public.rd_get_current_firebase_role()` with an explicit verified Firebase ID
 * token. Retries at most once with a refreshed token on retryable expiry/skew.
 */
export async function resolveVerifiedAccountRoleFromRpc(
  args: RpcRoleVerificationArgs,
): Promise<RoleResolutionResult> {
  const supabaseUrl = args.supabaseUrl
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const publishableKey = args.publishableKey.trim();

  const emitDiagnostic = (details: {
    readonly rpc?: RoleRpcName;
    readonly category: RoleVerificationErrorCode;
    readonly httpStatus: number | null;
    readonly backendCode: string | null;
    readonly attempt: number;
  }) => {
    const payload = {
      stage: 'role_verification' as const,
      rpc: details.rpc ?? ('rd_get_current_firebase_role' as const),
      category: details.category,
      httpStatus: details.httpStatus,
      backendCode: details.backendCode,
      attempt: details.attempt,
    };
    if (args.onDiagnostic) {
      args.onDiagnostic(payload);
    } else {
      console.warn('[Auth Role Check]', payload);
    }
  };

  if (!supabaseUrl || !publishableKey) {
    const classified = classifyRoleVerificationError({ code: 'SUPABASE_NOT_CONFIGURED' }, null);
    return {
      allowed: false,
      role: null,
      error: classified.message,
      code: classified.code,
      httpStatus: null,
      backendCode: classified.backendCode,
      retryable: classified.retryable,
    };
  }

  let token = typeof args.idToken === 'string' ? args.idToken.trim() : '';
  if (!token) {
    const classified = classifyRoleVerificationError({ code: 'AUTH_TOKEN_MISSING' }, null);
    emitDiagnostic({
      category: classified.code,
      httpStatus: null,
      backendCode: classified.backendCode,
      attempt: 1,
    });
    return {
      allowed: false,
      role: null,
      error: classified.message,
      code: classified.code,
      httpStatus: null,
      backendCode: classified.backendCode,
      retryable: classified.retryable,
    };
  }

  const fetchImpl = resolveFetchImpl(args.fetchImpl);
  const timeoutMs = args.timeoutMs ?? ROLE_CHECK_TIMEOUT_MS;
  const refreshToken = args.refreshToken;
  const isDefaultBrowserRuntime =
    args.fetchImpl === undefined &&
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string' &&
    window.location.origin.startsWith('http');
  const maxTransientRetries =
    typeof args.maxTransientRetries === 'number'
      ? Math.max(0, Math.min(3, Math.trunc(args.maxTransientRetries)))
      : isDefaultBrowserRuntime
        ? 2
        : 0;
  const retryDelayMs =
    typeof args.retryDelayMs === 'number'
      ? Math.max(0, Math.min(2_000, Math.trunc(args.retryDelayMs)))
      : isDefaultBrowserRuntime
        ? 350
        : 10;
  const sameOriginFallbackPath =
    args.sameOriginFallbackPath !== undefined
      ? args.sameOriginFallbackPath
      : isDefaultBrowserRuntime
        ? '/api/auth/role'
        : null;

  let refreshedTokenOnce = false;
  let transientRetriesUsed = 0;

  for (let attempt = 1; attempt <= 2 + maxTransientRetries; attempt += 1) {
    const rpcRes = await invokeRoleRpcDirect({
      supabaseUrl,
      publishableKey,
      idToken: token,
      rpcName: 'rd_get_current_firebase_role',
      fetchImpl,
      timeoutMs,
    });

    if (rpcRes.ok) {
      if (
        rpcRes.data &&
        typeof rpcRes.data === 'object' &&
        (rpcRes.data as Record<string, unknown>).active === false
      ) {
        return {
          allowed: false,
          role: null,
          error: INACTIVE_ACCOUNT_MESSAGE,
          code: 'ACCOUNT_INACTIVE',
          httpStatus: 200,
          backendCode: 'ACCOUNT_INACTIVE',
          retryable: false,
        };
      }

      const role = parseVerifiedAccountRole(rpcRes.data);
      if (!role) {
        if (sameOriginFallbackPath) {
          const controller = new AbortController();
          const probeTimer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 6_000));
          try {
            const edgeRes = await fetchImpl(sameOriginFallbackPath, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: '{}',
              signal: controller.signal,
            });
            const ct = (edgeRes.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('application/json')) {
              const edgePayload = (await edgeRes.json().catch(() => null)) as Record<string, unknown> | null;
              const edgeCodeRaw =
                typeof edgePayload?.code === 'string' ? edgePayload.code.trim().toUpperCase() : '';
              if (edgeCodeRaw === 'DEPLOYMENT_INVALIDATED') {
                return {
                  allowed: false,
                  role: null,
                  error: DEPLOYMENT_INVALIDATED_AUTH_MESSAGE,
                  code: 'DEPLOYMENT_INVALIDATED',
                  httpStatus: edgeRes.status,
                  backendCode: 'DEPLOYMENT_INVALIDATED',
                  retryable: false,
                };
              }
              if (edgeCodeRaw === 'ACCOUNT_INACTIVE') {
                return {
                  allowed: false,
                  role: null,
                  error: INACTIVE_ACCOUNT_MESSAGE,
                  code: 'ACCOUNT_INACTIVE',
                  httpStatus: edgeRes.status,
                  backendCode: 'ACCOUNT_INACTIVE',
                  retryable: false,
                };
              }
            }
          } catch {
            // Fall through cleanly to default fail-closed authorization rejection.
          } finally {
            clearTimeout(probeTimer);
          }
        }
        return {
          allowed: false,
          role: null,
          error: UNAUTHORIZED_ACCOUNT_MESSAGE,
          code: 'ACCOUNT_NOT_AUTHORIZED',
          httpStatus: 200,
          backendCode: null,
          retryable: false,
        };
      }

      return {
        allowed: true,
        role,
        error: null,
        httpStatus: 200,
        backendCode: null,
        retryable: false,
      };
    }

    const classified = classifyRoleVerificationError(rpcRes.error, rpcRes.httpStatus);
    emitDiagnostic({
      rpc: 'rd_get_current_firebase_role',
      category: classified.code,
      httpStatus: classified.httpStatus,
      backendCode: classified.backendCode,
      attempt,
    });

    // If `rd_get_current_firebase_role()` itself returned 42501 (e.g. missing
    // GRANT EXECUTE on that function in live DB), fall back to the two other
    // authoritative allowlist-backed boolean RPCs. Still strictly fail-closed:
    // never defaults to staff/admin unless the database explicitly returns true.
    if (classified.code === 'PERMISSION_DENIED') {
      const adminCheck = await invokeRoleRpcDirect({
        supabaseUrl,
        publishableKey,
        idToken: token,
        rpcName: 'is_rd_firebase_admin',
        fetchImpl,
        timeoutMs,
      });

      if (adminCheck.ok) {
        if (adminCheck.data === true) {
          return {
            allowed: true,
            role: 'admin',
            error: null,
            httpStatus: 200,
            backendCode: null,
            retryable: false,
          };
        }
        if (adminCheck.data === false) {
          const staffCheck = await invokeRoleRpcDirect({
            supabaseUrl,
            publishableKey,
            idToken: token,
            rpcName: 'is_rd_firebase_staff',
            fetchImpl,
            timeoutMs,
          });
          if (staffCheck.ok) {
            if (staffCheck.data === true) {
              return {
                allowed: true,
                role: 'staff',
                error: null,
                httpStatus: 200,
                backendCode: null,
                retryable: false,
              };
            }
            if (staffCheck.data === false) {
              return {
                allowed: false,
                role: null,
                error: UNAUTHORIZED_ACCOUNT_MESSAGE,
                code: 'ACCOUNT_NOT_AUTHORIZED',
                httpStatus: 200,
                backendCode: null,
                retryable: false,
              };
            }
          } else {
            const staffErr = classifyRoleVerificationError(staffCheck.error, staffCheck.httpStatus);
            emitDiagnostic({
              rpc: 'is_rd_firebase_staff',
              category: staffErr.code,
              httpStatus: staffErr.httpStatus,
              backendCode: staffErr.backendCode,
              attempt: 1,
            });
          }
        }
      } else {
        const adminErr = classifyRoleVerificationError(adminCheck.error, adminCheck.httpStatus);
        emitDiagnostic({
          rpc: 'is_rd_firebase_admin',
          category: adminErr.code,
          httpStatus: adminErr.httpStatus,
          backendCode: adminErr.backendCode,
          attempt: 1,
        });
      }
    }

    const canRetryWithFreshToken =
      !refreshedTokenOnce &&
      classified.code === 'TOKEN_INVALID_OR_EXPIRED' &&
      classified.retryable &&
      typeof refreshToken === 'function';

    if (canRetryWithFreshToken) {
      refreshedTokenOnce = true;
      const refreshed = ((await refreshToken().catch(() => null)) || '').trim();
      if (refreshed && refreshed !== token) {
        token = refreshed;
        continue;
      }
    }

    const canRetryTransientNetwork =
      transientRetriesUsed < maxTransientRetries &&
      (classified.code === 'NETWORK_ERROR' || classified.code === 'SERVER_UNAVAILABLE') &&
      classified.retryable;

    if (canRetryTransientNetwork) {
      transientRetriesUsed += 1;
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * transientRetriesUsed));
      }
      continue;
    }

    if (
      sameOriginFallbackPath &&
      (classified.code === 'NETWORK_ERROR' || classified.code === 'SERVER_UNAVAILABLE')
    ) {
      const controller = new AbortController();
      const fallbackTimer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 8_000));
      try {
        const edgeRes = await fetchImpl(sameOriginFallbackPath, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: '{}',
          signal: controller.signal,
        });
        const contentType = edgeRes.headers.get('content-type') || '';
        if (contentType.toLowerCase().includes('application/json')) {
          const edgePayload = (await edgeRes.json().catch(() => null)) as Record<string, unknown> | null;
          if (edgeRes.ok && edgePayload?.allowed === true) {
            const role = parseVerifiedAccountRole(edgePayload.role);
            if (role) {
              return {
                allowed: true,
                role,
                error: null,
                httpStatus: 200,
                backendCode: 'EDGE_ROLE_FALLBACK',
                retryable: false,
              };
            }
          }
          if (edgePayload?.code === 'ACCOUNT_NOT_AUTHORIZED') {
            return {
              allowed: false,
              role: null,
              error: UNAUTHORIZED_ACCOUNT_MESSAGE,
              code: 'ACCOUNT_NOT_AUTHORIZED',
              httpStatus: edgeRes.status,
              backendCode: 'ACCOUNT_NOT_AUTHORIZED',
              retryable: false,
            };
          }
          if (edgePayload?.code === 'ACCOUNT_INACTIVE') {
            return {
              allowed: false,
              role: null,
              error: INACTIVE_ACCOUNT_MESSAGE,
              code: 'ACCOUNT_INACTIVE',
              httpStatus: edgeRes.status,
              backendCode: 'ACCOUNT_INACTIVE',
              retryable: false,
            };
          }
          const edgeCodeRaw = typeof edgePayload?.code === 'string' ? edgePayload.code : null;
          const edgeClassified = classifyRoleVerificationError(
            {
              code: String(edgePayload?.backendCode || edgeCodeRaw || `HTTP_${edgeRes.status}`),
              message: String(edgePayload?.error || ''),
            },
            edgeRes.status,
          );
          emitDiagnostic({
            rpc: 'rd_get_current_firebase_role',
            category: edgeClassified.code,
            httpStatus: edgeRes.status,
            backendCode: edgeClassified.backendCode ?? edgeCodeRaw,
            attempt,
          });
          return {
            allowed: false,
            role: null,
            error: edgeClassified.message,
            code: edgeClassified.code,
            httpStatus: edgeRes.status,
            backendCode: edgeClassified.backendCode,
            retryable: edgeClassified.retryable,
          };
        }

        const nonJsonBackendCode =
          edgeRes.status === 404 || edgeRes.status === 405
            ? `EDGE_ENDPOINT_NOT_ROUTED_HTTP_${edgeRes.status}`
            : `EDGE_NON_JSON_HTTP_${edgeRes.status}`;
        if (edgeRes.status === 404 || edgeRes.status === 405) {
          emitDiagnostic({
            rpc: 'rd_get_current_firebase_role',
            category: 'SCHEMA_OR_RPC_MISSING',
            httpStatus: edgeRes.status,
            backendCode: nonJsonBackendCode,
            attempt,
          });
          return {
            allowed: false,
            role: null,
            error: `Direct staff permission verification was unavailable and the same-origin fallback endpoint (/api/auth/role) is missing or not routed (HTTP ${edgeRes.status}). Contact an administrator.`,
            code: 'SCHEMA_OR_RPC_MISSING',
            httpStatus: edgeRes.status,
            backendCode: nonJsonBackendCode,
            retryable: false,
          };
        }
        if (edgeRes.status >= 500) {
          const is500 = edgeRes.status === 500;
          emitDiagnostic({
            rpc: 'rd_get_current_firebase_role',
            category: 'SERVER_UNAVAILABLE',
            httpStatus: edgeRes.status,
            backendCode: nonJsonBackendCode,
            attempt,
          });
          return {
            allowed: false,
            role: null,
            error: is500
              ? 'Direct staff permission verification was unreachable and the same-origin fallback (/api/auth/role) returned a server error (HTTP 500). Contact an administrator.'
              : `Direct staff permission verification was unreachable and the same-origin fallback (/api/auth/role) returned HTTP ${edgeRes.status}. Please try again shortly.`,
            code: 'SERVER_UNAVAILABLE',
            httpStatus: edgeRes.status,
            backendCode: nonJsonBackendCode,
            retryable: !is500,
          };
        }
        const edgeHttpClassified = classifyRoleVerificationError(
          { code: nonJsonBackendCode, message: `HTTP ${edgeRes.status}` },
          edgeRes.status,
        );
        emitDiagnostic({
          rpc: 'rd_get_current_firebase_role',
          category: edgeHttpClassified.code,
          httpStatus: edgeRes.status,
          backendCode: nonJsonBackendCode,
          attempt,
        });
        return {
          allowed: false,
          role: null,
          error: edgeHttpClassified.message,
          code: edgeHttpClassified.code,
          httpStatus: edgeRes.status,
          backendCode: nonJsonBackendCode,
          retryable: edgeHttpClassified.retryable,
        };
      } catch {
        emitDiagnostic({
          rpc: 'rd_get_current_firebase_role',
          category: 'NETWORK_ERROR',
          httpStatus: 0,
          backendCode: 'EDGE_FALLBACK_NETWORK_ERROR',
          attempt,
        });
        return {
          allowed: false,
          role: null,
          error: classified.message,
          code: 'NETWORK_ERROR',
          httpStatus: 0,
          backendCode: 'EDGE_FALLBACK_NETWORK_ERROR',
          retryable: true,
        };
      } finally {
        clearTimeout(fallbackTimer);
      }
    }

    return {
      allowed: false,
      role: null,
      error: classified.message,
      code: classified.code,
      httpStatus: classified.httpStatus,
      backendCode: classified.backendCode,
      retryable: classified.retryable,
    };
  }

  return {
    allowed: false,
    role: null,
    error: ROLE_CHECK_FAILED_MESSAGE,
    code: 'ROLE_CHECK_FAILED',
    httpStatus: null,
    backendCode: null,
    retryable: true,
  };
}

