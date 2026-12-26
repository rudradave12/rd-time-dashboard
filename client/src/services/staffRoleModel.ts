export type VerifiedAccountRole = 'admin' | 'staff';

export type RoleVerificationErrorCode =
  | 'CONFIG_MISSING'
  | 'AUTH_TOKEN_MISSING'
  | 'TOKEN_INVALID_OR_EXPIRED'
  | 'PERMISSION_DENIED'
  | 'SCHEMA_OR_RPC_MISSING'
  | 'ACCOUNT_NOT_AUTHORIZED'
  | 'ACCOUNT_INACTIVE'
  | 'SERVER_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'ROLE_CHECK_FAILED';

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

  if (
    rawCode === 'PGRST303' ||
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

  if (
    rawCode === 'PGRST202' ||
    rawCode === '42883' ||
    rawCode === '42P01' ||
    rawCode === '42703' ||
    rawMessage.includes('could not find the function') ||
    rawMessage.includes('does not exist')
  ) {
    return {
      code: 'SCHEMA_OR_RPC_MISSING',
      message: 'Account role verification is temporarily unavailable due to a server configuration issue. Contact an administrator.',
      backendCode: rawCode,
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
      message: 'Could not reach the authentication server. Check your internet connection and try again.',
      backendCode: rawCode || 'NETWORK_ERROR',
      httpStatus: status,
      retryable: true,
    };
  }

  if (
    (status !== null && (status === 429 || status >= 500)) ||
    rawCode === 'PGRST000' ||
    rawCode === 'PGRST001' ||
    rawCode === 'PGRST002' ||
    rawCode === 'PGRST003'
  ) {
    return {
      code: 'SERVER_UNAVAILABLE',
      message: 'The authentication server is temporarily unavailable. Please try again in a moment.',
      backendCode: rawCode,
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
  readonly onDiagnostic?: (details: {
    readonly stage: 'role_verification';
    readonly rpc: RoleRpcName;
    readonly category: RoleVerificationErrorCode;
    readonly httpStatus: number | null;
    readonly backendCode: string | null;
    readonly attempt: number;
  }) => void;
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

  try {
    const response = await args.fetchImpl(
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

  const fetchImpl = args.fetchImpl ?? fetch;
  const timeoutMs = args.timeoutMs ?? ROLE_CHECK_TIMEOUT_MS;
  const refreshToken = args.refreshToken;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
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
      attempt === 1 &&
      classified.code === 'TOKEN_INVALID_OR_EXPIRED' &&
      classified.retryable &&
      typeof refreshToken === 'function';

    if (canRetryWithFreshToken) {
      const refreshed = ((await refreshToken().catch(() => null)) || '').trim();
      if (refreshed && refreshed !== token) {
        token = refreshed;
        continue;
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

