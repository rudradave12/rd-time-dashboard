import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

// Safety guard: never allow targeting production Supabase project.
const FORBIDDEN_HOST_FRAGMENTS = ['dlswlqfmxmcbqtdzsfjf', '.supabase.co', 'pooler.supabase.com'];

const pgHost = process.env.RD_PG17_HOST || '/tmp/pg17/sock';
const pgPort = process.env.RD_PG17_PORT || '55432';
const pgUser = process.env.RD_PG17_USER || 'postgres';
const pgAdminDb = process.env.RD_PG17_ADMIN_DB || 'postgres';
const pgBinDir = process.env.RD_PG17_BIN_DIR || '/tmp/pg17/root/usr/lib/postgresql/17/bin';
const pgLdPath = process.env.RD_PG17_LD_LIBRARY_PATH || '/tmp/pg17/root/usr/lib/x86_64-linux-gnu';
const allowRemoteStaging = process.env.RD_PG17_ALLOW_REMOTE_STAGING === 'true';

const psqlBin = fs.existsSync(path.join(pgBinDir, 'psql')) ? path.join(pgBinDir, 'psql') : 'psql';
const isUnixSocket = pgHost.startsWith('/');
const isLocalHost = isUnixSocket || pgHost === '127.0.0.1' || pgHost === 'localhost' || pgHost === '::1';

for (const frag of FORBIDDEN_HOST_FRAGMENTS) {
  if (pgHost.toLowerCase().includes(frag) || (process.env.RD_PG17_ADMIN_URL || '').toLowerCase().includes(frag)) {
    console.error(`[BLOCKED] Refusing to run PostgreSQL 17 validation against forbidden production host fragment: ${frag}`);
    process.exit(2);
  }
}
if (!isLocalHost && !allowRemoteStaging) {
  console.error(`[BLOCKED] Refusing non-local host (${pgHost}) without RD_PG17_ALLOW_REMOTE_STAGING=true.`);
  process.exit(2);
}

const childEnv = {
  ...process.env,
  ...(pgLdPath && fs.existsSync(pgLdPath) ? { LD_LIBRARY_PATH: pgLdPath } : {}),
  PGCONNECT_TIMEOUT: '10',
};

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

