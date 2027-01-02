import { randomUUID } from 'node:crypto';
import {
  firebaseAdminService,
  type FirebaseAdminRevocationOutcome,
} from './firebaseAdminService.js';

export type DeviceSessionCheckStatus =
  | 'CLAIMED'
  | 'ACTIVE_SAME_DEVICE'
  | 'CONFLICT'
  | 'REVOKED'
  | 'DEPLOYMENT_INVALIDATED';

export interface ActiveDeviceSessionRecord {
  readonly uid: string;
  readonly activeSessionId: string;
  readonly sessionVersion: number;
  readonly deviceLabel: string;
  readonly createdAtIso: string;
  readonly lastActiveAtIso: string;
  readonly expiresAtIso?: string;
  readonly supersededAtIso: string | null;
}

export interface DeviceSessionCheckResult {
  readonly status: DeviceSessionCheckStatus;
  readonly sessionId?: string;
  readonly sessionVersion?: number;
  readonly activeDeviceLabel?: string;
  readonly lastActiveAtIso?: string;
  readonly message?: string;
  readonly globalDeploymentGeneration?: number;
  readonly minAuthTimeEpoch?: number;
}

export type DeviceSessionRevocationOutcome = FirebaseAdminRevocationOutcome;

export interface DeviceSessionTakeoverResult {
  readonly status: 'ACTIVE' | 'REVOCATION_UNAVAILABLE' | 'DEPLOYMENT_INVALIDATED';
  readonly sessionId?: string;
  readonly sessionVersion?: number;
  readonly previousSessionId?: string | null;
  readonly deviceLabel?: string;
  readonly lastActiveAtIso?: string;
  readonly replayed?: boolean;
  readonly reauthRequired?: boolean;
  readonly message?: string;
  readonly globalDeploymentGeneration?: number;
  readonly minAuthTimeEpoch?: number;
  readonly revocation: DeviceSessionRevocationOutcome;
}

export interface DeploymentSessionCutoffState {
  readonly generation: number;
  readonly minAuthTimeEpoch: number;
  readonly lastReleaseId: string | null;
}

export interface AdvanceDeploymentCutoffInput {
  readonly releaseId: string;
  readonly commitSha?: string | null;
  readonly deploymentUrl?: string | null;
  readonly environment: string;
  readonly actor?: string | null;
  readonly minAuthTimeEpoch?: number | null;
}

export interface AdvanceDeploymentCutoffOutput {
  readonly ok: boolean;
  readonly idempotentReplay: boolean;
  readonly releaseId: string;
  readonly generation: number;
  readonly minAuthTimeEpoch: number;
  readonly invalidatedSessionsCount: number;
}

export type FirebaseTokenRevoker = (uid: string) => Promise<DeviceSessionRevocationOutcome>;

export const SESSION_SUPERSEDED_MESSAGE =
  'Your account was signed in on another device. Please sign in again.';

export const DEPLOYMENT_INVALIDATED_MESSAGE =
  'A new application version has been deployed. Please sign in again to continue.';

export const SESSION_TAKEOVER_REAUTH_MESSAGE =
  'Previous device signed out and its tokens were revoked. Please sign in again on this device to complete the switch.';

export const SESSION_TAKEOVER_UNAVAILABLE_MESSAGE =
  'Session takeover is temporarily unavailable because trusted Firebase Admin revocation is not configured on the backend.';

export type DeviceSessionBackendErrorCode =
  | 'MIGRATION_NOT_APPLIED'
  | 'DEVICE_SESSION_DB_UNAVAILABLE'
  | 'PERMISSION_DENIED'
  | 'VALIDATION_ERROR'
  | 'SERVER_ERROR';

export class DeviceSessionBackendError extends Error {
  readonly code: DeviceSessionBackendErrorCode;
  readonly status: number;

  constructor(code: DeviceSessionBackendErrorCode, status: number, message: string) {
    super(message);
    this.name = 'DeviceSessionBackendError';
    this.code = code;
    this.status = status;
  }
}

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function sanitizeDeviceLabel(raw: unknown): string {
  const cleaned = typeof raw === 'string'
    ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  return cleaned ? cleaned.slice(0, 100) : 'Dashboard Browser';
}

export function sanitizeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 16 || trimmed.length > 128) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) return null;
  return trimmed;
}

function deriveDeviceId(sessionId: string): string {
  // Stable non-empty identifier (>= 8 chars) derived from sessionId for PostgreSQL checks.
  return `dev_${sessionId.slice(0, 60)}`;
}

