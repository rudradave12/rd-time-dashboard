import { createContext, useContext } from 'react';
import {
  EMPTY_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
  type StaffAccessPermissions,
  type StaffOperationalModeKey,
  type StaffOperationalPageKey,
} from '@rd-dashboard/shared';
import { getFirebaseIdToken } from './firebase.ts';
import {
  hasOperationalModeAccess,
  hasOperationalPageAccess,
} from '../utils/staffAccessModel.ts';
import {
  getSupabasePublishableKey,
  getSupabaseUrl,
  isSupabaseConfigured,
  supabase,
} from './supabase.ts';
import {
  classifyRoleVerificationError,
  getVerifiedRoleLabel,
  INACTIVE_ACCOUNT_MESSAGE,
  parseVerifiedAccountRole,
  resolveVerifiedAccountRoleFromRpc,
  ROLE_CHECK_FAILED_MESSAGE,
  ROLE_CHECK_TIMEOUT_MS,
  UNAUTHORIZED_ACCOUNT_MESSAGE,
  type RoleResolutionResult,
  type RoleVerificationErrorCode,
  type VerifiedAccountRole,
} from './staffRoleModel.ts';

export {
  getVerifiedRoleLabel,
  INACTIVE_ACCOUNT_MESSAGE,
  parseVerifiedAccountRole,
  ROLE_CHECK_FAILED_MESSAGE,
  UNAUTHORIZED_ACCOUNT_MESSAGE,
  type RoleResolutionResult,
  type RoleVerificationErrorCode,
  type VerifiedAccountRole,
};

export interface ResolveRoleOptions {
  /** Verified Firebase ID token to forward explicitly (prevents currentUser race). */
  readonly idToken?: string | null;
  /** Optional force-refresh callback used for at most one retry on expired/skewed tokens. */
  readonly refreshToken?: () => Promise<string | null>;
  /** Optional fetch override for isolated unit testing. */
  readonly fetchImpl?: typeof fetch;
  /** Optional Supabase config override for isolated unit testing. */
  readonly supabaseUrl?: string;
  readonly publishableKey?: string;
  /** Request timeout in milliseconds (defaults to 12s). */
  readonly timeoutMs?: number;
}

/**
 * Calls `public.rd_get_current_firebase_role()` with an explicit verified
 * Firebase ID token in the `Authorization: Bearer` header. Sends zero
 * caller-supplied UID or role arguments, never logs tokens or credentials, and
 * retries at most once with a force-refreshed token on token expiry/clock skew.
 */
export async function resolveVerifiedFirebaseAccountRole(
  options: ResolveRoleOptions = {},
): Promise<RoleResolutionResult> {
  const supabaseUrl = (options.supabaseUrl ?? getSupabaseUrl())
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const publishableKey = (options.publishableKey ?? getSupabasePublishableKey()).trim();
  const hasExplicitConfig = Boolean(options.supabaseUrl && options.publishableKey);

  if (!hasExplicitConfig && !isSupabaseConfigured()) {
    // Preserve DEV RPC fixture path when running locally without Supabase env.
    if (import.meta.env.DEV) {
      try {
        const { data, error } = await supabase.rpc('rd_get_current_firebase_role');
        if (error) {
          const classified = classifyRoleVerificationError(error);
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
        const devRole = parseVerifiedAccountRole(data);
        if (!devRole) {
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
        return { allowed: true, role: devRole, error: null };
      } catch (err) {
        const classified = classifyRoleVerificationError(err);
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
    }

    return {
      allowed: false,
      role: null,
      error: 'Cloud role verification is unavailable because Supabase configuration is missing.',
      code: 'CONFIG_MISSING',
      httpStatus: null,
      backendCode: 'SUPABASE_NOT_CONFIGURED',
      retryable: false,
    };
  }

  const token =
    typeof options.idToken === 'string' && options.idToken.trim()
      ? options.idToken.trim()
      : options.idToken === undefined
        ? ((await getFirebaseIdToken(false)) || '').trim()
        : '';

  return resolveVerifiedAccountRoleFromRpc({
    supabaseUrl,
    publishableKey,
    idToken: token,
    refreshToken: options.refreshToken,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs ?? ROLE_CHECK_TIMEOUT_MS,
  });
}

export interface StaffAuthRoleContextValue {
  readonly role: VerifiedAccountRole | null;
  readonly isAdmin: boolean;
  readonly isStaff: boolean;
  readonly roleLabel: string;
  readonly permissions: StaffAccessPermissions;
  readonly hasModePermission: (mode: StaffOperationalModeKey) => boolean;
  readonly hasPagePermission: (page: StaffOperationalPageKey) => boolean;
  readonly globalDeploymentGeneration?: number;
  readonly forceDeploymentLogout?: (message?: string) => Promise<void>;
}

const defaultRoleContext: StaffAuthRoleContextValue = {
  role: null,
  isAdmin: false,
  isStaff: false,
  roleLabel: 'Unauthorized',
  permissions: EMPTY_STAFF_PERMISSIONS,
  hasModePermission: () => false,
  hasPagePermission: () => false,
  globalDeploymentGeneration: 0,
};

export function createStaffAuthRoleContextValue(params: {
  readonly role: VerifiedAccountRole | null;
  readonly roleLabel: string;
  readonly permissions?: StaffAccessPermissions | null;
  readonly globalDeploymentGeneration?: number;
  readonly forceDeploymentLogout?: (message?: string) => Promise<void>;
}): StaffAuthRoleContextValue {
  const isAdmin = params.role === 'admin';
  const isStaff = params.role === 'staff';
  const effectivePermissions: StaffAccessPermissions = isAdmin
    ? FULL_ADMIN_STAFF_PERMISSIONS
    : isStaff
      ? (params.permissions ?? EMPTY_STAFF_PERMISSIONS)
      : EMPTY_STAFF_PERMISSIONS;

  return {
    role: params.role,
    isAdmin,
    isStaff,
    roleLabel: params.roleLabel,
    permissions: effectivePermissions,
    hasModePermission: (mode) => hasOperationalModeAccess(params.role, effectivePermissions, mode),
    hasPagePermission: (page) => hasOperationalPageAccess(params.role, effectivePermissions, page),
    globalDeploymentGeneration: params.globalDeploymentGeneration ?? 0,
    forceDeploymentLogout: params.forceDeploymentLogout,
  };
}

export const StaffAuthRoleContext = createContext<StaffAuthRoleContextValue>(defaultRoleContext);

export function useVerifiedAccountRole(): StaffAuthRoleContextValue {
  return useContext(StaffAuthRoleContext);
}
