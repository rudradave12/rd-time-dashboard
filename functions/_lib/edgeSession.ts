export interface PagesEnv {
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_ADMIN_REVOCATION_ENABLED?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  DEVICE_SESSION_TTL_HOURS?: string;
  RD_POS_WALLET_SPLIT_MIGRATION_APPLIED?: string;
  DEPLOYMENT_INVALIDATION_SECRET?: string;
  RD_FIREBASE_JWKS_URL?: string;
  RD_IDENTITY_TOOLKIT_BASE_URL?: string;
  RD_OAUTH2_TOKEN_URL?: string;
}

export interface PagesEventContext<E = PagesEnv> {
  request: Request;
  env: E;
  params: Record<string, string | string[]>;
  waitUntil(promise: Promise<unknown>): void;
  next(input?: Request | string, init?: RequestInit): Promise<Response>;
}

export type PagesHandler<E = PagesEnv> = (context: PagesEventContext<E>) => Response | Promise<Response>;

const DEFAULT_FIREBASE_PROJECT_ID = 'rd-time-management-web';
const DEFAULT_FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const DEFAULT_IDENTITY_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';
const DEFAULT_OAUTH2_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLOCK_SKEW_SECONDS = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_REFETCH_COOLDOWN_MS = 15 * 1000;

export const SESSION_SUPERSEDED_MESSAGE =
  'Your account was signed in on another device. Please sign in again.';

export const SESSION_TAKEOVER_REAUTH_MESSAGE =
  'Previous device signed out and its tokens were revoked. Please sign in again on this device to complete the switch.';

export const SESSION_TAKEOVER_UNAVAILABLE_MESSAGE =
  'Session takeover is temporarily unavailable because trusted Firebase Admin revocation is not configured on the backend.';

interface CachedJwks {
  fetchedAt: number;
  keysByKid: Map<string, JsonWebKey>;
}

const jwksCache = new Map<string, CachedJwks>();

export function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders ?? {}),
    },
  });
}

export function isFlagEnabled(value: string | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed === '1' || trimmed === 'true';
}

export function normalizeSupabaseUrl(raw: string | undefined): string {
  return String(raw || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

export function resolveBackendConfig(env: PagesEnv) {
  const publicEnv = env as unknown as {
    readonly VITE_SUPABASE_URL?: string;
    readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
    readonly VITE_FIREBASE_PROJECT_ID?: string;
  };
  const supabaseUrl = normalizeSupabaseUrl(env.SUPABASE_URL || publicEnv.VITE_SUPABASE_URL);
  const serviceRoleKey = String(
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '',
  ).trim();
  const publishableKey = String(
    env.SUPABASE_PUBLISHABLE_KEY || publicEnv.VITE_SUPABASE_PUBLISHABLE_KEY || '',
  ).trim();
  const firebaseProjectId = String(
    env.FIREBASE_PROJECT_ID || publicEnv.VITE_FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID,
  ).trim();
  const ttlRaw = Number(env.DEVICE_SESSION_TTL_HOURS);
  const ttlHours = Number.isFinite(ttlRaw) ? Math.max(1, Math.min(Math.round(ttlRaw), 168)) : 12;

  return {
    supabaseUrl,
    serviceRoleKey,
    publishableKey,
    firebaseProjectId,
    ttlHours,
    revocationEnabled: isFlagEnabled(env.FIREBASE_ADMIN_REVOCATION_ENABLED),
    walletSplitOperatorEnabled: isFlagEnabled(env.RD_POS_WALLET_SPLIT_MIGRATION_APPLIED),
    jwksUrl: String(env.RD_FIREBASE_JWKS_URL || DEFAULT_FIREBASE_JWKS_URL).trim(),
    identityToolkitBaseUrl: String(
      env.RD_IDENTITY_TOOLKIT_BASE_URL || DEFAULT_IDENTITY_TOOLKIT_BASE,
    )
      .trim()
      .replace(/\/+$/, ''),
    oauth2TokenUrl: String(env.RD_OAUTH2_TOKEN_URL || DEFAULT_OAUTH2_TOKEN_URL).trim(),
  };
}

export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  const altHeader = request.headers.get('x-dashboard-access-token') || '';
  return altHeader.trim() || null;
}

export function sanitizeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 16 || trimmed.length > 128) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeDeviceLabel(raw: unknown): string {
  const cleaned = typeof raw === 'string'
    ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  return cleaned ? cleaned.slice(0, 100) : 'Dashboard Browser';
}

export function deriveDeviceId(sessionId: string): string {
  return `dev_${sessionId.slice(0, 60)}`;
}

function decodeBase64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function encodeBytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const bytes = decodeBase64UrlToBytes(segment);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function fetchJwksForUrl(jwksUrl: string, forceRefresh = false): Promise<Map<string, JsonWebKey>> {
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);
  if (cached && !forceRefresh && now - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keysByKid;
  }
  if (cached && forceRefresh && now - cached.fetchedAt < JWKS_REFETCH_COOLDOWN_MS) {
    return cached.keysByKid;
  }

  const response = await fetch(jwksUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`JWKS fetch failed (${response.status})`);
  }
  const payload = (await response.json()) as Record<string, unknown>;
  const map = new Map<string, JsonWebKey>();

  if (Array.isArray(payload.keys)) {
    for (const keyObj of payload.keys) {
      if (keyObj && typeof keyObj === 'object' && typeof (keyObj as { kid?: unknown }).kid === 'string') {
        map.set((keyObj as { kid: string }).kid, keyObj as JsonWebKey);
      }
    }
  } else {
    // Google x509 / custom JWK object map keyed by kid
    for (const [kid, val] of Object.entries(payload)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        map.set(kid, val as JsonWebKey);
      }
    }
  }

  if (map.size === 0) {
    throw new Error('No signing keys found in JWKS payload.');
  }

  jwksCache.set(jwksUrl, { fetchedAt: now, keysByKid: map });
  return map;
}