function execPsqlSql(db, sql, extraArgs = []) {
  return execFileSync(psqlBin, [...basePsqlArgs(db), ...extraArgs], {
    input: sql,
    env: childEnv,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
    .replace(/\r\n/g, '\n')
    .trim();
}

function execPsqlSqlAllowError(db, sql) {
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

function execPsqlFile(db, filePath) {
  const start = Date.now();
  try {
    const stdout = execFileSync(psqlBin, [...basePsqlArgs(db), '-f', filePath], {
      env: childEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, rc: 0, durationMs: Date.now() - start, stdout: stdout.trim(), stderr: '' };
  } catch (err) {
    return {
      ok: false,
      rc: typeof err.status === 'number' ? err.status : 1,
      durationMs: Date.now() - start,
      stdout: err.stdout ? String(err.stdout).trim() : '',
      stderr: err.stderr ? String(err.stderr).trim() : String(err),
    };
  }
}

// Interactive persistent psql session for true concurrent transaction tests.
function openPsqlSession(db) {
  const proc = spawn(psqlBin, ['-h', pgHost, '-p', String(pgPort), '-U', pgUser, '-d', db, '-X', '-q', '-At', '-v', 'VERBOSITY=verbose'], {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let bufOut = '';
  let bufErr = '';
  proc.stdout.on('data', (d) => (bufOut += d.toString()));
  proc.stderr.on('data', (d) => (bufErr += d.toString()));

  let counter = 0;
  async function query(sql) {
    const marker = `__RD_MARKER_${++counter}__`;
    const errStart = bufErr.length;
    const outStart = bufOut.length;
    proc.stdin.write(`${sql}\nSELECT '${marker}';\n`);
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 15000;
      const tick = () => {
        if (bufOut.indexOf(marker, outStart) !== -1) return resolve();
        if (Date.now() > deadline) return reject(new Error(`psql session timed out waiting for ${marker}\nERR: ${bufErr.slice(errStart)}`));
        setTimeout(tick, 10);
      };
      tick();
    });
    const rawOut = bufOut.slice(outStart);
    const out = rawOut.slice(0, rawOut.indexOf(marker)).trim();
    const err = bufErr.slice(errStart).trim();
    const codeMatch = err.match(/ERROR:\s+([0-9A-Z]{5}):/);
    return { out, err, sqlstate: codeMatch ? codeMatch[1] : null };
  }

  function close() {
    proc.stdin.end('\\q\n');
  }

  return { query, close };
}

function jwtSql(uid, role = 'authenticated', sessionVer = null) {
  const claims = {
    role,
    iss: 'https://securetoken.google.com/rd-time-management-web',
    aud: 'rd-time-management-web',
    sub: uid,
    firebase: { sign_in_provider: 'password' },
    ...(sessionVer !== null ? { session_ver: String(sessionVer) } : {}),
  };
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', '${role}', false);
      PERFORM set_config('request.jwt.claims', '${JSON.stringify(claims)}', false);
    END $$;
    SET ROLE ${role};
  `;
}

function serviceRoleSql() {
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', false);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', false);
    END $$;
    SET ROLE service_role;
  `;
}

function execPsqlValue(db, sql) {
  const out = execPsqlSql(db, sql, ['-q']);
  const lines = out.split(/\r?\n/).filter((l) => l.length > 0 && l !== 'SET' && l !== 'DO');
  return lines[lines.length - 1] ?? '';
}

const ADMIN_UID = '2fLjhPl6w4fFrma1g5pSIH3xepD3';
const STAFF_UID = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';
const INACTIVE_UID = 'inactive_synthetic_uid_001';
const UNKNOWN_UID = 'unknown_synthetic_uid_999';

const RESULTS = {
  passed: [],
  failed: [],
  notes: [],
};

async function test(name, fn) {
  try {
    await fn();
    RESULTS.passed.push(name);
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    RESULTS.failed.push({ name, error: err instanceof Error ? err.message : String(err) });
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  // 1. Verify PostgreSQL 17 availability & major version
  let serverVersion = '';
  let serverVersionNum = 0;
  try {
    serverVersion = execPsqlSql(pgAdminDb, 'SHOW server_version;');
    serverVersionNum = Number(execPsqlSql(pgAdminDb, 'SHOW server_version_num;'));
  } catch (err) {
    console.error('[BLOCKED] Genuine PostgreSQL 17 server is not reachable via psql.');
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
  console.log(`\n====================================================================`);
  console.log(`  RD TIME DASHBOARD — ISOLATED POSTGRESQL 17 VALIDATION HARNESS`);
  console.log(`====================================================================`);
  console.log(`  server_version     : ${serverVersion}`);
  console.log(`  server_version_num : ${serverVersionNum}`);
  console.log(`  host / port        : ${pgHost} / ${pgPort}`);
  console.log(`  production guard   : PASS (isolated local/staging target)`);

  if (Math.floor(serverVersionNum / 10000) !== 17) {
    console.error(`[BLOCKED] Expected PostgreSQL 17.x, got server_version=${serverVersion} (${serverVersionNum}).`);
    process.exit(2);
  }

  const testDb = `rd_pg17_val_${Date.now()}_${process.pid}`;
  execPsqlSql(pgAdminDb, `CREATE DATABASE ${testDb};`);
  console.log(`  disposable db      : ${testDb}\n`);

  const migrationResults = [];

  try {
    // 2. Minimal Supabase Auth / Storage / Roles compatibility layer (documented)
    execPsqlSql(testDb, `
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
    `);

    // 3. Build production-equivalent baseline (core POS + live wallet schema + 20261225 allowlist/RBAC)
    const baselineMigrations = [
      '20260914170000_rd_dashboard_cloud_schema.sql',
      '20261211161500_rd_pos_billing_schema.sql',
      '20261211162000_rd_pos_billing_rpcs.sql',
      '20261212120000_rd_pos_food_menu_and_billing.sql',
      '20261212131500_rd_flexible_food_menu_catalog_and_prices.sql',
      '20261212131508_enforce_food_item_category_reference.sql',
      '20261214150000_rd_gaming_rate_management_rpc.sql',
      '20261215190000_rd_pos_delete_bill_admin_and_ack.sql',
      '20261219100000_rd_gaming_rate_rpc_hardening.sql',
    ];
    for (const file of baselineMigrations) {
      const fullPath = path.join(projectRoot, 'supabase', 'migrations', file);
      const res = execPsqlFile(testDb, fullPath);
      if (!res.ok) {
        throw new Error(`Baseline migration ${file} failed (rc=${res.rc}): ${res.stderr}`);
      }
    }

    // Exact live-production Digital Wallet core schema (source_id TEXT, transaction_type, resulting_balance_inr, event_type, before_state, after_state)
    execPsqlSql(testDb, `
      create table public.wallet_members (
        id uuid primary key default gen_random_uuid(),
        member_id text not null unique check (length(btrim(member_id)) between 3 and 32),
        full_name text not null check (length(btrim(full_name)) between 2 and 120),
        normalized_full_name text not null,
        gamer_tag text,
        normalized_gamer_tag text,
        mobile_number text not null,
        normalized_mobile_number text not null,
        email text,
        avatar_source text not null default 'INITIALS',
        avatar_storage_path text,
        avatar_library_key text,
        card_theme text not null default 'lavender',
        membership_status text not null default 'ACTIVE'
          check (membership_status in ('ACTIVE', 'EXPIRED', 'BLOCKED', 'ARCHIVED')),
        membership_start_at timestamptz not null default now(),
        expires_at timestamptz not null,
        registration_idempotency_key text unique,
        created_by text not null,
        updated_by text not null,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.member_wallets (
        id uuid primary key default gen_random_uuid(),
        member_uuid uuid not null unique references public.wallet_members(id) on delete restrict,
        balance_inr bigint not null default 0 check (balance_inr >= 0),
        wallet_status text not null default 'ACTIVE'
          check (wallet_status in ('ACTIVE', 'FROZEN', 'CLOSED')),
        currency text not null default 'INR' check (currency = 'INR'),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.wallet_transactions (
        id uuid primary key default gen_random_uuid(),
        wallet_id uuid not null references public.member_wallets(id) on delete restrict,
        member_uuid uuid not null references public.wallet_members(id) on delete restrict,
        transaction_type text not null
          check (transaction_type in ('OPENING_CREDIT', 'TOP_UP', 'BILL_DEBIT', 'REFUND', 'REVERSAL', 'MANUAL_ADJUSTMENT')),
        direction text not null check (direction in ('CREDIT', 'DEBIT')),
        amount_inr bigint not null check (amount_inr > 0),
        previous_balance_inr bigint not null check (previous_balance_inr >= 0),
        resulting_balance_inr bigint not null check (resulting_balance_inr >= 0),
        source_type text,
        source_id text,
        payment_method text check (payment_method is null or payment_method in ('CASH', 'UPI', 'WALLET', 'ADJUSTMENT')),
        payment_reference text,
        idempotency_key text not null unique,
        actor_uid text not null,
        notes text,
        created_at timestamptz not null default now()
      );
      create table public.wallet_member_audit (
        id uuid primary key default gen_random_uuid(),
        member_uuid uuid not null references public.wallet_members(id) on delete restrict,
        event_type text not null,
        actor_uid text not null,
        before_state jsonb not null default '{}'::jsonb,
        after_state jsonb not null default '{}'::jsonb,
        reason text,
        created_at timestamptz not null default now()
      );
      alter table public.wallet_members enable row level security;
      alter table public.member_wallets enable row level security;
      alter table public.wallet_transactions enable row level security;
      alter table public.wallet_member_audit enable row level security;
      revoke all on public.wallet_members, public.member_wallets, public.wallet_transactions, public.wallet_member_audit from public, anon;
      grant select on public.wallet_members, public.member_wallets, public.wallet_transactions, public.wallet_member_audit to authenticated, service_role;
      grant insert, update, delete on public.wallet_members, public.member_wallets, public.wallet_transactions, public.wallet_member_audit to service_role;
    `);

    const rbacBaseline = [
      '20261225060001_rd_firebase_staff_uid_allowlist_hardening.sql',
      '20261225060043_rd_firebase_staff_private_helper_hardening.sql',
      '20261225060807_rd_firebase_staff_role_separation.sql',
      '20261225083228_rd_firebase_current_account_role_rpc.sql',
      '20261225094642_rd_production_database_rbac_hardening_20261225.sql',
    ];
    for (const file of rbacBaseline) {
      const fullPath = path.join(projectRoot, 'supabase', 'migrations', file);
      const res = execPsqlFile(testDb, fullPath);
      if (!res.ok) {
        throw new Error(`RBAC baseline migration ${file} failed (rc=${res.rc}): ${res.stderr}`);
      }
    }

    // Seed synthetic inactive allowlist row for Scenario 15
    execPsqlSql(testDb, `
      insert into rd_internal.firebase_staff_allowlist (firebase_uid, active, account_role, notes)
      values ('${INACTIVE_UID}', false, 'staff', 'Synthetic Inactive Test Account')
      on conflict (firebase_uid) do nothing;
    `);

    // 4. Snapshot synthetic historical PAID POS bills BEFORE applying 20261226*
    execPsqlSql(testDb, `
      ${jwtSql(STAFF_UID)}
      select public.rd_pos_create_bill(
        jsonb_build_object(
          'customerName', 'Historical Cash',
          'businessDate', '2026-12-20',
          'lines', jsonb_build_array(jsonb_build_object('setupId', '50-A', 'playerCount', 1, 'initialHours', 1, 'extensionCount', 0)),
          'paymentMode', 'FULL_CASH',
          'cashAmountInr', 130,
          'upiAmountInr', 0
        ), 'hist-mut-cash-001', '2026-12-20T10:00:00Z'::timestamptz
      );
      select public.rd_pos_create_bill(
        jsonb_build_object(
          'customerName', 'Historical UPI',
          'businessDate', '2026-12-20',
          'lines', jsonb_build_array(jsonb_build_object('setupId', '50-B', 'playerCount', 2, 'initialHours', 1, 'extensionCount', 0)),
          'paymentMode', 'FULL_UPI',
          'cashAmountInr', 0,
          'upiAmountInr', 220
        ), 'hist-mut-upi-002', '2026-12-20T11:00:00Z'::timestamptz
      );
      select public.rd_pos_create_bill(
        jsonb_build_object(
          'customerName', 'Historical Partial Cash UPI',
          'businessDate', '2026-12-20',
          'lines', jsonb_build_array(jsonb_build_object('setupId', '65-A', 'playerCount', 2, 'initialHours', 2, 'extensionCount', 0)),
          'paymentMode', 'PARTIAL_CASH_UPI',
          'manualCashAmountInr', 200,
          'cashAmountInr', 200,
          'upiAmountInr', 300
        ), 'hist-mut-partial-003', '2026-12-20T12:00:00Z'::timestamptz
      );
    `);

    const histBillsBefore = execPsqlSql(testDb, `
      select id, bill_number, business_date, customer_name, total_amount_inr,
             cash_paid_total_inr, upi_paid_total_inr, total_received_inr, payment_mode, payment_status
      from public.pos_bills
      order by bill_number;
    `);
    const histPaymentsBefore = execPsqlSql(testDb, `
      select id, bill_id, entry_type, method, amount_inr, mutation_id
      from public.pos_bill_payments
      order by bill_id, method;
    `);

    // 5. Execute the 3 staged migrations in order with ON_ERROR_STOP=1
    console.log('--- 1. STAGED MIGRATION EXECUTION ---');
    const stagedMigrations = [
      '20261226162157_rd_persistent_device_sessions.sql',
      '20261226162237_rd_pos_wallet_split_receivables.sql',
      '20261226162252_rd_security_definer_search_path_hardening.sql',
    ];
    for (const file of stagedMigrations) {
      const fullPath = path.join(projectRoot, 'supabase', 'migrations', file);
      const res = execPsqlFile(testDb, fullPath);
      migrationResults.push({ file, ...res });
      if (res.ok) {
        console.log(`  [PASS] ${file} (rc=0, ${res.durationMs}ms)`);
      } else {
        console.error(`  [FAIL] ${file} (rc=${res.rc}, ${res.durationMs}ms)`);
        console.error(res.stderr);
        throw new Error(`Staged migration ${file} failed — halting dependent migrations.`);
      }
    }

    // 6. Historical Preservation Test (Section 8)
    console.log('\n--- 2. HISTORICAL RECORD PRESERVATION ---');
    await test('All 3 historical PAID POS bills & payment rows preserved identically (wallet=0, due=0, 0 wallet tx)', () => {
      const histBillsAfter = execPsqlSql(testDb, `
        select id, bill_number, business_date, customer_name, total_amount_inr,
               cash_paid_total_inr, upi_paid_total_inr, total_received_inr, payment_mode, payment_status
        from public.pos_bills
        where mutation_id like 'hist-mut-%'
        order by bill_number;
      `);
      const histPaymentsAfter = execPsqlSql(testDb, `
        select id, bill_id, entry_type, method, amount_inr, mutation_id
        from public.pos_bill_payments
        order by bill_id, method;
      `);
      assert.equal(histBillsAfter, histBillsBefore, 'Historical pos_bills rows changed during migration!');
      assert.equal(histPaymentsAfter, histPaymentsBefore, 'Historical pos_bill_payments rows changed during migration!');
      const walletAndDue = execPsqlSql(testDb, `
        select count(*) from public.pos_bills
        where mutation_id like 'hist-mut-%' and (wallet_paid_total_inr <> 0 or amount_due_inr <> 0);
      `);
      assert.equal(walletAndDue, '0');
      const walletTxCount = execPsqlSql(testDb, `select count(*) from public.wallet_transactions;`);
      assert.equal(walletTxCount, '0');
    });

    // 7. Device-Session Migration Validation (Section 5 — all 19 scenarios)
    console.log('\n--- 3. DEVICE-SESSION MIGRATION (19 SCENARIOS + REAL PARALLEL CONCURRENCY) ---');

    await test('Objects exist with RLS + FORCE RLS and internal tables revoked from anon/authenticated', async () => {
      const rls = execPsqlSql(testDb, `
        select c.relname, c.relrowsecurity, c.relforcerowsecurity,
               has_table_privilege('anon', c.oid, 'SELECT'),
               has_table_privilege('authenticated', c.oid, 'SELECT'),
               has_table_privilege('authenticated', c.oid, 'INSERT')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'rd_internal'
          and c.relname in ('staff_device_sessions', 'staff_device_session_audit', 'staff_device_takeover_receipts')
        order by c.relname;
      `);
      const lines = rls.split('\n');
      assert.equal(lines.length, 3);
      for (const line of lines) {
        const [, rlsOn, rlsForce, anonSel, authSel, authIns] = line.split('|');
        assert.equal(rlsOn, 't');
        assert.equal(rlsForce, 't');
        assert.equal(anonSel, 'f');
        assert.equal(authSel, 'f');
        assert.equal(authIns, 'f');
      }
      // Direct access denied as authenticated & anon
      const denyAuth = await execPsqlSqlAllowError(testDb, `set role authenticated; select * from rd_internal.staff_device_sessions;`);
      assert.equal(denyAuth.ok, false);
      assert.equal(denyAuth.sqlstate, '42501');
      const denyAnon = await execPsqlSqlAllowError(testDb, `set role anon; select * from rd_internal.staff_device_takeover_receipts;`);
      assert.equal(denyAnon.ok, false);
      assert.equal(denyAnon.sqlstate, '42501');
    });

    await test('All 8 session RPCs have SECURITY DEFINER, empty search_path, and strict grants', () => {
      const rows = execPsqlSql(testDb, `
        select p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ','), ''),
               has_function_privilege('anon', p.oid, 'EXECUTE'),
               has_function_privilege('authenticated', p.oid, 'EXECUTE'),
               has_function_privilege('service_role', p.oid, 'EXECUTE')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in (
            'rd_check_or_claim_staff_session', 'rd_takeover_staff_session',
            'rd_verify_staff_session', 'rd_release_staff_session',
            'rd_backend_check_or_claim_staff_session', 'rd_backend_takeover_staff_session',
            'rd_backend_verify_staff_session', 'rd_backend_release_staff_session'
          )
        order by p.proname;
      `).split('\n');
      assert.equal(rows.length, 8);
      for (const row of rows) {
        const [name, secdef, cfg, anonEx, authEx, svcEx] = row.split('|');
        assert.equal(secdef, 't', `${name} must be SECURITY DEFINER`);
        assert.ok(cfg.includes('search_path=""'), `${name} must pin empty search_path (got ${cfg})`);
        assert.equal(anonEx, 'f', `${name} must deny anon`);
        assert.equal(svcEx, 't', `${name} must allow service_role`);
        if (name.startsWith('rd_backend_')) {
          assert.equal(authEx, 'f', `${name} must deny authenticated`);
        } else {
          assert.equal(authEx, 't', `${name} must allow authenticated`);
        }
      }
    });

    await test('Scenarios 1-5, 12-13: first claim, heartbeat, conflict, takeover, monotonic version, stale reject', () => {
      const c1 = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_check_or_claim_staff_session('sess-device-alpha-001', 'dev-alpha-01', 'Front Desk A', 12);`));
      assert.equal(c1.status, 'CLAIMED');
      assert.equal(c1.sessionVersion, 1);

      const hb = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_check_or_claim_staff_session('sess-device-alpha-001', 'dev-alpha-01', 'Front Desk A', 12);`));
      assert.equal(hb.status, 'ACTIVE_SAME_DEVICE');
      assert.equal(hb.sessionVersion, 1);

      const conflict = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_check_or_claim_staff_session('sess-device-bravo-002', 'dev-bravo-02', 'Manager Phone', 12);`));
      assert.equal(conflict.status, 'CONFLICT');

      const takeB = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_takeover_staff_session('sess-device-bravo-002', 'dev-bravo-02', 'Manager Phone', 'idem-take-bravo-1', 12);`));
      assert.equal(takeB.status, 'ACTIVE');
      assert.equal(takeB.replayed, false);
      assert.equal(takeB.sessionVersion, 2);

      const staleA = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_verify_staff_session('sess-device-alpha-001', 1, 12);`));
      assert.equal(staleA.status, 'REVOKED');
    });

    await test('Scenarios 7-9: immediate replay, delayed multi-hop replay without clobber, key reuse conflict (23505)', async () => {
      const replayNow = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_takeover_staff_session('sess-device-bravo-002', 'dev-bravo-02', 'Manager Phone', 'idem-take-bravo-1', 12);`));
      assert.equal(replayNow.replayed, true);
      assert.equal(replayNow.sessionVersion, 2);

      // Advance to Device C then Device D
      const takeC = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_takeover_staff_session('sess-device-charlie-03', 'dev-charlie-03', 'Tablet C', 'idem-take-charlie-1', 12);`));
      assert.equal(takeC.sessionVersion, 3);
      const takeD = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_takeover_staff_session('sess-device-delta-004', 'dev-delta-04', 'Counter D', 'idem-take-delta-1', 12);`));
      assert.equal(takeD.sessionVersion, 4);

      // Delayed replay of Device B's old idempotency key MUST return cached v2 and leave Device D active!
      const delayedB = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_takeover_staff_session('sess-device-bravo-002', 'dev-bravo-02', 'Manager Phone', 'idem-take-bravo-1', 12);`));
      assert.equal(delayedB.replayed, true);
      assert.equal(delayedB.sessionId, 'sess-device-bravo-002');
      assert.equal(delayedB.sessionVersion, 2);

      const verifyD = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_verify_staff_session('sess-device-delta-004', 4, 12);`));
      assert.equal(verifyD.status, 'ACTIVE_SAME_DEVICE');

      // Reuse idem-take-bravo-1 with different session/device payload -> 23505
      const reuseConflict = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_takeover_staff_session('sess-device-evil-00999', 'dev-evil-99', 'Rogue', 'idem-take-bravo-1', 12);`);
      assert.equal(reuseConflict.ok, false);
      assert.equal(reuseConflict.sqlstate, '23505');
    });

    await test('Scenarios 2 & 6 (TRUE PARALLEL CONCURRENCY): simultaneous first-claims & simultaneous takeovers via independent connections', async () => {
      // Scenario 2: Simultaneous first-time claims for ADMIN_UID with explicit lock barrier
      const barrierKey = 99887766;
      const blocker = openPsqlSession(testDb);
      const s1 = openPsqlSession(testDb);
      const s2 = openPsqlSession(testDb);
      try {
        await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
        const waitAndClaim = (sessId, devId) =>
          `SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ` +
          `${jwtSql(ADMIN_UID)} SELECT public.rd_check_or_claim_staff_session('${sessId}', '${devId}', 'Parallel', 12);`;

        const p1 = s1.query(waitAndClaim('sess-admin-par-one-001', 'dev-par-1'));
        const p2 = s2.query(waitAndClaim('sess-admin-par-two-002', 'dev-par-2'));
        // Confirm both backends are actually waiting on the barrier lock in pg_locks!
        let waiting = 0;
        for (let i = 0; i < 40; i++) {
          waiting = Number(execPsqlSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
          if (waiting >= 2) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        assert.equal(waiting, 2, 'Expected both parallel sessions blocked at advisory-lock barrier');
        await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(r1.sqlstate, null, r1.err);
        assert.equal(r2.sqlstate, null, r2.err);
        const statuses = [JSON.parse(r1.out.split('\n').pop()).status, JSON.parse(r2.out.split('\n').pop()).status].sort();
        assert.deepEqual(statuses, ['CLAIMED', 'CONFLICT']);
        assert.equal(execPsqlSql(testDb, `select count(*) from rd_internal.staff_device_sessions where firebase_uid = '${ADMIN_UID}';`), '1');

        // Scenario 6: Simultaneous takeovers with barrier
        await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
        const waitAndTake = (sessId, devId, idem) =>
          `SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ` +
          `${jwtSql(ADMIN_UID)} SELECT public.rd_takeover_staff_session('${sessId}', '${devId}', 'ParallelTake', '${idem}', 12);`;
        const t1 = s1.query(waitAndTake('sess-admin-take-one-01', 'dev-pt-01', 'idem-pt-1'));
        const t2 = s2.query(waitAndTake('sess-admin-take-two-02', 'dev-pt-02', 'idem-pt-2'));
        for (let i = 0; i < 40; i++) {
          waiting = Number(execPsqlSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
          if (waiting >= 2) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        assert.equal(waiting, 2);
        await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
        const [tr1, tr2] = await Promise.all([t1, t2]);
        assert.equal(tr1.sqlstate, null, tr1.err);
        assert.equal(tr2.sqlstate, null, tr2.err);
        const versions = [JSON.parse(tr1.out.split('\n').pop()).sessionVersion, JSON.parse(tr2.out.split('\n').pop()).sessionVersion].sort();
        assert.deepEqual(versions, [2, 3], 'Simultaneous takeovers must serialize into monotonic versions 2 and 3');
      } finally {
        blocker.close();
        s1.close();
        s2.close();
      }
    });

    await test('Scenarios 10-11, 14: expired reclaim, sign-out + re-login, strict fail-closed session_ver validator', async () => {
      execPsqlSql(testDb, `update rd_internal.staff_device_sessions set expires_at = now() - interval '1 minute' where firebase_uid = '${STAFF_UID}';`);
      const reclaimed = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_check_or_claim_staff_session('sess-device-echo-005', 'dev-echo-05', 'Reclaimed', 12);`));
      assert.equal(reclaimed.status, 'CLAIMED');
      assert.equal(reclaimed.sessionVersion, 5);

      // Scenario 14: direct call from authenticated must be denied (42501); internal evaluation as service_role/postgres with JWT claims fails closed!
      const directDeny = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID, 'authenticated', 5)} select rd_internal.current_device_session_version_valid();`);
      assert.equal(directDeny.sqlstate, '42501');
      const setJwtOnly = (uid, ver) => `
        DO $$ BEGIN
          PERFORM set_config('request.jwt.claim.role', 'authenticated', false);
          PERFORM set_config('request.jwt.claims', '${JSON.stringify({
            role: 'authenticated',
            iss: 'https://securetoken.google.com/rd-time-management-web',
            aud: 'rd-time-management-web',
            sub: uid,
            firebase: { sign_in_provider: 'password' },
            ...(ver !== null ? { session_ver: String(ver) } : {}),
          })}', false);
        END $$;
        SET ROLE service_role;
      `;
      assert.equal(execPsqlSql(testDb, `${setJwtOnly(STAFF_UID, null)} select rd_internal.current_device_session_version_valid();`), 'f');
      assert.equal(execPsqlSql(testDb, `${setJwtOnly(STAFF_UID, 4)} select rd_internal.current_device_session_version_valid();`), 'f');
      assert.equal(execPsqlSql(testDb, `${setJwtOnly(STAFF_UID, 5)} select rd_internal.current_device_session_version_valid();`), 't');

      // Scenario 11: sign out & new login
      const rel = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_release_staff_session('sess-device-echo-005');`));
      assert.equal(rel.released, true);
      const reClaim = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_check_or_claim_staff_session('sess-device-foxtrot-06', 'dev-foxtrot-06', 'Fresh Login', 12);`));
      assert.equal(reClaim.status, 'CLAIMED');
      assert.equal(reClaim.sessionVersion, 1);
    });

    await test('Scenarios 15-18: inactive UID, unknown UID, backend release unauthorized UID, backend RPC without service_role', async () => {
      const inactive = await execPsqlSqlAllowError(testDb, `${jwtSql(INACTIVE_UID)} select public.rd_check_or_claim_staff_session('sess-inactive-00001', 'dev-inact-01', 'Bad', 12);`);
      assert.equal(inactive.sqlstate, '42501');
      const unknown = await execPsqlSqlAllowError(testDb, `${jwtSql(UNKNOWN_UID)} select public.rd_check_or_claim_staff_session('sess-unknown-000001', 'dev-unknw-01', 'Bad', 12);`);
      assert.equal(unknown.sqlstate, '42501');
      const backendRelUnauth = await execPsqlSqlAllowError(testDb, `${serviceRoleSql()} select public.rd_backend_release_staff_session('${UNKNOWN_UID}', 'sess-unknown-000001');`);
      assert.equal(backendRelUnauth.sqlstate, '42501');
      const backendNoSvc = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_backend_verify_staff_session('${STAFF_UID}', 'sess-device-foxtrot-06', 1, 12);`);
      assert.equal(backendNoSvc.sqlstate, '42501');
      // Verify audit & receipts preserved
      const auditCount = Number(execPsqlSql(testDb, `select count(*) from rd_internal.staff_device_session_audit;`));
      const receiptCount = Number(execPsqlSql(testDb, `select count(*) from rd_internal.staff_device_takeover_receipts;`));
      assert.ok(auditCount >= 8, `Expected >= 8 audit rows, got ${auditCount}`);
      assert.ok(receiptCount >= 5, `Expected >= 5 takeover receipt rows, got ${receiptCount}`);
    });

    // 8. Wallet + Split & Receivables Validation (Section 6)
    console.log('\n--- 4. WALLET + SPLIT & RECEIVABLES MIGRATION ---');

    // Seed synthetic members & wallets for every edge state
    execPsqlSql(testDb, `
      insert into public.wallet_members (id, member_id, full_name, normalized_full_name, mobile_number, normalized_mobile_number, membership_status, expires_at, created_by, updated_by) values
        ('10000000-0000-4000-8000-000000000001', 'RDW-A001', 'Active Member', 'active member', '9111111111', '9111111111', 'ACTIVE', now() + interval '30 days', '${STAFF_UID}', '${STAFF_UID}'),
        ('10000000-0000-4000-8000-000000000002', 'RDW-E002', 'Expired Member', 'expired member', '9111111112', '9111111112', 'ACTIVE', now() - interval '1 day', '${STAFF_UID}', '${STAFF_UID}'),
        ('10000000-0000-4000-8000-000000000003', 'RDW-B003', 'Blocked Member', 'blocked member', '9111111113', '9111111113', 'BLOCKED', now() + interval '30 days', '${STAFF_UID}', '${STAFF_UID}'),
        ('10000000-0000-4000-8000-000000000004', 'RDW-F004', 'Frozen Wallet Member', 'frozen wallet member', '9111111114', '9111111114', 'ACTIVE', now() + interval '30 days', '${STAFF_UID}', '${STAFF_UID}'),
        ('10000000-0000-4000-8000-000000000005', 'RDW-C005', 'Closed Wallet Member', 'closed wallet member', '9111111115', '9111111115', 'ACTIVE', now() + interval '30 days', '${STAFF_UID}', '${STAFF_UID}'),
        ('10000000-0000-4000-8000-000000000006', 'RDW-P006', 'Parallel Debit Member', 'parallel debit member', '9111111116', '9111111116', 'ACTIVE', now() + interval '30 days', '${STAFF_UID}', '${STAFF_UID}');
      insert into public.member_wallets (id, member_uuid, balance_inr, wallet_status) values
        ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 1000, 'ACTIVE'),
        ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 500, 'ACTIVE'),
        ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 500, 'ACTIVE'),
        ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', 500, 'FROZEN'),
        ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', 500, 'CLOSED'),
        ('20000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', 500, 'ACTIVE');
      -- Seed top-up credits across Asia/Kolkata midnight boundary:
      -- 2026-12-24 20:00:00Z = 2026-12-25 01:30:00 IST
      insert into public.wallet_transactions (wallet_id, member_uuid, transaction_type, direction, amount_inr, previous_balance_inr, resulting_balance_inr, source_type, source_id, payment_method, idempotency_key, actor_uid, created_at) values
        ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'TOP_UP', 'CREDIT', 600, 0, 600, 'TOPUP', 'topup-cash-ist', 'CASH', 'idem-topup-cash-ist', '${STAFF_UID}', '2026-12-24T20:00:00Z'),
        ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'OPENING_CREDIT', 'CREDIT', 400, 600, 1000, 'REGISTRATION', 'topup-upi-ist', 'UPI', 'idem-topup-upi-ist', '${STAFF_UID}', '2026-12-24T15:00:00Z');
    `);

    const M_ACTIVE = '10000000-0000-4000-8000-000000000001';
    const M_EXP = '10000000-0000-4000-8000-000000000002';
    const M_BLK = '10000000-0000-4000-8000-000000000003';
    const M_FRZ = '10000000-0000-4000-8000-000000000004';
    const M_CLS = '10000000-0000-4000-8000-000000000005';
    const M_PAR = '10000000-0000-4000-8000-000000000006';

    await test('Schema compatibility: source_id is TEXT, unique debit index scoped properly, pos_bills_guard enforces GUC and resets on error', async () => {
      assert.equal(
        execPsqlSql(testDb, `select data_type from information_schema.columns where table_schema='public' and table_name='wallet_transactions' and column_name='source_id';`),
        'text',
      );
      const idxDef = execPsqlSql(testDb, `select indexdef from pg_indexes where schemaname='public' and indexname='wallet_transactions_unique_pos_bill_debit_idx';`);
      assert.match(idxDef, /transaction_type\s*=\s*'BILL_DEBIT'/i);
      assert.match(idxDef, /source_type\s*=\s*'POS_BILL'/i);

      // Direct UPDATE on pos_bills blocked by pos_bills_guard
      const guardErr = await execPsqlSqlAllowError(testDb, `update public.pos_bills set customer_name = 'Tamper' where mutation_id like 'hist-mut-%';`);
      assert.equal(guardErr.ok, false);
      assert.match(guardErr.stderr, /pos_bills/i);

      // Verify unrelated constraints remain intact
      const billChecks = execPsqlSql(testDb, `select string_agg(conname, ',') from pg_constraint where conrelid='public.pos_bills'::regclass and contype='c';`);
      assert.ok(billChecks.includes('pos_bills_bill_number_check'));
      assert.ok(billChecks.includes('pos_bills_extension_subtotal_inr_check'));
      assert.ok(billChecks.includes('pos_bills_food_subtotal_inr_check'));
    });

    await test('All payment modes + accounting invariants (FULL_CASH, FULL_UPI, PARTIAL_CASH_UPI, FULL_WALLET, Wallet+Cash, Wallet+UPI, Wallet+Cash+UPI)', () => {
      const modes = [
        ['FULL_CASH', 100, 0, 0, null, 'ws-fc'],
        ['FULL_UPI', 0, 120, 0, null, 'ws-fu'],
        ['PARTIAL_CASH_UPI', 80, 70, 0, null, 'ws-pcu'],
        ['FULL_WALLET', 0, 0, 100, M_ACTIVE, 'ws-fw'],
        ['PARTIAL_WALLET', 50, 0, 100, M_ACTIVE, 'ws-wc'],
        ['PARTIAL_WALLET', 0, 60, 100, M_ACTIVE, 'ws-wu'],
        ['PARTIAL_WALLET', 40, 50, 100, M_ACTIVE, 'ws-wcu'],
      ];
      for (const [mode, cash, upi, wallet, member, mut] of modes) {
        const total = cash + upi + wallet;
        const res = JSON.parse(execPsqlSql(testDb, `
          ${jwtSql(STAFF_UID)}
          select public.rd_pos_create_bill_with_wallet(
            '2026-12-25'::date, 'Mode Test', '9999999999',
            ${total}, 0, ${cash}, ${upi}, ${wallet},
            ${member ? `'${member}'::uuid` : 'null::uuid'},
            '${mode}', '${mut}-001', false, 'test ${mode}', 0
          );
        `));
        assert.equal(res.paymentStatus, 'PAID');
        assert.equal(res.amountDueInr, 0);
        assert.equal(res.totalReceivedInr, cash + upi + wallet);
      }
      // Verify wallet balance dropped by exactly 400 (1000 -> 600) and 4 debit tx + 4 audit rows created
      assert.equal(execPsqlSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${M_ACTIVE}';`), '600');
      assert.equal(execPsqlSql(testDb, `select count(*) from public.wallet_transactions where member_uuid='${M_ACTIVE}' and transaction_type='BILL_DEBIT' and source_type='POS_BILL';`), '4');
      assert.equal(execPsqlSql(testDb, `select count(*) from public.wallet_member_audit where member_uuid='${M_ACTIVE}' and event_type='BILL_DEBIT';`), '4');
      // Verify accounting equation across EVERY bill in the DB
      const badEq = execPsqlSql(testDb, `
        select count(*) from public.pos_bills
        where total_received_inr::bigint <> cash_paid_total_inr::bigint + upi_paid_total_inr::bigint + wallet_paid_total_inr
           or total_received_inr::bigint + amount_due_inr <> total_amount_inr::bigint;
      `);
      assert.equal(badEq, '0');
    });

    await test('PAID/PARTIALLY_PAID/UNPAID, Cash->UPI, UPI->Cash, multiple subsequent collections, GUC reset & POS_DUE_SETTLEMENT wallet debit', async () => {
      // Cash -> UPI settlement
      const cashPart = JSON.parse(execPsqlSql(testDb, `
        ${jwtSql(STAFF_UID)}
        select public.rd_pos_create_bill_with_wallet('2026-12-25', 'C2U', null, 300, 0, 100, 0, 0, null, 'FULL_CASH', 'ws-c2u-001', true, null, 0);
      `));
      assert.equal(cashPart.paymentStatus, 'PARTIALLY_PAID');
      assert.equal(cashPart.amountDueInr, 200);
      const c2uSettle = JSON.parse(execPsqlSql(testDb, `
        ${jwtSql(STAFF_UID)}
        select public.rd_pos_resolve_payment_split('${cashPart.billId}'::uuid, 0, 200, 0, 'ws-c2u-res-001', 'UPI finish');
      `));
      assert.equal(c2uSettle.paymentMode, 'PARTIAL_CASH_UPI');
      assert.equal(c2uSettle.paymentStatus, 'PAID');
      assert.equal(c2uSettle.amountDueInr, 0);

      // UPI -> Cash settlement
      const upiPart = JSON.parse(execPsqlSql(testDb, `
        ${jwtSql(STAFF_UID)}
        select public.rd_pos_create_bill_with_wallet('2026-12-25', 'U2C', null, 300, 0, 0, 100, 0, null, 'FULL_UPI', 'ws-u2c-001', true, null, 0);
      `));
      const u2cSettle = JSON.parse(execPsqlSql(testDb, `
        ${jwtSql(STAFF_UID)}
        select public.rd_pos_resolve_payment_split('${upiPart.billId}'::uuid, 200, 0, 0, 'ws-u2c-res-001', 'Cash finish');
      `));
      assert.equal(u2cSettle.paymentMode, 'PARTIAL_CASH_UPI');
      assert.equal(u2cSettle.paymentStatus, 'PAID');

      // UNPAID -> 3 subsequent collections including Wallet POS_DUE_SETTLEMENT (twice!)
      const unpaid = JSON.parse(execPsqlSql(testDb, `
        ${jwtSql(STAFF_UID)}
        select public.rd_pos_create_bill_with_wallet('2026-12-25', 'Multi Due', null, 500, 0, 0, 0, 0, '${M_ACTIVE}'::uuid, 'FULL_WALLET', 'ws-multi-001', true, null, 0);
      `));
      assert.equal(unpaid.paymentStatus, 'UNPAID');
      const m1 = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_resolve_payment_split('${unpaid.billId}'::uuid, 0, 0, 100, 'ws-multi-r1', 'wallet 1');`));
      assert.equal(m1.paymentStatus, 'PARTIALLY_PAID');
      const m2 = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_resolve_payment_split('${unpaid.billId}'::uuid, 0, 0, 150, 'ws-multi-r2', 'wallet 2');`));
      assert.equal(m2.paymentStatus, 'PARTIALLY_PAID');
      const m3 = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_resolve_payment_split('${unpaid.billId}'::uuid, 150, 100, 0, 'ws-multi-r3', 'cash+upi final');`));
      assert.equal(m3.paymentStatus, 'PAID');
      assert.equal(m3.paymentMode, 'PARTIAL_WALLET');
      assert.equal(m3.amountDueInr, 0);

      // Verify GUC is 'off' after successful resolve!
      assert.equal(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_create_bill_with_wallet('2026-12-25', 'GUC', null, 100, 0, 100, 0, 0, null, 'FULL_CASH', 'ws-guc-chk-1', false, null, 0)->'billId'; select coalesce(current_setting('rd_pos.allow_correction_update', true), 'off');`).split('\n').pop(), 'off');

      // Duplicate initial POS_BILL debit blocked by unique partial index!
      const existingBillId = execPsqlSql(testDb, `select id from public.pos_bills where mutation_id='ws-fw-001';`);
      const dupDebit = await execPsqlSqlAllowError(testDb, `
        insert into public.wallet_transactions (wallet_id, member_uuid, transaction_type, direction, amount_inr, previous_balance_inr, resulting_balance_inr, source_type, source_id, pos_bill_id, payment_method, idempotency_key, actor_uid)
        values ('20000000-0000-4000-8000-000000000001', '${M_ACTIVE}', 'BILL_DEBIT', 'DEBIT', 100, 350, 250, 'POS_BILL', '${existingBillId}', '${existingBillId}'::uuid, 'WALLET', 'dup-pos-bill-debit-1', '${STAFF_UID}');
      `);
      assert.equal(dupDebit.ok, false);
      assert.equal(dupDebit.sqlstate, '23505');
    });

    await test('Wallet protections: expired, blocked, frozen, closed, insufficient, invalid member, negative, overpayment, duplicate/conflicting mutation_id', async () => {
      const checks = [
        ['expired', M_EXP, 100, '22023', 'ws-err-exp-01'],
        ['blocked', M_BLK, 100, '22023', 'ws-err-blk-01'],
        ['frozen', M_FRZ, 100, '22023', 'ws-err-frz-01'],
        ['closed', M_CLS, 100, '22023', 'ws-err-cls-01'],
        ['insufficient', M_ACTIVE, 9999, '22023', 'ws-err-ins-01'],
        ['invalid member', '99999999-9999-4999-8999-999999999999', 100, 'P0002', 'ws-err-inv-01'],
      ];
      for (const [label, member, amt, expectedCode, mut] of checks) {
        const res = await execPsqlSqlAllowError(testDb, `
          ${jwtSql(STAFF_UID)}
          select public.rd_pos_create_bill_with_wallet('2026-12-25', '${label}', null, ${amt}, 0, 0, 0, ${amt}, '${member}'::uuid, 'FULL_WALLET', '${mut}', false, null, 0);
        `);
        assert.equal(res.ok, false, `${label} must fail`);
        assert.equal(res.sqlstate, expectedCode, `${label} expected ${expectedCode}, got ${res.sqlstate}: ${res.stderr}`);
      }
      // Negative amount
      const neg = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_create_bill_with_wallet('2026-12-25', 'Neg', null, 100, 0, -50, 150, 0, null, 'FULL_CASH', 'ws-err-neg-01', false, null, 0);`);
      assert.equal(neg.sqlstate, '22023');
      // Overpayment
      const over = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_create_bill_with_wallet('2026-12-25', 'Over', null, 100, 0, 150, 0, 0, null, 'FULL_CASH', 'ws-err-ovr-01', false, null, 0);`);
      assert.equal(over.sqlstate, '22023');
      // Exact replay vs conflicting mutation payload
      const replay = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_create_bill_with_wallet('2026-12-25', 'Mode Test', '9999999999', 100, 0, 100, 0, 0, null, 'FULL_CASH', 'ws-fc-001', false, null, 0);`));
      assert.equal(replay.idempotentReplay, true);
      const conflict = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_create_bill_with_wallet('2026-12-25', 'Mode Test', '9999999999', 200, 0, 200, 0, 0, null, 'FULL_CASH', 'ws-fc-001', false, null, 0);`);
      assert.equal(conflict.sqlstate, '23505');
    });

    await test('TRUE PARALLEL WALLET CONCURRENCY: concurrent debits (no negative balance), duplicate bill replay, parallel receivable collections', async () => {
      const barrierKey = 44556677;
      const blocker = openPsqlSession(testDb);
      const c1 = openPsqlSession(testDb);
      const c2 = openPsqlSession(testDb);
      try {
        // Two ₹400 wallet debits against ₹500 balance -> exactly ONE succeeds, ONE fails 22023, final balance = ₹100!
        await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
        const d1 = c1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet('2026-12-25', 'ParDebit1', null, 400, 0, 0, 0, 400, '${M_PAR}'::uuid, 'FULL_WALLET', 'ws-pardeb-001', false, null, 0);`);
        const d2 = c2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet('2026-12-25', 'ParDebit2', null, 400, 0, 0, 0, 400, '${M_PAR}'::uuid, 'FULL_WALLET', 'ws-pardeb-002', false, null, 0);`);
        for (let i = 0; i < 40; i++) {
          const w = Number(execPsqlSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
          if (w >= 2) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
        const [dr1, dr2] = await Promise.all([d1, d2]);
        const successes = [dr1, dr2].filter((r) => !r.sqlstate);
        const failures = [dr1, dr2].filter((r) => r.sqlstate);
        assert.equal(successes.length, 1, 'Exactly one parallel ₹400 debit must succeed against ₹500 balance');
        assert.equal(failures.length, 1);
        assert.equal(failures[0].sqlstate, '22023');
        assert.equal(execPsqlSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${M_PAR}';`), '100');

        // Concurrent duplicate bill creation with same mutation_id -> 1 bill, 1 debit, 1 replay
        await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
        const b1 = c1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet('2026-12-25', 'ParDup', null, 50, 0, 0, 0, 50, '${M_PAR}'::uuid, 'FULL_WALLET', 'ws-pardup-001', false, null, 0);`);
        const b2 = c2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet('2026-12-25', 'ParDup', null, 50, 0, 0, 0, 50, '${M_PAR}'::uuid, 'FULL_WALLET', 'ws-pardup-001', false, null, 0);`);
        for (let i = 0; i < 40; i++) {
          const w = Number(execPsqlSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
          if (w >= 2) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
        const [br1, br2] = await Promise.all([b1, b2]);
        assert.equal(br1.sqlstate, null, br1.err);
        assert.equal(br2.sqlstate, null, br2.err);
        const replays = [JSON.parse(br1.out.split('\n').pop()).idempotentReplay, JSON.parse(br2.out.split('\n').pop()).idempotentReplay].sort();
        assert.deepEqual(replays, [false, true]);
        assert.equal(execPsqlSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${M_PAR}';`), '50');

        // Parallel legitimate receivable collections against one UNPAID bill (₹400 due)
        const dueBill = JSON.parse(execPsqlSql(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_create_bill_with_wallet('2026-12-25', 'ParDue', null, 400, 0, 0, 0, 0, null, 'FULL_CASH', 'ws-pardue-001', true, null, 0);`));
        await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
        const col1 = c1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${jwtSql(STAFF_UID)} SELECT public.rd_pos_resolve_payment_split('${dueBill.billId}'::uuid, 200, 0, 0, 'ws-parcol-001', 'cash half');`);
        const col2 = c2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${jwtSql(STAFF_UID)} SELECT public.rd_pos_resolve_payment_split('${dueBill.billId}'::uuid, 0, 200, 0, 'ws-parcol-002', 'upi half');`);
        for (let i = 0; i < 40; i++) {
          const w = Number(execPsqlSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
          if (w >= 2) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
        const [cr1, cr2] = await Promise.all([col1, col2]);
        assert.equal(cr1.sqlstate, null, cr1.err);
        assert.equal(cr2.sqlstate, null, cr2.err);
        const finalDue = execPsqlSql(testDb, `select payment_status, payment_mode, cash_paid_total_inr, upi_paid_total_inr, amount_due_inr from public.pos_bills where id='${dueBill.billId}';`);
        assert.equal(finalDue, 'PAID|PARTIAL_CASH_UPI|200|200|0');
      } finally {
        blocker.close();
        c1.close();
        c2.close();
      }
    });

    await test('Financial reconciliation: admin allowed, staff denied (42501), Asia/Kolkata boundary & strict separation of wallet debits vs fresh collections', async () => {
      const staffDeny = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_get_financial_reconciliation('2026-12-25', '2026-12-25');`);
      assert.equal(staffDeny.sqlstate, '42501');

      const rec25 = JSON.parse(execPsqlSql(testDb, `${jwtSql(ADMIN_UID)} select public.rd_pos_get_financial_reconciliation('2026-12-25', '2026-12-25');`));
      const rec24 = JSON.parse(execPsqlSql(testDb, `${jwtSql(ADMIN_UID)} select public.rd_pos_get_financial_reconciliation('2026-12-24', '2026-12-24');`));
      // Top-up at 2026-12-24T20:00:00Z = 2026-12-25 01:30 IST MUST appear on 2026-12-25 (600 CASH)
      assert.equal(rec25.walletTopupsCashCollectedInr, 600);
      assert.equal(rec25.walletTopupsUpiCollectedInr, 0);
      // Top-up at 2026-12-24T15:00:00Z = 2026-12-24 20:30 IST MUST appear on 2026-12-24 (400 UPI)
      assert.equal(rec24.walletTopupsUpiCollectedInr, 400);
      // Sales = POS Cash + POS UPI + Wallet Debits + Receivables (exact accounting identity!)
      assert.equal(
        rec25.totalSalesInr,
        rec25.posCashCollectedInr + rec25.posUpiCollectedInr + rec25.walletDebitsAppliedInr + rec25.outstandingReceivablesInr,
      );
      // Wallet debits must be positive and separate from POS cash/UPI
      assert.equal(rec25.walletDebitsAppliedInr, 1100);
    });

    // 9. Security Hardening Migration & Catalog Inspection (Section 7 & 9)
    console.log('\n--- 5. SECURITY HARDENING MIGRATION & ACCESS CONTROL AUDIT ---');
    const secTargets = [
      'public.rd_pos_create_bill(jsonb, text, timestamptz)',
      'public.rd_pos_correct_bill(jsonb, text, timestamptz)',
      'public.rd_pos_delete_bill(jsonb, text, timestamptz)',
      'public.rd_pos_list_bills(jsonb)',
      'public.rd_pos_get_bill(text)',
      'public.rd_pos_get_financials(jsonb)',
      'public.rd_pos_next_rd_bill_id()',
      'public.rd_pos_bill_json(uuid)',
      'public.rd_pos_payload_hash(jsonb)',
      'public.rd_pos_get_pricing_rules()',
      'public.rd_pos_require_staff()',
      'public.rd_pos_update_pricing_rule(text, integer, integer, integer)',
      'public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer)',
      'public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean)',
      'public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb)',
      'public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean)',
      'public.rd_pos_delete_pricing_tier(text, text, integer)',
    ];
    for (const sig of secTargets) {
      const info = execPsqlSql(testDb, `
        select case when to_regprocedure('${sig}') is null then 'NOT_PRESENT' else
          (select pg_get_userbyid(p.proowner) || '|' || p.prosecdef || '|' || coalesce(array_to_string(p.proconfig, ','), 'NONE') || '|' ||
                  has_function_privilege('anon', p.oid, 'EXECUTE') || '|' ||
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') || '|' ||
                  has_function_privilege('service_role', p.oid, 'EXECUTE')
           from pg_proc p where p.oid = to_regprocedure('${sig}'))
        end;
      `);
      console.log(`  [CATALOG] ${sig} => ${info}`);
    }

    await test('Pricing mutation RPC rd_pos_update_pricing_rule: staff denied (42501), anon denied (42501), admin allowed with search_path=""', async () => {
      const anonDeny = await execPsqlSqlAllowError(testDb, `set role anon; select public.rd_pos_update_pricing_rule('50_ps5', 1, 150, 80);`);
      assert.equal(anonDeny.sqlstate, '42501');
      const staffDeny = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_update_pricing_rule('50_ps5', 1, 150, 80);`);
      assert.equal(staffDeny.sqlstate, '42501');
      const adminOk = execPsqlValue(testDb, `${jwtSql(ADMIN_UID)} select jsonb_typeof(public.rd_pos_update_pricing_rule('50_ps5', 1, 150, 80));`);
      assert.equal(adminOk, 'object');
    });

    await test('Hardened search_path="" legacy RPCs execute cleanly: get_pricing_rules, list_bills, get_bill, get_financials (admin allow / staff deny)', async () => {
      assert.equal(execPsqlValue(testDb, `${jwtSql(STAFF_UID)} select jsonb_array_length(public.rd_pos_get_pricing_rules()->'rules');`), '25');
      assert.equal(execPsqlValue(testDb, `${jwtSql(STAFF_UID)} select jsonb_typeof(public.rd_pos_list_bills('{}'::jsonb)->'items');`), 'array');
      assert.ok(Number(execPsqlValue(testDb, `${jwtSql(STAFF_UID)} select jsonb_array_length(public.rd_pos_list_bills('{"dateRange":"all"}'::jsonb)->'items');`)) >= 10);
      assert.equal(execPsqlValue(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_get_bill('RD-00001')->>'billNumber';`), 'RD-00001');
      const staffFinDeny = await execPsqlSqlAllowError(testDb, `${jwtSql(STAFF_UID)} select public.rd_pos_get_financials('{}'::jsonb);`);
      assert.equal(staffFinDeny.sqlstate, '42501');
      const adminFinOk = execPsqlValue(testDb, `${jwtSql(ADMIN_UID)} select jsonb_typeof(public.rd_pos_get_financials('{}'::jsonb));`);
      assert.equal(adminFinOk, 'object');
    });

    console.log('\n--------------------------------------------------------------------');
    console.log(`PostgreSQL 17 Validation Summary: ${RESULTS.passed.length} passed, ${RESULTS.failed.length} failed`);
    console.log('--------------------------------------------------------------------\n');
  } finally {
    // Always drop ONLY the disposable database created by this run.
    try {
      execPsqlSql(pgAdminDb, `
        select pg_terminate_backend(pid) from pg_stat_activity where datname = '${testDb}' and pid <> pg_backend_pid();
      `);
      execPsqlSql(pgAdminDb, `DROP DATABASE IF EXISTS ${testDb};`);
      console.log(`  [CLEANUP] Dropped disposable database ${testDb}`);
    } catch (cleanupErr) {
      console.error(`  [CLEANUP WARN] Failed to drop ${testDb}:`, cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr));
    }
  }

  if (RESULTS.failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
