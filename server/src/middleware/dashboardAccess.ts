import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import {
  FULL_ADMIN_STAFF_PERMISSIONS,
  STAFF_OPERATIONAL_MODE_KEYS,
  STAFF_OPERATIONAL_PAGE_KEYS,
  type StaffAccessPermissions,
  type StaffOperationalModeKey,
  type StaffOperationalPageKey,
} from '@rd-dashboard/shared';
import { config } from '../config/index.js';
import type { RoleScopedRequest, UserRole } from './auth.js';
import {
  DEPLOYMENT_INVALIDATED_MESSAGE,
  DeviceSessionBackendError,
  deviceSessionRegistry,
  sanitizeSessionId,
  SESSION_SUPERSEDED_MESSAGE,
} from '../services/deviceSessionService.js';
import {
  firebaseAdminService,
  type FirebaseTokenRevocationCheckResult,
} from '../services/firebaseAdminService.js';

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;
const FIREBASE_TOKEN_CLOCK_TOLERANCE_SECONDS = 60;
const FIREBASE_JWKS_URL = new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
);
const firebaseJwks = createRemoteJWKSet(FIREBASE_JWKS_URL, {
  cacheMaxAge: 60 * 60 * 1000,
  cooldownDuration: 30 * 1000,
});
const loginAttempts = new Map<string, { count: number; windowStartedAt: number }>();

export type DashboardAuthenticationProvider = 'firebase-email-password' | 'legacy-password' | 'none';

export interface FirebaseDashboardIdentity {
  uid: string;
  email: string | null;
  role?: UserRole;
}

export function parseServerAccountRole(raw: unknown): UserRole | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'admin') return 'admin';
  if (normalized === 'staff') return 'staff';
  return null;
}

export type ServerRoleResolutionResult =
  | { readonly status: 'AUTHORIZED'; readonly role: UserRole }
  | { readonly status: 'UNAUTHORIZED'; readonly reason: 'NOT_ALLOWLISTED' | 'INACTIVE_OR_UNKNOWN' }
  | {
      readonly status: 'UNAVAILABLE';
      readonly httpStatus: number | null;
      readonly backendCode: string | null;
      readonly reason: string;
    };

export interface RoleLookupDeps {
  readonly fetchImpl?: typeof fetch;
  readonly supabaseUrl?: string;
  readonly publishableKey?: string;
  readonly timeoutMs?: number;
}

const SERVER_ROLE_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Resolves the calling Firebase user's verified application role from
 * `public.rd_get_current_firebase_role()` using the caller's own verified
 * Firebase ID token. Distinguishes allowlist denials (`UNAUTHORIZED`) from
 * configuration, network, or database failures (`UNAVAILABLE`). Never logs
 * tokens, keys, emails, or UIDs.
 */
