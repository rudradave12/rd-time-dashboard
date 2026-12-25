import fs from 'node:fs';
import { createRequire } from 'node:module';

export type FirebaseAdminFailureReason =
  | 'ADMIN_SDK_NOT_CONFIGURED'
  | 'CREDENTIALS_UNAVAILABLE'
  | 'PROJECT_MISMATCH'
  | 'INIT_FAILED'
  | 'REVOCATION_FAILED';

export interface FirebaseAdminRevocationOutcome {
  readonly attempted: boolean;
  readonly revoked: boolean;
  readonly reason: 'REVOKED' | 'NOT_NEEDED' | FirebaseAdminFailureReason;
}

export type FirebaseTokenRevocationCheckResult =
  | { readonly status: 'VALID'; readonly uid: string }
  | { readonly status: 'REVOKED' }
  | { readonly status: 'EXPIRED' }
  | { readonly status: 'INVALID' }
  | { readonly status: 'UNAVAILABLE'; readonly reason: FirebaseAdminFailureReason };

export interface FirebaseAdminAuthLike {
  revokeRefreshTokens(uid: string): Promise<void>;
  verifyIdToken(idToken: string, checkRevoked?: boolean): Promise<{ uid: string }>;
}

export interface FirebaseAdminRuntimeConfig {
  readonly enabled: boolean;
  readonly projectId: string;
  readonly credentialsPath: string;
  readonly useWorkloadIdentity: boolean;
}

export interface FirebaseAdminSdkLoader {
  loadAuth(config: FirebaseAdminRuntimeConfig): Promise<FirebaseAdminAuthLike>;
}

export interface FirebaseAdminServiceDeps {
  readonly readConfig?: () => FirebaseAdminRuntimeConfig;
  readonly fileExists?: (filePath: string) => boolean;
  readonly readCredentialProjectId?: (filePath: string) => string | null;
  readonly sdkLoader?: FirebaseAdminSdkLoader;
}

function isFlagEnabled(value?: string): boolean {
  return value === '1' || value?.trim().toLowerCase() === 'true';
}

export function readFirebaseAdminRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): FirebaseAdminRuntimeConfig {
  return {
    enabled: isFlagEnabled(env.FIREBASE_ADMIN_REVOCATION_ENABLED),
    projectId: String(env.FIREBASE_PROJECT_ID || '').trim(),
    credentialsPath: String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim(),
    useWorkloadIdentity: isFlagEnabled(env.FIREBASE_ADMIN_USE_WORKLOAD_IDENTITY),
  };
}

/**
 * Reads only the non-secret `project_id` field from an ADC JSON file to verify
 * it matches `FIREBASE_PROJECT_ID`. Never logs or returns private keys, tokens,
 * client emails, or raw JSON contents.
 */
export function readAdcFileProjectId(filePath: string): string | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { project_id?: unknown; quota_project_id?: unknown };
    const candidate = typeof parsed.project_id === 'string' && parsed.project_id.trim()
      ? parsed.project_id.trim()
      : typeof parsed.quota_project_id === 'string' && parsed.quota_project_id.trim()
        ? parsed.quota_project_id.trim()
        : null;
    return candidate;
  } catch {
    return null;
  }
}

export function isFirebaseAdminPackageAvailable(): boolean {
  try {
    const req = createRequire(import.meta.url);
    req.resolve('firebase-admin/app');
    req.resolve('firebase-admin/auth');
    return true;
  } catch {
    return false;
  }
}

const ADMIN_APP_NAME = 'rd-dashboard-revocation-admin';

function createDefaultSdkLoader(): FirebaseAdminSdkLoader {
  return {
    async loadAuth(cfg: FirebaseAdminRuntimeConfig): Promise<FirebaseAdminAuthLike> {
      const appMod = await import('firebase-admin/app');
      const authMod = await import('firebase-admin/auth');
      const existing = appMod.getApps().find((a) => a.name === ADMIN_APP_NAME);
      const app = existing ?? appMod.initializeApp(
        {
          credential: appMod.applicationDefault(),
          projectId: cfg.projectId,
        },
        ADMIN_APP_NAME,
      );

      const configuredProjectId = String(app.options?.projectId || '').trim();
      if (configuredProjectId && configuredProjectId !== cfg.projectId) {
        throw new Error('FIREBASE_ADMIN_PROJECT_MISMATCH');
      }

      return authMod.getAuth(app);
    },
  };
}

export interface FirebaseAdminPreflightStatus {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly reason: 'READY' | FirebaseAdminFailureReason;
}

function classifyErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code || '').trim().toLowerCase();
  }
  return '';
}

export class FirebaseAdminService {
  private readonly readConfig: () => FirebaseAdminRuntimeConfig;
  private readonly fileExists: (filePath: string) => boolean;
  private readonly readCredentialProjectId: (filePath: string) => string | null;
  private readonly sdkLoader: FirebaseAdminSdkLoader;