export interface VerifiedFirebaseJwt {
  readonly uid: string;
  readonly email: string | null;
  readonly authTime: number;
  readonly issuedAt: number;
  readonly sessionVerClaim: number | null;
}

export async function verifyFirebaseJwtEdge(
  token: string,
  projectId: string,
  jwksUrl: string,
): Promise<
  | { readonly ok: true; readonly identity: VerifiedFirebaseJwt }
  | { readonly ok: false; readonly expired: boolean; readonly unavailable?: boolean }
> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, expired: false };
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    return { ok: false, expired: false };
  }

  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);
  if (!header || !payload) {
    return { ok: false, expired: false };
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    return { ok: false, expired: false };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : null;
  const iat = typeof payload.iat === 'number' ? payload.iat : null;
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : null;
  const iss = typeof payload.iss === 'string' ? payload.iss : '';
  const aud = typeof payload.aud === 'string' ? payload.aud : '';
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const firebaseClaim =
    payload.firebase && typeof payload.firebase === 'object' && !Array.isArray(payload.firebase)
      ? (payload.firebase as Record<string, unknown>)
      : null;
  const signInProvider = typeof firebaseClaim?.sign_in_provider === 'string'
    ? firebaseClaim.sign_in_provider
    : '';

  if (
    !sub
    || sub.length > 128
    || iss !== `https://securetoken.google.com/${projectId}`
    || aud !== projectId
    || signInProvider === 'anonymous'
    || iat === null
    || iat > nowSec + CLOCK_SKEW_SECONDS
    || authTime === null
    || authTime > nowSec + CLOCK_SKEW_SECONDS
    || exp === null
  ) {
    return { ok: false, expired: false };
  }

  if (exp <= nowSec - CLOCK_SKEW_SECONDS) {
    return { ok: false, expired: true };
  }

  let keys: Map<string, JsonWebKey>;
  try {
    keys = await fetchJwksForUrl(jwksUrl, false);
  } catch {
    return { ok: false, expired: false, unavailable: true };
  }

  try {
    let jwk = keys.get(header.kid);
    if (!jwk) {
      try {
        keys = await fetchJwksForUrl(jwksUrl, true);
      } catch {
        return { ok: false, expired: false, unavailable: true };
      }
      jwk = keys.get(header.kid);
    }
    if (!jwk || !jwk.n || !jwk.e) {
      return { ok: false, expired: false };
    }

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const sigBytes = decodeBase64UrlToBytes(sigB64);
    const dataBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigBuf = new Uint8Array(sigBytes).buffer;
    const dataBuf = new Uint8Array(dataBytes).buffer;
    const verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sigBuf, dataBuf);
    if (!verified) {
      return { ok: false, expired: false };
    }

    const rawSessionVer = payload.session_ver;
    const parsedSessionVer =
      typeof rawSessionVer === 'number' && Number.isInteger(rawSessionVer) && rawSessionVer >= 1
        ? rawSessionVer
        : typeof rawSessionVer === 'string' && /^\d+$/.test(rawSessionVer.trim())
          ? Number(rawSessionVer.trim())
          : null;

    return {
      ok: true,
      identity: {
        uid: sub,
        email: typeof payload.email === 'string' ? payload.email : null,
        authTime,
        issuedAt: iat,
        sessionVerClaim: parsedSessionVer,
      },
    };
  } catch {
    return { ok: false, expired: false };
  }
}

interface ParsedServiceAccount {
  readonly clientEmail: string;
  readonly privateKeyPem: string;
  readonly projectId: string | null;
}

function resolveServiceAccountCredentials(
  env: PagesEnv,
  expectedProjectId: string,
):
  | { readonly ok: true; readonly creds: ParsedServiceAccount }
  | { readonly ok: false; readonly reason: 'CREDENTIALS_UNAVAILABLE' | 'PROJECT_MISMATCH' | 'INVALID_CREDENTIAL_CONFIG' } {
  const rawJson = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() || '';
  const rawPairEmail = String(env.FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL || '').trim();
  const rawPairKey = String(env.FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();

  if (!rawJson && !rawPairEmail && !rawPairKey) {
    return { ok: false, reason: 'CREDENTIALS_UNAVAILABLE' };
  }

  let clientEmail = rawPairEmail;
  let privateKeyPem = rawPairKey;
  let projectId: string | null = null;

  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, reason: 'INVALID_CREDENTIAL_CONFIG' };
      }
      const saObj = parsed as Record<string, unknown>;
      clientEmail = typeof saObj.client_email === 'string' ? saObj.client_email.trim() : '';
      privateKeyPem = typeof saObj.private_key === 'string'
        ? saObj.private_key.replace(/\\n/g, '\n').trim()
        : '';
      if (typeof saObj.project_id === 'string' && saObj.project_id.trim()) {
        projectId = saObj.project_id.trim();
      }
    } catch {
      return { ok: false, reason: 'INVALID_CREDENTIAL_CONFIG' };
    }
  }

  if (projectId && projectId !== expectedProjectId) {
    return { ok: false, reason: 'PROJECT_MISMATCH' };
  }
  if (!clientEmail || !clientEmail.includes('@') || !privateKeyPem.includes('PRIVATE KEY')) {
    return { ok: false, reason: 'INVALID_CREDENTIAL_CONFIG' };
  }

  return {
    ok: true,
    creds: { clientEmail, privateKeyPem, projectId },
  };
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

