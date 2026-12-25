export type VerifiedAccountRole = 'admin' | 'staff';

export const UNAUTHORIZED_ACCOUNT_MESSAGE =
  'This account is not approved for RD Game Zone dashboard access. Contact an administrator.';

export const ROLE_CHECK_FAILED_MESSAGE =
  'Could not verify your account role with the server. Please try again.';

export interface RoleResolutionResult {
  readonly allowed: boolean;
  readonly role: VerifiedAccountRole | null;
  readonly error: string | null;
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
