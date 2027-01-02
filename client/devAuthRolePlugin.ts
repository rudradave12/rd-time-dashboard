import type { Plugin } from 'vite';

const DEFAULT_FIREBASE_PROJECT_ID = 'rd-time-management-web';
const DEFAULT_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const JWKS_TTL_MS = 30 * 60_000;
const CLOCK_SKEW_SECONDS = 60;

interface DevAuthRoleOptions {
  readonly supabaseUrl: string;
  readonly publishableKey: string;
  readonly serviceRoleKey: string;
  readonly firebaseProjectId: string;
  readonly authEmulatorHost: string;
  readonly jwksUrl: string;
}

interface RsaJwk {
  readonly kid?: string;
  readonly kty?: string;
  readonly n?: string;
  readonly e?: string;
  readonly alg?: string;
  readonly ext?: boolean;
}

const jwksCache = new Map<string, { fetchedAt: number; keysByKid: Map<string, RsaJwk> }>();

const DEPLOYMENT_INVALIDATED_MESSAGE =
  'A new application version has been deployed. Please sign in again to continue.';

function normalizeSupabaseUrl(raw: string | undefined): string {
  return String(raw || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

function isLoopbackEmulatorHost(rawHost: string): boolean {
  const normalized = String(rawHost || '').trim().replace(/^https?:\/\//i, '');
  if (!normalized) return false;
  const hostOnly = normalized.split('/')[0].split(':')[0].toLowerCase();
  return hostOnly === '127.0.0.1' || hostOnly === 'localhost' || hostOnly === '[::1]';
}

function decodeBase64UrlToBytes(segment: string): Uint8Array {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : padded + '='.repeat(4 - mod);
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(decodeBase64UrlToBytes(segment))) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function fetchJwks(jwksUrl: string, forceRefresh = false): Promise<Map<string, RsaJwk>> {
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);
  if (cached && !forceRefresh && now - cached.fetchedAt < JWKS_TTL_MS) {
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
  const map = new Map<string, RsaJwk>();
  if (Array.isArray(payload.keys)) {
    for (const keyObj of payload.keys) {
      if (keyObj && typeof keyObj === 'object' && typeof (keyObj as { kid?: unknown }).kid === 'string') {
        map.set((keyObj as { kid: string }).kid, keyObj as RsaJwk);
      }
    }
  } else {
    for (const [kid, val] of Object.entries(payload)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        map.set(kid, val as RsaJwk);
      }
    }
  }
  if (map.size === 0) {
    throw new Error('No signing keys found in JWKS payload.');
  }
  jwksCache.set(jwksUrl, { fetchedAt: now, keysByKid: map });
  return map;
}

async function verifyDevFirebaseJwt(
  token: string,
  opts: DevAuthRoleOptions,
): Promise<{ readonly ok: true; readonly uid: string; readonly authTime: number } | { readonly ok: false; readonly expired: boolean }> {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, expired: false };
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64) return { ok: false, expired: false };

  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);
  if (!header || !payload) return { ok: false, expired: false };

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
  const signInProvider =
    typeof firebaseClaim?.sign_in_provider === 'string' ? firebaseClaim.sign_in_provider : '';

  if (
    !sub
    || sub.length > 128
    || iss !== `https://securetoken.google.com/${opts.firebaseProjectId}`
    || aud !== opts.firebaseProjectId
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

  // Strictly only allow emulator unsigned tokens when Vite dev has an explicit loopback emulator configured
  if (header.alg === 'none' && isLoopbackEmulatorHost(opts.authEmulatorHost)) {
    return { ok: true, uid: sub, authTime };
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim() || !sigB64) {
    return { ok: false, expired: false };
  }

  try {
    let keys = await fetchJwks(opts.jwksUrl, false);
    let jwk = keys.get(header.kid);
    if (!jwk) {
      keys = await fetchJwks(opts.jwksUrl, true);
      jwk = keys.get(header.kid);
    }
    if (!jwk || !jwk.n || !jwk.e) {
      return { ok: false, expired: false };
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const sigBuf = new Uint8Array(decodeBase64UrlToBytes(sigB64)).buffer;
    const dataBuf = new TextEncoder().encode(`${headerB64}.${payloadB64}`).buffer;
    const verified = await globalThis.crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sigBuf, dataBuf);
    if (!verified) {
      return { ok: false, expired: false };
    }
    return { ok: true, uid: sub, authTime };
  } catch {
    return { ok: false, expired: false };
  }
}