async function mintGoogleAdminAccessToken(env: PagesEnv): Promise<
  | { readonly ok: true; readonly accessToken: string }
  | { readonly ok: false; readonly reason: 'CREDENTIALS_UNAVAILABLE' | 'PROJECT_MISMATCH' | 'INVALID_CREDENTIAL_CONFIG' | 'INIT_FAILED' }
> {
  const cfg = resolveBackendConfig(env);
  const sa = resolveServiceAccountCredentials(env, cfg.firebaseProjectId);
  if (!sa.ok) {
    return { ok: false, reason: sa.reason };
  }

  try {
    const keyBuf = pemToArrayBuffer(sa.creds.privateKeyPem);
    const privateKey = await crypto.subtle.importKey(
      'pkcs8',
      keyBuf,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const headerB64 = encodeBytesToBase64Url(
      new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    );
    const claimB64 = encodeBytesToBase64Url(
      new TextEncoder().encode(
        JSON.stringify({
          iss: sa.creds.clientEmail,
          scope: 'https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/firebase',
          aud: cfg.oauth2TokenUrl,
          iat: nowSec,
          exp: nowSec + 300,
        }),
      ),
    );
    const signingInput = `${headerB64}.${claimB64}`;
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      privateKey,
      new TextEncoder().encode(signingInput),
    );
    const assertion = `${signingInput}.${encodeBytesToBase64Url(new Uint8Array(signature))}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetch(cfg.oauth2TokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      return { ok: false, reason: 'INIT_FAILED' };
    }
    const tokenJson = (await res.json()) as { access_token?: unknown };
    if (typeof tokenJson.access_token !== 'string' || !tokenJson.access_token) {
      return { ok: false, reason: 'INIT_FAILED' };
    }
    return { ok: true, accessToken: tokenJson.access_token };
  } catch {
    return { ok: false, reason: 'INIT_FAILED' };
  }
}

export async function checkFirebaseUserRevocationEdge(
  uid: string,
  authTimeSec: number,
  env: PagesEnv,
): Promise<
  | { readonly status: 'VALID'; readonly existingCustomClaims: Record<string, unknown> }
  | { readonly status: 'REVOKED' }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string }
> {
  const cfg = resolveBackendConfig(env);
  const access = await mintGoogleAdminAccessToken(env);
  if (!access.ok) {
    return { status: 'UNAVAILABLE', reason: access.reason };
  }

  try {
    const res = await fetch(
      `${cfg.identityToolkitBaseUrl}/projects/${encodeURIComponent(cfg.firebaseProjectId)}/accounts:lookup`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify({ localId: [uid] }),
      },
    );
    if (!res.ok) {
      return { status: 'UNAVAILABLE', reason: `LOOKUP_HTTP_${res.status}` };
    }
    const data = (await res.json()) as {
      users?: Array<{ disabled?: boolean; validSince?: string | number; customAttributes?: string }>;
    };
    const user = Array.isArray(data.users) ? data.users[0] : null;
    if (!user || user.disabled) {
      return { status: 'REVOKED' };
    }
    const validSince = Number(user.validSince || 0);
    if (Number.isFinite(validSince) && validSince > 0 && authTimeSec < validSince) {
      return { status: 'REVOKED' };
    }

    let existingCustomClaims: Record<string, unknown> = {};
    if (typeof user.customAttributes === 'string' && user.customAttributes.trim()) {
      try {
        const parsed = JSON.parse(user.customAttributes) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existingCustomClaims = parsed as Record<string, unknown>;
        }
      } catch {
        existingCustomClaims = {};
      }
    }
    return { status: 'VALID', existingCustomClaims };
  } catch {
    return { status: 'UNAVAILABLE', reason: 'LOOKUP_NETWORK_ERROR' };
  }
}

export async function revokeAndUpdateFirebaseSessionClaimEdge(
  uid: string,
  options: { readonly revokeTokens: boolean; readonly sessionVersion?: number },
  env: PagesEnv,
): Promise<{ readonly attempted: boolean; readonly revoked: boolean; readonly reason: string }> {
  const cfg = resolveBackendConfig(env);
  if (!cfg.revocationEnabled) {
    return { attempted: false, revoked: false, reason: 'ADMIN_SDK_NOT_CONFIGURED' };
  }

  const access = await mintGoogleAdminAccessToken(env);
  if (!access.ok) {
    return { attempted: false, revoked: false, reason: access.reason };
  }

  try {
    // Preserve existing claims (especially `role: "authenticated"`) before updating `session_ver`
    let mergedClaims: Record<string, unknown> = { role: 'authenticated' };
    const lookupRes = await fetch(
      `${cfg.identityToolkitBaseUrl}/projects/${encodeURIComponent(cfg.firebaseProjectId)}/accounts:lookup`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify({ localId: [uid] }),
      },
    );
    if (lookupRes.ok) {
      const lookupJson = (await lookupRes.json()) as {
        users?: Array<{ customAttributes?: string }>;
      };
      const rawAttrs = lookupJson.users?.[0]?.customAttributes;
      if (typeof rawAttrs === 'string' && rawAttrs.trim()) {
        try {
          const parsed = JSON.parse(rawAttrs) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            mergedClaims = { role: 'authenticated', ...(parsed as Record<string, unknown>) };
          }
        } catch {
          mergedClaims = { role: 'authenticated' };
        }
      }
    }

    const updateBody: Record<string, unknown> = { localId: uid };
    if (options.revokeTokens) {
      updateBody.validSince = Math.floor(Date.now() / 1000);
    }
    if (typeof options.sessionVersion === 'number' && Number.isInteger(options.sessionVersion) && options.sessionVersion >= 1) {
      mergedClaims.session_ver = options.sessionVersion;
      updateBody.customAttributes = JSON.stringify(mergedClaims);
    }

    const updateRes = await fetch(
      `${cfg.identityToolkitBaseUrl}/projects/${encodeURIComponent(cfg.firebaseProjectId)}/accounts:update`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify(updateBody),
      },
    );
    if (!updateRes.ok) {
      return { attempted: true, revoked: false, reason: 'REVOCATION_FAILED' };
    }
    return {
      attempted: true,
      revoked: true,
      reason: options.revokeTokens ? 'REVOKED' : 'CLAIM_UPDATED',
    };
  } catch {
    return { attempted: true, revoked: false, reason: 'REVOCATION_FAILED' };
  }
}

export function parseStaffRolePayload(
  raw: unknown,
): { readonly status: 'VALID'; readonly role: 'admin' | 'staff' } | { readonly status: 'INACTIVE' } | { readonly status: 'UNLISTED' } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj.active === false) {
      return { status: 'INACTIVE' };
    }
    const roleVal = typeof obj.role === 'string' ? obj.role.trim().toLowerCase() : '';
    if (roleVal === 'admin' || roleVal === 'staff') {
      return { status: 'VALID', role: roleVal };
    }
    return { status: 'UNLISTED' };
  }

  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (normalized === 'admin' || normalized === 'staff') {
    return { status: 'VALID', role: normalized };
  }
  return { status: 'UNLISTED' };
}

export function getRevocationConfigurationStatus(env: PagesEnv): {
  readonly configured: boolean;
  readonly reason: 'READY' | 'ADMIN_SDK_NOT_CONFIGURED' | 'CREDENTIALS_UNAVAILABLE' | 'PROJECT_MISMATCH' | 'INVALID_CREDENTIAL_CONFIG';
} {
  const cfg = resolveBackendConfig(env);
  if (!cfg.revocationEnabled) {
    return { configured: false, reason: 'ADMIN_SDK_NOT_CONFIGURED' };
  }
  const sa = resolveServiceAccountCredentials(env, cfg.firebaseProjectId);
  if (!sa.ok) {
    return { configured: false, reason: sa.reason };
  }
  return { configured: true, reason: 'READY' };
}

export async function validateFirebaseAdminInitializationEdge(env: PagesEnv): Promise<{
  readonly configured: boolean;
  readonly reason: 'READY' | 'ADMIN_SDK_NOT_CONFIGURED' | 'CREDENTIALS_UNAVAILABLE' | 'PROJECT_MISMATCH' | 'INVALID_CREDENTIAL_CONFIG';
}> {
  const cfg = resolveBackendConfig(env);
  if (!cfg.revocationEnabled) {
    return { configured: false, reason: 'ADMIN_SDK_NOT_CONFIGURED' };
  }
  const sa = resolveServiceAccountCredentials(env, cfg.firebaseProjectId);
  if (!sa.ok) {
    return { configured: false, reason: sa.reason };
  }
  try {
    const keyBuf = pemToArrayBuffer(sa.creds.privateKeyPem);
    await crypto.subtle.importKey(
      'pkcs8',
      keyBuf,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    return { configured: true, reason: 'READY' };
  } catch {
    return { configured: false, reason: 'INVALID_CREDENTIAL_CONFIG' };
  }
}

export function isServiceAccountConfiguredEdge(env: PagesEnv): boolean {
  return getRevocationConfigurationStatus(env).configured;
}

export async function callServiceRoleRpc<T>(
  rpcName: string,
  body: Record<string, unknown>,
  env: PagesEnv,
): Promise<{ readonly ok: true; readonly data: T } | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }> {
  const cfg = resolveBackendConfig(env);
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey) {
    return {
      ok: false,
      status: 503,
      code: 'DEVICE_SESSION_BACKEND_UNCONFIGURED',
      error: 'Persistent device-session backend is not configured on Cloudflare Pages.',
    };
  }

  let response: Response;
  try {
    response = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/${rpcName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.serviceRoleKey,
        Authorization: `Bearer ${cfg.serviceRoleKey}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: 'DEVICE_SESSION_DB_UNAVAILABLE',
      error: err instanceof Error ? `Device session database unreachable: ${err.message}` : 'Device session database unreachable.',
    };
  }

  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    let pgCode = '';
    let pgMessage = raw;
    try {
      const parsed = JSON.parse(raw) as { code?: string; message?: string };
      pgCode = String(parsed.code || '').toUpperCase();
      pgMessage = String(parsed.message || raw);
    } catch {
      // non-JSON
    }

    if (
      response.status === 404
      || pgCode === 'PGRST202'
      || pgCode === 'PGRST205'
      || pgCode === '42883'
      || pgCode === '42P01'
      || /could not find the function/i.test(pgMessage)
    ) {
      return {
        ok: false,
        status: 503,
        code: 'MIGRATION_NOT_APPLIED',
        error: `Persistent device-session migration is not applied yet: ${rpcName} missing.`,
      };
    }
    if (response.status === 401 || response.status === 403 || pgCode === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'PERMISSION_DENIED',
        error: pgMessage || 'Device-session backend authorization failed.',
      };
    }
    if (pgCode === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'VALIDATION_ERROR',
        error: pgMessage || 'Takeover idempotency key conflict.',
      };
    }
    if (pgCode === '22023') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: pgMessage || 'Invalid device-session request parameters.',
      };
    }
    return {
      ok: false,
      status: response.status >= 500 ? 503 : response.status,
      code: response.status >= 500 ? 'DEVICE_SESSION_DB_UNAVAILABLE' : 'SERVER_ERROR',
      error: `Supabase RPC ${rpcName} failed (${response.status}): ${pgMessage || 'Unknown error'}`,
    };
  }

  return { ok: true, data: (await response.json()) as T };
}