export async function resolveVerifiedFirebaseAccountRoleDetailed(
  firebaseIdToken: string,
  deps: RoleLookupDeps = {},
): Promise<ServerRoleResolutionResult> {
  const supabaseUrl = String(
    deps.supabaseUrl ?? process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? '',
  )
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const publishableKey = String(
    deps.publishableKey ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
      '',
  ).trim();

  if (!supabaseUrl || !publishableKey) {
    console.warn('[Auth Role Verification]', {
      stage: 'supabase_allowlist_rpc',
      status: null,
      code: 'SUPABASE_CONFIG_MISSING',
      reason: 'MISSING_ENV',
    });
    return {
      status: 'UNAVAILABLE',
      httpStatus: null,
      backendCode: 'SUPABASE_CONFIG_MISSING',
      reason: 'Supabase role verification configuration is missing on the server.',
    };
  }

  if (!firebaseIdToken.trim()) {
    return {
      status: 'UNAUTHORIZED',
      reason: 'INACTIVE_OR_UNKNOWN',
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    deps.timeoutMs ?? SERVER_ROLE_LOOKUP_TIMEOUT_MS,
  );

  try {
    const callRpc = async (rpcName: string) => {
      const response = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/${rpcName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: publishableKey,
          Authorization: `Bearer ${firebaseIdToken}`,
        },
        body: '{}',
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => null);
      const backendCode =
        !response.ok &&
        payload &&
        typeof payload === 'object' &&
        typeof (payload as Record<string, unknown>).code === 'string'
          ? String((payload as Record<string, unknown>).code)
          : null;
      return { response, payload, backendCode };
    };

    const primary = await callRpc('rd_get_current_firebase_role');
    if (!primary.response.ok) {
      console.warn('[Auth Role Verification]', {
        stage: 'supabase_allowlist_rpc',
        rpc: 'rd_get_current_firebase_role',
        status: primary.response.status,
        code: primary.backendCode,
        reason: 'RPC_ERROR',
      });

      if (primary.backendCode === '42501') {
        const adminCheck = await callRpc('is_rd_firebase_admin');
        if (adminCheck.response.ok && adminCheck.payload === true) {
          return { status: 'AUTHORIZED', role: 'admin' };
        }
        if (adminCheck.response.ok && adminCheck.payload === false) {
          const staffCheck = await callRpc('is_rd_firebase_staff');
          if (staffCheck.response.ok && staffCheck.payload === true) {
            return { status: 'AUTHORIZED', role: 'staff' };
          }
          if (staffCheck.response.ok && staffCheck.payload === false) {
            return { status: 'UNAUTHORIZED', reason: 'NOT_ALLOWLISTED' };
          }
          console.warn('[Auth Role Verification]', {
            stage: 'supabase_allowlist_rpc',
            rpc: 'is_rd_firebase_staff',
            status: staffCheck.response.status,
            code: staffCheck.backendCode,
            reason: 'RPC_ERROR',
          });
        } else if (!adminCheck.response.ok) {
          console.warn('[Auth Role Verification]', {
            stage: 'supabase_allowlist_rpc',
            rpc: 'is_rd_firebase_admin',
            status: adminCheck.response.status,
            code: adminCheck.backendCode,
            reason: 'RPC_ERROR',
          });
        }
      }

      return {
        status: 'UNAVAILABLE',
        httpStatus: primary.response.status,
        backendCode: primary.backendCode,
        reason: 'Could not verify account role with the server.',
      };
    }

    const role = parseServerAccountRole(primary.payload);
    if (!role) {
      return {
        status: 'UNAUTHORIZED',
        reason: 'NOT_ALLOWLISTED',
      };
    }

    return {
      status: 'AUTHORIZED',
      role,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    console.warn('[Auth Role Verification]', {
      stage: 'supabase_allowlist_rpc',
      status: 0,
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      reason: 'FETCH_FAILED',
    });
    return {
      status: 'UNAVAILABLE',
      httpStatus: 0,
      backendCode: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      reason: 'Could not reach the role verification service.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Convenience wrapper returning the verified role string or null on denial/failure.
 */
export async function resolveVerifiedFirebaseAccountRole(
  firebaseIdToken: string,
): Promise<UserRole | null> {
  const result = await resolveVerifiedFirebaseAccountRoleDetailed(firebaseIdToken);
  return result.status === 'AUTHORIZED' ? result.role : null;
}

function isAccessConfigured(): boolean {
  return Boolean(config.access.password && config.access.sessionSecret);
}

function isLegacyDashboardAccessRequired(): boolean {
  return config.access.required || isAccessConfigured();
}

export function isFirebaseAuthenticationEnabled(): boolean {
  return config.firebaseAuth.enabled;
}

export function getDashboardAuthenticationProvider(): DashboardAuthenticationProvider {
  if (isFirebaseAuthenticationEnabled()) return 'firebase-email-password';
  if (isLegacyDashboardAccessRequired()) return 'legacy-password';
  return 'none';
}

export function isDashboardAccessRequired(): boolean {
  return isFirebaseAuthenticationEnabled() || isLegacyDashboardAccessRequired();
}

function sign(value: string): string {
  return createHmac('sha256', config.access.sessionSecret).update(value).digest('base64url');
}

function safeEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function createDashboardAccessToken(): string {
  const expiresAt = Date.now() + config.access.sessionTtlHours * 60 * 60 * 1000;
  const nonce = randomBytes(24).toString('base64url');
  const unsigned = `${nonce}.${expiresAt}`;
  return `${unsigned}.${sign(unsigned)}`;
}

/**
 * Retained only for deployments that intentionally keep the previous local
 * password mechanism. Firebase mode never accepts this token as a bypass.
 */
export function verifyDashboardAccessToken(token: unknown): boolean {
  if (!isLegacyDashboardAccessRequired() || typeof token !== 'string') return false;
  const [nonce, expiryText, signature, extra] = token.split('.');
  if (!nonce || !expiryText || !signature || extra) return false;
  const expiresAt = Number(expiryText);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  return safeEquals(sign(`${nonce}.${expiryText}`), signature);
}

export interface FirebaseIdTokenVerificationFailure {
  readonly ok: false;
  readonly status: 401 | 503;
  readonly code:
    | 'FIREBASE_AUTH_REQUIRED'
    | 'FIREBASE_TOKEN_REVOKED'
    | 'FIREBASE_TOKEN_EXPIRED'
    | 'FIREBASE_REVOCATION_CHECK_UNAVAILABLE';
  readonly error: string;
}

export type FirebaseIdTokenVerificationResult =
  | { readonly ok: true; readonly identity: FirebaseDashboardIdentity }
  | FirebaseIdTokenVerificationFailure;

export interface FirebaseIdTokenVerificationDeps {
  readonly revocationEnabled?: boolean;
  readonly verifyJwt?: (token: string) => Promise<FirebaseDashboardIdentity | null>;
  readonly checkRevocation?: (token: string) => Promise<FirebaseTokenRevocationCheckResult>;
}

async function verifyFirebaseJwtWithJwks(token: string): Promise<FirebaseDashboardIdentity | null> {
  try {
    const projectId = config.firebaseAuth.projectId;
    const { payload } = await jwtVerify(token, firebaseJwks, {
      algorithms: ['RS256'],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      clockTolerance: FIREBASE_TOKEN_CLOCK_TOLERANCE_SECONDS,
    });
    const nowSeconds = Math.floor(Date.now() / 1000);
    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    const issuedAt = payload.iat;
    const authenticatedAt = payload.auth_time;

    if (
      !uid || uid.length > 128
      || typeof issuedAt !== 'number' || issuedAt > nowSeconds + FIREBASE_TOKEN_CLOCK_TOLERANCE_SECONDS
      || typeof authenticatedAt !== 'number' || authenticatedAt > nowSeconds + FIREBASE_TOKEN_CLOCK_TOLERANCE_SECONDS
    ) {
      return null;
    }

    return {
      uid,
      email: typeof payload.email === 'string' ? payload.email : null,
    };
  } catch {
    return null;
  }
}

/**
 * Verifies a Firebase ID token using public signing keys, and—when
 * `FIREBASE_ADMIN_REVOCATION_ENABLED=true`—also enforces live revocation
 * verification via Firebase Admin (`verifyIdToken(token, true)`). Fails closed
 * if the revocation check is unavailable.
 */
export async function verifyFirebaseIdTokenDetailed(
  token: unknown,
  deps: FirebaseIdTokenVerificationDeps = {},
): Promise<FirebaseIdTokenVerificationResult> {
  const bypassConfigGate = typeof deps.verifyJwt === 'function';
  if ((!bypassConfigGate && !isFirebaseAuthenticationEnabled()) || typeof token !== 'string' || !token.trim()) {
    return {
      ok: false,
      status: 401,
      code: 'FIREBASE_AUTH_REQUIRED',
      error: 'Firebase authentication is required.',
    };
  }

  const verifyJwt = deps.verifyJwt ?? verifyFirebaseJwtWithJwks;
  const identity = await verifyJwt(token);
  if (!identity) {
    return {
      ok: false,
      status: 401,
      code: 'FIREBASE_AUTH_REQUIRED',
      error: 'Firebase authentication is required.',
    };
  }

  const revocationEnabled = deps.revocationEnabled ?? firebaseAdminService.isRevocationEnabled();
  if (!revocationEnabled) {
    return { ok: true, identity };
  }

  const checkRevocation = deps.checkRevocation ?? ((idTok: string) => firebaseAdminService.verifyIdTokenWithRevocation(idTok));
  const revocationRes = await checkRevocation(token);
  if (revocationRes.status === 'VALID') {
    if (revocationRes.uid !== identity.uid) {
      return {
        ok: false,
        status: 401,
        code: 'FIREBASE_AUTH_REQUIRED',
        error: 'Firebase token subject mismatch.',
      };
    }
    return { ok: true, identity };
  }

  if (revocationRes.status === 'REVOKED') {
    return {
      ok: false,
      status: 401,
      code: 'FIREBASE_TOKEN_REVOKED',
      error: 'Your session was revoked because this account signed in on another device. Please sign in again.',
    };
  }

  if (revocationRes.status === 'EXPIRED') {
    return {
      ok: false,
      status: 401,
      code: 'FIREBASE_TOKEN_EXPIRED',
      error: 'Your Firebase sign-in token expired. Please sign in again.',
    };
  }

  if (revocationRes.status === 'UNAVAILABLE') {
    return {
      ok: false,
      status: 503,
      code: 'FIREBASE_REVOCATION_CHECK_UNAVAILABLE',
      error: 'Firebase token revocation verification is temporarily unavailable.',
    };
  }

  return {
    ok: false,
    status: 401,
    code: 'FIREBASE_AUTH_REQUIRED',
    error: 'Firebase authentication is required.',
  };
}

/**
 * Convenience wrapper returning identity on success or null on any failure.
 */
export async function verifyFirebaseIdToken(token: unknown): Promise<FirebaseDashboardIdentity | null> {
  const result = await verifyFirebaseIdTokenDetailed(token);
  return result.ok ? result.identity : null;
}

export function getDashboardAccessToken(request: Request): string | null {
  const authorization = String(request.headers.authorization || '');
  if (authorization.startsWith('Bearer ')) return authorization.slice(7).trim() || null;
  const headerToken = request.headers['x-dashboard-access-token'];
  return typeof headerToken === 'string' ? headerToken.trim() || null : null;
}

export async function hasDashboardAccess(token: unknown): Promise<boolean> {
  if (!isDashboardAccessRequired()) return true;
  if (isFirebaseAuthenticationEnabled()) return Boolean(await verifyFirebaseIdToken(token));
  return verifyDashboardAccessToken(token);
}

export function validateDashboardAccessPassword(password: unknown): boolean {
  if (!isLegacyDashboardAccessRequired() || typeof password !== 'string') return false;
  return safeEquals(config.access.password, password);
}

function hasTooManyRecentAttempts(request: Request): boolean {
  const key = request.ip || request.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const current = loginAttempts.get(key);
  if (!current || now - current.windowStartedAt > LOGIN_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, windowStartedAt: now });
    return false;
  }
  current.count += 1;
  return current.count > MAX_LOGIN_ATTEMPTS;
}

export function assertLoginAttemptAllowed(request: Request): boolean {
  return !hasTooManyRecentAttempts(request);
}

export function clearLoginAttempts(request: Request): void {
  const key = request.ip || request.socket.remoteAddress || 'unknown';
  loginAttempts.delete(key);
}

export type AuthorizedFirebaseUserResult =
  | { readonly ok: true; readonly identity: FirebaseDashboardIdentity; readonly authTime: number | null }
  | FirebaseIdTokenVerificationFailure
  | { readonly ok: false; readonly status: 401; readonly code: 'DEPLOYMENT_INVALIDATED'; readonly error: string }
  | { readonly ok: false; readonly status: 403; readonly code: 'ROLE_UNAUTHORIZED'; readonly error: string }
  | {
      readonly ok: false;
      readonly status: 503;
      readonly code: 'ROLE_VERIFICATION_UNAVAILABLE';
      readonly error: string;
    };

export function decodeVerifiedJwtAuthTime(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as { auth_time?: unknown };
    return typeof json.auth_time === 'number' && Number.isFinite(json.auth_time)
      ? Math.floor(json.auth_time)
      : null;
  } catch {
    return null;
  }
}

export function verifyServerReleaseInvalidationSecret(providedSecret: string): boolean {
  const configured = String(process.env.DEPLOYMENT_INVALIDATION_SECRET || '').trim();
  const provided = providedSecret.trim();
  if (!configured || !provided) return false;
  const hashA = createHash('sha256').update(configured, 'utf8').digest();
  const hashB = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(hashA, hashB) && Buffer.byteLength(configured, 'utf8') === Buffer.byteLength(provided, 'utf8');
}

export async function checkServerDeploymentCutoff(
  authTime: number | null,
): Promise<{ readonly invalidated: boolean; readonly generation: number; readonly minAuthTimeEpoch: number }> {
  const memState = deviceSessionRegistry.getDeploymentCutoffState();
  if (memState.minAuthTimeEpoch > 0 && authTime !== null && authTime < memState.minAuthTimeEpoch) {
    return {
      invalidated: true,
      generation: memState.generation,
      minAuthTimeEpoch: memState.minAuthTimeEpoch,
    };
  }

  const supabaseUrl = String(process.env.SUPABASE_URL || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey || authTime === null) {
    return { invalidated: false, generation: memState.generation, minAuthTimeEpoch: memState.minAuthTimeEpoch };
  }

  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/rd_get_deployment_session_state`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: '{}',
    });
    if (!res.ok) {
      return { invalidated: false, generation: 0, minAuthTimeEpoch: 0 };
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const minAuthTimeEpoch =
      typeof raw?.minAuthTimeEpoch === 'number' && Number.isFinite(raw.minAuthTimeEpoch)
        ? Math.floor(raw.minAuthTimeEpoch)
        : 0;
    const generation =
      typeof raw?.generation === 'number' && Number.isFinite(raw.generation)
        ? Math.floor(raw.generation)
        : 0;
    return {
      invalidated: minAuthTimeEpoch > 0 && authTime < minAuthTimeEpoch,
      generation,
      minAuthTimeEpoch,
    };
  } catch {
    return { invalidated: false, generation: 0, minAuthTimeEpoch: 0 };
  }
}

function sanitizeServerStaffAccessPermissions(raw: unknown): StaffAccessPermissions {
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const validModeSet = new Set<string>(STAFF_OPERATIONAL_MODE_KEYS);
  const validPageSet = new Set<string>(STAFF_OPERATIONAL_PAGE_KEYS);
  const allowedModes: StaffOperationalModeKey[] = Array.isArray(row.allowedModes)
    ? row.allowedModes.filter((item): item is StaffOperationalModeKey => typeof item === 'string' && validModeSet.has(item))
    : [];
  const allowedPages: StaffOperationalPageKey[] = Array.isArray(row.allowedPages)
    ? row.allowedPages.filter((item): item is StaffOperationalPageKey => typeof item === 'string' && validPageSet.has(item))
    : [];
  return {
    allowedModes: [...new Set(allowedModes)],
    allowedPages: [...new Set(allowedPages)],
  };
}

async function resolveServerStaffAccessPermissions(
  token: string,
  role: UserRole,
): Promise<
  | { readonly ok: true; readonly permissions: StaffAccessPermissions }
  | { readonly ok: false; readonly status: 403 | 503; readonly code: string; readonly error: string }
> {
  if (role === 'admin') {
    return { ok: true, permissions: FULL_ADMIN_STAFF_PERMISSIONS };
  }
  const supabaseUrl = String(process.env.SUPABASE_URL || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const publishableKey = String(
    process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_SECRET_KEY || '',
  ).trim();

  if (!supabaseUrl || !publishableKey) {
    return { ok: true, permissions: { allowedModes: [], allowedPages: [] } };
  }

  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/rd_get_current_staff_access`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
      },
      body: '{}',
    });
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const pgCode = String(payload?.code || '').toUpperCase();
      if (pgCode === 'PGRST202' || pgCode === '42883' || res.status === 404) {
        return { ok: true, permissions: { allowedModes: [], allowedPages: [] } };
      }
      if (pgCode === '42501' || res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: 403,
          code: 'ROLE_UNAUTHORIZED',
          error: 'This staff account does not have active permissions.',
        };
      }
      return {
        ok: false,
        status: 503,
        code: 'ROLE_VERIFICATION_UNAVAILABLE',
        error: 'Could not verify staff operational permissions.',
      };
    }

    return { ok: true, permissions: sanitizeServerStaffAccessPermissions(payload) };
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'ROLE_VERIFICATION_UNAVAILABLE',
      error: 'Could not verify staff operational permissions.',
    };
  }
}

