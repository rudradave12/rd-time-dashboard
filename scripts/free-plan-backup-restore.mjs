#!/usr/bin/env node
/**
 * RD TIME DASHBOARD — Free-Plan Manual Encrypted Backup, Verification & Restore Drill
 *
 * Designed for Supabase Free-plan databases where scheduled backups / PITR are
 * unavailable and Docker Desktop may not be installed on the operator workstation.
 *
 * Modes:
 *   --verify [--archive=<path.enc>]         Verify archive SHA-256, DPAPI key, AES-256-GCM decrypt,
 *                                           outside-repo storage, and absence of plaintext repo dumps.
 *   --restore-drill [--archive=<path.enc>]  Decrypt in memory, boot disposable PG17 cluster, restore
 *                                           with ON_ERROR_STOP=1, and verify schema/counts/anon privacy.
 *   --backup --ref=dlswlqfmxmcbqtdzsfjf [--label=<name>]
 *                                           Acquire short-lived Supabase CLI dump credentials in memory,
 *                                           capture roles/schema/data via PG17 pg_dumpall/pg_dump over TLS,
 *                                           encrypt outside repo under %LOCALAPPDATA%\rd-time-webapp-backups\,
 *                                           and remove all temporary plaintext SQL files.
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
const EXPECTED_REF = 'dlswlqfmxmcbqtdzsfjf';
const BACKUP_ROOT = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'rd-time-webapp-backups');
const DEFAULT_ARCHIVE = path.join(BACKUP_ROOT, 'rd-time-webapp-20270101.enc');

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
  throw new Error('PostgreSQL 17 client binaries (psql/pg_dump/initdb) not found.');
}

function getArgValue(prefix) {
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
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

function exePath(binDir, name) {
  return path.join(binDir, process.platform === 'win32' ? `${name}.exe` : name);
}

function runPgTool(binDir, tool, args, { env = {}, input } = {}) {
  const res = spawnSync(exePath(binDir, tool), args, {
    input,
    env: { ...process.env, PGCLIENTENCODING: 'UTF8', ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.status !== 0) {
    const safeErr = String(res.stderr || res.stdout || '').replace(/password=[^\s'"]+/gi, 'password=[REDACTED]');
    throw new Error(`${tool} exited with ${res.status}: ${safeErr.slice(0, 700)}`);
  }
  return res.stdout || '';
}

function findPlaintextRepoExports() {
  const ignoreDirs = new Set(['.git', 'node_modules', '.wrangler', 'dist']);
  const suspicious = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ignoreDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(enc|dump|bak|pem|key|dpapi)$/i.test(entry.name)
        || (
          /\.sql$/i.test(entry.name)
          && !rel.startsWith('supabase/')
          && !rel.startsWith('scripts/')
          && !rel.startsWith('database/')
          && !rel.startsWith('tests/')
          && rel !== 'docs/supabase-fix-role-rpc-42501.sql'
        )
      ) {
        suspicious.push(rel);
      }
    }
  }
  walk(REPO_ROOT);
  return suspicious;
}

function resolveKeyFileForArchive(encPath) {
  return encPath.replace(/\.enc$/i, '.key.dpapi');
}

function decryptArchiveInMemory(encPath) {
  const resolved = path.resolve(encPath);
  assert.ok(fs.existsSync(resolved), `Encrypted backup archive not found: ${resolved}`);
  assert.equal(resolved.startsWith(REPO_ROOT + path.sep), false, `Archive must reside outside repository: ${resolved}`);

  const keyPath = resolveKeyFileForArchive(resolved);
  assert.ok(fs.existsSync(keyPath), `DPAPI key file not found: ${keyPath}`);

  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI key protection requires win32.');
  }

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
    assert.ok(blob.length > 28, 'Encrypted archive truncated');
    const archiveSha256 = crypto.createHash('sha256').update(blob).digest('hex');
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const ct = blob.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plainBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
    const parsed = JSON.parse(plainBuf.toString('utf8'));
    return { archivePath: resolved, archiveSha256, archiveBytes: blob.length, keyPath, keyBytes: key.length, payload: parsed };
  } finally {
    key.fill(0);
  }
}

function sanitizeRoleDump(sql) {
  const reserved = 'anon|authenticated|authenticator|cli_login_.*|dashboard_user|pgbouncer|postgres|service_role|supabase_.*|pgsodium_.*|pgtle_admin|pg_.*';
  const roleStmtRe = new RegExp(`^(?:CREATE|ALTER) ROLE "(?:${reserved})"`);
  const grantStmtRe = new RegExp(`^GRANT ".*" TO "(?:${reserved})"`);
  const paramGrantRe = new RegExp(`^GRANT [A-Z ,]+ ON PARAMETER ".*" TO "(?:${reserved})"`);
  return sql
    .split(/\r?\n/)
    .filter((line) => {
      if (roleStmtRe.test(line)) return false;
      if (grantStmtRe.test(line)) return false;
      if (paramGrantRe.test(line)) return false;
      if (/^GRANTED BY "supabase_admin"/i.test(line)) return false;
      if (/^\\(?:un)?restrict\b/.test(line)) return false;
      return true;
    })
    .map((line) => line.replace(/ (?:NOSUPERUSER|NOREPLICATION)/g, ''))
    .join('\n');
}

function sanitizeSchemaDump(sql) {
  return sql
    .replace(/^\\(?:un)?restrict .*$/gm, '-- &')
    .replace(/^SET transaction_timeout = 0;/gm, '-- &')
    .replace(/^CREATE SCHEMA "/gm, 'CREATE SCHEMA IF NOT EXISTS "')
    .replace(/^CREATE TABLE "/gm, 'CREATE TABLE IF NOT EXISTS "')
    .replace(/^CREATE SEQUENCE "/gm, 'CREATE SEQUENCE IF NOT EXISTS "')
    .replace(/^CREATE VIEW "/gm, 'CREATE OR REPLACE VIEW "')
    .replace(/^CREATE FUNCTION "/gm, 'CREATE OR REPLACE FUNCTION "')
    .replace(/^CREATE TRIGGER "/gm, 'CREATE OR REPLACE TRIGGER "')
    .replace(/^ALTER PUBLICATION "supabase_realtime_/gm, '-- &');
}

function sanitizeDataDump(sql) {
  const cleaned = sql.replace(/^\\(?:un)?restrict .*$/gm, '-- &');
  return `SET session_replication_role = replica;\n${cleaned}\nRESET ALL;\n`;
}

function getEphemeralSupabaseDumpEnv(ref) {
  const out = execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['supabase', 'db', 'dump', `--remote=${ref}`, '--role-only', '--dry-run'],
    { cwd: REPO_ROOT, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  const grab = (k) => {
    const m = out.match(new RegExp(`export ${k}="([^"]*)"`));
    return m ? m[1] : '';
  };
  const env = {
    PGHOST: grab('PGHOST'),
    PGPORT: grab('PGPORT') || '5432',
    PGUSER: grab('PGUSER'),
    PGPASSWORD: grab('PGPASSWORD'),
    PGDATABASE: grab('PGDATABASE') || 'postgres',
    PGSSLMODE: 'require',
  };
  if (!env.PGHOST || !env.PGUSER || !env.PGPASSWORD) {
    throw new Error('Could not obtain ephemeral Supabase CLI dump role credentials.');
  }
  return env;
}

function captureFreshEncryptedBackup(ref, label) {
  assert.equal(ref, EXPECTED_REF, `Refusing unexpected Supabase project ref: ${ref}`);
  const pgBin = resolvePgBin();
  fs.mkdirSync(BACKUP_ROOT, { recursive: true });
  const safeLabel = String(label || `rd-time-webapp-${new Date().toISOString().replace(/[:.]/g, '-')}`).replace(/[^a-zA-Z0-9._-]/g, '-');
  const tempWork = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-bk-work-'));
  const remoteEnv = getEphemeralSupabaseDumpEnv(ref);

  const rolesFile = path.join(tempWork, 'roles.sql');
  const schemaFile = path.join(tempWork, 'schema.sql');
  const dataFile = path.join(tempWork, 'data.sql');

  try {
    const rawRoles = runPgTool(pgBin, 'pg_dumpall', ['--roles-only', '--no-role-passwords', '--no-comments', '--quote-all-identifiers'], { env: remoteEnv });
    const rolesSql = sanitizeRoleDump(rawRoles);
    fs.writeFileSync(rolesFile, rolesSql, 'utf8');

    runPgTool(pgBin, 'pg_dump', ['--schema-only', '--quote-all-identifiers', '--role=postgres', '--schema=public', '--schema=rd_internal', '--schema=supabase_migrations', '--file', schemaFile], { env: remoteEnv });
    const schemaSql = sanitizeSchemaDump(fs.readFileSync(schemaFile, 'utf8'));

    runPgTool(pgBin, 'pg_dump', ['--data-only', '--quote-all-identifiers', '--role=postgres', '--schema=public', '--schema=rd_internal', '--schema=supabase_migrations', '--file', dataFile], { env: remoteEnv });
    const dataSql = sanitizeDataDump(fs.readFileSync(dataFile, 'utf8'));

    const payload = {
      roles: rolesSql,
      schema: schemaSql,
      data: dataSql,
      manifest: {
        capturedAtUtc: new Date().toISOString(),
        projectRef: ref,
        pgDumpTool: 'native-pg17',
      },
    };
    const plainBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const key = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    const encPath = path.join(BACKUP_ROOT, `${safeLabel}.enc`);
    const keyPath = path.join(BACKUP_ROOT, `${safeLabel}.key.dpapi`);
    const archiveBytes = Buffer.concat([iv, tag, encrypted]);
    fs.writeFileSync(encPath, archiveBytes);

    const keyB64 = key.toString('base64');
    key.fill(0);
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Add-Type -AssemblyName System.Security; $k=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($k); $enc=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [IO.File]::WriteAllBytes($env:RD_KEY_OUT_PATH,$enc)`,
      ],
      {
        input: keyB64,
        env: { ...process.env, RD_KEY_OUT_PATH: keyPath },
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      },
    );

    const sha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');
    return {
      status: 'PASS',
      encPath,
      keyPath,
      sizeBytes: archiveBytes.length,
      sha256,
      componentsBytes: { roles: Buffer.byteLength(rolesSql), schema: Buffer.byteLength(schemaSql), data: Buffer.byteLength(dataSql) },
    };
  } finally {
    remoteEnv.PGPASSWORD = '';
    try { fs.rmSync(tempWork, { recursive: true, force: true }); } catch {}
  }
}

export async function runIsolatedRestoreDrill(encPath) {
  const pgBin = resolvePgBin();
  const decrypted = decryptArchiveInMemory(encPath);
  const { payload } = decrypted;
  const rolesSql = payload.roles ?? payload['roles.sql'] ?? '';
  const schemaSql = payload.schema ?? payload['schema.sql'] ?? '';
  const dataSql = payload.data ?? payload['data.sql'] ?? '';
  assert.ok(schemaSql && dataSql, 'Archive is missing schema or data SQL');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-restore-drill-'));
  const pgData = path.join(tempRoot, 'data');
  const pgLog = path.join(tempRoot, 'pg.log');
  const port = await getFreePort();
  let pgProc = null;

  try {
    runPgTool(pgBin, 'initdb', ['-D', pgData, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C', '--no-sync']);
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
    assert.ok(ready, 'Disposable PG17 cluster failed to become ready');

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
    runPgTool(pgBin, 'psql', ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: stubsSql });
    if (rolesSql.trim()) {
      runPgTool(pgBin, 'psql', ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: rolesSql });
    }
    runPgTool(pgBin, 'psql', ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: schemaSql });
    runPgTool(pgBin, 'psql', ['-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: localEnv, input: dataSql });

    const verifySql = `
      SELECT json_build_object(
        'tables_count', (SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public','rd_internal') AND table_type = 'BASE TABLE'),
        'pks_count', (SELECT count(*) FROM information_schema.table_constraints WHERE table_schema IN ('public','rd_internal') AND constraint_type = 'PRIMARY KEY'),
        'constraints_count', (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname IN ('public','rd_internal')),
        'indexes_count', (SELECT count(*) FROM pg_indexes WHERE schemaname IN ('public','rd_internal')),
        'functions_count', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','rd_internal')),
        'triggers_count', (SELECT count(*) FROM information_schema.triggers WHERE event_object_schema IN ('public','rd_internal')),
        'policies_count', (SELECT count(*) FROM pg_policies WHERE schemaname IN ('public','rd_internal')),
        'migrations_count', (SELECT count(*) FROM supabase_migrations.schema_migrations),
        'latest_migration', (SELECT max(version) FROM supabase_migrations.schema_migrations),
        'row_counts', json_build_object(
          'allowlist_total', (SELECT count(*) FROM rd_internal.firebase_staff_allowlist),
          'wallet_members_total', (SELECT count(*) FROM public.wallet_members),
          'wallet_transactions_total', (SELECT count(*) FROM public.wallet_transactions),
          'sessions_total', (SELECT count(*) FROM public.sessions),
          'bookings_total', (SELECT count(*) FROM public.bookings),
          'pos_bills_total', (SELECT count(*) FROM public.pos_bills),
          'session_bills_total', (SELECT count(*) FROM public.session_bills),
          'daily_token_sequences_total', (SELECT count(*) FROM public.daily_token_sequences),
          'operational_events_total', (SELECT count(*) FROM public.operational_events),
          'backup_events_total', (SELECT count(*) FROM public.backup_events)
        )
      )::text;
    `;
    const verified = JSON.parse(runPgTool(pgBin, 'psql', ['-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', verifySql], { env: localEnv }).trim());
    const anonDeny = spawnSync(exePath(pgBin, 'psql'), ['-t', '-A', '-c', 'SET ROLE anon; SELECT count(*) FROM public.wallet_members;'], { env: { ...process.env, ...localEnv }, encoding: 'utf8', windowsHide: true });
    const anonDispRaw = runPgTool(pgBin, 'psql', ['-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', 'SET ROLE anon; SELECT jsonb_typeof(public.get_public_display());'], { env: localEnv });
    const anonDisp = anonDispRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || '';

    return {
      status: 'PASS',
      archivePath: decrypted.archivePath,
      archiveSha256: decrypted.archiveSha256,
      verified,
      anonWalletMembersRejected: anonDeny.status !== 0 && /permission denied/i.test(anonDeny.stderr || ''),
      anonPublicDisplayType: anonDisp,
      plaintextRepoExports: findPlaintextRepoExports(),
    };
  } finally {
    try { spawnSync(exePath(pgBin, 'pg_ctl'), ['-D', pgData, 'stop', '-m', 'immediate'], { stdio: 'ignore', windowsHide: true }); } catch {}
    try { pgProc?.kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
}

async function main() {
  const archive = getArgValue('--archive=') || DEFAULT_ARCHIVE;
  const doBackup = process.argv.includes('--backup');
  const doRestore = process.argv.includes('--restore-drill');
  const doVerify = process.argv.includes('--verify') || (!doBackup && !doRestore);

  if (doBackup) {
    const ref = getArgValue('--ref=') || EXPECTED_REF;
    const label = getArgValue('--label=');
    const out = captureFreshEncryptedBackup(ref, label);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (doVerify) {
    const d = decryptArchiveInMemory(archive);
    const stray = findPlaintextRepoExports();
    assert.deepEqual(stray, [], `Plaintext exports or unexpected backup files found in repo: ${stray.join(', ')}`);
    const result = {
      status: 'PASS',
      archivePath: d.archivePath,
      archiveBytes: d.archiveBytes,
      archiveSha256: d.archiveSha256,
      keyPath: d.keyPath,
      dpapiKeyBytes: d.keyBytes,
      archiveOutsideRepo: true,
      plaintextRepoExportsCount: stray.length,
      componentsPresent: Object.keys(d.payload),
    };
    console.log(JSON.stringify(result, null, 2));
    if (!doRestore) return;
  }

  if (doRestore) {
    const res = await runIsolatedRestoreDrill(archive);
    assert.deepEqual(res.plaintextRepoExports, [], `Plaintext exports found in repo: ${res.plaintextRepoExports.join(', ')}`);
    assert.equal(res.anonWalletMembersRejected, true, 'Expected anon SELECT on wallet_members to be denied');
    assert.equal(res.anonPublicDisplayType, 'object', 'Expected anon get_public_display() to return JSON object');
    console.log(JSON.stringify(res, null, 2));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('[BACKUP SCRIPT FAILED]', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
