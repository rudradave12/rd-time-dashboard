import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Safety guard: never allow targeting production Supabase project.
const FORBIDDEN_HOST_FRAGMENTS = ['dlswlqfmxmcbqtdzsfjf', '.supabase.co', 'pooler.supabase.com'];
const isWin = process.platform === 'win32';

const defaultPgBinDir =
  isWin && fs.existsSync('C:\\Program Files\\PostgreSQL\\17\\bin')
    ? 'C:\\Program Files\\PostgreSQL\\17\\bin'
    : '/tmp/pg17/root/usr/lib/postgresql/17/bin';
const pgBinDir = process.env.RD_PG17_BIN_DIR || defaultPgBinDir;
const pgLdPath = process.env.RD_PG17_LD_LIBRARY_PATH || '/tmp/pg17/root/usr/lib/x86_64-linux-gnu';

function resolvePgTool(name) {
  const fileName = isWin ? `${name}.exe` : name;
  const fullPath = path.join(pgBinDir, fileName);
  return fs.existsSync(fullPath) ? fullPath : fileName;
}

const pgHost = process.env.RD_PG17_HOST || (fs.existsSync('/tmp/pg17/sock') && !isWin ? '/tmp/pg17/sock' : '127.0.0.1');
let pgPort = process.env.RD_PG17_PORT || '55432';
const pgUser = process.env.RD_PG17_USER || 'postgres';
const pgAdminDb = process.env.RD_PG17_ADMIN_DB || 'postgres';

for (const frag of FORBIDDEN_HOST_FRAGMENTS) {
  if (pgHost.toLowerCase().includes(frag)) {
    console.error(`[BLOCKED] Refusing forbidden host fragment: ${frag}`);
    process.exit(2);
  }
}

const psqlBin = resolvePgTool('psql');
const initdbBin = resolvePgTool('initdb');
const postgresBin = resolvePgTool('postgres');
const pgCtlBin = resolvePgTool('pg_ctl');
const childEnv = {
  ...process.env,
  ...(pgLdPath && fs.existsSync(pgLdPath) ? { LD_LIBRARY_PATH: pgLdPath } : {}),
  PGCONNECT_TIMEOUT: '10',
};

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

