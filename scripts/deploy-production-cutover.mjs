#!/usr/bin/env node
/**
 * RD TIME DASHBOARD — Controlled Manual Production Deployment & Global Session Invalidation
 *
 * Strictly honors manual release policy (NO GitHub Actions / auto-deploy hooks):
 *   1. Validates build, ESLint, TypeScript (client + functions), and functions bundle compilation
 *   2. Stages `client/dist` + `functions/` into a clean temp directory WITHOUT `wrangler.toml`
 *      so Cloudflare Pages Dashboard plain_text variables are NEVER wiped
 *   3. Deploys ONLY to `--project-name=rd-dashboard-web --branch=main` when `--confirm-production=rd-dashboard-web`
 *   4. Verifies `/api/ready` (200 ready:true) and `/api/health` (200 ok) on live production
 *   5. ONLY AFTER production deploy + health verification succeed on branch `main`, triggers
 *      idempotent global session invalidation (`/api/auth/release-invalidate` or SSL `RD_CUTOVER_PG_URL`)
 *   6. Never runs invalidation on `--dry-run`, `development`, `preview`, failed builds, or failed deploys
 */
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const EXPECTED_PROJECT_NAME = 'rd-dashboard-web';
const DEFAULT_PRODUCTION_URL = 'https://rd-dashboard-web.pages.dev';

function getArgValue(prefix, argv = process.argv) {
  const match = argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

export function shouldTriggerGlobalInvalidation(opts) {
  const environment = String(opts?.environment || '').trim().toLowerCase();
  const branch = String(opts?.branch || '').trim();
  if (opts?.dryRun) {
    return { trigger: false, reason: 'Dry-run mode never triggers global session invalidation.' };
  }
  if (environment !== 'production') {
    return {
      trigger: false,
      reason: `Non-production environment (${environment || 'unknown'}) never invalidates production sessions.`,
    };
  }
  if (branch !== 'main') {
    return {
      trigger: false,
      reason: `Non-main branch (${branch || 'unknown'}) never invalidates production sessions.`,
    };
  }
  if (!opts?.deploySucceeded) {
    return { trigger: false, reason: 'Production deployment did not succeed; aborting invalidation.' };
  }
  if (!opts?.readyVerified || !opts?.healthVerified) {
    return {
      trigger: false,
      reason: 'Post-deploy /api/ready or /api/health verification failed; aborting invalidation.',
    };
  }
  return { trigger: true, reason: 'Verified production main deployment succeeded cleanly.' };
}

export function parseWranglerDeploymentUrl(outputText) {
  const text = String(outputText || '');
  const matches = text.match(/https:\/\/[a-z0-9-]+\.rd-dashboard-web\.pages\.dev\b/gi);
  if (matches && matches.length > 0) {
    return matches[matches.length - 1];
  }
  return null;
}

export function buildReleaseMetadata(input) {
  const commitSha = String(input?.commitSha || '').trim() || null;
  const deploymentUrl = String(input?.deploymentUrl || '').trim() || null;
  const branch = String(input?.branch || 'main').trim();
  if (typeof input?.releaseIdOverride === 'string' && input.releaseIdOverride.trim()) {
    return {
      releaseId: input.releaseIdOverride.trim().slice(0, 160),
      commitSha,
      deploymentUrl,
      branch,
    };
  }
  let cfDeploymentSlug = '';
  if (deploymentUrl) {
    try {
      const host = new URL(deploymentUrl).hostname;
      cfDeploymentSlug = host.split('.')[0] || '';
    } catch {
      cfDeploymentSlug = '';
    }
  }
  const shortSha = commitSha ? commitSha.slice(0, 12) : 'nogit';
  const releaseId = cfDeploymentSlug
    ? `cf:${cfDeploymentSlug}:${shortSha}`
    : `manual:${shortSha}:${crypto.randomUUID().slice(0, 12)}`;
  return {
    releaseId: releaseId.slice(0, 160),
    commitSha,
    deploymentUrl,
    branch,
  };
}

export function validateDeploymentInvalidationResult(result, expectedReleaseId) {
  if (!result || typeof result !== 'object') {
    throw new Error('Deployment invalidation failed: response payload is missing or not an object.');
  }
  if (result.ok !== true) {
    throw new Error(`Deployment invalidation failed: expected ok=true, got ${JSON.stringify(result.ok)}.`);
  }
  if (typeof expectedReleaseId === 'string' && expectedReleaseId.trim()) {
    if (result.releaseId !== expectedReleaseId) {
      throw new Error(
        `Deployment invalidation releaseId mismatch: expected '${expectedReleaseId}', got '${String(result.releaseId || '')}'.`,
      );
    }
  } else if (typeof result.releaseId !== 'string' || !result.releaseId.trim()) {
    throw new Error('Deployment invalidation failed: missing releaseId in response.');
  }
  if (!Number.isInteger(result.generation) || result.generation < 1) {
    throw new Error(
      `Deployment invalidation failed: expected positive integer generation, got ${JSON.stringify(result.generation)}.`,
    );
  }
  if (!Number.isInteger(result.minAuthTimeEpoch) || result.minAuthTimeEpoch < 1) {
    throw new Error(
      `Deployment invalidation failed: expected positive integer minAuthTimeEpoch, got ${JSON.stringify(result.minAuthTimeEpoch)}.`,
    );
  }
  return result;
}

export async function invokeReleaseInvalidationEndpoint({
  productionUrl,
  releaseSecret,
  releaseId,
  commitSha,
  deploymentUrl,
  environment = 'production',
  actor = 'deploy-production-cutover',
  fetchImpl = fetch,
}) {
  const baseUrl = String(productionUrl || DEFAULT_PRODUCTION_URL).replace(/\/+$/, '');
  const res = await fetchImpl(`${baseUrl}/api/auth/release-invalidate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-RD-Release-Secret': releaseSecret,
    },
    body: JSON.stringify({
      releaseId,
      commitSha: commitSha ?? null,
      deploymentUrl: deploymentUrl ?? null,
      environment,
      actor,
    }),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(
      `Release invalidation endpoint failed (${res.status}): ${payload?.error || payload?.code || 'Unknown error'}`,
    );
  }
  return validateDeploymentInvalidationResult(payload, releaseId);
}

function runCommandOrThrow(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    cwd: options.cwd || REPO_ROOT,
    env: options.env || process.env,
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
    shell: false,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = options.capture ? `\n${res.stdout || ''}\n${res.stderr || ''}` : '';
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}${detail}`);
  }
  return res;
}