function resolveTtlHours(): number {
  const parsed = Number(process.env.DEVICE_SESSION_TTL_HOURS);
  if (!Number.isFinite(parsed)) return 12;
  return Math.max(1, Math.min(Math.round(parsed), 168));
}

/**
 * Default Firebase refresh-token revocation hook.
 * Never embeds or requests service-account private keys in code/chat.
 * Requires Application Default Credentials (ADC) + `firebase-admin` installed
 * on a user-owned Firebase project with `roles/firebaseauth.admin`.
 */
export function isFirebaseAdminRevocationConfigured(): boolean {
  return firebaseAdminService.isRevocationConfigured();
}

export async function attemptFirebaseAdminRevocation(
  uid: string,
): Promise<DeviceSessionRevocationOutcome> {
  return firebaseAdminService.revokeRefreshTokens(uid);
}

export interface DeviceSessionStore {
  readonly isPersistent: boolean;
  readonly isUnavailable?: boolean;
  checkOrClaim(
    uid: string,
    sessionId: string,
    deviceLabel: string,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult>;
  takeover(
    uid: string,
    sessionId: string,
    deviceLabel: string,
    idempotencyKey: string | null,
    revokeTokens: FirebaseTokenRevoker,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionTakeoverResult>;
  verifyHeartbeat(
    uid: string,
    sessionId: string,
    sessionVersion?: number | null,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult>;
  signOut(uid: string, sessionId: string | null): Promise<{ released: boolean }>;
  getActiveSession?(uid: string): ActiveDeviceSessionRecord | null;
  advanceDeploymentCutoff?(input: AdvanceDeploymentCutoffInput): Promise<AdvanceDeploymentCutoffOutput>;
  getDeploymentCutoffState?(): DeploymentSessionCutoffState;
}

export class InMemoryDeviceSessionStore implements DeviceSessionStore {
  readonly isPersistent = false;
  private readonly sessions = new Map<string, ActiveDeviceSessionRecord>();
  private readonly takeoverReceipts = new Map<string, {
    readonly fingerprint: string;
    readonly result: DeviceSessionTakeoverResult;
  }>();
  private readonly releaseReceipts = new Map<string, AdvanceDeploymentCutoffOutput>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private deploymentGeneration = 0;
  private deploymentMinAuthTimeEpoch = 0;
  private deploymentLastReleaseId: string | null = null;

  constructor(
    private readonly nowIso: () => string = () => new Date().toISOString(),
    private readonly ttlMs: number = resolveTtlHours() * 60 * 60 * 1000,
  ) {}

  getDeploymentCutoffState(): DeploymentSessionCutoffState {
    return {
      generation: this.deploymentGeneration,
      minAuthTimeEpoch: this.deploymentMinAuthTimeEpoch,
      lastReleaseId: this.deploymentLastReleaseId,
    };
  }

  async advanceDeploymentCutoff(
    input: AdvanceDeploymentCutoffInput,
  ): Promise<AdvanceDeploymentCutoffOutput> {
    const releaseId = input.releaseId.trim();
    const existing = this.releaseReceipts.get(releaseId);
    if (existing) {
      return { ...existing, idempotentReplay: true };
    }
    const nowSec = Math.floor((Date.parse(this.nowIso()) || Date.now()) / 1000);
    const cutoff = typeof input.minAuthTimeEpoch === 'number' && Number.isFinite(input.minAuthTimeEpoch) && input.minAuthTimeEpoch > 0
      ? Math.floor(input.minAuthTimeEpoch)
      : nowSec;
    const invalidatedSessionsCount = this.sessions.size;
    this.sessions.clear();
    this.deploymentGeneration += 1;
    this.deploymentMinAuthTimeEpoch = Math.max(this.deploymentMinAuthTimeEpoch, cutoff);
    this.deploymentLastReleaseId = releaseId;
    const output: AdvanceDeploymentCutoffOutput = {
      ok: true,
      idempotentReplay: false,
      releaseId,
      generation: this.deploymentGeneration,
      minAuthTimeEpoch: this.deploymentMinAuthTimeEpoch,
      invalidatedSessionsCount,
    };
    this.releaseReceipts.set(releaseId, output);
    return output;
  }

  private isDeploymentTokenStale(authTimeEpoch?: number | null): boolean {
    return (
      this.deploymentMinAuthTimeEpoch > 0
      && typeof authTimeEpoch === 'number'
      && Number.isFinite(authTimeEpoch)
      && authTimeEpoch < this.deploymentMinAuthTimeEpoch
    );
  }

  private isExpired(record: ActiveDeviceSessionRecord, nowIso: string): boolean {
    if (!record.expiresAtIso) return false;
    const exp = Date.parse(record.expiresAtIso);
    const now = Date.parse(nowIso);
    if (!Number.isFinite(exp) || !Number.isFinite(now)) return false;
    return exp <= now;
  }

  private computeExpiry(nowIso: string): string {
    const base = Date.parse(nowIso);
    const ms = Number.isFinite(base) ? base : Date.now();
    return new Date(ms + this.ttlMs).toISOString();
  }

  private async runExclusive<T>(uid: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(uid) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = previous.then(() => gate, () => gate);
    this.locks.set(uid, next);
    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(uid) === next) {
        this.locks.delete(uid);
      }
    }
  }

  async checkOrClaim(
    uid: string,
    sessionId: string,
    deviceLabel: string,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult> {
    return this.runExclusive(uid, async () => {
      if (this.isDeploymentTokenStale(authTimeEpoch)) {
        return {
          status: 'DEPLOYMENT_INVALIDATED',
          message: DEPLOYMENT_INVALIDATED_MESSAGE,
          globalDeploymentGeneration: this.deploymentGeneration,
          minAuthTimeEpoch: this.deploymentMinAuthTimeEpoch,
        };
      }
      const existing = this.sessions.get(uid);
      const now = this.nowIso();

      if (!existing) {
        const record: ActiveDeviceSessionRecord = {
          uid,
          activeSessionId: sessionId,
          sessionVersion: 1,
          deviceLabel,
          createdAtIso: now,
          lastActiveAtIso: now,
          expiresAtIso: this.computeExpiry(now),
          supersededAtIso: null,
        };
        this.sessions.set(uid, record);
        return {
          status: 'CLAIMED',
          sessionId: record.activeSessionId,
          sessionVersion: record.sessionVersion,
          activeDeviceLabel: record.deviceLabel,
          lastActiveAtIso: record.lastActiveAtIso,
        };
      }

      const expired = this.isExpired(existing, now);
      if (existing.activeSessionId === sessionId && !expired) {
        const updated: ActiveDeviceSessionRecord = {
          ...existing,
          deviceLabel,
          lastActiveAtIso: now,
          expiresAtIso: this.computeExpiry(now),
        };
        this.sessions.set(uid, updated);
        return {
          status: 'ACTIVE_SAME_DEVICE',
          sessionId: updated.activeSessionId,
          sessionVersion: updated.sessionVersion,
          activeDeviceLabel: updated.deviceLabel,
          lastActiveAtIso: updated.lastActiveAtIso,
        };
      }

      if (expired) {
        const reclaimed: ActiveDeviceSessionRecord = {
          uid,
          activeSessionId: sessionId,
          sessionVersion: existing.sessionVersion + 1,
          deviceLabel,
          createdAtIso: existing.createdAtIso,
          lastActiveAtIso: now,
          expiresAtIso: this.computeExpiry(now),
          supersededAtIso: now,
        };
        this.sessions.set(uid, reclaimed);
        return {
          status: 'CLAIMED',
          sessionId: reclaimed.activeSessionId,
          sessionVersion: reclaimed.sessionVersion,
          activeDeviceLabel: reclaimed.deviceLabel,
          lastActiveAtIso: reclaimed.lastActiveAtIso,
        };
      }

      return {
        status: 'CONFLICT',
        activeDeviceLabel: existing.deviceLabel,
        lastActiveAtIso: existing.lastActiveAtIso,
        sessionVersion: existing.sessionVersion,
      };
    });
  }

  async takeover(
    uid: string,
    sessionId: string,
    deviceLabel: string,
    idempotencyKey: string | null,
    revokeTokens: FirebaseTokenRevoker,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionTakeoverResult> {
    return this.runExclusive(uid, async () => {
      if (this.isDeploymentTokenStale(authTimeEpoch)) {
        return {
          status: 'DEPLOYMENT_INVALIDATED',
          message: DEPLOYMENT_INVALIDATED_MESSAGE,
          globalDeploymentGeneration: this.deploymentGeneration,
          minAuthTimeEpoch: this.deploymentMinAuthTimeEpoch,
          revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
        };
      }
      const fingerprint = `${sessionId}|${deriveDeviceId(sessionId)}`;
      const receiptKey = idempotencyKey ? `${uid}::${idempotencyKey}` : null;
      if (receiptKey) {
        const receipt = this.takeoverReceipts.get(receiptKey);
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) {
            throw new DeviceSessionBackendError(
              'VALIDATION_ERROR',
              409,
              'Takeover idempotency key has already been used for a different device session.',
            );
          }
          return {
            ...receipt.result,
            replayed: true,
          };
        }
      }

      const existing = this.sessions.get(uid);
      const previousSessionId = existing && existing.activeSessionId !== sessionId
        ? existing.activeSessionId
        : null;

      if (previousSessionId) {
        const revocation = await revokeTokens(uid);
        if (!revocation.revoked) {
          return {
            status: 'REVOCATION_UNAVAILABLE',
            previousSessionId,
            message: SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
            revocation,
          };
        }

        const now = this.nowIso();
        const updated: ActiveDeviceSessionRecord = {
          uid,
          activeSessionId: sessionId,
          sessionVersion: (existing?.sessionVersion ?? 0) + 1,
          deviceLabel,
          createdAtIso: existing?.createdAtIso ?? now,
          lastActiveAtIso: now,
          expiresAtIso: this.computeExpiry(now),
          supersededAtIso: now,
        };
        this.sessions.set(uid, updated);

        const result: DeviceSessionTakeoverResult = {
          status: 'ACTIVE',
          replayed: false,
          reauthRequired: true,
          message: SESSION_TAKEOVER_REAUTH_MESSAGE,
          sessionId: updated.activeSessionId,
          sessionVersion: updated.sessionVersion,
          previousSessionId,
          deviceLabel: updated.deviceLabel,
          lastActiveAtIso: updated.lastActiveAtIso,
          revocation,
        };
        if (receiptKey) {
          this.takeoverReceipts.set(receiptKey, { fingerprint, result });
        }
        return result;
      }

      const now = this.nowIso();
      const updated: ActiveDeviceSessionRecord = {
        uid,
        activeSessionId: sessionId,
        sessionVersion: existing?.sessionVersion ?? 1,
        deviceLabel,
        createdAtIso: existing?.createdAtIso ?? now,
        lastActiveAtIso: now,
        expiresAtIso: this.computeExpiry(now),
        supersededAtIso: existing?.supersededAtIso ?? null,
      };
      this.sessions.set(uid, updated);

      const result: DeviceSessionTakeoverResult = {
        status: 'ACTIVE',
        replayed: false,
        sessionId: updated.activeSessionId,
        sessionVersion: updated.sessionVersion,
        previousSessionId: null,
        deviceLabel: updated.deviceLabel,
        lastActiveAtIso: updated.lastActiveAtIso,
        revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
      };
      if (receiptKey) {
        this.takeoverReceipts.set(receiptKey, { fingerprint, result });
      }
      return result;
    });
  }

  async verifyHeartbeat(
    uid: string,
    sessionId: string,
    sessionVersionInput?: number | null,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult> {
    return this.runExclusive(uid, async () => {
      if (this.isDeploymentTokenStale(authTimeEpoch)) {
        return {
          status: 'DEPLOYMENT_INVALIDATED',
          message: DEPLOYMENT_INVALIDATED_MESSAGE,
          globalDeploymentGeneration: this.deploymentGeneration,
          minAuthTimeEpoch: this.deploymentMinAuthTimeEpoch,
        };
      }
      const existing = this.sessions.get(uid);
      const now = this.nowIso();
      if (!existing || this.isExpired(existing, now)) {
        return { status: 'REVOKED', message: SESSION_SUPERSEDED_MESSAGE };
      }

      if (
        existing.activeSessionId !== sessionId
        || (typeof sessionVersionInput === 'number' && existing.sessionVersion !== sessionVersionInput)
      ) {
        return {
          status: 'REVOKED',
          activeDeviceLabel: existing.deviceLabel,
          lastActiveAtIso: existing.lastActiveAtIso,
          sessionVersion: existing.sessionVersion,
          message: SESSION_SUPERSEDED_MESSAGE,
        };
      }

      const updated: ActiveDeviceSessionRecord = {
        ...existing,
        lastActiveAtIso: now,
        expiresAtIso: this.computeExpiry(now),
      };
      this.sessions.set(uid, updated);

      return {
        status: 'ACTIVE_SAME_DEVICE',
        sessionId: updated.activeSessionId,
        sessionVersion: updated.sessionVersion,
        activeDeviceLabel: updated.deviceLabel,
        lastActiveAtIso: updated.lastActiveAtIso,
      };
    });
  }

  async signOut(uid: string, sessionId: string | null): Promise<{ released: boolean }> {
    return this.runExclusive(uid, async () => {
      const existing = this.sessions.get(uid);
      if (!existing) return { released: false };
      if (sessionId && existing.activeSessionId !== sessionId) {
        return { released: false };
      }
      this.sessions.delete(uid);
      return { released: true };
    });
  }

  getActiveSession(uid: string): ActiveDeviceSessionRecord | null {
    return this.sessions.get(uid) ?? null;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SupabaseStoreOptions {
  readonly supabaseUrl: string;
  readonly serviceRoleKey: string;
  readonly ttlHours?: number;
  readonly fetchFn?: FetchLike;
}

/**
 * Multi-instance-safe PostgreSQL device-session store calling `rd_backend_*`
 * service_role RPCs from migration `20261226010000_rd_persistent_device_sessions.sql`.
 */
export class SupabaseDeviceSessionStore implements DeviceSessionStore {
  readonly isPersistent = true;
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly ttlHours: number;
  private readonly fetchFn: FetchLike;

  constructor(options: SupabaseStoreOptions) {
    this.baseUrl = options.supabaseUrl.trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
    this.serviceRoleKey = options.serviceRoleKey.trim();
    this.ttlHours = Math.max(1, Math.min(Math.round(options.ttlHours ?? resolveTtlHours()), 168));
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private async callRpc<T>(rpcName: string, body: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/rest/v1/rpc/${rpcName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.serviceRoleKey,
          Authorization: `Bearer ${this.serviceRoleKey}`,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new DeviceSessionBackendError(
        'DEVICE_SESSION_DB_UNAVAILABLE',
        503,
        err instanceof Error ? `Device session database unreachable: ${err.message}` : 'Device session database unreachable.',
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let pgCode = '';
      let pgMessage = text;
      try {
        const parsed = JSON.parse(text) as { code?: string; message?: string };
        pgCode = String(parsed.code || '').toUpperCase();
        pgMessage = String(parsed.message || text);
      } catch {
        // non-JSON body
      }

      if (
        response.status === 404
        || pgCode === 'PGRST202'
        || pgCode === 'PGRST205'
        || pgCode === '42883'
        || pgCode === '42P01'
        || /could not find the function/i.test(pgMessage)
      ) {
        throw new DeviceSessionBackendError(
          'MIGRATION_NOT_APPLIED',
          503,
          `Persistent device-session migration (20261226010000) is not applied yet: ${rpcName} missing.`,
        );
      }

      if (response.status === 401 || response.status === 403 || pgCode === '42501') {
        throw new DeviceSessionBackendError(
          'PERMISSION_DENIED',
          403,
          pgMessage || 'Device-session backend authorization failed.',
        );
      }

      if (pgCode === '23505') {
        throw new DeviceSessionBackendError(
          'VALIDATION_ERROR',
          409,
          pgMessage || 'Takeover idempotency key conflict.',
        );
      }

      if (pgCode === '22023') {
        throw new DeviceSessionBackendError(
          'VALIDATION_ERROR',
          400,
          pgMessage || 'Invalid device-session request parameters.',
        );
      }

      throw new DeviceSessionBackendError(
        response.status >= 500 ? 'DEVICE_SESSION_DB_UNAVAILABLE' : 'SERVER_ERROR',
        response.status >= 500 ? 503 : response.status,
        `Supabase RPC ${rpcName} failed (${response.status}): ${pgMessage || 'Unknown error'}`,
      );
    }

    return (await response.json()) as T;
  }

  async checkOrClaim(
    uid: string,
    sessionId: string,
    deviceLabel: string,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult> {
    return this.callRpc<DeviceSessionCheckResult>('rd_backend_check_or_claim_staff_session', {
      p_firebase_uid: uid,
      p_session_id: sessionId,
      p_device_id: deriveDeviceId(sessionId),
      p_device_label: deviceLabel,
      p_ttl_hours: this.ttlHours,
      p_auth_time_epoch:
        typeof authTimeEpoch === 'number' && Number.isFinite(authTimeEpoch)
          ? Math.floor(authTimeEpoch)
          : null,
    });
  }

  async takeover(
    uid: string,
    sessionId: string,
    deviceLabel: string,
    idempotencyKey: string | null,
    revokeTokens: FirebaseTokenRevoker,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionTakeoverResult> {
    const authEpochArg =
      typeof authTimeEpoch === 'number' && Number.isFinite(authTimeEpoch)
        ? Math.floor(authTimeEpoch)
        : null;
    // Check whether an existing session on another device would be superseded before mutating PG.
    const currentCheck = await this.checkOrClaim(uid, sessionId, deviceLabel, authEpochArg);
    if (currentCheck.status === 'DEPLOYMENT_INVALIDATED') {
      return {
        status: 'DEPLOYMENT_INVALIDATED',
        message: currentCheck.message || DEPLOYMENT_INVALIDATED_MESSAGE,
        globalDeploymentGeneration: currentCheck.globalDeploymentGeneration,
        minAuthTimeEpoch: currentCheck.minAuthTimeEpoch,
        revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
      };
    }
    if (currentCheck.status === 'CONFLICT') {
      const revocation = await revokeTokens(uid);
      if (!revocation.revoked) {
        return {
          status: 'REVOCATION_UNAVAILABLE',
          message: SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
          revocation,
        };
      }

      const rpcRes = await this.callRpc<Omit<DeviceSessionTakeoverResult, 'revocation'>>(
        'rd_backend_takeover_staff_session',
        {
          p_firebase_uid: uid,
          p_session_id: sessionId,
          p_device_id: deriveDeviceId(sessionId),
          p_device_label: deviceLabel,
          p_idempotency_key: idempotencyKey,
          p_ttl_hours: this.ttlHours,
          p_auth_time_epoch: authEpochArg,
        },
      );

      if (rpcRes.status === 'DEPLOYMENT_INVALIDATED') {
        return {
          ...rpcRes,
          message: rpcRes.message || DEPLOYMENT_INVALIDATED_MESSAGE,
          revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
        };
      }

      return {
        ...rpcRes,
        reauthRequired: true,
        message: SESSION_TAKEOVER_REAUTH_MESSAGE,
        revocation,
      };
    }

    const rpcRes = await this.callRpc<Omit<DeviceSessionTakeoverResult, 'revocation'>>(
      'rd_backend_takeover_staff_session',
      {
        p_firebase_uid: uid,
        p_session_id: sessionId,
        p_device_id: deriveDeviceId(sessionId),
        p_device_label: deviceLabel,
        p_idempotency_key: idempotencyKey,
        p_ttl_hours: this.ttlHours,
        p_auth_time_epoch: authEpochArg,
      },
    );

    if (rpcRes.status === 'DEPLOYMENT_INVALIDATED') {
      return {
        ...rpcRes,
        message: rpcRes.message || DEPLOYMENT_INVALIDATED_MESSAGE,
        revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
      };
    }

    return {
      ...rpcRes,
      revocation: { attempted: false, revoked: false, reason: 'NOT_NEEDED' },
    };
  }

  async verifyHeartbeat(
    uid: string,
    sessionId: string,
    sessionVersionInput?: number | null,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult> {
    return this.callRpc<DeviceSessionCheckResult>('rd_backend_verify_staff_session', {
      p_firebase_uid: uid,
      p_session_id: sessionId,
      p_session_version: typeof sessionVersionInput === 'number' ? sessionVersionInput : null,
      p_ttl_hours: this.ttlHours,
      p_auth_time_epoch:
        typeof authTimeEpoch === 'number' && Number.isFinite(authTimeEpoch)
          ? Math.floor(authTimeEpoch)
          : null,
    });
  }

  async advanceDeploymentCutoff(
    input: AdvanceDeploymentCutoffInput,
  ): Promise<AdvanceDeploymentCutoffOutput> {
    return this.callRpc<AdvanceDeploymentCutoffOutput>('rd_backend_advance_deployment_cutoff', {
      p_release_id: input.releaseId,
      p_commit_sha: input.commitSha ?? null,
      p_deployment_url: input.deploymentUrl ?? null,
      p_environment: input.environment,
      p_actor: input.actor ?? 'server-release-cutover',
      p_min_auth_time_epoch:
        typeof input.minAuthTimeEpoch === 'number' && Number.isFinite(input.minAuthTimeEpoch)
          ? Math.floor(input.minAuthTimeEpoch)
          : null,
    });
  }

  async signOut(uid: string, sessionId: string | null): Promise<{ released: boolean }> {
    if (!sessionId) return { released: false };
    return this.callRpc<{ released: boolean }>('rd_backend_release_staff_session', {
      p_firebase_uid: uid,
      p_session_id: sessionId,
    });
  }
}

export class UnavailableDeviceSessionStore implements DeviceSessionStore {
  readonly isPersistent = false;
  readonly isUnavailable = true;

  constructor(
    private readonly reason: string = 'Persistent Supabase device-session storage is not configured on this production server.',
  ) {}

  async checkOrClaim(): Promise<DeviceSessionCheckResult> {
    throw new DeviceSessionBackendError('DEVICE_SESSION_DB_UNAVAILABLE', 503, this.reason);
  }

  async takeover(): Promise<DeviceSessionTakeoverResult> {
    throw new DeviceSessionBackendError('DEVICE_SESSION_DB_UNAVAILABLE', 503, this.reason);
  }

  async verifyHeartbeat(): Promise<DeviceSessionCheckResult> {
    throw new DeviceSessionBackendError('DEVICE_SESSION_DB_UNAVAILABLE', 503, this.reason);
  }

  async signOut(): Promise<{ released: boolean }> {
    throw new DeviceSessionBackendError('DEVICE_SESSION_DB_UNAVAILABLE', 503, this.reason);
  }
}

export interface CreateDefaultDeviceSessionStoreOptions {
  readonly nodeEnv?: string;
  readonly supabaseUrl?: string;
  readonly serviceRoleKey?: string;
  readonly allowInMemoryInProduction?: boolean;
  readonly nowIso?: () => string;
}

export function createDefaultDeviceSessionStore(
  nowIsoOrOptions: (() => string) | CreateDefaultDeviceSessionStoreOptions = () => new Date().toISOString(),
): DeviceSessionStore {
  const opts: CreateDefaultDeviceSessionStoreOptions =
    typeof nowIsoOrOptions === 'function' ? { nowIso: nowIsoOrOptions } : nowIsoOrOptions;

  const supabaseUrl = String(opts.supabaseUrl ?? process.env.SUPABASE_URL ?? '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const serviceRoleKey = String(
    opts.serviceRoleKey ?? process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
  ).trim();
  const nodeEnv = String(opts.nodeEnv ?? process.env.NODE_ENV ?? 'development').trim().toLowerCase();
  const allowInMemoryInProduction =
    opts.allowInMemoryInProduction
    ?? (process.env.ALLOW_IN_MEMORY_DEVICE_SESSIONS === '1'
      || process.env.ALLOW_IN_MEMORY_DEVICE_SESSIONS?.toLowerCase() === 'true');

  if (supabaseUrl && serviceRoleKey) {
    return new SupabaseDeviceSessionStore({
      supabaseUrl,
      serviceRoleKey,
      ttlHours: resolveTtlHours(),
    });
  }

  if (nodeEnv === 'production' && !allowInMemoryInProduction) {
    return new UnavailableDeviceSessionStore(
      'Persistent Supabase device-session storage is not configured in production (SUPABASE_URL + SUPABASE_SECRET_KEY required).',
    );
  }

  return new InMemoryDeviceSessionStore(opts.nowIso);
}

/**
 * Race-safe single-active-device registry backed by `SupabaseDeviceSessionStore`
 * when `SUPABASE_URL` + `SUPABASE_SECRET_KEY` are configured, `UnavailableDeviceSessionStore`
 * (fail-closed 503) in production without database credentials, or an isolated
 * in-memory store for local development / unit tests.
 */
export class DeviceSessionRegistry {
  private readonly store: DeviceSessionStore;

  constructor(
    private readonly revokeTokens: FirebaseTokenRevoker = attemptFirebaseAdminRevocation,
    nowIso: () => string = () => new Date().toISOString(),
    store?: DeviceSessionStore,
  ) {
    this.store = store ?? new InMemoryDeviceSessionStore(nowIso);
  }

  get isPersistent(): boolean {
    return this.store.isPersistent;
  }

  get isUnavailable(): boolean {
    return Boolean(this.store.isUnavailable);
  }

  async checkOrClaim(
    uid: string,
    sessionIdInput: string | null | undefined,
    deviceLabelInput?: unknown,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult> {
    const sessionId = sanitizeSessionId(sessionIdInput) ?? `sess_${randomUUID().replace(/-/g, '')}`;
    const deviceLabel = sanitizeDeviceLabel(deviceLabelInput);
    return this.store.checkOrClaim(uid, sessionId, deviceLabel, authTimeEpoch);
  }

  async takeover(
    uid: string,
    sessionIdInput: string | null | undefined,
    deviceLabelInput?: unknown,
    idempotencyKey?: string | null,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionTakeoverResult> {
    const sessionId = sanitizeSessionId(sessionIdInput) ?? `sess_${randomUUID().replace(/-/g, '')}`;
    const deviceLabel = sanitizeDeviceLabel(deviceLabelInput);
    const trimmedKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return this.store.takeover(uid, sessionId, deviceLabel, trimmedKey, this.revokeTokens, authTimeEpoch);
  }

  async verifyHeartbeat(
    uid: string,
    sessionIdInput: string | null | undefined,
    sessionVersionInput?: number | null,
    authTimeEpoch?: number | null,
  ): Promise<DeviceSessionCheckResult> {
    const sessionId = sanitizeSessionId(sessionIdInput);
    if (!sessionId) {
      return { status: 'REVOKED', message: SESSION_SUPERSEDED_MESSAGE };
    }
    return this.store.verifyHeartbeat(uid, sessionId, sessionVersionInput, authTimeEpoch);
  }

  async verifyActiveRequestSession(
    uid: string,
    sessionIdInput: string | null | undefined,
    sessionVersionInput?: number | null,
    authTimeEpoch?: number | null,
  ): Promise<{ readonly valid: boolean; readonly message?: string; readonly deploymentInvalidated?: boolean }> {
    const sanitized = sanitizeSessionId(sessionIdInput);
    if (this.store.isUnavailable) {
      await this.store.verifyHeartbeat(uid, sanitized ?? '__unavailable__', sessionVersionInput, authTimeEpoch);
      return { valid: false, message: SESSION_SUPERSEDED_MESSAGE };
    }

    if (!sanitized) {
      if (this.store.isPersistent) {
        return { valid: false, message: SESSION_SUPERSEDED_MESSAGE };
      }
      const cutoffState = this.store.getDeploymentCutoffState?.();
      if (
        cutoffState
        && cutoffState.minAuthTimeEpoch > 0
        && typeof authTimeEpoch === 'number'
        && Number.isFinite(authTimeEpoch)
        && authTimeEpoch < cutoffState.minAuthTimeEpoch
      ) {
        return {
          valid: false,
          deploymentInvalidated: true,
          message: DEPLOYMENT_INVALIDATED_MESSAGE,
        };
      }
      const existing = this.store.getActiveSession?.(uid) ?? null;
      if (existing) {
        return { valid: false, message: SESSION_SUPERSEDED_MESSAGE };
      }
      return { valid: true };
    }

    const res = await this.verifyHeartbeat(uid, sanitized, sessionVersionInput, authTimeEpoch);
    if (res.status === 'DEPLOYMENT_INVALIDATED') {
      return {
        valid: false,
        deploymentInvalidated: true,
        message: res.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      };
    }
    if (res.status === 'REVOKED') {
      return { valid: false, message: res.message || SESSION_SUPERSEDED_MESSAGE };
    }
    return { valid: true };
  }

  async advanceDeploymentCutoff(
    input: AdvanceDeploymentCutoffInput,
  ): Promise<AdvanceDeploymentCutoffOutput> {
    if (!this.store.advanceDeploymentCutoff) {
      throw new DeviceSessionBackendError(
        'DEVICE_SESSION_DB_UNAVAILABLE',
        503,
        'Active device-session store does not support global deployment cutoff tracking.',
      );
    }
    return this.store.advanceDeploymentCutoff(input);
  }

  getDeploymentCutoffState(): DeploymentSessionCutoffState {
    return (
      this.store.getDeploymentCutoffState?.() ?? {
        generation: 0,
        minAuthTimeEpoch: 0,
        lastReleaseId: null,
      }
    );
  }

  async signOut(uid: string, sessionIdInput: string | null | undefined): Promise<{ released: boolean }> {
    const sessionId = sanitizeSessionId(sessionIdInput);
    return this.store.signOut(uid, sessionId);
  }

  getActiveSession(uid: string): ActiveDeviceSessionRecord | null {
    return this.store.getActiveSession?.(uid) ?? null;
  }
}

export const deviceSessionRegistry = new DeviceSessionRegistry(
  attemptFirebaseAdminRevocation,
  () => new Date().toISOString(),
  createDefaultDeviceSessionStore(),
);