function parseDevStaffRolePayload(
  data: unknown,
): { readonly status: 'VALID'; readonly role: 'admin' | 'staff' } | { readonly status: 'INACTIVE' } | { readonly status: 'UNLISTED' } {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if (obj.active === false) {
      return { status: 'INACTIVE' };
    }
    const r = typeof obj.role === 'string' ? obj.role.trim().toLowerCase() : '';
    if (r === 'admin' || r === 'staff') {
      return { status: 'VALID', role: r };
    }
    return { status: 'UNLISTED' };
  }
  const normalized = typeof data === 'string' ? data.trim().toLowerCase() : '';
  if (normalized === 'admin' || normalized === 'staff') {
    return { status: 'VALID', role: normalized };
  }
  return { status: 'UNLISTED' };
}

async function fetchDevDeploymentCutoff(
  opts: DevAuthRoleOptions,
): Promise<{ readonly generation: number; readonly minAuthTimeEpoch: number }> {
  if (!opts.supabaseUrl || !opts.serviceRoleKey) {
    return { generation: 0, minAuthTimeEpoch: 0 };
  }
  try {
    const res = await fetch(`${opts.supabaseUrl}/rest/v1/rpc/rd_get_deployment_session_state`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: opts.serviceRoleKey,
        Authorization: `Bearer ${opts.serviceRoleKey}`,
      },
      body: '{}',
    });
    if (!res.ok) {
      return { generation: 0, minAuthTimeEpoch: 0 };
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') {
      return { generation: 0, minAuthTimeEpoch: 0 };
    }
    return {
      generation: typeof raw.generation === 'number' && Number.isFinite(raw.generation) ? Math.floor(raw.generation) : 0,
      minAuthTimeEpoch:
        typeof raw.minAuthTimeEpoch === 'number' && Number.isFinite(raw.minAuthTimeEpoch)
          ? Math.floor(raw.minAuthTimeEpoch)
          : 0,
    };
  } catch {
    return { generation: 0, minAuthTimeEpoch: 0 };
  }
}

