import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
  type DeploymentSessionStateSnapshot,
  type ManagedStaffAccountRecord,
  type StaffAccessPermissions,
  type StaffAccessProfile,
  type StaffOperationalModeKey,
  type StaffOperationalPageKey,
} from '@rd-dashboard/shared';
import { getFirebaseIdToken } from './firebase.ts';
import { supabase } from './supabase.ts';
import {
  DEPLOYMENT_INVALIDATED_MESSAGE,
  sanitizeStaffPermissions,
} from '../utils/staffAccessModel.ts';
import { notifyDeploymentInvalidatedFromResponse } from './sessionCacheCleaner.ts';

export interface StaffAccessListResult {
  readonly accounts: readonly ManagedStaffAccountRecord[];
  readonly deploymentSessionState: DeploymentSessionStateSnapshot | null;
}

export interface CreateStaffAccountInput {
  readonly email: string;
  readonly password: string;
  readonly displayName: string;
  readonly allowedModes: readonly StaffOperationalModeKey[];
  readonly allowedPages: readonly StaffOperationalPageKey[];
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

function normalizeManagedAccount(raw: unknown): ManagedStaffAccountRecord | null {
  const row = asRecord(raw);
  const firebaseUid = typeof row.firebaseUid === 'string' ? row.firebaseUid.trim() : '';
  if (!firebaseUid) return null;
  const accountRole = row.accountRole === 'admin' ? 'admin' : 'staff';
  const perms =
    accountRole === 'admin'
      ? FULL_ADMIN_STAFF_PERMISSIONS
      : sanitizeStaffPermissions({
          allowedModes: row.allowedModes,
          allowedPages: row.allowedPages,
        });

  return {
    firebaseUid,
    accountRole,
    active: row.active !== false,
    displayName: typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim() : null,
    email: typeof row.email === 'string' && row.email.trim() ? row.email.trim() : null,
    notes: typeof row.notes === 'string' && row.notes.trim() ? row.notes.trim() : null,
    allowedModes: perms.allowedModes,
    allowedPages: perms.allowedPages,
    createdAtIso: typeof row.createdAtIso === 'string' ? row.createdAtIso : '',
    updatedAtIso: typeof row.updatedAtIso === 'string' ? row.updatedAtIso : '',
    updatedBy: typeof row.updatedBy === 'string' && row.updatedBy.trim() ? row.updatedBy.trim() : null,
    activeSessionDeviceLabel:
      typeof row.activeSessionDeviceLabel === 'string' && row.activeSessionDeviceLabel.trim()
        ? row.activeSessionDeviceLabel.trim()
        : null,
    activeSessionLastActiveAtIso:
      typeof row.activeSessionLastActiveAtIso === 'string' ? row.activeSessionLastActiveAtIso : null,
    activeSessionExpiresAtIso:
      typeof row.activeSessionExpiresAtIso === 'string' ? row.activeSessionExpiresAtIso : null,
  };
}

export async function fetchCurrentStaffAccessProfile(): Promise<StaffAccessProfile | null> {
  const { data, error } = await supabase.rpc('rd_get_current_staff_access');
  if (error) {
    const code = String((error as { code?: unknown }).code || '').toUpperCase();
    const msg = String(error.message || '');
    if (code === 'DEPLOYMENT_INVALIDATED' || /new application version has been deployed/i.test(msg)) {
      notifyDeploymentInvalidatedFromResponse(DEPLOYMENT_INVALIDATED_MESSAGE);
    }
    throw new Error(error.message || 'Unable to verify staff operational permissions.');
  }

  const row = asRecord(data);
  const role = row.role === 'admin' ? 'admin' : row.role === 'staff' ? 'staff' : null;
  if (!role) return null;

  const perms =
    role === 'admin'
      ? FULL_ADMIN_STAFF_PERMISSIONS
      : sanitizeStaffPermissions({
          allowedModes: row.allowedModes,
          allowedPages: row.allowedPages,
        });

  return {
    firebaseUid: typeof row.firebaseUid === 'string' ? row.firebaseUid : '',
    role,
    isAdmin: role === 'admin',
    displayName: typeof row.displayName === 'string' ? row.displayName : null,
    email: typeof row.email === 'string' ? row.email : null,
    allowedModes: perms.allowedModes,
    allowedPages: perms.allowedPages,
    updatedAtIso: typeof row.updatedAtIso === 'string' ? row.updatedAtIso : null,
    globalDeploymentGeneration: Number(row.globalDeploymentGeneration) || 0,
    globalMinAuthTimeEpoch: Number(row.globalMinAuthTimeEpoch) || 0,
  };
}

export async function fetchAdminStaffAccessList(): Promise<StaffAccessListResult> {
  const { data, error } = await supabase.rpc('rd_admin_list_staff_access');
  if (error) {
    throw new Error(error.message || 'Failed to load staff access accounts.');
  }
  const obj = asRecord(data);
  const rawAccounts = Array.isArray(obj.accounts) ? obj.accounts : [];
  const accounts = rawAccounts
    .map(normalizeManagedAccount)
    .filter((item): item is ManagedStaffAccountRecord => item !== null);
  const dep = asRecord(obj.deploymentSessionState);

  return {
    accounts,
    deploymentSessionState:
      Object.keys(dep).length > 0
        ? {
            generation: Number(dep.generation) || 0,
            minAuthTimeEpoch: Number(dep.minAuthTimeEpoch) || 0,
            lastReleaseId: typeof dep.lastReleaseId === 'string' ? dep.lastReleaseId : null,
            invalidatedAtIso: typeof dep.invalidatedAtIso === 'string' ? dep.invalidatedAtIso : null,
          }
        : null,
  };
}

export async function saveAdminStaffPermissions(params: {
  readonly firebaseUid: string;
  readonly allowedModes: readonly StaffOperationalModeKey[];
  readonly allowedPages: readonly StaffOperationalPageKey[];
  readonly displayName?: string | null;
  readonly active?: boolean;
}): Promise<ManagedStaffAccountRecord> {
  const sanitized = sanitizeStaffPermissions(params);
  const { data, error } = await supabase.rpc('rd_admin_save_staff_permissions', {
    p_firebase_uid: params.firebaseUid,
    p_allowed_modes: [...sanitized.allowedModes],
    p_allowed_pages: [...sanitized.allowedPages],
    p_display_name: params.displayName ?? null,
    p_active: typeof params.active === 'boolean' ? params.active : null,
  });

  if (error) {
    throw new Error(error.message || 'Failed to save staff permissions.');
  }

  const normalized = normalizeManagedAccount(data);
  if (!normalized) {
    throw new Error('Server returned an invalid staff permission payload.');
  }
  return normalized;
}

export async function createAdminManagedStaffAccount(
  input: CreateStaffAccountInput,
): Promise<{
  readonly account: ManagedStaffAccountRecord;
  readonly createdNewFirebaseUser: boolean;
}> {
  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    throw new Error('Your Admin session has expired. Please sign in again.');
  }

  const sanitized: StaffAccessPermissions = sanitizeStaffPermissions(
    {
      allowedModes: input.allowedModes,
      allowedPages: input.allowedPages,
    },
    DEFAULT_NEW_STAFF_PERMISSIONS,
  );

  const response = await fetch('/api/admin/staff-access', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      email: input.email.trim(),
      password: input.password,
      displayName: input.displayName.trim(),
      allowedModes: [...sanitized.allowedModes],
      allowedPages: [...sanitized.allowedPages],
    }),
  });

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload?.ok) {
    if (payload?.code === 'DEPLOYMENT_INVALIDATED') {
      notifyDeploymentInvalidatedFromResponse(
        typeof payload.error === 'string' ? payload.error : DEPLOYMENT_INVALIDATED_MESSAGE,
      );
    }
    throw new Error(
      typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error
        : `Failed to register staff account (HTTP ${response.status}).`,
    );
  }

  const account = normalizeManagedAccount(payload.account);
  if (!account) {
    throw new Error('Staff account creation completed without a valid account record.');
  }

  return {
    account,
    createdNewFirebaseUser: payload.createdNewFirebaseUser === true,
  };
}