export async function verifyAuthorizedFirebaseUserDetailed(
  token: unknown,
): Promise<AuthorizedFirebaseUserResult> {
  const verified = await verifyFirebaseIdTokenDetailed(token);
  if (!verified.ok) return verified;
  if (typeof token !== 'string') {
    return {
      ok: false,
      status: 401,
      code: 'FIREBASE_AUTH_REQUIRED',
      error: 'Firebase authentication is required.',
    };
  }

  const authTime = decodeVerifiedJwtAuthTime(token);
  const cutoffCheck = await checkServerDeploymentCutoff(authTime);
  if (cutoffCheck.invalidated) {
    return {
      ok: false,
      status: 401,
      code: 'DEPLOYMENT_INVALIDATED',
      error: DEPLOYMENT_INVALIDATED_MESSAGE,
    };
  }

  const roleRes = await resolveVerifiedFirebaseAccountRoleDetailed(token);
  if (roleRes.status === 'UNAVAILABLE') {
    return {
      ok: false,
      status: 503,
      code: 'ROLE_VERIFICATION_UNAVAILABLE',
      error: 'Could not verify your account role with the server. Please try again.',
    };
  }
  if (roleRes.status !== 'AUTHORIZED') {
    return {
      ok: false,
      status: 403,
      code: 'ROLE_UNAUTHORIZED',
      error: 'This account is not approved for RD Game Zone dashboard access.',
    };
  }

  return {
    ok: true,
    identity: {
      ...verified.identity,
      role: roleRes.role,
    },
    authTime,
  };
}