export const DEPLOYMENT_INVALIDATED_MESSAGE =
  'A new application version has been deployed. Please sign in again to continue.';

export interface DeploymentSessionState {
  readonly generation: number;
  readonly minAuthTimeEpoch: number;
  readonly lastReleaseId: string | null;
  readonly lastCommitSha: string | null;
  readonly lastDeploymentUrl: string | null;
  readonly invalidatedAtIso: string | null;
  readonly invalidatedBy: string | null;
  readonly updatedAtIso: string | null;
}

export interface AdvanceDeploymentCutoffResult {
  readonly ok: boolean;
  readonly idempotentReplay: boolean;
  readonly releaseId: string;
  readonly generation: number;
  readonly minAuthTimeEpoch: number;
  readonly invalidatedSessionsCount: number;
}

export async function constantTimeEqualEdge(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false;
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = a.length ^ b.length;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

export async function fetchDeploymentSessionStateEdge(env: PagesEnv): Promise<
  | { readonly ok: true; readonly supported: boolean; readonly state: DeploymentSessionState }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const rpcRes = await callServiceRoleRpc<Partial<DeploymentSessionState>>(
    'rd_get_deployment_session_state',
    {},
    env,
  );
  if (!rpcRes.ok) {
    if (rpcRes.code === 'MIGRATION_NOT_APPLIED') {
      return {
        ok: true,
        supported: false,
        state: {
          generation: 0,
          minAuthTimeEpoch: 0,
          lastReleaseId: null,
          lastCommitSha: null,
          lastDeploymentUrl: null,
          invalidatedAtIso: null,
          invalidatedBy: null,
          updatedAtIso: null,
        },
      };
    }
    return rpcRes;
  }

  const raw = rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {};
  const generation = typeof raw.generation === 'number' && Number.isFinite(raw.generation)
    ? Math.max(0, Math.floor(raw.generation))
    : 0;
  const minAuthTimeEpoch = typeof raw.minAuthTimeEpoch === 'number' && Number.isFinite(raw.minAuthTimeEpoch)
    ? Math.max(0, Math.floor(raw.minAuthTimeEpoch))
    : 0;

  return {
    ok: true,
    supported: true,
    state: {
      generation,
      minAuthTimeEpoch,
      lastReleaseId: typeof raw.lastReleaseId === 'string' ? raw.lastReleaseId : null,
      lastCommitSha: typeof raw.lastCommitSha === 'string' ? raw.lastCommitSha : null,
      lastDeploymentUrl: typeof raw.lastDeploymentUrl === 'string' ? raw.lastDeploymentUrl : null,
      invalidatedAtIso: typeof raw.invalidatedAtIso === 'string' ? raw.invalidatedAtIso : null,
      invalidatedBy: typeof raw.invalidatedBy === 'string' ? raw.invalidatedBy : null,
      updatedAtIso: typeof raw.updatedAtIso === 'string' ? raw.updatedAtIso : null,
    },
  };
}

