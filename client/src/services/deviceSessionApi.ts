import { cryptoRandomHex } from '../utils/cryptoRandom.ts';

export type DeviceSessionCheckOutcome =
  | {
      readonly status: 'CLAIMED' | 'ACTIVE_SAME_DEVICE';
      readonly sessionId: string;
      readonly sessionVersion: number;
      readonly activeDeviceLabel: string;
      readonly lastActiveAtIso: string;
      readonly refreshIdToken?: boolean;
      readonly globalGeneration?: number;
      readonly minAuthTimeEpoch?: number;
    }
  | {
      readonly status: 'CONFLICT';
      readonly activeDeviceLabel: string;
      readonly lastActiveAtIso: string;
      readonly sessionVersion: number;
    }
  | {
      readonly status: 'UNAUTHORIZED';
      readonly reason: string;
      readonly code?: string;
    }
  | {
      readonly status: 'UNAVAILABLE';
      readonly reason: string;
    };

export type DeviceSessionTakeoverOutcome =
  | {
      readonly status: 'ACTIVE';
      readonly sessionId: string;
      readonly sessionVersion: number;
      readonly deviceLabel: string;
      readonly lastActiveAtIso: string;
      readonly revocationAttempted: boolean;
      readonly revocationSucceeded: boolean;
      readonly revocationReason: string;
      readonly reauthRequired?: boolean;
      readonly message?: string;
      readonly globalGeneration?: number;
    }
  | {
      readonly status: 'ERROR';
      readonly error: string;
      readonly code?: string;
    };

export const SESSION_SUPERSEDED_MESSAGE =
  'Your account was signed in on another device. Please sign in again.';

const DEVICE_SESSION_ID_KEY = 'rd_device_session_id';
const DEVICE_SESSION_VERSION_KEY = 'rd_device_session_version';

function createSessionId(): string {
  return `sess_${cryptoRandomHex(16)}`;
}

export function getOrCreateDeviceSessionId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_SESSION_ID_KEY);
    if (existing && existing.length >= 16 && existing.length <= 128) {
      return existing;
    }
    const created = createSessionId();
    localStorage.setItem(DEVICE_SESSION_ID_KEY, created);
    return created;
  } catch {
    return createSessionId();
  }
}

export function getStoredDeviceSessionVersion(): number | null {
  try {
    const raw = localStorage.getItem(DEVICE_SESSION_VERSION_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
  } catch {
    return null;
  }
}

export function setStoredDeviceSessionVersion(version: number | null): void {
  try {
    if (version === null) {
      localStorage.removeItem(DEVICE_SESSION_VERSION_KEY);
    } else {
      localStorage.setItem(DEVICE_SESSION_VERSION_KEY, String(version));
    }
  } catch {
    // ignore storage errors
  }
}

export function clearDeviceSessionState(): void {
  setStoredDeviceSessionVersion(null);
}

export function getCurrentDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Dashboard Device';
  const ua = navigator.userAgent || '';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS X/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Device';
  return `${browser} on ${os}`;
}

export function formatDeviceLastActive(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Recently';
  try {
    return dt.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return dt.toLocaleString();
  }
}

export async function checkOrClaimDeviceSession(
  idToken: string,
): Promise<DeviceSessionCheckOutcome> {
  const sessionId = getOrCreateDeviceSessionId();
  const deviceLabel = getCurrentDeviceLabel();

  try {
    const response = await fetch('/api/auth/session/check', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ sessionId, deviceLabel }),
    });

    if (response.status === 401 || response.status === 403) {
      const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
      return {
        status: 'UNAUTHORIZED',
        reason: payload?.error || payload?.code || `HTTP_${response.status}`,
        ...(payload?.code ? { code: payload.code } : {}),
      };
    }
    if (response.status === 404 || response.status === 503) {
      const payload = await response.json().catch(() => null) as { code?: string; error?: string } | null;
      return { status: 'UNAVAILABLE', reason: payload?.code || `HTTP_${response.status}` };
    }
    if (!response.ok) {
      return { status: 'UNAVAILABLE', reason: `HTTP_${response.status}` };
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { status: 'UNAVAILABLE', reason: 'NON_JSON_RESPONSE' };
    }

    const data = await response.json() as Record<string, unknown>;
    if (data.status === 'CONFLICT') {
      return {
        status: 'CONFLICT',
        activeDeviceLabel: String(data.activeDeviceLabel || 'Another device'),
        lastActiveAtIso: String(data.lastActiveAtIso || new Date().toISOString()),
        sessionVersion: Number(data.sessionVersion) || 1,
      };
    }

    if (data.status === 'CLAIMED' || data.status === 'ACTIVE_SAME_DEVICE') {
      const version = Number(data.sessionVersion) || 1;
      setStoredDeviceSessionVersion(version);
      return {
        status: data.status,
        sessionId: String(data.sessionId || sessionId),
        sessionVersion: version,
        activeDeviceLabel: String(data.activeDeviceLabel || deviceLabel),
        lastActiveAtIso: String(data.lastActiveAtIso || new Date().toISOString()),
        ...(data.refreshIdToken === true ? { refreshIdToken: true } : {}),
        ...(typeof data.globalGeneration === 'number' ? { globalGeneration: data.globalGeneration } : {}),
        ...(typeof data.minAuthTimeEpoch === 'number' ? { minAuthTimeEpoch: data.minAuthTimeEpoch } : {}),
      };
    }

    return { status: 'UNAVAILABLE', reason: 'UNEXPECTED_PAYLOAD' };
  } catch {
    return { status: 'UNAVAILABLE', reason: 'NETWORK_UNAVAILABLE' };
  }
}