export async function verifyAuthorizedFirebaseUser(
  token: unknown,
): Promise<FirebaseDashboardIdentity | null> {
  const res = await verifyAuthorizedFirebaseUserDetailed(token);
  return res.ok ? res.identity : null;
}

export async function requireDashboardAccess(request: Request, response: Response, next: NextFunction): Promise<void> {
  if (!isDashboardAccessRequired()) {
    next();
    return;
  }

  const token = getDashboardAccessToken(request);
  if (isFirebaseAuthenticationEnabled()) {
    const verified = await verifyFirebaseIdTokenDetailed(token);
    if (!verified.ok || !token) {
      const failure = !verified.ok
        ? verified
        : { status: 401, code: 'FIREBASE_AUTH_REQUIRED', error: 'Firebase authentication is required.' };
      response.status(failure.status).json({
        error: failure.error,
        code: failure.code,
      });
      return;
    }
    const identity = verified.identity;
    const authTime = decodeVerifiedJwtAuthTime(token);

    const cutoffCheck = await checkServerDeploymentCutoff(authTime);
    if (cutoffCheck.invalidated) {
      response.status(401).json({
        error: DEPLOYMENT_INVALIDATED_MESSAGE,
        code: 'DEPLOYMENT_INVALIDATED',
        globalDeploymentGeneration: cutoffCheck.generation,
        minAuthTimeEpoch: cutoffCheck.minAuthTimeEpoch,
      });
      return;
    }

    const roleRes = await resolveVerifiedFirebaseAccountRoleDetailed(token);
    if (roleRes.status === 'UNAVAILABLE') {
      response.status(503).json({
        error: 'Could not verify your account role with the server. Please try again.',
        code: 'ROLE_VERIFICATION_UNAVAILABLE',
      });
      return;
    }
    if (roleRes.status !== 'AUTHORIZED') {
      response.status(403).json({
        error: 'This account is not approved for RD Game Zone dashboard access.',
        code: 'ROLE_UNAUTHORIZED',
      });
      return;
    }
    const role = roleRes.role;

    const permsRes = await resolveServerStaffAccessPermissions(token, role);
    if (!permsRes.ok) {
      response.status(permsRes.status).json({
        error: permsRes.error,
        code: permsRes.code,
      });
      return;
    }

    const headerSessionRaw = request.headers['x-rd-device-session-id'];
    const headerSessionId = typeof headerSessionRaw === 'string' ? sanitizeSessionId(headerSessionRaw) : null;
    const headerVersionRaw = request.headers['x-rd-device-session-version'];
    const headerVersionParsed = typeof headerVersionRaw === 'string' && headerVersionRaw.trim()
      ? Number(headerVersionRaw)
      : null;
    const headerVersion =
      typeof headerVersionParsed === 'number' && Number.isInteger(headerVersionParsed) && headerVersionParsed >= 1
        ? headerVersionParsed
        : null;

    if (
      deviceSessionRegistry.isUnavailable
      || deviceSessionRegistry.isPersistent
      || headerSessionId
      || deviceSessionRegistry.getActiveSession(identity.uid)
    ) {
      try {
        const sessionCheck = await deviceSessionRegistry.verifyActiveRequestSession(
          identity.uid,
          headerSessionId,
          headerVersion,
          authTime,
        );
        if (!sessionCheck.valid) {
          if (sessionCheck.deploymentInvalidated) {
            response.status(401).json({
              error: sessionCheck.message || DEPLOYMENT_INVALIDATED_MESSAGE,
              code: 'DEPLOYMENT_INVALIDATED',
            });
            return;
          }
          response.status(409).json({
            error: sessionCheck.message || SESSION_SUPERSEDED_MESSAGE,
            code: 'SESSION_SUPERSEDED',
          });
          return;
        }
      } catch (err) {
        if (err instanceof DeviceSessionBackendError) {
          response.status(err.status).json({
            error: err.message,
            code: err.code,
          });
          return;
        }
        response.status(503).json({
          error: 'Could not verify active device session.',
          code: 'DEVICE_SESSION_DB_UNAVAILABLE',
        });
        return;
      }
    }

    const scoped = request as RoleScopedRequest;
    scoped.firebaseUid = identity.uid;
    scoped.userRole = role;
    scoped.staffPermissions = permsRes.permissions;
    if (headerSessionId) {
      scoped.deviceSessionId = headerSessionId;
    }
    next();
    return;
  }

  if (verifyDashboardAccessToken(token)) {
    next();
    return;
  }

  response.status(401).json({
    error: 'Dashboard access is required.',
    code: 'DASHBOARD_ACCESS_REQUIRED',
  });
}