function runNpmOrThrow(args) {
  if (process.platform === 'win32') {
    return runCommandOrThrow('cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args]);
  }
  return runCommandOrThrow('npm', args);
}

function resolveGitState() {
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  const commitMessage = execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .trim()
    .slice(0, 120);
  const statusOut = execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  return {
    branch,
    commitSha,
    commitMessage,
    dirty: statusOut.length > 0,
  };
}

function copyDirectoryRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function resolvePgBin(overrideBinDir = null) {
  const candidates = [
    overrideBinDir,
    process.env.RD_PG17_BIN_DIR,
    'C:\\Program Files\\PostgreSQL\\17\\bin',
    '/usr/lib/postgresql/17/bin',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, process.platform === 'win32' ? 'psql.exe' : 'psql'))) {
      return dir;
    }
  }
  throw new Error('PostgreSQL 17 client binary (psql) not found.');
}

function parsePostgresUrlToEnv(dbUrl) {
  const parsed = new URL(dbUrl);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('RD_CUTOVER_PG_URL must use postgres:// or postgresql:// scheme.');
  }
  return {
    PGHOST: decodeURIComponent(parsed.hostname),
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username || 'postgres'),
    PGPASSWORD: decodeURIComponent(parsed.password || ''),
    PGDATABASE: decodeURIComponent((parsed.pathname || '/postgres').replace(/^\//, '') || 'postgres'),
    PGSSLMODE: parsed.searchParams.get('sslmode') || 'require',
  };
}

function redactPgCredentials(text, pgEnv, rawDbUrl = '') {
  let out = String(text || '');
  if (rawDbUrl) {
    out = out.split(rawDbUrl).join('<REDACTED_PG_URL>');
  }
  if (pgEnv?.PGPASSWORD) {
    out = out.split(pgEnv.PGPASSWORD).join('<REDACTED_PG_PASSWORD>');
  }
  out = out.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '<REDACTED_PG_URL>');
  return out;
}

