import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../config/index.js';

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

/**
 * Verifies an ID token using Firebase's public signing keys. No Firebase Admin
 * service-account secret is needed or stored in this application.
 */
export async function verifyFirebaseIdToken(token: unknown): Promise<FirebaseDashboardIdentity | null> {
  if (!isFirebaseAuthenticationEnabled() || typeof token !== 'string' || !token.trim()) {
    return null;
  }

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

export async function requireDashboardAccess(request: Request, response: Response, next: NextFunction): Promise<void> {
  if (await hasDashboardAccess(getDashboardAccessToken(request))) {
    next();
    return;
  }

  response.status(401).json({
    error: isFirebaseAuthenticationEnabled()
      ? 'Firebase authentication is required.'
      : 'Dashboard access is required.',
    code: isFirebaseAuthenticationEnabled()
      ? 'FIREBASE_AUTH_REQUIRED'
      : 'DASHBOARD_ACCESS_REQUIRED',
  });
}