export async function takeoverDeviceSession(
  idToken: string,
  idempotencyKey?: string,
): Promise<DeviceSessionTakeoverOutcome> {
  const sessionId = getOrCreateDeviceSessionId();
  const deviceLabel = getCurrentDeviceLabel();
  const effectiveIdempotencyKey =
    idempotencyKey && idempotencyKey.trim().length >= 8
      ? idempotencyKey.trim()
      : `takeover_${sessionId}_${Date.now().toString(36)}`;

  try {
    const response = await fetch('/api/auth/session/takeover', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        'Idempotency-Key': effectiveIdempotencyKey,
      },
      body: JSON.stringify({
        sessionId,
        deviceLabel,
        idempotencyKey: effectiveIdempotencyKey,
      }),
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
      if (response.status === 503 || payload?.code === 'TAKEOVER_UNAVAILABLE') {
        return {
          status: 'ERROR',
          error:
            payload?.error
            || 'Session takeover is temporarily unavailable because previous-device token revocation could not be confirmed.',
        };
      }
      if (response.status === 401 || payload?.code === 'DEPLOYMENT_INVALIDATED') {
        return {
          status: 'ERROR',
          code: payload?.code || 'UNAUTHORIZED',
          error: payload?.error || 'Your session is no longer valid. Please sign in again.',
        };
      }
      return {
        status: 'ERROR',
        error: payload?.error || 'Could not move the active session to this device. Please try again.',
      };
    }

    const data = await response.json() as {
      sessionId?: string;
      sessionVersion?: number;
      deviceLabel?: string;
      lastActiveAtIso?: string;
      reauthRequired?: boolean;
      message?: string;
      revocation?: { attempted?: boolean; revoked?: boolean; reason?: string };
    };
    const version = Number(data.sessionVersion) || 1;
    setStoredDeviceSessionVersion(version);

    return {
      status: 'ACTIVE',
      sessionId: String(data.sessionId || sessionId),
      sessionVersion: version,
      deviceLabel: String(data.deviceLabel || deviceLabel),
      lastActiveAtIso: String(data.lastActiveAtIso || new Date().toISOString()),
      revocationAttempted: Boolean(data.revocation?.attempted),
      revocationSucceeded: Boolean(data.revocation?.revoked),
      revocationReason: String(data.revocation?.reason || 'UNKNOWN'),
      reauthRequired: data.reauthRequired === true,
      message: typeof data.message === 'string' ? data.message : undefined,
    };
  } catch {
    return {
      status: 'ERROR',
      error: 'Network error while switching active device session. Please try again.',
    };
  }
}

export async function verifyDeviceSessionHeartbeat(
  idToken: string,
): Promise<{
  readonly active: boolean;
  readonly superseded: boolean;
  readonly deploymentInvalidated?: boolean;
  readonly code?: string;
  readonly message?: string;
}> {
  const sessionVersion = getStoredDeviceSessionVersion();
  const sessionId = getOrCreateDeviceSessionId();
  try {
    const response = await fetch('/api/auth/session/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        sessionId,
        ...(sessionVersion !== null ? { sessionVersion } : {}),
      }),
    });

    if (response.status === 409) {
      const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
      return {
        active: false,
        superseded: true,
        deploymentInvalidated: payload?.code === 'DEPLOYMENT_INVALIDATED',
        code: payload?.code,
        message: payload?.error || SESSION_SUPERSEDED_MESSAGE,
      };
    }
    if (response.status === 401 || response.status === 403) {
      const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
      return {
        active: false,
        superseded: true,
        deploymentInvalidated: payload?.code === 'DEPLOYMENT_INVALIDATED',
        code: payload?.code,
        message: payload?.error || 'Your staff session is no longer authorized. Please sign in again.',
      };
    }

    const okPayload = await response.json().catch(() => null) as {
      code?: string;
      status?: string;
      error?: string;
    } | null;
    if (okPayload?.status === 'DEPLOYMENT_INVALIDATED' || okPayload?.code === 'DEPLOYMENT_INVALIDATED') {
      return {
        active: false,
        superseded: true,
        deploymentInvalidated: true,
        code: 'DEPLOYMENT_INVALIDATED',
        message: okPayload.error || 'A new application version has been deployed. Please sign in again to continue.',
      };
    }

    return { active: true, superseded: false };
  } catch {
    return { active: true, superseded: false };
  }
}

export async function releaseDeviceSession(idToken: string | null): Promise<void> {
  const sessionId = getOrCreateDeviceSessionId();
  clearDeviceSessionState();
  if (!idToken) return;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 2500) : null;
  try {
    await fetch('/api/auth/session/signout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ sessionId }),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch {
    // non-fatal cleanup
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}