export async function advanceDeploymentCutoffEdge(
  params: {
    readonly releaseId: string;
    readonly commitSha?: string | null;
    readonly deploymentUrl?: string | null;
    readonly environment: string;
    readonly actor?: string | null;
    readonly minAuthTimeEpoch?: number | null;
  },
  env: PagesEnv,
) {
  return callServiceRoleRpc<AdvanceDeploymentCutoffResult>(
    'rd_backend_advance_deployment_cutoff',
    {
      p_release_id: params.releaseId,
      p_commit_sha: params.commitSha ?? null,
      p_deployment_url: params.deploymentUrl ?? null,
      p_environment: params.environment,
      p_actor: params.actor ?? 'cloudflare-release-cutover',
      p_min_auth_time_epoch:
        typeof params.minAuthTimeEpoch === 'number' && Number.isFinite(params.minAuthTimeEpoch)
          ? Math.floor(params.minAuthTimeEpoch)
          : null,
    },
    env,
  );
}

export async function createOrLookupFirebaseStaffUserEdge(
  params: {
    readonly email: string;
    readonly password: string;
    readonly displayName?: string | null;
  },
  env: PagesEnv,
): Promise<
  | {
      readonly ok: true;
      readonly uid: string;
      readonly email: string;
      readonly displayName: string | null;
      readonly createdNew: boolean;
    }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const cfg = resolveBackendConfig(env);
  const access = await mintGoogleAdminAccessToken(env);
  if (!access.ok) {
    return {
      ok: false,
      status: 503,
      code: 'FIREBASE_ADMIN_UNAVAILABLE',
      error: `Firebase Admin SDK credential is required to provision accounts (${access.reason}).`,
    };
  }

  try {
    const lookupRes = await fetch(
      `${cfg.identityToolkitBaseUrl}/projects/${encodeURIComponent(cfg.firebaseProjectId)}/accounts:lookup`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify({ email: [normalizedEmail] }),
      },
    );

    if (lookupRes.ok) {
      const lookupJson = (await lookupRes.json().catch(() => ({}))) as {
        users?: Array<{ localId?: string; email?: string; displayName?: string; disabled?: boolean }>;
      };
      const existingUser = Array.isArray(lookupJson.users) ? lookupJson.users[0] : undefined;
      if (existingUser?.localId) {
        if (existingUser.disabled) {
          return {
            ok: false,
            status: 409,
            code: 'FIREBASE_USER_DISABLED',
            error: 'An existing Firebase user with this email is disabled in Firebase Authentication.',
          };
        }
        return {
          ok: true,
          uid: existingUser.localId,
          email: (existingUser.email || normalizedEmail).toLowerCase(),
          displayName: existingUser.displayName || params.displayName?.trim() || null,
          createdNew: false,
        };
      }
    }

    const createPayload: Record<string, unknown> = {
      email: normalizedEmail,
      password: params.password,
      emailVerified: true,
      disabled: false,
    };
    if (params.displayName?.trim()) {
      createPayload.displayName = params.displayName.trim();
    }

    const createRes = await fetch(
      `${cfg.identityToolkitBaseUrl}/projects/${encodeURIComponent(cfg.firebaseProjectId)}/accounts`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify(createPayload),
      },
    );

    const createJson = (await createRes.json().catch(() => ({}))) as {
      localId?: string;
      email?: string;
      displayName?: string;
      error?: { message?: string };
    };

    if (!createRes.ok || !createJson.localId) {
      const errMsg = createJson?.error?.message || `HTTP_${createRes.status}`;
      return {
        ok: false,
        status: createRes.status >= 400 && createRes.status < 500 ? 400 : 503,
        code: 'FIREBASE_USER_PROVISION_FAILED',
        error: `Could not create Firebase account (${errMsg}).`,
      };
    }

    // Never store admin/staff privileges in custom claims; keep neutral technical marker only.
    await fetch(
      `${cfg.identityToolkitBaseUrl}/projects/${encodeURIComponent(cfg.firebaseProjectId)}/accounts:update`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify({
          localId: createJson.localId,
          customAttributes: JSON.stringify({ role: 'authenticated' }),
        }),
      },
    ).catch(() => null);

    return {
      ok: true,
      uid: createJson.localId,
      email: (createJson.email || normalizedEmail).toLowerCase(),
      displayName: createJson.displayName || params.displayName?.trim() || null,
      createdNew: true,
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: 'FIREBASE_ADMIN_UNAVAILABLE',
      error: err instanceof Error ? err.message : 'Firebase Admin request failed.',
    };
  }
}

