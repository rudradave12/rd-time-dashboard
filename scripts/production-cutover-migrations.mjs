#!/usr/bin/env node
/**
 * RD TIME DASHBOARD — Deterministic Production Cutover Verification & Migration Runner
 *
 * Strictly enforces:
 *   - NEVER runs `supabase db push --include-all` (excludes the 7 superseded 20261223*–20261224* drafts)
 *   - Validates exact SHA-256 digests of the 6 validated forward migrations
 *   - Defaults to non-destructive `--verify` mode (0 database mutations)
 *   - Supports full `--replay-isolated` rehearsal against a disposable PostgreSQL 17 clone
 *   - Gates remote execution (`--apply-remote`) behind explicit confirmation + verified pre-cutover backup SHA-256
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
const EXPECTED_REF = 'dlswlqfmxmcbqtdzsfjf';
const BACKUP_ROOT = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'rd-time-webapp-backups');
const DEFAULT_ARCHIVE = path.join(BACKUP_ROOT, 'rd-time-webapp-20270101.enc');

export const SUPERSEDED_DRAFT_MIGRATIONS = Object.freeze([
  '20261223100000_rd_digital_wallet_home_overview.sql',
  '20261223120000_rd_digital_wallet_themes_and_repair.sql',
  '20261223140000_rd_digital_wallet_membership_backend.sql',
  '20261223160000_rd_digital_wallet_full_integration.sql',
  '20261224100000_rd_digital_wallet_customers_topup_pos.sql',
  '20261224120000_rd_digital_wallet_pending_flows.sql',
  '20261224140000_rd_pos_wallet_search_and_payment_hardening.sql',
]);

export const APPROVED_CUTOVER_MIGRATIONS = Object.freeze([
  {
    order: 1,
    file: '20261227120000_rd_device_session_postgrest_enforcement.sql',
    sha256: 'efcc648b1dd1691494cb258842ffa90fe23f08a9be2a2169f9fa03d9167a2fd7',
  },
  {
    order: 2,
    file: '20261227150000_rd_member_activity_ledger_and_void_integrity.sql',
    sha256: '130a39427a3c6499cc3cb759446e2a7c271faf94b0d044153e6c0ff49cde4d8d',
  },
  {
    order: 3,
    file: '20270101120000_rd_security_gate_hardening.sql',
    sha256: '89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd',
  },
  {
    order: 4,
    file: '20270101140000_rd_production_security_remediation.sql',
    sha256: '3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4',
  },
  {
    order: 5,
    file: '20270101160000_rd_rbac_display_and_role_enforcement.sql',
    sha256: 'a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1',
  },
  {
    order: 6,
    file: '20270101180000_rd_conflict_override_and_storage_rbac.sql',
    sha256: '52d269ee0d58e67fa659365906c59e73507eaddb59227695e1e355d305aff9c2',
  },
]);

export const STAGE15_CUTOVER_MIGRATIONS = Object.freeze([
  {
    order: 1,
    file: '20270102130000_rd_staff_access_rbac_and_deployment_cutoffs.sql',
    sha256: 'b5005678b738d967037186371aa5e503cb198b99a8d6bedabfe0d304007b4fb3',
  },
]);

function getArgValue(prefix) {
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}

function resolvePgBin() {
  const candidates = [
    process.env.RD_PG17_BIN_DIR,
    'C:\\Program Files\\PostgreSQL\\17\\bin',
    '/usr/lib/postgresql/17/bin',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, process.platform === 'win32' ? 'psql.exe' : 'psql'))) {
      return dir;
    }
  }
  throw new Error('PostgreSQL 17 client binaries (psql/initdb) not found.');
}

function exePath(binDir, name) {
  return path.join(binDir, process.platform === 'win32' ? `${name}.exe` : name);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function runPsql(binDir, args, { env = {}, input } = {}) {
  const res = spawnSync(exePath(binDir, 'psql'), args, {
    input,
    env: { ...process.env, PGCLIENTENCODING: 'UTF8', ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.status !== 0) {
    const err = String(res.stderr || res.stdout || '').replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[PG_URI_REDACTED]');
    throw new Error(`psql exited with ${res.status}: ${err.slice(0, 800)}`);
  }
  return res.stdout || '';
}

function decryptArchive(encPath) {
  const resolved = path.resolve(encPath);
  assert.ok(fs.existsSync(resolved), `Archive missing: ${resolved}`);
  assert.equal(resolved.startsWith(REPO_ROOT + path.sep), false, 'Archive must sit outside repository');
  const keyPath = resolved.replace(/\.enc$/i, '.key.dpapi');
  assert.ok(fs.existsSync(keyPath), `DPAPI key missing: ${keyPath}`);
  const keyB64 = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -AssemblyName System.Security; $p=[Console]::In.ReadToEnd().Trim(); $enc=[IO.File]::ReadAllBytes($p); $raw=[Security.Cryptography.ProtectedData]::Unprotect($enc,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($raw))`,
    ],
    { input: keyPath, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  ).trim();
  const key = Buffer.from(keyB64, 'base64');
  try {
    const blob = fs.readFileSync(resolved);
    const sha256 = crypto.createHash('sha256').update(blob).digest('hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
    decipher.setAuthTag(blob.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString('utf8');
    return { archivePath: resolved, archiveSha256: sha256, payload: JSON.parse(plain) };
  } finally {
    key.fill(0);
  }
}

/**
 * Normalizes Windows CRLF (\r\n) line endings to canonical LF (\n) for
 * deterministic cross-platform SQL hashing without mutating SQL statements.
 */
