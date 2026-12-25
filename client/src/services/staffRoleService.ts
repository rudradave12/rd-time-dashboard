import { createContext, useContext } from 'react';
import { isSupabaseConfigured, supabase } from './supabase.ts';
import {
  getVerifiedRoleLabel,
  parseVerifiedAccountRole,
  ROLE_CHECK_FAILED_MESSAGE,
  UNAUTHORIZED_ACCOUNT_MESSAGE,
  type RoleResolutionResult,
  type VerifiedAccountRole,
} from './staffRoleModel.ts';

export {
  getVerifiedRoleLabel,
  parseVerifiedAccountRole,
  ROLE_CHECK_FAILED_MESSAGE,
  UNAUTHORIZED_ACCOUNT_MESSAGE,
  type RoleResolutionResult,
  type VerifiedAccountRole,
};

/**
 * Calls `public.rd_get_current_firebase_role()` via the Firebase-authenticated
 * Supabase client. Sends zero caller-supplied UID or role arguments.
 */
export async function resolveVerifiedFirebaseAccountRole(): Promise<RoleResolutionResult> {
  if (!isSupabaseConfigured()) {
    return {
      allowed: false,
      role: null,
      error: 'Cloud role verification is unavailable because Supabase configuration is missing.',
    };
  }

  try {
    const { data, error } = await supabase.rpc('rd_get_current_firebase_role');
    if (error) {
      return {
        allowed: false,
        role: null,
        error: ROLE_CHECK_FAILED_MESSAGE,
      };
    }

    const role = parseVerifiedAccountRole(data);
    if (!role) {
      return {
        allowed: false,
        role: null,
        error: UNAUTHORIZED_ACCOUNT_MESSAGE,
      };
    }

    return {
      allowed: true,
      role,
      error: null,
    };
  } catch {
    return {
      allowed: false,
      role: null,
      error: ROLE_CHECK_FAILED_MESSAGE,
    };
  }
}

export interface StaffAuthRoleContextValue {
  readonly role: VerifiedAccountRole | null;
  readonly isAdmin: boolean;
  readonly isStaff: boolean;
  readonly roleLabel: string;
}

const defaultRoleContext: StaffAuthRoleContextValue = {
  role: null,
  isAdmin: false,
  isStaff: false,
  roleLabel: 'Unauthorized',
};

export const StaffAuthRoleContext = createContext<StaffAuthRoleContextValue>(defaultRoleContext);

export function useVerifiedAccountRole(): StaffAuthRoleContextValue {
  return useContext(StaffAuthRoleContext);
}