  constructor(deps: FirebaseAdminServiceDeps = {}) {
    this.readConfig = deps.readConfig ?? (() => readFirebaseAdminRuntimeConfig());
    this.fileExists = deps.fileExists ?? ((p) => fs.existsSync(p));
    this.readCredentialProjectId = deps.readCredentialProjectId ?? readAdcFileProjectId;
    this.sdkLoader = deps.sdkLoader ?? createDefaultSdkLoader();
  }

  getPreflightStatus(): FirebaseAdminPreflightStatus {
    const cfg = this.readConfig();
    if (!cfg.enabled) {
      return { enabled: false, configured: false, reason: 'ADMIN_SDK_NOT_CONFIGURED' };
    }
    if (!cfg.projectId) {
      return { enabled: true, configured: false, reason: 'ADMIN_SDK_NOT_CONFIGURED' };
    }

    const hasFile = Boolean(cfg.credentialsPath);
    if (hasFile) {
      if (!this.fileExists(cfg.credentialsPath)) {
        return { enabled: true, configured: false, reason: 'CREDENTIALS_UNAVAILABLE' };
      }
      const credProjectId = this.readCredentialProjectId(cfg.credentialsPath);
      if (credProjectId && credProjectId !== cfg.projectId) {
        return { enabled: true, configured: false, reason: 'PROJECT_MISMATCH' };
      }
      return { enabled: true, configured: true, reason: 'READY' };
    }

    if (cfg.useWorkloadIdentity) {
      return { enabled: true, configured: true, reason: 'READY' };
    }

    return { enabled: true, configured: false, reason: 'CREDENTIALS_UNAVAILABLE' };
  }

  isRevocationEnabled(): boolean {
    return this.readConfig().enabled;
  }

  isRevocationConfigured(): boolean {
    return this.getPreflightStatus().configured;
  }

  private async getAuthOrFailure(): Promise<
    | { readonly ok: true; readonly auth: FirebaseAdminAuthLike }
    | { readonly ok: false; readonly reason: FirebaseAdminFailureReason }
  > {
    const preflight = this.getPreflightStatus();
    if (!preflight.configured || preflight.reason !== 'READY') {
      return {
        ok: false,
        reason: preflight.reason === 'READY' ? 'ADMIN_SDK_NOT_CONFIGURED' : preflight.reason,
      };
    }

    const cfg = this.readConfig();
    try {
      const auth = await this.sdkLoader.loadAuth(cfg);
      return { ok: true, auth };
    } catch (err) {
      if (err instanceof Error && err.message === 'FIREBASE_ADMIN_PROJECT_MISMATCH') {
        return { ok: false, reason: 'PROJECT_MISMATCH' };
      }
      return { ok: false, reason: 'INIT_FAILED' };
    }
  }

  async revokeRefreshTokens(uid: string): Promise<FirebaseAdminRevocationOutcome> {
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    if (!cleanUid || cleanUid.length > 128) {
      return { attempted: false, revoked: false, reason: 'REVOCATION_FAILED' };
    }

    const authRes = await this.getAuthOrFailure();
    if (!authRes.ok) {
      return {
        attempted: false,
        revoked: false,
        reason: authRes.reason,
      };
    }

    try {
      await authRes.auth.revokeRefreshTokens(cleanUid);
      return { attempted: true, revoked: true, reason: 'REVOKED' };
    } catch {
      return { attempted: true, revoked: false, reason: 'REVOCATION_FAILED' };
    }
  }

  async verifyIdTokenWithRevocation(idToken: string): Promise<FirebaseTokenRevocationCheckResult> {
    if (typeof idToken !== 'string' || !idToken.trim()) {
      return { status: 'INVALID' };
    }

    const authRes = await this.getAuthOrFailure();
    if (!authRes.ok) {
      return { status: 'UNAVAILABLE', reason: authRes.reason };
    }

    try {
      const decoded = await authRes.auth.verifyIdToken(idToken, true);
      if (!decoded?.uid || typeof decoded.uid !== 'string') {
        return { status: 'INVALID' };
      }
      return { status: 'VALID', uid: decoded.uid };
    } catch (err) {
      const code = classifyErrorCode(err);
      if (code === 'auth/id-token-revoked') {
        return { status: 'REVOKED' };
      }
      if (code === 'auth/id-token-expired') {
        return { status: 'EXPIRED' };
      }
      if (
        code === 'auth/argument-error'
        || code === 'auth/invalid-id-token'
        || code === 'auth/user-disabled'
        || code === 'auth/user-not-found'
      ) {
        return { status: 'INVALID' };
      }
      return { status: 'UNAVAILABLE', reason: 'INIT_FAILED' };
    }
  }
}

export const firebaseAdminService = new FirebaseAdminService();