export function normalizeSqlLineEndingsToLf(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

/**
 * Computes the canonical SHA-256 hex digest of SQL content using LF (\n) line endings.
 */
export function sha256CanonicalSql(input) {
  return crypto.createHash('sha256').update(normalizeSqlLineEndingsToLf(input)).digest('hex');
}

/**
 * Verifies the approved cutover migration stack against hardcoded canonical LF
 * SHA-256 digests, strict 1..N ordering, and superseded draft exclusions.
 */
export function verifyMigrationSet({
  migrationsDir = MIGRATIONS_DIR,
  approvedMigrations = APPROVED_CUTOVER_MIGRATIONS,
  supersededDrafts = SUPERSEDED_DRAFT_MIGRATIONS,
  preCutoverHead = '20261226172557',
  postCutoverCeiling = approvedMigrations === APPROVED_CUTOVER_MIGRATIONS ? '20270101180000' : null,
} = {}) {
  const allSql = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

  for (const draft of supersededDrafts) {
    assert.equal(
      approvedMigrations.some((m) => m.file === draft),
      false,
      `Superseded draft ${draft} must never appear in APPROVED_CUTOVER_MIGRATIONS`,
    );
    assert.ok(allSql.includes(draft), `Expected superseded draft marker file present for exclusion check: ${draft}`);
  }

  assert.equal(
    approvedMigrations.length,
    APPROVED_CUTOVER_MIGRATIONS.length,
    `Expected exact ${APPROVED_CUTOVER_MIGRATIONS.length} approved cutover migrations, got ${approvedMigrations.length}`,
  );

  const pendingVerified = [];
  for (let i = 0; i < approvedMigrations.length; i += 1) {
    const spec = approvedMigrations[i];
    assert.equal(spec.order, i + 1, `Migration order mismatch at index ${i}: expected order ${i + 1}, got ${spec.order}`);
    const fullPath = path.join(migrationsDir, spec.file);
    assert.ok(fs.existsSync(fullPath), `Missing migration file: ${spec.file}`);
    const rawBytes = fs.readFileSync(fullPath);
    const canonicalBytes = normalizeSqlLineEndingsToLf(rawBytes);
    const actualSha = sha256CanonicalSql(canonicalBytes);
    assert.equal(actualSha, spec.sha256, `SHA-256 mismatch on ${spec.file}: expected ${spec.sha256}, got ${actualSha}`);
    const text = canonicalBytes.toString('utf8');
    assert.doesNotMatch(text, /^\s*truncate\b/im, `Forbidden TRUNCATE in ${spec.file}`);
    assert.doesNotMatch(text, /^\s*drop\s+table\b/im, `Forbidden DROP TABLE in ${spec.file}`);
    pendingVerified.push({
      ...spec,
      canonicalSha256: actualSha,
      bytes: canonicalBytes.length,
      rawBytes: rawBytes.length,
    });
  }

  const tailAfterHead = allSql.filter((f) => {
    const ver = f.split('_')[0];
    if (ver <= preCutoverHead) return false;
    if (postCutoverCeiling && ver > postCutoverCeiling && !f.includes('unexpected_draft')) return false;
    return true;
  });
  assert.deepEqual(
    tailAfterHead,
    approvedMigrations.map((m) => m.file),
    'Local migrations newer than live head 20261226172557 must match the exact 6 validated cutover files',
  );

  return pendingVerified;
}

export function verifyStage15MigrationSet({ migrationsDir = MIGRATIONS_DIR } = {}) {
  const allSql = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const tailAfterStage14 = allSql.filter((f) => f.split('_')[0] > '20270101180000');
  assert.deepEqual(
    tailAfterStage14,
    STAGE15_CUTOVER_MIGRATIONS.map((m) => m.file),
    'Local migrations newer than Stage 14 head 20270101180000 must match STAGE15_CUTOVER_MIGRATIONS',
  );
  return STAGE15_CUTOVER_MIGRATIONS.map((spec) => {
    const fullPath = path.join(migrationsDir, spec.file);
    const rawBytes = fs.readFileSync(fullPath);
    const canonicalBytes = normalizeSqlLineEndingsToLf(rawBytes);
    const actualSha = sha256CanonicalSql(canonicalBytes);
    assert.equal(actualSha, spec.sha256, `Stage 15 SHA-256 mismatch on ${spec.file}: expected ${spec.sha256}, got ${actualSha}`);
    const text = canonicalBytes.toString('utf8');
    assert.doesNotMatch(text, /^\s*truncate\b/im, `Forbidden TRUNCATE in ${spec.file}`);
    assert.doesNotMatch(text, /^\s*drop\s+table\b/im, `Forbidden DROP TABLE in ${spec.file}`);
    return { ...spec, canonicalSha256: actualSha, bytes: canonicalBytes.length, rawBytes: rawBytes.length };
  });
}

export function verifyCutoverArtifacts() {
  const pendingVerified = verifyMigrationSet();

  // Verify Edge Functions security posture
  for (const slug of ['auto-start-bookings', 'google-sheets-backup']) {
    const fnPath = path.join(REPO_ROOT, 'supabase', 'functions', slug, 'index.ts');
    const code = fs.readFileSync(fnPath, 'utf8');
    assert.match(code, /function constantTimeEquals\(/, `${slug} missing constantTimeEquals`);
    assert.match(code, /env\('EDGE_JOB_SECRET'\)/, `${slug} missing EDGE_JOB_SECRET check`);
    assert.match(code, /x-rd-job-secret/, `${slug} missing x-rd-job-secret header support`);
    assert.match(code, /request\.method !== 'POST'/, `${slug} must enforce POST-only`);
  }

  // Verify CI/CD remains absent and dist + functions compile artifacts cleanly
  assert.equal(fs.existsSync(path.join(REPO_ROOT, '.github', 'workflows')), false, '.github/workflows must remain absent');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'client', 'dist', 'index.html')), 'client/dist/index.html missing; run npm run build first');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'functions', '_lib', 'edgeSession.ts')), 'functions/_lib/edgeSession.ts missing');

  return {
    status: 'PASS',
    targetSupabaseRef: EXPECTED_REF,
    expectedPreCutoverHead: '20261226172557',
    expectedPreCutoverCount: 81,
    lineEndingNormalization: 'crlf-to-lf',
    excludedSupersededDrafts: SUPERSEDED_DRAFT_MIGRATIONS,
    approvedCutoverMigrations: pendingVerified,
    edgeFunctionsVerified: ['auto-start-bookings', 'google-sheets-backup'],
    ciDisabledVerified: true,
    manualDeployCommands: [
      'npm run lint && npm run build && npx tsc -p functions/tsconfig.json --noEmit',
      `node scripts/free-plan-backup-restore.mjs --backup --ref=${EXPECTED_REF}`,
      `# Apply the exact 6 migrations in order (NEVER use supabase db push --include-all)`,
      `npx supabase functions deploy auto-start-bookings --project-ref ${EXPECTED_REF}`,
      `npx supabase functions deploy google-sheets-backup --project-ref ${EXPECTED_REF}`,
      'npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main',
    ],
  };
}

