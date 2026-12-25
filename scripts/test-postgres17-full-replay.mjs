#!/usr/bin/env node
/**
 * RD TIME DASHBOARD — PHASE 7 FULL POSTGRESQL 17 MIGRATION REPLAY HARNESS
 *
 * Strictly disposable & isolated:
 *   - Refuses Supabase production/remote hosts by default.
 *   - Verifies PostgreSQL server major version is 17 (`17xxxx`).
 *   - Replays ALL local migrations in exact timestamp order WITHOUT
 *     silently skipping files or manually fabricating RD business tables.
 *   - Records exact PASS/FAIL, SQLSTATE, and error summary for every file.
 *   - Installs ONLY minimal documented Supabase-managed compatibility objects
 *     (`anon`, `authenticated`, `service_role`, `supabase_realtime`, `auth.*`,
 *     `storage.buckets`, `storage.objects`).
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const migrationsDir = path.join(projectRoot, 'supabase', 'migrations');

const pgHost = process.env.RD_PG17_HOST || '/tmp/pg17/sock';
const pgPort = process.env.RD_PG17_PORT || '55432';
const pgUser = process.env.RD_PG17_USER || 'postgres';
const pgAdminDb = process.env.RD_PG17_ADMIN_DB || 'postgres';
const binDir = process.env.RD_PG17_BIN_DIR || '/tmp/pg17/root/usr/lib/postgresql/17/bin';
const ldLibPath = process.env.RD_PG17_LD_LIBRARY_PATH || '/tmp/pg17/root/usr/lib/x86_64-linux-gnu';
const allowRemote = String(process.env.RD_PG17_ALLOW_REMOTE_STAGING || 'false').toLowerCase() === 'true';

const FORBIDDEN_HOST_TOKENS = ['dlswlqfmxmcbqtdzsfjf', '.supabase.co', 'pooler.supabase.com'];
for (const token of FORBIDDEN_HOST_TOKENS) {
  if (pgHost.toLowerCase().includes(token)) {
    throw new Error(`Refusing to target forbidden host containing "${token}".`);
  }
}
const isLocalHost = pgHost.startsWith('/') || pgHost === '127.0.0.1' || pgHost === 'localhost' || pgHost === '::1';
if (!isLocalHost && !allowRemote) {
  throw new Error('Refusing non-local PostgreSQL host without RD_PG17_ALLOW_REMOTE_STAGING=true.');
}

const psqlBin = fs.existsSync(path.join(binDir, 'psql')) ? path.join(binDir, 'psql') : 'psql';
const env = { ...process.env };
if (fs.existsSync(ldLibPath)) {
  env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${ldLibPath}:${env.LD_LIBRARY_PATH}` : ldLibPath;
}

function runPsql(db, args) {
  return spawnSync(psqlBin, ['-h', pgHost, '-p', pgPort, '-U', pgUser, '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], {
    env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

function execSql(db, sql) {
  const res = runPsql(db, ['-t', '-A', '-c', sql]);
  if (res.status !== 0) {
    throw new Error(`SQL failed (rc=${res.status}): ${res.stderr || res.stdout}`);
  }
  return (res.stdout || '').trim();
}

function execFile(db, filePath) {
  const res = runPsql(db, ['-f', filePath]);
  return {
    ok: res.status === 0,
    rc: res.status ?? -1,
    stderr: (res.stderr || '').trim(),
    stdout: (res.stdout || '').trim(),
  };
}

function extractSqlStateAndLine(stderr) {
  const codeMatch = stderr.match(/ERROR:\s+([0-9A-Z]{5})?[:\s]*([^\n]+)/);
  const genericErr = stderr.split('\n').find((line) => /ERROR:|FATAL:/i.test(line)) || stderr.split('\n')[0] || '';
  return {
    sqlstate: codeMatch?.[1] || null,
    summary: genericErr.slice(0, 260),
  };
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

const KNOWN_APPLIED_RECENT_PREFIXES = new Set([
  '20261225050128',
  '20261225050219',
  '20261225052453',
  '20261225053651',
  '20261225060001',
  '20261225060043',
  '20261225060807',
  '20261225083228',
  '20261225094642',
  '20261225102703',
]);

async function main() {
  const serverVersion = execSql(pgAdminDb, "SHOW server_version;");
  const serverVersionNum = Number(execSql(pgAdminDb, "SHOW server_version_num;"));
  if (!Number.isInteger(serverVersionNum) || Math.floor(serverVersionNum / 10000) !== 17) {
    throw new Error(`Expected PostgreSQL 17.x, got ${serverVersion} (${serverVersionNum})`);
  }

  const allFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const versions = allFiles.map((f) => f.split('_')[0]);
  const duplicateVersions = versions.filter((v, idx) => versions.indexOf(v) !== idx);
  const preStagedFiles = allFiles.filter((f) => !f.startsWith('20261226'));
  const stagedFiles = allFiles.filter((f) => f.startsWith('20261226'));

  const dbName = `rd_pg17_full_replay_${Date.now()}_${process.pid}`;
  execSql(pgAdminDb, `CREATE DATABASE "${dbName}";`);

  const results = [];
  const stagedResults = [];
  let readonlyScriptOk = false;
  let readonlyScriptError = null;

  try {
    // Minimal Supabase-managed compatibility objects ONLY (ZERO RD business tables fabricated)
    execSql(dbName, `
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
      end $$;
      create publication supabase_realtime;
      create schema if not exists auth;
      create schema if not exists storage;
      create schema if not exists extensions;
      grant usage on schema auth to public, anon, authenticated, service_role;
      create or replace function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
      $$;
      create or replace function auth.role() returns text language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), auth.jwt() ->> 'role');
      $$;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select case when coalesce(auth.jwt() ->> 'sub', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (auth.jwt() ->> 'sub')::uuid else null end;
      $$;
      create table if not exists storage.buckets (
        id text primary key, name text not null, public boolean default false,
        file_size_limit bigint, allowed_mime_types text[]
      );
      create table if not exists storage.objects (
        id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
        name text not null, owner uuid, created_at timestamptz default now()
      );
      alter table storage.objects enable row level security;
      create schema if not exists supabase_migrations;
      create table if not exists supabase_migrations.schema_migrations (
        version text primary key,
        statements text[],
        name text
      );
    `);

    for (const file of preStagedFiles) {
      const fullPath = path.join(migrationsDir, file);
      const version = file.split('_')[0];
      const name = file.replace(/^\d+_/, '').replace(/\.sql$/, '');
      const hash = sha256(fullPath);
      const execRes = execFile(dbName, fullPath);
      if (execRes.ok) {
        execSql(dbName, `insert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${name.replace(/'/g, "''")}') on conflict (version) do nothing;`);
        results.push({
          file,
          version,
          sha256: hash,
          knownAppliedRecentProd: KNOWN_APPLIED_RECENT_PREFIXES.has(version),
          status: 'PASS',
          sqlstate: null,
          error: null,
        });
      } else {
        const parsed = extractSqlStateAndLine(execRes.stderr);
        results.push({
          file,
          version,
          sha256: hash,
          knownAppliedRecentProd: KNOWN_APPLIED_RECENT_PREFIXES.has(version),
          status: 'FAIL',
          sqlstate: parsed.sqlstate,
          error: parsed.summary,
        });
      }
    }

    for (const file of stagedFiles) {
      const fullPath = path.join(migrationsDir, file);
      const version = file.split('_')[0];
      const hash = sha256(fullPath);
      const execRes = execFile(dbName, fullPath);
      if (execRes.ok) {
        stagedResults.push({ file, version, sha256: hash, status: 'PASS', sqlstate: null, error: null });
      } else {
        const parsed = extractSqlStateAndLine(execRes.stderr);
        stagedResults.push({ file, version, sha256: hash, status: 'FAIL', sqlstate: parsed.sqlstate, error: parsed.summary });
      }
    }

    // Verify scripts/inspect-production-schema-readonly.sql executes cleanly inside BEGIN READ ONLY ... ROLLBACK
    const roRes = execFile(dbName, path.join(projectRoot, 'scripts', 'inspect-production-schema-readonly.sql'));
    readonlyScriptOk = roRes.ok;
    readonlyScriptError = roRes.ok ? null : extractSqlStateAndLine(roRes.stderr).summary;
  } finally {
    execSql(pgAdminDb, `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
  }

  const passedPre = results.filter((r) => r.status === 'PASS').length;
  const failedPre = results.filter((r) => r.status === 'FAIL');
  const passedStaged = stagedResults.filter((r) => r.status === 'PASS').length;

  const summary = {
    serverVersion,
    serverVersionNum,
    totalLocalMigrations: allFiles.length,
    duplicateVersions,
    preStagedCount: preStagedFiles.length,
    preStagedPassed: passedPre,
    preStagedFailed: failedPre.length,
    stagedCount: stagedFiles.length,
    stagedPassed: passedStaged,
    readonlyScriptOk,
    readonlyScriptError,
    failures: failedPre,
    stagedResults,
    allPreStagedResults: results,
  };

  if (process.env.RD_REPLAY_JSON_OUT) {
    fs.writeFileSync(process.env.RD_REPLAY_JSON_OUT, JSON.stringify(summary, null, 2));
  }

  console.log(`PostgreSQL: ${serverVersion} (${serverVersionNum})`);
  console.log(`Local migrations: ${allFiles.length} total (duplicates: ${duplicateVersions.length})`);
  console.log(`Pre-20261226 full replay: ${passedPre}/${preStagedFiles.length} PASS, ${failedPre.length} FAIL`);
  for (const f of failedPre) {
    console.log(`  [FAIL] ${f.file} (${f.sqlstate || 'no-sqlstate'}): ${f.error}`);
  }
  console.log(`Staged 20261226* replay on top: ${passedStaged}/${stagedFiles.length} PASS`);
  for (const s of stagedResults) {
    console.log(`  [${s.status}] ${s.file}${s.error ? ` -> ${s.error}` : ''}`);
  }
  console.log(`Read-only inspection SQL dry-run: ${readonlyScriptOk ? 'PASS' : `FAIL (${readonlyScriptError})`}`);
}

main().catch((err) => {
  console.error('[FULL-REPLAY ERROR]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
