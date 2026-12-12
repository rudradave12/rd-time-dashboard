import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRODUCTION_SUPABASE_PROJECT_REF,
  extractSupabaseRefFromHttpUrl,
  normalizeSupabaseRootUrl,
  parseEnvFile,
} from './verify-staging-isolation.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

export const PRODUCTION_REF_BLOCK_REASON =
  `Refusing to execute database mutation tests against production Supabase project "${PRODUCTION_SUPABASE_PROJECT_REF}".`;

/**
 * Validates and resolves isolated local/staging Supabase credentials for
 * database-mutating test scripts. Fails closed whenever no isolated target
 * is configured or when any URL references production (`dlswlqfmxmcbqtdzsfjf`).
 */
export function resolveStagingMutationTarget(env = process.env) {
  const stagingEnvPath = path.join(rootDir, '.env.staging');
  const stagingFileEnv = fs.existsSync(stagingEnvPath) ? parseEnvFile(stagingEnvPath) : {};

  // Check if default `.env` points to production and ensure explicit rejection if so
  // unless dedicated STAGING_* / local URL+key overrides were provided.
  const rawCandidateUrl = normalizeSupabaseRootUrl(
    env.STAGING_SUPABASE_URL
    || stagingFileEnv.STAGING_SUPABASE_URL
    || stagingFileEnv.VITE_SUPABASE_URL
    || env.SUPABASE_URL
    || env.VITE_SUPABASE_URL
    || '',
  );
  const candidateKey = String(
    env.STAGING_SUPABASE_SECRET_KEY
    || stagingFileEnv.STAGING_SUPABASE_SECRET_KEY
    || env.SUPABASE_SECRET_KEY
    || env.SUPABASE_SERVICE_ROLE_KEY
    || '',
  ).trim();

  if (!rawCandidateUrl) {
    throw new Error(
      `${PRODUCTION_REF_BLOCK_REASON} Set STAGING_SUPABASE_URL and STAGING_SUPABASE_SECRET_KEY (or use a local Supabase instance at http://127.0.0.1:54321).`,
    );
  }

  const ref = extractSupabaseRefFromHttpUrl(rawCandidateUrl);
  if (ref === PRODUCTION_SUPABASE_PROJECT_REF || rawCandidateUrl.includes(PRODUCTION_SUPABASE_PROJECT_REF)) {
    throw new Error(
      `${PRODUCTION_REF_BLOCK_REASON} Dedicated staging/local target required; production ref "${PRODUCTION_SUPABASE_PROJECT_REF}" is strictly blocked.`,
    );
  }

  if (!ref) {
    throw new Error(
      `Refusing unverified Supabase mutation target "${rawCandidateUrl}". Expected isolated staging or http://127.0.0.1 / http://localhost.`,
    );
  }

  if (!candidateKey) {
    throw new Error(
      'Missing STAGING_SUPABASE_SECRET_KEY for isolated staging/local database mutation test.',
    );
  }

  return {
    supabaseUrl: rawCandidateUrl,
    supabaseKey: candidateKey,
    targetRef: ref,
  };
}

/**
 * Returns YYYY-MM-DD in Asia/Kolkata and asserts a synthetic date is NOT today's live date.
 */
export function assertSyntheticTestBusinessDate(businessDate, nowMs = Date.now()) {
  const ist = new Date(nowMs + 5.5 * 60 * 60 * 1000);
  const todayIst = `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
  if (!businessDate || businessDate === todayIst) {
    throw new Error(`Test mutation refused against live Asia/Kolkata business date (${todayIst}). Use a synthetic future date like 2099-01-01.`);
  }
}