function escapeSqlLiteral(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

export function buildPostgresInvalidationTransactionSql({
  releaseId,
  commitSha = null,
  deploymentUrl = null,
  environment = 'production',
  actor = 'manual-wrangler-cutover',
  minAuthTimeEpoch = null,
}) {
  const cleanReleaseId = String(releaseId || '').trim();
  if (!cleanReleaseId) {
    throw new Error('releaseId is required to build PostgreSQL invalidation transaction.');
  }
  const epochExpr =
    minAuthTimeEpoch === null || minAuthTimeEpoch === undefined
      ? 'NULL::bigint'
      : `${Math.trunc(Number(minAuthTimeEpoch))}::bigint`;

  return [
    'BEGIN;',
    '',
    'DO $$',
    'BEGIN',
    "  IF session_user <> 'postgres' THEN",
    "    RAISE EXCEPTION 'Trusted postgres session required';",
    '  END IF;',
    'END;',
    '$$;',
    '',
    "SET LOCAL request.jwt.claim.role = 'service_role';",
    '',
    'DO $$',
    'DECLARE',
    `  v_expected_release_id text := ${escapeSqlLiteral(cleanReleaseId)};`,
    '  v_result jsonb;',
    'BEGIN',
    '  v_result := public.rd_backend_advance_deployment_cutoff(',
    '    v_expected_release_id,',
    `    ${escapeSqlLiteral(commitSha)},`,
    `    ${escapeSqlLiteral(deploymentUrl)},`,
    `    ${escapeSqlLiteral(environment)},`,
    `    ${escapeSqlLiteral(actor)},`,
    `    ${epochExpr}`,
    '  );',
    "  IF v_result IS NULL OR coalesce((v_result->>'ok')::boolean, false) IS DISTINCT FROM true THEN",
    "    RAISE EXCEPTION 'Deployment cutoff returned non-ok payload.';",
    '  END IF;',
    "  IF coalesce(v_result->>'releaseId', '') IS DISTINCT FROM v_expected_release_id THEN",
    "    RAISE EXCEPTION 'Deployment cutoff releaseId mismatch.';",
    '  END IF;',
    "  IF coalesce(v_result->>'generation', '') !~ '^[1-9][0-9]*$' THEN",
    "    RAISE EXCEPTION 'Deployment cutoff generation must be a positive integer.';",
    '  END IF;',
    "  IF coalesce(v_result->>'minAuthTimeEpoch', '') !~ '^[1-9][0-9]*$' THEN",
    "    RAISE EXCEPTION 'Deployment cutoff minAuthTimeEpoch must be a positive integer.';",
    '  END IF;',
    "  PERFORM pg_catalog.set_config('rd.cutover_invalidation_result', v_result::text, true);",
    'END;',
    '$$;',
    '',
    "SELECT pg_catalog.current_setting('rd.cutover_invalidation_result', true);",
    '',
    'COMMIT;',
    '',
  ].join('\n');
}

export function invokeInvalidationViaPostgresSql({
  releaseId,
  commitSha = null,
  deploymentUrl = null,
  environment = 'production',
  actor = 'manual-wrangler-cutover',
  minAuthTimeEpoch = null,
  pgUrl = process.env.RD_CUTOVER_PG_URL,
  pgBinDir = null,
}) {
  const dbUrl = String(pgUrl || '').trim();
  if (!dbUrl) {
    throw new Error(
      'Neither DEPLOYMENT_INVALIDATION_SECRET nor RD_CUTOVER_PG_URL is available to advance deployment cutoff.',
    );
  }
  const pgBin = resolvePgBin(pgBinDir);
  const psqlBin = path.join(pgBin, process.platform === 'win32' ? 'psql.exe' : 'psql');
  const pgConnEnv = parsePostgresUrlToEnv(dbUrl);
  const remoteEnv = { ...process.env, ...pgConnEnv };
  const sql = buildPostgresInvalidationTransactionSql({
    releaseId,
    commitSha,
    deploymentUrl,
    environment,
    actor,
    minAuthTimeEpoch,
  });

  const res = spawnSync(psqlBin, ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    env: remoteEnv,
    input: sql,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.error) {
    throw new Error(redactPgCredentials(res.error.message, pgConnEnv, dbUrl));
  }
  if (res.status !== 0) {
    const detail = redactPgCredentials(`${res.stderr || ''}\n${res.stdout || ''}`.trim(), pgConnEnv, dbUrl);
    throw new Error(`psql rd_backend_advance_deployment_cutoff failed (${res.status}): ${detail}`);
  }
  const lines = String(res.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const jsonLine = lines[lines.length - 1] || '';
  let parsed;
  try {
    parsed = JSON.parse(jsonLine);
  } catch {
    throw new Error('PostgreSQL invalidation fallback did not return valid JSON.');
  }
  return validateDeploymentInvalidationResult(parsed, releaseId);
}

export function verifyPostgresCutoffPersisted({
  expectedReleaseId,
  expectedGeneration,
  expectedMinAuthTimeEpoch,
  pgUrl = process.env.RD_CUTOVER_PG_URL,
  pgBinDir = null,
}) {
  const dbUrl = String(pgUrl || '').trim();
  if (!dbUrl) {
    throw new Error('RD_CUTOVER_PG_URL is missing for cutoff persistence verification.');
  }
  const pgBin = resolvePgBin(pgBinDir);
  const psqlBin = path.join(pgBin, process.platform === 'win32' ? 'psql.exe' : 'psql');
  const pgConnEnv = parsePostgresUrlToEnv(dbUrl);
  const remoteEnv = { ...process.env, ...pgConnEnv };
  const sql = `
    SELECT jsonb_build_object(
      'cutoffGeneration', c.generation,
      'cutoffMinAuthTimeEpoch', c.min_auth_time_epoch,
      'cutoffReleaseId', c.last_release_id,
      'receiptExists', exists(
        SELECT 1 FROM rd_internal.deployment_invalidation_receipts r
        WHERE r.release_id = ${escapeSqlLiteral(expectedReleaseId)}
          AND r.generation = c.generation
          AND r.min_auth_time_epoch = c.min_auth_time_epoch
      )
    )::text
    FROM rd_internal.deployment_session_cutoffs c
    WHERE c.id = 1;
  `;
  const res = spawnSync(psqlBin, ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    env: remoteEnv,
    input: sql,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.error) {
    throw new Error(redactPgCredentials(res.error.message, pgConnEnv, dbUrl));
  }
  if (res.status !== 0) {
    const detail = redactPgCredentials(`${res.stderr || ''}\n${res.stdout || ''}`.trim(), pgConnEnv, dbUrl);
    throw new Error(`psql cutoff persistence check failed (${res.status}): ${detail}`);
  }
  const raw = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  const row = JSON.parse(raw);
  if (
    !row ||
    row.cutoffReleaseId !== expectedReleaseId ||
    !Number.isInteger(row.cutoffGeneration) ||
    row.cutoffGeneration < expectedGeneration ||
    !Number.isInteger(row.cutoffMinAuthTimeEpoch) ||
    row.cutoffMinAuthTimeEpoch < expectedMinAuthTimeEpoch ||
    row.receiptExists !== true
  ) {
    throw new Error(
      `PostgreSQL deployment cutoff persistence verification failed: ${JSON.stringify(row)}`,
    );
  }
  return row;
}

export async function verifyPostInvalidationReadiness({
  productionUrl,
  invalidationResult,
  expectedReleaseId,
  fetchImpl = fetch,
  attempts = 6,
  delayMs = 1500,
}) {
  const validatedInvalidation = validateDeploymentInvalidationResult(
    invalidationResult,
    expectedReleaseId,
  );
  const baseUrl = String(productionUrl || DEFAULT_PRODUCTION_URL).replace(/\/+$/, '');
  const readyCheck = await fetchJsonWithRetries(
    `${baseUrl}/api/ready`,
    (data) =>
      Boolean(
        data &&
          typeof data === 'object' &&
          data.ready === true &&
          data.deviceSessionsPersistentReady === true &&
          data.firebaseAdminRevocationConfigured === true &&
          Number.isInteger(data.globalDeploymentGeneration) &&
          data.globalDeploymentGeneration >= 1 &&
          data.globalDeploymentGeneration >= validatedInvalidation.generation,
      ),
    attempts,
    delayMs,
    fetchImpl,
  );

  if (!readyCheck.ok || !readyCheck.data) {
    throw new Error(
      `Post-invalidation /api/ready verification failed: ${readyCheck.error || 'missing or stale globalDeploymentGeneration'}`,
    );
  }

  return readyCheck.data;
}

async function fetchJsonWithRetries(url, validateFn, attempts = 6, delayMs = 2000, fetchImpl = fetch) {
  let lastError = 'No attempts made.';
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const res = await fetchImpl(url, { headers: { 'Cache-Control': 'no-cache' } });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        lastError = `HTTP ${res.status} non-JSON response (${contentType || 'unknown'})`;
      } else {
        const data = await res.json().catch(() => null);
        if (res.ok && validateFn(data)) {
          return { ok: true, status: res.status, data };
        }
        lastError = `HTTP ${res.status}: ${JSON.stringify(data)}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    if (i < attempts) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return { ok: false, error: lastError };
}

async function main() {
  const dryRun = !process.argv.includes(`--confirm-production=${EXPECTED_PROJECT_NAME}`);
  const skipBuild = process.argv.includes('--skip-build');
  const environment = (getArgValue('--env=') || 'production').trim().toLowerCase();
  const productionUrl = (getArgValue('--production-url=') || DEFAULT_PRODUCTION_URL).replace(/\/+$/, '');
  const actor = (getArgValue('--actor=') || 'manual-wrangler-cutover').trim();
  const releaseIdOverride = getArgValue('--release-id=');
  const git = resolveGitState();

  console.log('\n====================================================================');
  console.log('  RD TIME DASHBOARD — CONTROLLED PRODUCTION CUTOVER DEPLOYMENT');
  console.log('====================================================================');
  console.log(`Mode          : ${dryRun ? 'DRY-RUN (no remote deploy / no session invalidation)' : 'PRODUCTION CUTOVER'}`);
  console.log(`Project       : ${EXPECTED_PROJECT_NAME}`);
  console.log(`Environment   : ${environment}`);
  console.log(`Branch        : ${git.branch}`);
  console.log(`Commit        : ${git.commitSha}`);
  console.log(`Dirty Tree    : ${git.dirty}`);
  console.log(`Target URL    : ${productionUrl}`);
  console.log('====================================================================\n');

  if (!dryRun && environment === 'production' && git.branch !== 'main') {
    throw new Error(`Refusing production deploy from non-main branch '${git.branch}'. Switch to 'main' first.`);
  }
  if (!dryRun && git.dirty) {
    throw new Error('Refusing production deploy with uncommitted local changes. Commit all release files first.');
  }

  if (!skipBuild) {
    console.log('1. Running lint, Functions TypeScript check, and Vite production build...');
    runNpmOrThrow(['run', 'lint']);
    const tscCli = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    if (process.platform === 'win32') {
      runCommandOrThrow('cmd.exe', ['/d', '/s', '/c', 'npx.cmd', 'eslint', '.']);
    } else {
      runCommandOrThrow('npx', ['eslint', '.']);
    }
    runCommandOrThrow(process.execPath, [tscCli, '-p', 'functions/tsconfig.json', '--noEmit']);
    runNpmOrThrow(['run', 'build']);
  }

  const distDir = path.join(REPO_ROOT, 'client', 'dist');
  const functionsDir = path.join(REPO_ROOT, 'functions');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('Missing client/dist/index.html after build.');
  }
  if (!fs.existsSync(functionsDir)) {
    throw new Error('Missing functions/ directory.');
  }

  let deployedToProduction = false;
  let invalidationVerified = false;
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-pages-stage-'));
  try {
    console.log('2. Staging clean Pages deployment bundle (without wrangler.toml)...');
    const stagedDist = path.join(stageDir, 'dist');
    const stagedFunctions = path.join(stageDir, 'functions');
    copyDirectoryRecursive(distDir, stagedDist);
    copyDirectoryRecursive(functionsDir, stagedFunctions);

    const wranglerCli = path.join(REPO_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    const dryRoutes = path.join(stageDir, '_routes_verify.json');
    const dryWorkerDir = path.join(stageDir, '_worker_verify');
    runCommandOrThrow(
      process.execPath,
      [
        wranglerCli,
        'pages',
        'functions',
        'build',
        'functions',
        '--build-output-directory=dist',
        `--output-routes-path=${dryRoutes}`,
        `--outdir=${dryWorkerDir}`,
        '--compatibility-date=2026-09-15',
      ],
      { cwd: stageDir },
    );

    const preGate = shouldTriggerGlobalInvalidation({
      dryRun,
      environment,
      branch: git.branch,
      deploySucceeded: !dryRun,
      readyVerified: true,
      healthVerified: true,
    });

    if (dryRun) {
      console.log('\n[DRY-RUN COMPLETE] Staged build & Functions compilation succeeded.');
      console.log('Global Invalidation Decision:', JSON.stringify(preGate));
      return;
    }

    console.log('3. Deploying staged bundle via Wrangler Pages...');
    const deployOut = runCommandOrThrow(
      process.execPath,
      [
        wranglerCli,
        'pages',
        'deploy',
        'dist',
        `--project-name=${EXPECTED_PROJECT_NAME}`,
        '--branch=main',
        `--commit-hash=${git.commitSha}`,
        `--commit-message=${git.commitMessage || 'production cutover'}`,
        `--commit-dirty=${git.dirty ? 'true' : 'false'}`,
      ],
      { cwd: stageDir, capture: true },
    );
    deployedToProduction = true;
    process.stdout.write(deployOut.stdout || '');
    process.stderr.write(deployOut.stderr || '');

    const deploymentUrl = parseWranglerDeploymentUrl(`${deployOut.stdout || ''}\n${deployOut.stderr || ''}`);
    const releaseMeta = buildReleaseMetadata({
      deploymentUrl,
      commitSha: git.commitSha,
      branch: git.branch,
      releaseIdOverride,
    });

    console.log('\n4. Verifying live production /api/ready and /api/health...');
    const readyCheck = await fetchJsonWithRetries(
      `${productionUrl}/api/ready`,
      (data) => Boolean(data && data.ready === true && data.deviceSessionsPersistentReady === true && data.firebaseAdminRevocationConfigured === true),
    );
    const healthCheck = await fetchJsonWithRetries(
      `${productionUrl}/api/health`,
      (data) => Boolean(data && data.status === 'ok' && data.capabilities?.productionReady === true),
    );

    const gate = shouldTriggerGlobalInvalidation({
      dryRun,
      environment,
      branch: git.branch,
      deploySucceeded: true,
      readyVerified: readyCheck.ok,
      healthVerified: healthCheck.ok,
    });
    if (!gate.trigger) {
      throw new Error(`Post-deploy verification blocked global invalidation: ${gate.reason} | ready=${readyCheck.error || 'ok'} | health=${healthCheck.error || 'ok'}`);
    }

    console.log(`5. Triggering idempotent global session invalidation for release ${releaseMeta.releaseId}...`);
    const releaseSecret = String(process.env.DEPLOYMENT_INVALIDATION_SECRET || '').trim();
    const usedPostgresFallback = !releaseSecret;
    const rawInvalidationResult = releaseSecret
      ? await invokeReleaseInvalidationEndpoint({
          productionUrl,
          releaseSecret,
          releaseId: releaseMeta.releaseId,
          commitSha: releaseMeta.commitSha,
          deploymentUrl: releaseMeta.deploymentUrl,
          environment,
          actor,
        })
      : invokeInvalidationViaPostgresSql({
          releaseId: releaseMeta.releaseId,
          commitSha: releaseMeta.commitSha,
          deploymentUrl: releaseMeta.deploymentUrl,
          environment,
          actor,
        });
    const invalidationResult = validateDeploymentInvalidationResult(
      rawInvalidationResult,
      releaseMeta.releaseId,
    );

    let dbCutoffVerification = null;
    if (usedPostgresFallback || String(process.env.RD_CUTOVER_PG_URL || '').trim()) {
      dbCutoffVerification = verifyPostgresCutoffPersisted({
        expectedReleaseId: releaseMeta.releaseId,
        expectedGeneration: invalidationResult.generation,
        expectedMinAuthTimeEpoch: invalidationResult.minAuthTimeEpoch,
      });
    }

    console.log('6. Confirming live /api/ready reflects new globalDeploymentGeneration...');
    const postReadyData = await verifyPostInvalidationReadiness({
      productionUrl,
      invalidationResult,
      expectedReleaseId: releaseMeta.releaseId,
      attempts: 6,
      delayMs: 1500,
    });
    invalidationVerified = true;

    console.log('\n====================================================================');
    console.log('  PRODUCTION CUTOVER & GLOBAL SESSION INVALIDATION SUCCEEDED');
    console.log('====================================================================');
    console.log(
      JSON.stringify(
        {
          releaseMeta,
          invalidationResult,
          dbCutoffVerification,
          postReady: postReadyData,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    if (deployedToProduction && !invalidationVerified) {
      console.error('\n====================================================================');
      console.error('  DEPLOYED — SESSION INVALIDATION INCOMPLETE');
      console.error('====================================================================');
    }
    throw err;
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('[DEPLOY CUTOVER FAILED]', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
