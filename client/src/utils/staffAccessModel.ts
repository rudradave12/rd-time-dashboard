import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  EMPTY_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
  STAFF_OPERATIONAL_MODE_KEYS,
  STAFF_OPERATIONAL_PAGE_KEYS,
  type StaffAccessPermissions,
  type StaffAccountRole,
  type StaffOperationalModeKey,
  type StaffOperationalPageKey,
} from '@rd-dashboard/shared';

export const NO_PERMISSION_LABEL = 'No Permission';
export const DEPLOYMENT_INVALIDATED_MESSAGE =
  'A new application version has been deployed. Please sign in again to continue.';

const ALLOWED_MODE_SET = new Set<string>(STAFF_OPERATIONAL_MODE_KEYS);
const ALLOWED_PAGE_SET = new Set<string>(STAFF_OPERATIONAL_PAGE_KEYS);

export function isStaffOperationalModeKey(value: unknown): value is StaffOperationalModeKey {
  return typeof value === 'string' && ALLOWED_MODE_SET.has(value);
}

export function isStaffOperationalPageKey(value: unknown): value is StaffOperationalPageKey {
  return typeof value === 'string' && ALLOWED_PAGE_SET.has(value);
}

export function sanitizeStaffPermissions(
  input: {
    readonly allowedModes?: unknown;
    readonly allowedPages?: unknown;
  } | null | undefined,
  fallback: StaffAccessPermissions = EMPTY_STAFF_PERMISSIONS,
): StaffAccessPermissions {
  if (!input || typeof input !== 'object') {
    return fallback;
  }

  const rawModes = Array.isArray(input.allowedModes) ? input.allowedModes : null;
  const rawPages = Array.isArray(input.allowedPages) ? input.allowedPages : null;

  if (!rawModes && !rawPages) {
    return fallback;
  }

  const modes: StaffOperationalModeKey[] = [];
  if (rawModes) {
    for (const entry of rawModes) {
      if (isStaffOperationalModeKey(entry) && !modes.includes(entry)) {
        modes.push(entry);
      }
    }
  }

  const pages: StaffOperationalPageKey[] = [];
  if (rawPages) {
    for (const entry of rawPages) {
      if (isStaffOperationalPageKey(entry) && !pages.includes(entry)) {
        pages.push(entry);
      }
    }
  }

  return {
    allowedModes: modes,
    allowedPages: pages,
  };
}

export function getEffectivePermissionsForRole(
  role: StaffAccountRole | null,
  permissions?: StaffAccessPermissions | null,
): StaffAccessPermissions {
  if (role === 'admin') {
    return FULL_ADMIN_STAFF_PERMISSIONS;
  }
  if (role === 'staff') {
    return permissions ? sanitizeStaffPermissions(permissions, EMPTY_STAFF_PERMISSIONS) : DEFAULT_NEW_STAFF_PERMISSIONS;
  }
  return EMPTY_STAFF_PERMISSIONS;
}

export function hasOperationalModeAccess(
  role: StaffAccountRole | null,
  permissions: StaffAccessPermissions | null | undefined,
  mode: StaffOperationalModeKey,
): boolean {
  if (role === 'admin') return true;
  if (role !== 'staff') return false;
  if (!permissions) return false;
  return permissions.allowedModes.includes(mode);
}

export function hasOperationalPageAccess(
  role: StaffAccountRole | null,
  permissions: StaffAccessPermissions | null | undefined,
  page: StaffOperationalPageKey,
): boolean {
  if (role === 'admin') return true;
  if (role !== 'staff') return false;
  if (!permissions) return false;
  return permissions.allowedPages.includes(page);
}

export function extractRestrictedPermissionKeys(
  rawModes: readonly string[],
  rawPages: readonly string[],
): { readonly rejectedModes: string[]; readonly rejectedPages: string[] } {
  return {
    rejectedModes: rawModes.filter((item) => !ALLOWED_MODE_SET.has(item)),
    rejectedPages: rawPages.filter((item) => !ALLOWED_PAGE_SET.has(item)),
  };
}