export async function authenticateStaffRequestEdge(
  request: Request,
  env: PagesEnv,
): Promise<
  | {
      readonly ok: true;
      readonly uid: string;
      readonly role: 'admin' | 'staff';
      readonly sessionVerClaim: number | null;
      readonly authTime: number;
    }
  | { readonly ok: false; readonly response: Response }
> {
  const cfg = resolveBackendConfig(env);
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey || !cfg.publishableKey) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: 'DEVICE_SESSION_BACKEND_UNCONFIGURED',
          error: 'Cloudflare Pages device-session backend requires SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY.',
        },
        503,
      ),
    };
  }

  const token = extractBearerToken(request);
  if (!token) {
    return {
      ok: false,
      response: jsonResponse(
        { code: 'FIREBASE_AUTH_REQUIRED', error: 'Firebase authentication is required.' },
        401,
      ),
    };
  }

  const jwtCheck = await verifyFirebaseJwtEdge(token, cfg.firebaseProjectId, cfg.jwksUrl);
  if (!jwtCheck.ok) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: jwtCheck.expired ? 'FIREBASE_TOKEN_EXPIRED' : 'FIREBASE_AUTH_REQUIRED',
          error: jwtCheck.expired
            ? 'Your Firebase sign-in token expired. Please sign in again.'
            : 'Firebase authentication is required.',
        },
        401,
      ),
    };
  }

  const { identity } = jwtCheck;

  const deploymentCutoffState = await fetchDeploymentSessionStateEdge(env);
  if (
    deploymentCutoffState.ok
    && deploymentCutoffState.supported
    && deploymentCutoffState.state.minAuthTimeEpoch > 0
    && identity.authTime < deploymentCutoffState.state.minAuthTimeEpoch
  ) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: 'DEPLOYMENT_INVALIDATED',
          error: DEPLOYMENT_INVALIDATED_MESSAGE,
          globalDeploymentGeneration: deploymentCutoffState.state.generation,
          minAuthTimeEpoch: deploymentCutoffState.state.minAuthTimeEpoch,
        },
        401,
      ),
    };
  }

  if (cfg.revocationEnabled) {
    const revCheck = await checkFirebaseUserRevocationEdge(identity.uid, identity.authTime, env);
    if (revCheck.status === 'REVOKED') {
      return {
        ok: false,
        response: jsonResponse(
          {
            code: 'FIREBASE_TOKEN_REVOKED',
            error: 'Your session was revoked because this account signed in on another device. Please sign in again.',
          },
          401,
        ),
      };
    }
    if (revCheck.status === 'UNAVAILABLE') {
      return {
        ok: false,
        response: jsonResponse(
          {
            code: 'FIREBASE_REVOCATION_CHECK_UNAVAILABLE',
            error: 'Firebase token revocation verification is temporarily unavailable.',
          },
          503,
        ),
      };
    }
  }

  try {
    const roleRes = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/rd_get_current_firebase_role`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.publishableKey,
        Authorization: `Bearer ${token}`,
      },
      body: '{}',
    });
    const rolePayload = await roleRes.json().catch(() => null);
    if (!roleRes.ok) {
      const backendCode =
        rolePayload && typeof rolePayload === 'object' && typeof (rolePayload as { code?: unknown }).code === 'string'
          ? String((rolePayload as { code: string }).code)
          : '';
      if (backendCode === '42501') {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: 'ROLE_UNAUTHORIZED',
              error: 'Approved Firebase staff or admin account is required.',
            },
            403,
          ),
        };
      }
      return {
        ok: false,
        response: jsonResponse(
          {
            code: 'ROLE_VERIFICATION_UNAVAILABLE',
            error: 'Could not verify your account role with the server. Please try again.',
          },
          503,
        ),
      };
    }

    const parsedRole = parseStaffRolePayload(rolePayload);
    if (parsedRole.status === 'INACTIVE') {
      return {
        ok: false,
        response: jsonResponse(
          {
            code: 'ACCOUNT_INACTIVE',
            error: 'This staff account is currently inactive.',
          },
          403,
        ),
      };
    }
    if (parsedRole.status !== 'VALID') {
      return {
        ok: false,
        response: jsonResponse(
          {
            code: 'ROLE_UNAUTHORIZED',
            error: 'Approved Firebase staff or admin account is required.',
          },
          403,
        ),
      };
    }

    return {
      ok: true,
      uid: identity.uid,
      role: parsedRole.role,
      sessionVerClaim: identity.sessionVerClaim,
      authTime: identity.authTime,
    };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: 'ROLE_VERIFICATION_UNAVAILABLE',
          error: 'Could not reach the role verification service.',
        },
        503,
      ),
    };
  }
}

export async function readJsonObjectBody(
  request: Request,
): Promise<{ readonly ok: true; readonly body: Record<string, unknown> } | { readonly ok: false; readonly response: Response }> {
  const raw = await request.text().catch(() => '');
  if (!raw.trim()) {
    return { ok: true, body: {} };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: jsonResponse(
          { code: 'VALIDATION_ERROR', error: 'Request JSON body must be an object.' },
          400,
        ),
      };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        { code: 'VALIDATION_ERROR', error: 'Invalid JSON request body.' },
        400,
      ),
    };
  }
}

export async function probeCapabilitiesEdge(env: PagesEnv) {
  const cfg = resolveBackendConfig(env);
  const supabaseBackendConfigured = Boolean(cfg.supabaseUrl && cfg.serviceRoleKey);
  const revocationStatus = await validateFirebaseAdminInitializationEdge(env);
  const revocationConfigured = revocationStatus.configured;

  let deviceSessionsPersistentReady = false;
  let deviceSessionDetail = 'SUPABASE_URL or SUPABASE_SECRET_KEY is not configured.';

  if (supabaseBackendConfigured) {
    try {
      const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/rd_backend_verify_staff_session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.serviceRoleKey,
          Authorization: `Bearer ${cfg.serviceRoleKey}`,
        },
        body: JSON.stringify({
          p_firebase_uid: '__rd_health_probe__',
          p_session_id: '00000000-0000-0000-0000-000000000000',
        }),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const code = String(body?.code || '').toUpperCase();
      if (res.status === 404 || code === 'PGRST202' || code === '42883') {
        deviceSessionDetail = 'rd_backend_verify_staff_session RPC is missing.';
      } else if (res.ok || code === '42501') {
        deviceSessionsPersistentReady = true;
        deviceSessionDetail = 'Persistent device-session RPC verified in Supabase.';
      } else {
        deviceSessionDetail = `Unexpected Supabase readiness response (${res.status}).`;
      }
    } catch (err) {
      deviceSessionDetail = err instanceof Error ? err.message : 'Supabase probe failed.';
    }
  }

  let walletSplitSupported = false;
  if (cfg.walletSplitOperatorEnabled && supabaseBackendConfigured) {
    try {
      const headers = {
        'Content-Type': 'application/json',
        apikey: cfg.serviceRoleKey,
        Authorization: `Bearer ${cfg.serviceRoleKey}`,
      };
      const colUrls = [
        `${cfg.supabaseUrl}/rest/v1/pos_bills?select=id,wallet_member_uuid,wallet_paid_total_inr,amount_due_inr&limit=0`,
        `${cfg.supabaseUrl}/rest/v1/pos_bill_payments?select=id,wallet_transaction_id&limit=0`,
        `${cfg.supabaseUrl}/rest/v1/wallet_transactions?select=id,pos_bill_id&limit=0`,
      ];
      let colsOk = true;
      for (const u of colUrls) {
        const r = await fetch(u, { method: 'GET', headers });
        if (!r.ok) {
          colsOk = false;
          break;
        }
      }
      if (colsOk) {
        const r2 = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/rd_pos_create_bill_with_wallet`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            p_business_date: '2026-12-25',
            p_customer_name: 'probe',
            p_customer_phone: null,
            p_initial_subtotal_inr: 0,
            p_extension_subtotal_inr: 0,
            p_cash_amount_inr: 0,
            p_upi_amount_inr: 0,
            p_wallet_amount_inr: 0,
            p_wallet_member_uuid: null,
            p_payment_mode: 'FULL_CASH',
            p_mutation_id: '',
            p_allow_partial_due: false,
            p_note: null,
            p_food_subtotal_inr: 0,
          }),
        });
        const r2Body = (await r2.json().catch(() => null)) as Record<string, unknown> | null;
        const r2Code = String(r2Body?.code || '').toUpperCase();
        walletSplitSupported = r2.ok || r2Code === '22023' || r2Code === '42501';
      }
    } catch {
      walletSplitSupported = false;
    }
  }

  const deploymentStateRes = supabaseBackendConfigured
    ? await fetchDeploymentSessionStateEdge(env)
    : null;
  const globalDeploymentGeneration = deploymentStateRes?.ok ? deploymentStateRes.state.generation : 0;
  const deploymentInvalidatedAtIso = deploymentStateRes?.ok ? deploymentStateRes.state.invalidatedAtIso : null;
  const lastDeploymentReleaseId = deploymentStateRes?.ok ? deploymentStateRes.state.lastReleaseId : null;
  const deploymentCutoffsSupported = Boolean(deploymentStateRes?.ok && deploymentStateRes.supported);

  const deviceSessionsPersistent = Boolean(supabaseBackendConfigured && cfg.publishableKey && deviceSessionsPersistentReady);
  const productionReady = Boolean(deviceSessionsPersistent);

  return {
    cfg,
    deviceSessionsPersistent,
    deviceSessionsPersistentReady,
    deviceSessionDetail,
    revocationConfigured,
    revocationReason: revocationStatus.reason,
    supabaseBackendConfigured,
    walletSplitSupported,
    deploymentCutoffsSupported,
    globalDeploymentGeneration,
    deploymentInvalidatedAtIso,
    lastDeploymentReleaseId,
    productionReady,
  };
}