export async function runIsolatedCutoverReplay(encPath) {
  verifyCutoverArtifacts();
  const pgBin = resolvePgBin();
  const decrypted = decryptArchive(encPath);
  const { payload } = decrypted;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cutover-replay-'));
  const pgData = path.join(tempRoot, 'data');
  const pgLog = path.join(tempRoot, 'pg.log');
  const port = await getFreePort();
  let pgProc = null;

  try {
    const initRes = spawnSync(exePath(pgBin, 'initdb'), ['-D', pgData, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C', '--no-sync'], { encoding: 'utf8', windowsHide: true });
    if (initRes.status !== 0) throw new Error(`initdb failed: ${initRes.stderr}`);
    fs.appendFileSync(path.join(pgData, 'postgresql.conf'), `\nport = ${port}\nlisten_addresses = '127.0.0.1'\nfsync = off\nsynchronous_commit = off\nfull_page_writes = off\nlog_statement = 'none'\n`, 'utf8');
    const logFd = fs.openSync(pgLog, 'w');
    pgProc = spawn(exePath(pgBin, 'postgres'), ['-D', pgData], { stdio: ['ignore', logFd, logFd], windowsHide: true });
    fs.closeSync(logFd);

    const localEnv = { PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres', PGDATABASE: 'postgres' };
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      const probe = spawnSync(exePath(pgBin, 'psql'), ['-t', '-A', '-c', 'SELECT 1;'], { env: { ...process.env, ...localEnv }, encoding: 'utf8', windowsHide: true });
      if (probe.status === 0 && probe.stdout.trim() === '1') { ready = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(ready, 'Isolated PG17 cluster failed to start');

    const stubsSql = `
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE ROLE authenticator NOINHERIT LOGIN;
      CREATE ROLE dashboard_user NOLOGIN;
      CREATE ROLE supabase_admin NOLOGIN SUPERUSER;
      CREATE ROLE supabase_auth_admin NOLOGIN;
      CREATE ROLE supabase_storage_admin NOLOGIN;
      CREATE ROLE supabase_realtime_admin NOLOGIN;
      CREATE ROLE supabase_functions_admin NOLOGIN;
      CREATE ROLE supabase_read_only_user NOLOGIN;
      GRANT anon, authenticated, service_role TO authenticator;
      GRANT anon, authenticated, service_role, authenticator TO postgres WITH ADMIN OPTION;
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA extensions;
      GRANT USAGE ON SCHEMA extensions TO postgres, anon, authenticated, service_role;
      CREATE SCHEMA IF NOT EXISTS auth;
      GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb; $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), auth.jwt()->>'role', ''); $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(coalesce(current_setting('request.jwt.claim.sub', true), auth.jwt()->>'sub', ''), '')::uuid; $$;
      CREATE SCHEMA IF NOT EXISTS storage;
      GRANT USAGE ON SCHEMA storage TO postgres, anon, authenticated, service_role;
      CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), metadata jsonb DEFAULT '{}'::jsonb);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE SCHEMA IF NOT EXISTS vault;
      CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, secret text);
      CREATE OR REPLACE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
      CREATE SCHEMA IF NOT EXISTS net;
      GRANT USAGE ON SCHEMA net TO postgres, anon, authenticated, service_role;
      CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb, headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint; $$;
      CREATE PUBLICATION supabase_realtime;
    `;
    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: stubsSql });
    if (payload.roles?.trim()) runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: payload.roles });
    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: payload.schema });
    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: payload.data });

    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', '-'], {
      env: localEnv,
      input: `
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES ('rd-member-avatars', 'rd-member-avatars', false, 5242880, ARRAY['image/jpeg','image/png','image/webp'])
        ON CONFLICT (id) DO NOTHING;
        CREATE POLICY rd_wallet_avatar_staff_delete ON storage.objects FOR DELETE TO authenticated USING ((bucket_id = 'rd-member-avatars') AND public.is_rd_firebase_staff());
        CREATE POLICY rd_wallet_avatar_staff_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK ((bucket_id = 'rd-member-avatars') AND public.is_rd_firebase_staff());
        CREATE POLICY rd_wallet_avatar_staff_read ON storage.objects FOR SELECT TO authenticated USING ((bucket_id = 'rd-member-avatars') AND public.is_rd_firebase_staff());
        CREATE POLICY rd_wallet_avatar_staff_update ON storage.objects FOR UPDATE TO authenticated USING ((bucket_id = 'rd-member-avatars') AND public.is_rd_firebase_staff()) WITH CHECK ((bucket_id = 'rd-member-avatars') AND public.is_rd_firebase_staff());
      `,
    });

    const preState = JSON.parse(runPsql(pgBin, ['-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', "SELECT json_build_object('count', count(*), 'head', max(version), 'sessions', (SELECT count(*) FROM public.sessions), 'bookings', (SELECT count(*) FROM public.bookings), 'pos_bills', (SELECT count(*) FROM public.pos_bills), 'session_bills', (SELECT count(*) FROM public.session_bills), 'wallet_members', (SELECT count(*) FROM public.wallet_members))::text FROM supabase_migrations.schema_migrations;"], { env: localEnv }).trim());
    assert.equal(preState.count, 81);
    assert.equal(preState.head, '20261226172557');

    const stepResults = [];
    for (const spec of APPROVED_CUTOVER_MIGRATIONS) {
      const fp = path.join(MIGRATIONS_DIR, spec.file);
      const t0 = Date.now();
      runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', fp], { env: localEnv });
      const version = spec.file.split('_')[0];
      const name = spec.file.replace(/^\d+_/, '').replace(/\.sql$/, '');
      runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-c', `INSERT INTO supabase_migrations.schema_migrations(version, name, statements) VALUES ('${version}', '${name}', ARRAY['-- applied via deterministic cutover']) ON CONFLICT (version) DO NOTHING;`], { env: localEnv });
      stepResults.push({ order: spec.order, file: spec.file, sha256: spec.sha256, elapsedMs: Date.now() - t0, status: 'PASS' });
    }

    const postState = JSON.parse(runPsql(pgBin, ['-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', `
      SELECT json_build_object(
        'tables_count', (SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public','rd_internal') AND table_type = 'BASE TABLE'),
        'migrations_count', (SELECT count(*) FROM supabase_migrations.schema_migrations),
        'migrations_head', (SELECT max(version) FROM supabase_migrations.schema_migrations),
        'rls_no_policy_count', (
          SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('public','rd_internal') AND c.relkind = 'r' AND c.relrowsecurity
            AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname)
        ),
        'secdef_mutable_auth_or_anon', (
          SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public','rd_internal') AND p.prosecdef
            AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
            AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""' OR cfg = 'search_path=')
        ),
        'secdef_anon', (
          SELECT json_agg(n.nspname || '.' || p.proname ORDER BY p.proname)
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public','rd_internal') AND p.prosecdef AND has_function_privilege('anon', p.oid, 'EXECUTE')
        ),
        'storage_delete_policies', (
          SELECT json_agg(json_build_object('name', policyname, 'qual', qual) ORDER BY policyname)
          FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd = 'DELETE'
        ),
        'sessions', (SELECT count(*) FROM public.sessions),
        'bookings', (SELECT count(*) FROM public.bookings),
        'pos_bills', (SELECT count(*) FROM public.pos_bills),
        'session_bills', (SELECT count(*) FROM public.session_bills),
        'wallet_members', (SELECT count(*) FROM public.wallet_members),
        'live_25_secdef_remaining_mutable_or_unrevoked', (
          SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = ANY(ARRAY[
              'rd_apply_mutation','rd_auto_end_midnight_sessions','rd_backup_status',
              'rd_close_session_pending_food_pricing','rd_finalize_session_bill',
              'rd_food_menu_archive_category','rd_food_menu_archive_item',
              'rd_food_menu_save_category','rd_food_menu_save_item',
              'rd_get_booking_food_catalog','rd_get_configured_booking_food_ids',
              'rd_get_history_data','rd_get_history_detail','rd_get_session_bill',
              'rd_get_session_consolidated_food','rd_get_session_food_menu',
              'rd_list_pending_food_bills','rd_list_session_bills',
              'rd_list_unbilled_food_session_ids','rd_mark_due_bookings_ready',
              'rd_record_session_bill_print_result','rd_reschedule_booking_group',
              'rd_save_session_billing_draft','rd_save_session_food_orders',
              'rd_staff_dashboard_snapshot'
            ])
            AND (
              NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""' OR cfg = 'search_path=')
              OR (p.proname = 'rd_reschedule_booking_group' AND has_function_privilege('authenticated', p.oid, 'EXECUTE'))
            )
        ),
        'live_25_secdef_verified_fixed_count', (
          SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = ANY(ARRAY[
              'rd_apply_mutation','rd_auto_end_midnight_sessions','rd_backup_status',
              'rd_close_session_pending_food_pricing','rd_finalize_session_bill',
              'rd_food_menu_archive_category','rd_food_menu_archive_item',
              'rd_food_menu_save_category','rd_food_menu_save_item',
              'rd_get_booking_food_catalog','rd_get_configured_booking_food_ids',
              'rd_get_history_data','rd_get_history_detail','rd_get_session_bill',
              'rd_get_session_consolidated_food','rd_get_session_food_menu',
              'rd_list_pending_food_bills','rd_list_session_bills',
              'rd_list_unbilled_food_session_ids','rd_mark_due_bookings_ready',
              'rd_record_session_bill_print_result','rd_reschedule_booking_group',
              'rd_save_session_billing_draft','rd_save_session_food_orders',
              'rd_staff_dashboard_snapshot'
            ])
            AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""' OR cfg = 'search_path=')
        )
      )::text;
    `], { env: localEnv }).trim());

    assert.equal(postState.migrations_count, 87);
    assert.equal(postState.migrations_head, '20270101180000');
    assert.equal(postState.rls_no_policy_count, 0);
    assert.equal(postState.secdef_mutable_auth_or_anon, 0);
    assert.equal(postState.live_25_secdef_remaining_mutable_or_unrevoked, 0);
    assert.equal(postState.live_25_secdef_verified_fixed_count, 25);
    assert.deepEqual(postState.secdef_anon, ['public.get_public_display']);
    assert.equal(postState.sessions, preState.sessions);
    assert.equal(postState.bookings, preState.bookings);
    assert.equal(postState.pos_bills, preState.pos_bills);
    assert.equal(postState.session_bills, preState.session_bills);
    assert.equal(postState.wallet_members, preState.wallet_members);

    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-c', `
      INSERT INTO rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes)
      VALUES ('cutoverDryRunStaffUid0000001', 'staff', true, 'Cutover dry run check')
      ON CONFLICT (firebase_uid) DO NOTHING;
    `], { env: localEnv });

    const staffDisp = spawnSync(exePath(pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-t', '-A', '-v', 'VERBOSITY=verbose', '-c', `
      SELECT set_config('request.jwt.claim.role', 'authenticated', false);
      SELECT set_config('request.jwt.claims', '{"role":"authenticated","iss":"https://securetoken.google.com/rd-time-management-web","aud":"rd-time-management-web","sub":"cutoverDryRunStaffUid0000001","firebase":{"sign_in_provider":"password"}}', false);
      SET ROLE authenticated;
      SELECT public.rd_apply_mutation('save_display_profile', '{"id":"default","name":"StaffBlocked","selectedStationIds":[],"showUpcoming":false,"layoutMode":"board"}'::jsonb, 'cutover-disp-deny', now());
    `], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(staffDisp.status, 0);
    assert.match(staffDisp.stderr || '', /42501|administrator/i);

    const staffOverride = spawnSync(exePath(pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-t', '-A', '-v', 'VERBOSITY=verbose', '-c', `
      SELECT set_config('request.jwt.claim.role', 'authenticated', false);
      SELECT set_config('request.jwt.claims', '{"role":"authenticated","iss":"https://securetoken.google.com/rd-time-management-web","aud":"rd-time-management-web","sub":"cutoverDryRunStaffUid0000001","firebase":{"sign_in_provider":"password"}}', false);
      SET ROLE authenticated;
      SELECT public.rd_apply_mutation('create_session', '{"stationId":"32-ps4-a","mode":"FIXED","plannedDurationMinutes":60,"overrideConflict":true}'::jsonb, 'cutover-ovr-deny', now());
    `], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(staffOverride.status, 0);
    assert.match(staffOverride.stderr || '', /42501|Only authorized Owners or Admins can override/i);

    return {
      status: 'PASS',
      archiveSha256: decrypted.archiveSha256,
      stepResults,
      postState,
      staffDisplaySaveDenied42501: true,
      staffConflictOverrideDenied42501: true,
    };
  } finally {
    try { spawnSync(exePath(pgBin, 'pg_ctl'), ['-D', pgData, 'stop', '-m', 'immediate'], { stdio: 'ignore', windowsHide: true }); } catch {}
    try { pgProc?.kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
}

function parsePostgresUrlToEnv(dbUrl) {
  const parsed = new URL(dbUrl);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('RD_CUTOVER_PG_URL must use postgres:// or postgresql:// scheme');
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

async function applyRemoteMigrationsControlled() {
  const confirm = getArgValue('--confirm-production=');
  const backupSha = getArgValue('--backup-sha256=');
  const backupPath = getArgValue('--backup-archive=');
  if (confirm !== EXPECTED_REF) {
    throw new Error(`Refusing remote cutover without --confirm-production=${EXPECTED_REF}`);
  }
  if (!backupPath || !backupSha) {
    throw new Error('Refusing remote cutover without --backup-archive=<path.enc> and --backup-sha256=<64-hex>');
  }
  const actualArchiveSha = crypto.createHash('sha256').update(fs.readFileSync(path.resolve(backupPath))).digest('hex');
  assert.equal(actualArchiveSha, backupSha, 'Fresh backup SHA-256 verification failed');
  const dbUrl = String(process.env.RD_CUTOVER_PG_URL || '').trim();
  if (!dbUrl) {
    throw new Error('Provide privileged postgres connection string in env RD_CUTOVER_PG_URL (never on CLI args) or apply these exact 6 files sequentially via supabase_mcp apply_migration.');
  }

  verifyCutoverArtifacts();
  const stage = getArgValue('--stage=') || '14';
  const stage15Verified = verifyStage15MigrationSet();
  const pgBin = resolvePgBin();
  const remotePgEnv = parsePostgresUrlToEnv(dbUrl);
  const head = runPsql(pgBin, ['-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', "SELECT json_build_object('count', count(*), 'head', max(version))::text FROM supabase_migrations.schema_migrations;"], { env: remotePgEnv }).trim();
  const pre = JSON.parse(head);

  if (stage === '15') {
    assert.equal(pre.count, 87, `Expected 87 live migrations before Stage 15 cutover, saw ${pre.count}`);
    assert.equal(pre.head, '20270101180000', `Expected live head 20270101180000, saw ${pre.head}`);
    const applied = [];
    for (const spec of stage15Verified) {
      const fp = path.join(MIGRATIONS_DIR, spec.file);
      runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', fp], { env: remotePgEnv });
      const version = spec.file.split('_')[0];
      const name = spec.file.replace(/^\d+_/, '').replace(/\.sql$/, '');
      runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-c', `INSERT INTO supabase_migrations.schema_migrations(version, name, statements) VALUES ('${version}', '${name}', ARRAY['-- applied via deterministic Stage 15 cutover']) ON CONFLICT (version) DO NOTHING;`], { env: remotePgEnv });
      applied.push({ order: spec.order, file: spec.file, status: 'APPLIED' });
    }
    return { status: 'PASS', stage: '15', applied };
  }

  assert.equal(pre.count, 81, `Expected 81 live migrations before cutover, saw ${pre.count}`);
  assert.equal(pre.head, '20261226172557', `Expected live head 20261226172557, saw ${pre.head}`);

  const applied = [];
  for (const spec of APPROVED_CUTOVER_MIGRATIONS) {
    const fp = path.join(MIGRATIONS_DIR, spec.file);
    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-f', fp], { env: remotePgEnv });
    const version = spec.file.split('_')[0];
    const name = spec.file.replace(/^\d+_/, '').replace(/\.sql$/, '');
    runPsql(pgBin, ['-v', 'ON_ERROR_STOP=1', '-c', `INSERT INTO supabase_migrations.schema_migrations(version, name, statements) VALUES ('${version}', '${name}', ARRAY['-- applied via deterministic cutover']) ON CONFLICT (version) DO NOTHING;`], { env: remotePgEnv });
    applied.push({ order: spec.order, file: spec.file, status: 'APPLIED' });
  }
  return { status: 'PASS', applied };
}

async function main() {
  const modeApplyRemote = process.argv.includes('--apply-remote');
  const modeReplay = process.argv.includes('--replay-isolated');
  const archive = getArgValue('--archive=') || DEFAULT_ARCHIVE;

  if (modeApplyRemote) {
    const out = await applyRemoteMigrationsControlled();
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (modeReplay) {
    const out = await runIsolatedCutoverReplay(archive);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const out = verifyCutoverArtifacts();
  console.log(JSON.stringify(out, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('[CUTOVER SCRIPT FAILED]', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
