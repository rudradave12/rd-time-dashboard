import type { StaffAccessPermissions } from '@rd-dashboard/shared';

export interface DevAuthFixture {
  readonly uid: string;
  readonly role: 'admin' | 'staff' | null;
  readonly email?: string;
  readonly token?: string;
  readonly unknownUid?: boolean;
  readonly permissions?: StaffAccessPermissions;
  readonly deviceConflict?: {
    readonly activeDeviceLabel: string;
    readonly lastActiveAtIso: string;
  } | null;
}

export const DEV_AUTH_FIXTURE_STORAGE_KEY = 'rd_dev_auth_fixture_v1';

export function getActiveDevAuthFixture(): DevAuthFixture | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(DEV_AUTH_FIXTURE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const uid = typeof parsed.uid === 'string' ? parsed.uid.trim() : '';
    if (!uid) return null;
    const rawRole = typeof parsed.role === 'string' ? parsed.role.trim().toLowerCase() : null;
    const role = rawRole === 'admin' || rawRole === 'staff' ? rawRole : null;
    const conflictRaw =
      parsed.deviceConflict && typeof parsed.deviceConflict === 'object'
        ? (parsed.deviceConflict as Record<string, unknown>)
        : null;
    const deviceConflict = conflictRaw
      ? {
          activeDeviceLabel:
            typeof conflictRaw.activeDeviceLabel === 'string'
              ? conflictRaw.activeDeviceLabel
              : 'Counter Desk Chrome',
          lastActiveAtIso:
            typeof conflictRaw.lastActiveAtIso === 'string'
              ? conflictRaw.lastActiveAtIso
              : new Date().toISOString(),
        }
      : null;

    return {
      uid,
      role,
      email: typeof parsed.email === 'string' ? parsed.email : `${role || 'unknown'}@rdgamezone.local`,
      token: typeof parsed.token === 'string' ? parsed.token : `dev-fixture-jwt-${uid}`,
      unknownUid: Boolean(parsed.unknownUid),
      permissions:
        parsed.permissions && typeof parsed.permissions === 'object'
          ? (parsed.permissions as StaffAccessPermissions)
          : undefined,
      deviceConflict,
    };
  } catch {
    return null;
  }
}

export function clearDevAuthFixtureConflict(): void {
  if (!import.meta.env.DEV || typeof window === 'undefined') return;
  try {
    const active = getActiveDevAuthFixture();
    if (!active) return;
    window.sessionStorage.setItem(
      DEV_AUTH_FIXTURE_STORAGE_KEY,
      JSON.stringify({ ...active, deviceConflict: null }),
    );
  } catch {
    // ignore storage failures
  }
}

export function clearDevAuthFixture(): void {
  if (!import.meta.env.DEV || typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(DEV_AUTH_FIXTURE_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}