export async function callSupabaseRpcWithCallerToken<T>(
  rpcName: string,
  callerIdToken: string,
  env: PagesEnv,
): Promise<
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly backendCode: string | null;
      readonly error: string;
    }
> {
  const cfg = resolveBackendConfig(env);
  if (!cfg.supabaseUrl || !cfg.publishableKey) {
    return {
      ok: false,
      status: 503,
      code: 'SUPABASE_NOT_CONFIGURED',
      backendCode: 'SUPABASE_NOT_CONFIGURED',
      error: 'Supabase configuration is missing.',
    };
  }

  let response: Response;
  try {
    response = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/${rpcName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.publishableKey,
        Authorization: `Bearer ${callerIdToken}`,
      },
      body: '{}',
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: 'NETWORK_ERROR',
      backendCode: 'NETWORK_ERROR',
      error: err instanceof Error ? err.message : 'Role verification request failed.',
    };
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const pgCode =
      payload && typeof payload === 'object' && typeof payload.code === 'string'
        ? payload.code.trim()
        : `HTTP_${response.status}`;
    const pgMessage =
      payload && typeof payload === 'object' && typeof payload.message === 'string'
        ? payload.message
        : `HTTP ${response.status}`;

    const code =
      pgCode === 'PGRST301' || pgCode === 'PGRST303'
        ? 'TOKEN_INVALID_OR_EXPIRED'
        : pgCode === '42501'
          ? 'PERMISSION_DENIED'
          : pgCode === 'PGRST202' || pgCode === '42883' || pgCode === '42P01' || pgCode === '42703' || response.status === 404 || response.status === 405
            ? 'SCHEMA_OR_RPC_MISSING'
            : response.status === 401
              ? 'TOKEN_INVALID_OR_EXPIRED'
              : response.status === 403
                ? 'PERMISSION_DENIED'
                : response.status >= 500 || response.status === 429
                  ? 'SERVER_UNAVAILABLE'
                  : 'ROLE_CHECK_FAILED';

    return {
      ok: false,
      status: response.status,
      code,
      backendCode: pgCode,
      error: pgMessage,
    };
  }

  return { ok: true, data: payload as T };
}
