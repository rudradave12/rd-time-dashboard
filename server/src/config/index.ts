import dotenv from 'dotenv';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { firebaseAdminService } from '../services/firebaseAdminService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env from server directory or project root
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

export interface ServerConfig {
  port: number;
  host: string;
  nodeEnv: string;
  allowedOrigins: string[];
  /**
   * Enable only when a trusted reverse proxy (for example Cloudflare Tunnel)
   * is the path through which remote requests reach this server.
   */
  trustedProxy: boolean;
  tls: {
    enabled: boolean;
    keyPath?: string;
    certPath?: string;
  };
  access: {
    required: boolean;
    password: string;
    sessionSecret: string;
    sessionTtlHours: number;
  };
  firebaseAuth: {
    enabled: boolean;
    projectId: string;
  };
  googleSheets: {
    spreadsheetId: string;
    serviceAccountEmail: string;
    serviceAccountPrivateKey: string;
    includeCustomerPhone: boolean;
    syncIntervalMs: number;
  };
}

function parseList(value?: string): string[] {
  return (value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isEnabled(value?: string): boolean {
  return value === '1' || value?.toLowerCase() === 'true';
}

function resolveOptionalPath(value?: string): string | undefined {
  if (!value?.trim()) return undefined;
  return path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);
}

function parsePositiveNumber(value: string | undefined, fallback: number, minimum: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : fallback;
}

function normalizePrivateKey(value?: string): string {
  return (value || '').replace(/\\n/g, '\n').trim();
}

export function getLocalIps(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];

  for (const name of Object.keys(interfaces)) {
    const netList = interfaces[name];
    if (!netList) continue;
    for (const net of netList) {
      // Skip over non-IPv4 and internal (i.e. 127.0.0.1) addresses
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

export const config: ServerConfig = {
  port: Number(process.env.PORT) || 3001,
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  // Same-origin requests need no CORS permission. Cross-origin access is only
  // allowed when the operator explicitly lists trusted origins in .env.
  allowedOrigins: parseList(process.env.CORS_ORIGINS),
  trustedProxy: isEnabled(process.env.TRUST_PROXY),
  tls: {
    enabled: isEnabled(process.env.HTTPS_ENABLED),
    keyPath: resolveOptionalPath(process.env.HTTPS_KEY_PATH),
    certPath: resolveOptionalPath(process.env.HTTPS_CERT_PATH),
  },
  access: {
    required: isEnabled(process.env.REQUIRE_DASHBOARD_ACCESS),
    password: (process.env.DASHBOARD_ACCESS_PASSWORD || '').trim(),
    sessionSecret: (process.env.DASHBOARD_SESSION_SECRET || '').trim(),
    sessionTtlHours: parsePositiveNumber(process.env.DASHBOARD_SESSION_TTL_HOURS, 720, 1),
  },
  firebaseAuth: {
    enabled: isEnabled(process.env.FIREBASE_AUTH_ENABLED),
    projectId: (process.env.FIREBASE_PROJECT_ID || '').trim(),
  },
  googleSheets: {
    spreadsheetId: (process.env.GOOGLE_SHEETS_SPREADSHEET_ID || '').trim(),
    serviceAccountEmail: (process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL || '').trim(),
    serviceAccountPrivateKey: normalizePrivateKey(process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY),
    includeCustomerPhone: isEnabled(process.env.GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE),
    syncIntervalMs: parsePositiveNumber(process.env.GOOGLE_SHEETS_SYNC_INTERVAL_MS, 60000, 20000),
  },
};

export function validateAccessConfiguration(): void {
  const hasPassword = Boolean(config.access.password);
  const hasSecret = Boolean(config.access.sessionSecret);

  if (hasPassword !== hasSecret) {
    throw new Error('DASHBOARD_ACCESS_PASSWORD and DASHBOARD_SESSION_SECRET must be configured together.');
  }
  if (config.access.required && (!hasPassword || !hasSecret)) {
    throw new Error('Cloud access is required, but DASHBOARD_ACCESS_PASSWORD and DASHBOARD_SESSION_SECRET are not both configured.');
  }
}

export function validateFirebaseAuthenticationConfiguration(): void {
  if (config.firebaseAuth.enabled && !config.firebaseAuth.projectId) {
    throw new Error('FIREBASE_AUTH_ENABLED requires FIREBASE_PROJECT_ID.');
  }
}

export interface ServerSecurityDiagnostics {
  readonly isProduction: boolean;
  readonly firebaseAuthEnabled: boolean;
  readonly supabaseBackendConfigured: boolean;
  readonly firebaseAdminRevocationConfigured: boolean;
  readonly allowInMemoryDeviceSessions: boolean;
  readonly walletSplitOperatorEnabled: boolean;
  readonly corsConfigured: boolean;
  readonly warnings: readonly string[];
}

export function getServerSecurityDiagnostics(): ServerSecurityDiagnostics {
  const isProduction = config.nodeEnv === 'production';
  const supabaseUrl = String(process.env.SUPABASE_URL || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const serviceRoleKey = String(
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  ).trim();
  const supabaseBackendConfigured = Boolean(supabaseUrl && serviceRoleKey);

  const firebaseAdminRevocationConfigured = firebaseAdminService.isRevocationConfigured();
  const allowInMemoryDeviceSessions = isEnabled(process.env.ALLOW_IN_MEMORY_DEVICE_SESSIONS);
  const walletSplitOperatorEnabled = isEnabled(process.env.RD_POS_WALLET_SPLIT_MIGRATION_APPLIED);
  const corsConfigured = config.allowedOrigins.length > 0;

  const warnings: string[] = [];
  if (isProduction && !config.firebaseAuth.enabled) {
    warnings.push('FIREBASE_AUTH_ENABLED is disabled in production mode.');
  }
  if (isProduction && !supabaseBackendConfigured && !allowInMemoryDeviceSessions) {
    warnings.push('SUPABASE_URL + SUPABASE_SECRET_KEY are missing; device-session endpoints will fail closed with 503.');
  }
  if (isProduction && !firebaseAdminRevocationConfigured) {
    warnings.push('Firebase Admin token revocation is not configured; multi-device takeover will fail closed with 503 TAKEOVER_UNAVAILABLE.');
  }
  if (isProduction && !corsConfigured) {
    warnings.push('CORS_ORIGINS is empty; cross-origin browser requests from external origins are blocked.');
  }

  return {
    isProduction,
    firebaseAuthEnabled: config.firebaseAuth.enabled,
    supabaseBackendConfigured,
    firebaseAdminRevocationConfigured,
    allowInMemoryDeviceSessions,
    walletSplitOperatorEnabled,
    corsConfigured,
    warnings,
  };
}

export function getServerProtocol(): 'http' | 'https' {
  return config.tls.enabled ? 'https' : 'http';
}

export function getTlsOptions(): { key: Buffer; cert: Buffer } | null {
  if (!config.tls.enabled) return null;

  if (!config.tls.keyPath || !config.tls.certPath) {
    throw new Error('HTTPS is enabled, but HTTPS_KEY_PATH and HTTPS_CERT_PATH must both be configured.');
  }

  if (!fs.existsSync(config.tls.keyPath) || !fs.existsSync(config.tls.certPath)) {
    throw new Error('HTTPS certificate or key file could not be found. Check HTTPS_KEY_PATH and HTTPS_CERT_PATH.');
  }

  return {
    key: fs.readFileSync(config.tls.keyPath),
    cert: fs.readFileSync(config.tls.certPath),
  };
}