async function ensurePg17Reachable() {
  try {
    execFileSync(psqlBin, ['-h', pgHost, '-p', String(pgPort), '-U', pgUser, '-d', pgAdminDb, '-X', '-q', '-At', '-c', 'select 1'], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return null;
  } catch {
    if (process.env.RD_PG17_PORT) {
      throw new Error(`Configured PG17 instance ${pgHost}:${pgPort} is unreachable.`);
    }
  }

  const freePort = await getFreePort();
  pgPort = String(freePort);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-schema-usage-pg17-'));
  const dataDir = path.join(tempRoot, 'data');
  const logFile = path.join(tempRoot, 'postgres.log');
  execFileSync(initdbBin, ['-D', dataDir, '-U', pgUser, '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  fs.appendFileSync(
    path.join(dataDir, 'postgresql.conf'),
    `\nport = ${pgPort}\nlisten_addresses = '127.0.0.1'\nfsync = off\nsynchronous_commit = off\nfull_page_writes = off\n`,
  );
  const logFd = fs.openSync(logFile, 'a');
  const pgProc = spawn(postgresBin, ['-D', dataDir], {
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);

  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      execFileSync(psqlBin, ['-h', pgHost, '-p', String(pgPort), '-U', pgUser, '-d', pgAdminDb, '-X', '-q', '-At', '-c', 'select 1'], {
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      ready = true;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (!ready) {
    try { pgProc.kill('SIGKILL'); } catch {}
    const logTail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-600) : '';
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    throw new Error(`Failed to boot temporary PG17 cluster: ${logTail}`);
  }

  return {
    stop: async () => {
      try {
        execFileSync(pgCtlBin, ['-D', dataDir, '-m', 'immediate', 'stop'], {
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {}
      try { pgProc.kill('SIGKILL'); } catch {}
      await new Promise((r) => setTimeout(r, 250));
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    },
  };
}

const basePsqlArgs = (db) => [
  '-h', pgHost,
  '-p', String(pgPort),
  '-U', pgUser,
  '-d', db,
  '-v', 'ON_ERROR_STOP=1',
  '-X',
  '-q',
  '-At',
];

function execSql(db, sql) {
  return execFileSync(psqlBin, basePsqlArgs(db), {
    input: sql,
    env: childEnv,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function execSqlAllowError(db, sql) {
  return new Promise((resolve) => {
    const proc = spawn(psqlBin, [...basePsqlArgs(db), '-v', 'VERBOSITY=verbose'], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));
    proc.on('close', (code) => {
      const codeMatch = stderr.match(/ERROR:\s+([0-9A-Z]{5}):/);
      resolve({
        ok: code === 0,
        code,
        sqlstate: codeMatch ? codeMatch[1] : null,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
    proc.stdin.end(sql);
  });
}

// Synthetic fixture UIDs only (never real production accounts/PII).
const SYNTH_ADMIN_UID = 'synth_test_admin_uid_001';
const SYNTH_STAFF_UID = 'synth_test_staff_uid_002';
const SYNTH_INACTIVE_UID = 'synth_test_inactive_uid_003';
const SYNTH_UNKNOWN_UID = 'synth_test_unknown_uid_999';

const EXPECTED_ISS = 'https://securetoken.google.com/rd-time-management-web';
const EXPECTED_AUD = 'rd-time-management-web';

function claimSql({
  uid = SYNTH_ADMIN_UID,
  role = 'authenticated',
  iss = EXPECTED_ISS,
  aud = EXPECTED_AUD,
  provider = 'password',
} = {}) {
  const jwt = {
    role,
    iss,
    aud,
    ...(uid === null ? {} : { sub: uid }),
    firebase: { sign_in_provider: provider },
  };
  const escaped = JSON.stringify(jwt).replace(/'/g, "''");
  return `select set_config('request.jwt.claims', '${escaped}', true);`;
}

const migrationPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql',
);
const PROPOSED_MIGRATION_SQL = fs.readFileSync(migrationPath, 'utf8').trim();

const testDb = `rd_schema_usage_test_${Date.now()}`;
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  console.log('============================================================');
  console.log('RD_INTERNAL SCHEMA USAGE REGRESSION TEST (POSTGRESQL 17)');
  console.log('============================================================');

  const tempCluster = await ensurePg17Reachable();
  execSql(pgAdminDb, `create database "${testDb}";`);

  try {
    // Build faithful baseline matching confirmed live production inventory.
    execSql(
      testDb,
      `
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
      end $$;

      create schema if not exists auth;
      grant usage on schema auth to anon, authenticated, service_role;

      create or replace function auth.jwt()
      returns jsonb
      language sql
      stable
      as $$
        select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      $$;

      create or replace function auth.role()
      returns text
      language sql
      stable
      as $$
        select coalesce(auth.jwt() ->> 'role', 'anon');
      $$;

      create schema rd_internal;
      revoke all on schema rd_internal from public, anon, authenticated;
      grant usage on schema rd_internal to service_role;

      create table rd_internal.firebase_staff_allowlist (
        firebase_uid text primary key check (length(btrim(firebase_uid)) between 1 and 128),
        account_role text not null check (account_role in ('admin', 'staff')),
        active boolean not null default true,
        created_at timestamptz not null default now(),
        notes text
      );

      alter table rd_internal.firebase_staff_allowlist enable row level security;
      alter table rd_internal.firebase_staff_allowlist force row level security;
      -- Confirm baseline: NO SELECT granted to anon, authenticated, or service_role; NO RLS policies.
      revoke all on table rd_internal.firebase_staff_allowlist from public, anon, authenticated, service_role;

      insert into rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes)
      values
        ('${SYNTH_ADMIN_UID}', 'admin', true, 'Synthetic Admin Fixture'),
        ('${SYNTH_STAFF_UID}', 'staff', true, 'Synthetic Staff Fixture'),
        ('${SYNTH_INACTIVE_UID}', 'staff', false, 'Synthetic Inactive Fixture');

      -- Internal SECURITY DEFINER helpers with empty search_path and EXECUTE for authenticated.
      create or replace function rd_internal.current_verified_firebase_uid()
      returns text
      language sql
      stable
      security definer
      set search_path = ''
      as $$
        select case
          when auth.role() = 'authenticated'
            and auth.jwt() ->> 'iss' = '${EXPECTED_ISS}'
            and auth.jwt() ->> 'aud' = '${EXPECTED_AUD}'
            and coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') <> 'anonymous'
            and nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '') is not null
          then btrim(auth.jwt() ->> 'sub')
          else null
        end;
      $$;
      revoke all on function rd_internal.current_verified_firebase_uid() from public, anon;
      grant execute on function rd_internal.current_verified_firebase_uid() to authenticated, service_role;

      create or replace function rd_internal.current_firebase_account_role()
      returns text
      language sql
      stable
      security definer
      set search_path = ''
      as $$
        select a.account_role
        from rd_internal.firebase_staff_allowlist a
        where a.firebase_uid = rd_internal.current_verified_firebase_uid()
          and a.active is true
        limit 1;
      $$;
      revoke all on function rd_internal.current_firebase_account_role() from public, anon;
      grant execute on function rd_internal.current_firebase_account_role() to authenticated, service_role;

      create or replace function rd_internal.is_rd_firebase_admin()
      returns boolean
      language sql
      stable
      security definer
      set search_path = ''
      as $$
        select coalesce(rd_internal.current_firebase_account_role() = 'admin', false);
      $$;
      revoke all on function rd_internal.is_rd_firebase_admin() from public, anon;
      grant execute on function rd_internal.is_rd_firebase_admin() to authenticated, service_role;

      create or replace function rd_internal.is_rd_firebase_staff()
      returns boolean
      language sql
      stable
      security definer
      set search_path = ''
      as $$
        select coalesce(rd_internal.current_firebase_account_role() in ('admin', 'staff'), false);
      $$;
      revoke all on function rd_internal.is_rd_firebase_staff() from public, anon;
      grant execute on function rd_internal.is_rd_firebase_staff() to authenticated, service_role;

      -- Public wrapper functions matching confirmed live production SECURITY INVOKER shape.
      create or replace function public.rd_get_current_firebase_role()
      returns text
      language sql
      stable
      security invoker
      as $$
        select rd_internal.current_firebase_account_role();
      $$;
      revoke all on function public.rd_get_current_firebase_role() from public, anon;
      grant execute on function public.rd_get_current_firebase_role() to authenticated, service_role;

      create or replace function public.is_rd_firebase_admin()
      returns boolean
      language sql
      stable
      security invoker
      as $$
        select rd_internal.is_rd_firebase_admin();
      $$;
      revoke all on function public.is_rd_firebase_admin() from public, anon;
      grant execute on function public.is_rd_firebase_admin() to authenticated, service_role;

      create or replace function public.is_rd_firebase_staff()
      returns boolean
      language sql
      stable
      security invoker
      as $$
        select rd_internal.is_rd_firebase_staff();
      $$;
      revoke all on function public.is_rd_firebase_staff() from public, anon;
      grant execute on function public.is_rd_firebase_staff() to authenticated, service_role;
      `,
    );

    console.log('\n--- Phase 1: Reproduce Confirmed Production Failure (Before Migration) ---');
    await test('Before fix: authenticated calling public.rd_get_current_firebase_role() fails with 42501 permission denied for schema rd_internal', async () => {
      const res = await execSqlAllowError(
        testDb,
        `begin; ${claimSql({ uid: SYNTH_ADMIN_UID })} set local role authenticated; select public.rd_get_current_firebase_role(); rollback;`,
      );
      assert.equal(res.ok, false);
      assert.equal(res.sqlstate, '42501');
      assert.match(res.stderr, /permission denied for schema rd_internal/i);
    });

    await test('Before fix: authenticated calling public.is_rd_firebase_admin() fails with 42501 permission denied for schema rd_internal', async () => {
      const res = await execSqlAllowError(
        testDb,
        `begin; ${claimSql({ uid: SYNTH_ADMIN_UID })} set local role authenticated; select public.is_rd_firebase_admin(); rollback;`,
      );
      assert.equal(res.ok, false);
      assert.equal(res.sqlstate, '42501');
      assert.match(res.stderr, /permission denied for schema rd_internal/i);
    });

    await test('Before fix: authenticated calling public.is_rd_firebase_staff() fails with 42501 permission denied for schema rd_internal', async () => {
      const res = await execSqlAllowError(
        testDb,
        `begin; ${claimSql({ uid: SYNTH_STAFF_UID })} set local role authenticated; select public.is_rd_firebase_staff(); rollback;`,
      );
      assert.equal(res.ok, false);
      assert.equal(res.sqlstate, '42501');
      assert.match(res.stderr, /permission denied for schema rd_internal/i);
    });

    console.log('\n--- Applying Proposed Minimal Migration ---');
    execSql(testDb, `begin; ${PROPOSED_MIGRATION_SQL} commit;`);
    console.log(`  Executed: ${PROPOSED_MIGRATION_SQL}`);

    console.log('\n--- Phase 2: Schema & Table Privilege Assertions ---');
    await test('authenticated has USAGE on rd_internal and NO CREATE privilege', () => {
      const out = execSql(
        testDb,
        `select has_schema_privilege('authenticated', 'rd_internal', 'USAGE'), has_schema_privilege('authenticated', 'rd_internal', 'CREATE');`,
      );
      assert.equal(out, 't|f');
    });

    await test('anon has NO USAGE and NO CREATE on rd_internal', () => {
      const out = execSql(
        testDb,
        `select has_schema_privilege('anon', 'rd_internal', 'USAGE'), has_schema_privilege('anon', 'rd_internal', 'CREATE');`,
      );
      assert.equal(out, 'f|f');
    });

    await test('PUBLIC has NO USAGE and NO CREATE on rd_internal', () => {
      const out = execSql(
        testDb,
        `select has_schema_privilege('public', 'rd_internal', 'USAGE'), has_schema_privilege('public', 'rd_internal', 'CREATE');`,
      );
      assert.equal(out, 'f|f');
    });

    await test('service_role privileges remain strictly unchanged (USAGE=t, allowlist SELECT=f)', () => {
      const out = execSql(
        testDb,
        `select has_schema_privilege('service_role', 'rd_internal', 'USAGE'), has_table_privilege('service_role', 'rd_internal.firebase_staff_allowlist', 'SELECT');`,
      );
      assert.equal(out, 't|f');
    });

    await test('authenticated CANNOT SELECT directly from rd_internal.firebase_staff_allowlist (42501)', async () => {
      const res = await execSqlAllowError(
        testDb,
        `begin; ${claimSql({ uid: SYNTH_ADMIN_UID })} set local role authenticated; select * from rd_internal.firebase_staff_allowlist; rollback;`,
      );
      assert.equal(res.ok, false);
      assert.equal(res.sqlstate, '42501');
    });

    await test('anon CANNOT SELECT directly from rd_internal.firebase_staff_allowlist (42501)', async () => {
      const res = await execSqlAllowError(
        testDb,
        `begin; set local role anon; select * from rd_internal.firebase_staff_allowlist; rollback;`,
      );
      assert.equal(res.ok, false);
      assert.equal(res.sqlstate, '42501');
    });

    await test('allowlist RLS remains enabled with zero permissive policies', () => {
      const out = execSql(
        testDb,
        `select c.relrowsecurity, c.relforcerowsecurity, (select count(*) from pg_policies p where p.schemaname = 'rd_internal' and p.tablename = 'firebase_staff_allowlist')
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'rd_internal' and c.relname = 'firebase_staff_allowlist';`,
      );
      assert.equal(out, 't|t|0');
    });

    await test('internal helpers retain SECURITY DEFINER and search_path = empty', () => {
      const rows = execSql(
        testDb,
        `select p.proname, p.prosecdef, array_to_string(p.proconfig, ',')
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'rd_internal'
           and p.proname in ('current_verified_firebase_uid', 'current_firebase_account_role', 'is_rd_firebase_admin', 'is_rd_firebase_staff')
         order by p.proname;`,
      ).split('\n');
      assert.equal(rows.length, 4);
      for (const line of rows) {
        const [name, secdef, proconfig] = line.split('|');
        assert.equal(secdef, 't', `${name} must remain SECURITY DEFINER`);
        assert.match(proconfig, /search_path=""/, `${name} must retain search_path = ''`);
      }
    });

    console.log('\n--- Phase 3: Public Wrapper & Role-Verification Scenarios (After Migration) ---');
    const queryRoleTriplet = (claimOpts) => {
      const out = execSql(
        testDb,
        `begin; ${claimSql(claimOpts)} set local role authenticated; select coalesce(public.rd_get_current_firebase_role(), '<null>'), public.is_rd_firebase_admin(), public.is_rd_firebase_staff(); rollback;`,
      );
      const lines = out.split('\n').filter(Boolean);
      return lines[lines.length - 1] ?? '';
    };

    await test('Active authorized admin receives admin / true / true without 42501', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_ADMIN_UID }), 'admin|t|t');
    });

    await test('Active authorized staff receives staff / false / true without 42501', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_STAFF_UID }), 'staff|f|t');
    });

    await test('Unknown UID receives null / false / false', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_UNKNOWN_UID }), '<null>|f|f');
    });

    await test('Inactive account is rejected (null / false / false)', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_INACTIVE_UID }), '<null>|f|f');
    });

    await test('Wrong Firebase issuer is rejected (null / false / false)', () => {
      assert.equal(
        queryRoleTriplet({ uid: SYNTH_ADMIN_UID, iss: 'https://securetoken.google.com/wrong-project' }),
        '<null>|f|f',
      );
    });

    await test('Wrong Firebase audience is rejected (null / false / false)', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_ADMIN_UID, aud: 'wrong-project' }), '<null>|f|f');
    });

    await test('Missing UID is rejected (null / false / false)', () => {
      assert.equal(queryRoleTriplet({ uid: null }), '<null>|f|f');
    });

    await test('Anonymous sign-in provider is rejected (null / false / false)', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_ADMIN_UID, provider: 'anonymous' }), '<null>|f|f');
    });

    await test('Invalid JWT role claim is rejected (null / false / false)', () => {
      assert.equal(queryRoleTriplet({ uid: SYNTH_ADMIN_UID, role: 'guest' }), '<null>|f|f');
    });

    await test('anon role executing public wrapper functions remains denied (42501)', async () => {
      for (const fn of [
        'public.rd_get_current_firebase_role()',
        'public.is_rd_firebase_admin()',
        'public.is_rd_firebase_staff()',
      ]) {
        const res = await execSqlAllowError(testDb, `begin; set local role anon; select ${fn}; rollback;`);
        assert.equal(res.ok, false, `${fn} must deny anon`);
        assert.equal(res.sqlstate, '42501', `${fn} must raise 42501 for anon`);
      }
    });
  } finally {
    try {
      execSql(pgAdminDb, `drop database if exists "${testDb}" with (force);`);
    } catch {}
    if (tempCluster) {
      await tempCluster.stop();
    }
  }

  console.log('============================================================');
  console.log(`RD_INTERNAL SCHEMA USAGE RESULTS: ${passed} passed, ${failed} failed`);
  console.log('============================================================');
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