async function callSupabaseRoleRpc(
  rpcName: 'rd_get_current_firebase_role' | 'is_rd_firebase_admin' | 'is_rd_firebase_staff',
  token: string,
  opts: DevAuthRoleOptions,
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const apiKey = opts.publishableKey || opts.serviceRoleKey;
  if (!opts.supabaseUrl || !apiKey) {
    return {
      ok: false,
      status: 503,
      code: 'SUPABASE_NOT_CONFIGURED',
      error: 'Supabase role verification backend is not configured in local dev.',
    };
  }

  try {
    const res = await fetch(`${opts.supabaseUrl}/rest/v1/rpc/${rpcName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
        Authorization: `Bearer ${token}`,
      },
      body: '{}',
    });
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: typeof payload?.code === 'string' ? payload.code : `HTTP_${res.status}`,
        error: typeof payload?.message === 'string' ? payload.message : `Supabase RPC failed (${res.status})`,
      };
    }
    return { ok: true, data: payload };
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_UNAVAILABLE',
      error: 'Could not reach Supabase role verification service.',
    };
  }
}

export function createDevAuthRolePlugin(rawEnv: Record<string, string | undefined>): Plugin {
  const opts: DevAuthRoleOptions = {
    supabaseUrl: normalizeSupabaseUrl(rawEnv.SUPABASE_URL || rawEnv.VITE_SUPABASE_URL),
    publishableKey: String(rawEnv.SUPABASE_PUBLISHABLE_KEY || rawEnv.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim(),
    serviceRoleKey: String(rawEnv.SUPABASE_SECRET_KEY || rawEnv.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    firebaseProjectId: String(
      rawEnv.FIREBASE_PROJECT_ID || rawEnv.VITE_FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID,
    ).trim(),
    authEmulatorHost: String(rawEnv.VITE_FIREBASE_AUTH_EMULATOR_HOST || '').trim(),
    jwksUrl: String(rawEnv.RD_FIREBASE_JWKS_URL || DEFAULT_JWKS_URL).trim() || DEFAULT_JWKS_URL,
  };

  return {
    name: 'rd-dev-auth-role-fallback',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/auth/role', async (req, res, next) => {
        const reqPath = (req.url || '/').split('?')[0];
        if (reqPath !== '/' && reqPath !== '') {
          next();
          return;
        }

        const sendJson = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(body));
        };

        try {
          if ((req.method || '').toUpperCase() !== 'POST') {
            sendJson(405, { code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
            return;
          }

          if (typeof req.on === 'function') {
            const chunks: Buffer[] = [];
            await new Promise<void>((resolve, reject) => {
              req.on('data', (chunk: Buffer | string) => {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
              });
              req.on('end', () => resolve());
              req.on('error', reject);
            });
            const rawBody = Buffer.concat(chunks).toString('utf8').trim();
            if (rawBody) {
              try {
                const parsed = JSON.parse(rawBody) as unknown;
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                  sendJson(400, { code: 'VALIDATION_ERROR', error: 'Request JSON body must be an object.' });
                  return;
                }
              } catch {
                sendJson(400, { code: 'VALIDATION_ERROR', error: 'Invalid JSON request body.' });
                return;
              }
            }
          }

          const authHeader = String(req.headers.authorization || '');
          const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
          if (!token) {
            sendJson(401, { code: 'AUTH_TOKEN_MISSING', error: 'Missing Firebase ID token.' });
            return;
          }

          const verified = await verifyDevFirebaseJwt(token, opts);
          if (!verified.ok) {
            sendJson(401, {
              code: 'TOKEN_INVALID_OR_EXPIRED',
              backendCode: verified.expired ? 'PGRST303' : 'PGRST301',
              error: 'Your sign-in session could not be verified. Please sign in again.',
            });
            return;
          }

          const cutoff = await fetchDevDeploymentCutoff(opts);
          if (cutoff.minAuthTimeEpoch > 0 && verified.authTime < cutoff.minAuthTimeEpoch) {
            sendJson(401, {
              allowed: false,
              role: null,
              code: 'DEPLOYMENT_INVALIDATED',
              error: DEPLOYMENT_INVALIDATED_MESSAGE,
              globalDeploymentGeneration: cutoff.generation,
              minAuthTimeEpoch: cutoff.minAuthTimeEpoch,
            });
            return;
          }

          const roleRes = await callSupabaseRoleRpc('rd_get_current_firebase_role', token, opts);
          if (roleRes.ok) {
            const parsed = parseDevStaffRolePayload(roleRes.data);
            if (parsed.status === 'INACTIVE') {
              sendJson(403, {
                allowed: false,
                code: 'ACCOUNT_INACTIVE',
                error: 'Your account is inactive. Contact an administrator.',
              });
              return;
            }
            if (parsed.status === 'VALID') {
              sendJson(200, {
                allowed: true,
                role: parsed.role,
              });
              return;
            }
            sendJson(403, {
              allowed: false,
              code: 'ACCOUNT_NOT_AUTHORIZED',
              error: 'This account does not have dashboard access enabled.',
            });
            return;
          }

          if (roleRes.code === '42501') {
            const adminRes = await callSupabaseRoleRpc('is_rd_firebase_admin', token, opts);
            if (adminRes.ok && adminRes.data === true) {
              sendJson(200, { allowed: true, role: 'admin' });
              return;
            }
            if (adminRes.ok && adminRes.data === false) {
              const staffRes = await callSupabaseRoleRpc('is_rd_firebase_staff', token, opts);
              if (staffRes.ok && staffRes.data === true) {
                sendJson(200, { allowed: true, role: 'staff' });
                return;
              }
              if (staffRes.ok && staffRes.data === false) {
                sendJson(403, {
                  allowed: false,
                  code: 'ACCOUNT_NOT_AUTHORIZED',
                  error: 'This account does not have dashboard access enabled.',
                });
                return;
              }
            }
          }

          if (roleRes.code === 'SUPABASE_NOT_CONFIGURED') {
            sendJson(503, { allowed: false, code: 'SUPABASE_NOT_CONFIGURED', error: roleRes.error });
            return;
          }
          if (roleRes.status === 401 || roleRes.code === 'PGRST301' || roleRes.code === 'PGRST303') {
            sendJson(401, {
              allowed: false,
              code: 'TOKEN_INVALID_OR_EXPIRED',
              backendCode: roleRes.code,
              error: 'Your sign-in session could not be verified. Please sign in again.',
            });
            return;
          }
          if (roleRes.status === 403 || roleRes.code === '42501') {
            sendJson(403, {
              allowed: false,
              code: 'PERMISSION_DENIED',
              backendCode: roleRes.code,
              error: 'Role verification permission was denied by the backend.',
            });
            return;
          }
          if (roleRes.status === 404 || roleRes.code === 'PGRST202' || roleRes.code === '42883') {
            sendJson(404, {
              allowed: false,
              code: 'SCHEMA_OR_RPC_MISSING',
              backendCode: roleRes.code,
              error: 'Role verification database RPC is missing or not routed.',
            });
            return;
          }
          sendJson(503, {
            allowed: false,
            code: 'SERVER_UNAVAILABLE',
            backendCode: roleRes.code,
            error: 'Role verification service is temporarily unavailable. Please try again.',
          });
        } catch {
          sendJson(500, {
            allowed: false,
            code: 'INTERNAL_FUNCTION_ERROR',
            error: 'Role verification middleware encountered an unexpected error.',
          });
        }
      });
    },
  };
}
