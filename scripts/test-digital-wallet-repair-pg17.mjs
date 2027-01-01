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

for (const frag of FORBIDDEN_HOST_FRAGMENTS) {
  if (pgHost.toLowerCase().includes(frag)) {
    console.error(`[BLOCKED] Refusing forbidden host fragment: ${frag}`);
    process.exit(2);
  }
}

const psqlBin = fs.existsSync(path.join(pgBinDir, 'psql')) ? path.join(pgBinDir, 'psql') : 'psql';
const childEnv = {
  ...process.env,
  ...(pgLdPath && fs.existsSync(pgLdPath) ? { LD_LIBRARY_PATH: pgLdPath } : {}),
  PGCONNECT_TIMEOUT: '10',
};

const baseArgs = (db) => ['-h', pgHost, '-p', String(pgPort), '-U', pgUser, '-d', db, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At'];
const execSql = (db, sql) =>
  execFileSync(psqlBin, baseArgs(db), { input: sql, env: childEnv, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const execFile = (db, relPath) =>
  execFileSync(psqlBin, [...baseArgs(db), '-f', path.join(projectRoot, relPath)], {
    env: childEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const execJson = (db, sql) => {
  const lines = execSql(db, sql).split('\n').map((l) => l.trim()).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
};

const execSqlAllowError = (db, sql) =>
  new Promise((resolve) => {
    const proc = spawn(psqlBin, [...baseArgs(db), '-v', 'VERBOSITY=verbose'], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));
    proc.on('close', (code) => {
      const m = stderr.match(/ERROR:\s+([0-9A-Z]{5}):/);
      resolve({ ok: code === 0, sqlstate: m ? m[1] : null, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    proc.stdin.end(sql);
  });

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
    const marker = `__RD_WALLET_MARKER_${++counter}__`;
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

const testDb = `rd_wallet_reconcile_${Date.now()}_${process.pid}`;
const cronTestDb = `rd_wallet_cron_${Date.now()}_${process.pid}`;
const ADMIN_UID = '2fLjhPl6w4fFrma1g5pSIH3xepD3';
const STAFF_UID = 'WzebEkJzcSWHjTqi1nk48Q7uPN02';

const jwtClaims = (uid, role = 'authenticated') =>
  JSON.stringify({
    role,
    iss: 'https://securetoken.google.com/rd-time-management-web',
    aud: 'rd-time-management-web',
    sub: uid,
    firebase: { sign_in_provider: 'password' },
  });

const asStaff = (body) => `
begin;
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claims', '${jwtClaims(STAFF_UID)}', true);
${body}
commit;
`;

const asStaffTx = (body) => `
begin;
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claims', '${jwtClaims(STAFF_UID)}', false);
${body}
commit;
`;

const asServiceRole = (body) => `
begin;
set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
${body}
commit;
`;

const asAnon = (body) => `
begin;
set local role anon;
select set_config('request.jwt.claim.role', 'anon', true);
select set_config('request.jwt.claims', '{"role":"anon"}', true);
${body}
commit;
`;

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

try {
  const serverVersionNum = Number(execSql(pgAdminDb, 'SHOW server_version_num;'));
  if (Math.floor(serverVersionNum / 10000) !== 17) {
    throw new Error(`Expected PostgreSQL 17.x, got server_version_num=${serverVersionNum}`);
  }
  console.log(`Running faithful production-schema baseline validation on PostgreSQL (${execSql(pgAdminDb, 'SHOW server_version;')})`);

  execSql(pgAdminDb, `create database ${testDb};`);

  // 1. Minimal Supabase roles, extensions, auth, and storage schemas
  execSql(
    testDb,
    `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
    end $$;
    create publication supabase_realtime;
    create schema if not exists auth;
    create schema if not exists storage;
    create schema if not exists extensions;
    grant usage on schema auth to public, anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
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
      id text primary key,
      name text not null,
      public boolean not null default false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    create table if not exists storage.objects (
      id uuid primary key default gen_random_uuid(),
      bucket_id text references storage.buckets(id),
      name text not null,
      owner uuid,
      created_at timestamptz default now()
    );
    alter table storage.objects enable row level security;
    `,
  );

  // 2. Apply production POS + Gaming baseline migrations cleanly
  const posBaseline = [
    'supabase/migrations/20260914170000_rd_dashboard_cloud_schema.sql',
    'supabase/migrations/20261211161500_rd_pos_billing_schema.sql',
    'supabase/migrations/20261211162000_rd_pos_billing_rpcs.sql',
    'supabase/migrations/20261212120000_rd_pos_food_menu_and_billing.sql',
    'supabase/migrations/20261212131500_rd_flexible_food_menu_catalog_and_prices.sql',
    'supabase/migrations/20261212131508_enforce_food_item_category_reference.sql',
    'supabase/migrations/20261214150000_rd_gaming_rate_management_rpc.sql',
    'supabase/migrations/20261215190000_rd_pos_delete_bill_admin_and_ack.sql',
    'supabase/migrations/20261219100000_rd_gaming_rate_rpc_hardening.sql',
  ];
  for (const mig of posBaseline) {
    execFile(testDb, mig);
  }

  // 3. Build EXACT LIVE PRODUCTION Digital Wallet Schema (pre-20261225180000):
  //    - wallet_members: membership_status CHECK in ('ACTIVE', 'BLOCKED', 'ARCHIVED'), NO expired_at
  //    - member_wallets: NO expired_locked_amount_inr / expired_locked_at
  //    - wallet_transactions: canonical columns ONLY (transaction_type, resulting_balance_inr, source_type, source_id),
  //      transaction_type CHECK ('OPENING_CREDIT','TOP_UP','BILL_DEBIT','REFUND','REVERSAL','MANUAL_ADJUSTMENT'),
  //      plus live uq_wallet_manual_upi_reference index
  //    - wallet_member_audit: canonical columns ONLY (event_type, before_state, after_state, reason), NO idempotency_key
  execSql(
    testDb,
    `
    create sequence if not exists public.rd_wallet_member_id_seq start with 1 increment by 1 no cycle;
    create sequence if not exists public.rd_wallet_card_theme_seq start with 0 minvalue 0 increment by 1 no cycle;

    create table public.wallet_members (
      id uuid primary key default gen_random_uuid(),
      member_id text not null unique check (length(btrim(member_id)) between 3 and 32),
      full_name text not null check (length(btrim(full_name)) between 2 and 120),
      normalized_full_name text not null,
      gamer_tag text check (gamer_tag is null or length(btrim(gamer_tag)) <= 64),
      normalized_gamer_tag text,
      mobile_number text not null check (length(regexp_replace(mobile_number, '[^0-9]', '', 'g')) between 10 and 15),
      normalized_mobile_number text not null,
      email text check (email is null or length(btrim(email)) <= 160),
      avatar_source text not null default 'INITIALS'
        check (avatar_source in ('UPLOAD', 'LIBRARY', 'INITIALS')),
      avatar_storage_path text
        check (avatar_storage_path is null or avatar_storage_path !~ '\\.\\.' and avatar_storage_path !~ '^(blob|data|javascript|vbscript):'),
      avatar_library_key text,
      card_theme text not null default 'lavender'
        check (card_theme in ('lavender', 'sage', 'soft_rose', 'powder_blue', 'warm_pearl', 'muted_apricot', 'deep_plum', 'soft_mint')),
      membership_status text not null default 'ACTIVE'
        check (membership_status in ('ACTIVE', 'BLOCKED', 'ARCHIVED')),
      membership_start_at timestamptz not null default now(),
      expires_at timestamptz not null,
      registration_idempotency_key text unique,
      created_by text not null,
      updated_by text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create index wallet_members_norm_name_idx on public.wallet_members (normalized_full_name text_pattern_ops);
    create index wallet_members_norm_gamer_idx on public.wallet_members (normalized_gamer_tag text_pattern_ops) where normalized_gamer_tag is not null;
    create index wallet_members_norm_mobile_idx on public.wallet_members (normalized_mobile_number);
    create index wallet_members_status_expiry_idx on public.wallet_members (membership_status, expires_at asc);

    create table public.member_wallets (
      id uuid primary key default gen_random_uuid(),
      member_uuid uuid not null unique references public.wallet_members(id) on delete restrict,
      balance_inr bigint not null default 0 check (balance_inr >= 0),
      wallet_status text not null default 'ACTIVE' check (wallet_status in ('ACTIVE', 'FROZEN', 'CLOSED')),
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

    create index wallet_transactions_member_created_idx on public.wallet_transactions (member_uuid, created_at desc);
    create index wallet_transactions_created_idx on public.wallet_transactions (created_at desc);
    create unique index uq_wallet_manual_upi_reference
      on public.wallet_transactions (lower(btrim(payment_reference)))
      where payment_method = 'UPI'
        and source_type = 'MANUAL_TOP_UP'
        and payment_reference is not null
        and btrim(payment_reference) <> '';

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
    create index wallet_member_audit_member_idx on public.wallet_member_audit (member_uuid, created_at desc);

    alter table public.wallet_members enable row level security;
    alter table public.wallet_members force row level security;
    alter table public.member_wallets enable row level security;
    alter table public.member_wallets force row level security;
    alter table public.wallet_transactions enable row level security;
    alter table public.wallet_transactions force row level security;
    alter table public.wallet_member_audit enable row level security;
    alter table public.wallet_member_audit force row level security;
    revoke all on public.wallet_members, public.member_wallets, public.wallet_transactions, public.wallet_member_audit from public, anon, authenticated;
    revoke all on sequence public.rd_wallet_member_id_seq, public.rd_wallet_card_theme_seq from public, anon, authenticated;
    `,
  );

  // 4. Apply live RBAC + schema permission migrations (already in production)
  const rbacBaseline = [
    'supabase/migrations/20261225060001_rd_firebase_staff_uid_allowlist_hardening.sql',
    'supabase/migrations/20261225060043_rd_firebase_staff_private_helper_hardening.sql',
    'supabase/migrations/20261225060807_rd_firebase_staff_role_separation.sql',
    'supabase/migrations/20261225083228_rd_firebase_current_account_role_rpc.sql',
    'supabase/migrations/20261225094642_rd_production_database_rbac_hardening_20261225.sql',
    'supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql',
  ];
  for (const mig of rbacBaseline) {
    execFile(testDb, mig);
  }

  // Also install live rd_search_wallet_members signature matching production so we verify serializer compatibility
  execSql(
    testDb,
    `
    create or replace function public.rd_wallet_member_to_json(
      p_member public.wallet_members,
      p_wallet public.member_wallets,
      p_expiring_days integer default 7
    ) returns jsonb language sql stable set search_path = '' as $$
      select jsonb_build_object('id', p_member.id, 'memberId', p_member.member_id);
    $$;
    create or replace function public.rd_search_wallet_members(
      p_query text default '',
      p_limit integer default 20,
      p_offset integer default 0
    ) returns jsonb language plpgsql stable security definer set search_path = public as $$
    declare
      v_raw text := btrim(coalesce(p_query, ''));
      v_norm_text text := lower(regexp_replace(v_raw, '^@+', ''));
      v_norm_digits text := regexp_replace(v_raw, '[^0-9]', '', 'g');
      v_limit integer := greatest(1, least(100, coalesce(p_limit, 20)));
      v_offset integer := greatest(0, coalesce(p_offset, 0));
      v_total bigint;
      v_results jsonb;
    begin
      perform public.rd_pos_require_staff();
      with matched as (
        select m, w,
          (select count(*)::integer from public.wallet_members sib where sib.normalized_mobile_number = m.normalized_mobile_number) as shared_count
        from public.wallet_members m
        join public.member_wallets w on w.member_uuid = m.id
        where v_norm_text = '' or m.normalized_full_name like '%' || v_norm_text || '%'
           or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
           or lower(m.member_id) like '%' || v_norm_text || '%'
           or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
      ) select count(*) into v_total from matched;
      with matched as (
        select m, w,
          (select count(*)::integer from public.wallet_members sib where sib.normalized_mobile_number = m.normalized_mobile_number) as shared_count
        from public.wallet_members m
        join public.member_wallets w on w.member_uuid = m.id
        where v_norm_text = '' or m.normalized_full_name like '%' || v_norm_text || '%'
           or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
           or lower(m.member_id) like '%' || v_norm_text || '%'
           or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
        order by m.created_at desc, m.member_id asc limit v_limit offset v_offset
      )
      select coalesce(jsonb_agg(public.rd_wallet_member_to_json(m, w, 7) || jsonb_build_object('sharedPhoneCardCount', shared_count)), '[]'::jsonb)
      into v_results from matched;
      return jsonb_build_object('ok', true, 'query', v_raw, 'total', v_total, 'limit', v_limit, 'offset', v_offset, 'results', v_results);
    end;
    $$;
    revoke all on function public.rd_search_wallet_members(text, integer, integer) from public, anon;
    grant execute on function public.rd_search_wallet_members(text, integer, integer) to authenticated, service_role;
    `,
  );

  // 5. Pre-seed HISTORICAL PRODUCTION-STYLE DATA covering ALL 6 transaction types + statuses BEFORE 20261225180000
  const HIST_M_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const HIST_W_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  const HIST_BLK_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  const HIST_BLK_W_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const HIST_ARC_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
  const HIST_ARC_W_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';

  execSql(
    testDb,
    `
    insert into public.wallet_members (
      id, member_id, full_name, normalized_full_name, mobile_number, normalized_mobile_number,
      membership_status, membership_start_at, expires_at, registration_idempotency_key, created_by, updated_by
    ) values
      ('${HIST_M_UUID}', 'RD-000901', 'Historical Member Active', 'historical member active', '9800000901', '9800000901',
       'ACTIVE', now() - interval '60 days', now() + interval '60 days', 'hist_reg_1', '${STAFF_UID}', '${STAFF_UID}'),
      ('${HIST_BLK_UUID}', 'RD-000902', 'Historical Member Blocked', 'historical member blocked', '9800000902', '9800000902',
       'BLOCKED', now() - interval '60 days', now() + interval '20 days', 'hist_reg_2', '${STAFF_UID}', '${STAFF_UID}'),
      ('${HIST_ARC_UUID}', 'RD-000903', 'Historical Member Archived', 'historical member archived', '9800000903', '9800000903',
       'ARCHIVED', now() - interval '60 days', now() + interval '20 days', 'hist_reg_3', '${STAFF_UID}', '${STAFF_UID}');

    insert into public.member_wallets (id, member_uuid, balance_inr, wallet_status) values
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 620, 'ACTIVE'),
      ('${HIST_BLK_W_UUID}', '${HIST_BLK_UUID}', 300, 'FROZEN'),
      ('${HIST_ARC_W_UUID}', '${HIST_ARC_UUID}', 0, 'CLOSED');

    insert into public.wallet_transactions (
      wallet_id, member_uuid, transaction_type, direction, amount_inr,
      previous_balance_inr, resulting_balance_inr, source_type, source_id,
      payment_method, payment_reference, idempotency_key, actor_uid, notes, created_at
    ) values
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 'OPENING_CREDIT', 'CREDIT', 500, 0, 500, 'REGISTRATION', '${HIST_M_UUID}', 'CASH', null, 'hist_tx_1', '${STAFF_UID}', 'Historical opening', now() - interval '60 days'),
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 'TOP_UP', 'CREDIT', 300, 500, 800, 'MANUAL_TOP_UP', null, 'UPI', 'HIST-UTR-001', 'hist_tx_2', '${STAFF_UID}', 'Historical UPI', now() - interval '50 days'),
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 'BILL_DEBIT', 'DEBIT', 250, 800, 550, 'POS_BILL', 'hist-bill-901', 'WALLET', null, 'hist_tx_3', '${STAFF_UID}', 'Historical POS bill', now() - interval '40 days'),
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 'REFUND', 'CREDIT', 100, 550, 650, 'POS_REFUND', 'hist-bill-901', 'ADJUSTMENT', null, 'hist_tx_4', '${STAFF_UID}', 'Historical refund', now() - interval '30 days'),
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 'MANUAL_ADJUSTMENT', 'CREDIT', 20, 650, 670, 'CORRECTION', null, 'ADJUSTMENT', null, 'hist_tx_5', '${STAFF_UID}', 'Historical adj', now() - interval '20 days'),
      ('${HIST_W_UUID}', '${HIST_M_UUID}', 'REVERSAL', 'DEBIT', 50, 670, 620, 'REVERSAL', 'hist_tx_4', 'ADJUSTMENT', null, 'hist_tx_6', '${STAFF_UID}', 'Historical reversal', now() - interval '10 days');

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason, created_at
    ) values
      ('${HIST_M_UUID}', 'MEMBER_CREATED', '${STAFF_UID}', '{}'::jsonb, '{"membershipStatus":"ACTIVE","validityMonths":4}'::jsonb, 'Historical seed member', now() - interval '60 days'),
      ('${HIST_BLK_UUID}', 'MEMBER_STATUS_CHANGED', '${STAFF_UID}', '{"membershipStatus":"ACTIVE"}'::jsonb, '{"membershipStatus":"BLOCKED"}'::jsonb, 'Historical block', now() - interval '15 days');

    select setval('public.rd_wallet_member_id_seq', 1000, true);
    `,
  );

  const histTxSnapshotBefore = execSql(
    testDb,
    `select id, wallet_id, member_uuid, transaction_type, direction, amount_inr, previous_balance_inr, resulting_balance_inr, source_type, source_id, payment_method, payment_reference, idempotency_key from public.wallet_transactions order by created_at asc;`,
  );
  const histAuditSnapshotBefore = execSql(
    testDb,
    `select id, member_uuid, event_type, actor_uid, before_state, after_state, reason from public.wallet_member_audit order by created_at asc;`,
  );

  // 6. Apply reconciled migration 20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql
  execFile(testDb, 'supabase/migrations/20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql');

  // Test 1: Schema reconciliation & 100% historical preservation
  await check('reconciled schema preserves canonical columns, all 6 historical tx types, and adds only intended extensions', () => {
    const histTxAfter = execSql(
      testDb,
      `select id, wallet_id, member_uuid, transaction_type, direction, amount_inr, previous_balance_inr, resulting_balance_inr, source_type, source_id, payment_method, payment_reference, idempotency_key from public.wallet_transactions order by created_at asc;`,
    );
    const histAuditAfter = execSql(
      testDb,
      `select id, member_uuid, event_type, actor_uid, before_state, after_state, reason from public.wallet_member_audit order by created_at asc;`,
    );
    assert.equal(histTxAfter, histTxSnapshotBefore, 'Historical wallet_transactions altered!');
    assert.equal(histAuditAfter, histAuditSnapshotBefore, 'Historical wallet_member_audit altered!');

    const cols = execSql(
      testDb,
      `select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema='public' and table_name='wallet_transactions';`,
    );
    assert.equal(cols.includes('tx_type'), false, 'Nonexistent tx_type column must not exist on wallet_transactions');
    assert.equal(cols.includes('balance_after_inr'), false, 'Nonexistent balance_after_inr column must not exist');
    assert.equal(cols.includes('resulting_balance_inr'), true);
    assert.equal(cols.includes('transaction_type'), true);
    assert.equal(cols.includes('source_type'), true);
    assert.equal(cols.includes('source_id'), true);

    const statusChk = execSql(
      testDb,
      `select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.wallet_members'::regclass and conname='wallet_members_membership_status_check';`,
    );
    assert.match(statusChk, /'ACTIVE'.*'EXPIRED'.*'BLOCKED'.*'ARCHIVED'/s);
  });

  // Test 2: Access control & least privilege
  await check('anon denied on all wallet RPCs and authenticated denied on service_role batch expiry worker', async () => {
    const anonCalls = [
      `select public.rd_register_wallet_member('{"fullName":"Anon","mobileNumber":"9876543210","membershipDurationMonths":3}'::jsonb, 'anon_1');`,
      `select public.rd_update_wallet_member_status('RD-000901', 'BLOCK', 'test');`,
      `select public.rd_deduct_wallet_member('RD-000901', 10, 'SESSION', null, 'anon_d_1', null);`,
      `select public.rd_reactivate_wallet_member('RD-000901', 3, 'anon_r_1', null);`,
      `select public.rd_get_wallet_home_overview(10, 10, 7);`,
      `select public.rd_get_wallet_member_profile('RD-000901');`,
      `select public.rd_update_wallet_member_profile('RD-000901', '{"fullName":"Hack","phone":"9876543210"}'::jsonb);`,
      `select public.rd_update_wallet_member_avatar('RD-000901', '/assets/avatars/xbox-striker.jpg');`,
      `select public.rd_lookup_wallet_phone_matches('9876543210');`,
      `select public.rd_list_wallet_members('', 'ALL', 20, 0);`,
      `select public.rd_get_wallet_expiry_queue(50, 0);`,
      `select public.rd_wallet_record_topup('${HIST_M_UUID}'::uuid, 100, 'CASH', null, 'anon_t_1', null);`,
      `select public.rd_process_due_wallet_expiries(10);`,
    ];
    for (const c of anonCalls) {
      const res = await execSqlAllowError(testDb, asAnon(c));
      assert.equal(res.ok, false, `Expected anon failure for ${c}`);
      assert.equal(res.sqlstate, '42501', `Expected 42501 for ${c}, got ${res.sqlstate}: ${res.stderr}`);
    }
    const authBatch = await execSqlAllowError(testDb, asStaff(`select public.rd_process_due_wallet_expiries(10);`));
    assert.equal(authBatch.ok, false);
    assert.equal(authBatch.sqlstate, '42501', 'authenticated staff must not invoke service_role batch expiry worker');
  });

  // Test 3: Registration zero & opening credit + replay + conflict
  let zeroMember;
  let openMember;
  await check('registration creates ₹0 (0 tx) and ₹500 OPENING_CREDIT (canonical columns) with replay/conflict protection', async () => {
    const pZero = execJson(
      testDb,
      asStaff(`select public.rd_register_wallet_member('{"fullName":"Zero Pass","mobileNumber":"9000000001","membershipDurationMonths":3}'::jsonb, 'reg_zero_1');`),
    );
    assert.equal(pZero.member.walletBalanceInr, 0);
    zeroMember = pZero.member;
    assert.equal(Number(execSql(testDb, `select count(*) from public.wallet_transactions where member_uuid='${zeroMember.id}';`)), 0);

    const openPayload = JSON.stringify({
      fullName: 'Opening Pass',
      mobileNumber: '9000000002',
      membershipDurationMonths: 6,
      openingBalanceInr: 500,
      openingPaymentMethod: 'UPI',
    });
    const pOpen = execJson(testDb, asStaff(`select public.rd_register_wallet_member('${openPayload}'::jsonb, 'reg_open_1');`));
    assert.equal(pOpen.replayed, false);
    assert.equal(pOpen.member.walletBalanceInr, 500);
    openMember = pOpen.member;

    const dbTxRow = execSql(
      testDb,
      `select transaction_type || '|' || direction || '|' || amount_inr || '|' || previous_balance_inr || '|' || resulting_balance_inr || '|' || source_type || '|' || source_id from public.wallet_transactions where member_uuid='${openMember.id}';`,
    );
    assert.equal(dbTxRow, `OPENING_CREDIT|CREDIT|500|0|500|REGISTRATION|${openMember.id}`);

    const replay = execJson(testDb, asStaff(`select public.rd_register_wallet_member('${openPayload}'::jsonb, 'reg_open_1');`));
    assert.equal(replay.replayed, true);

    const conflict = await execSqlAllowError(
      testDb,
      asStaff(`select public.rd_register_wallet_member('{"fullName":"Opening Pass","mobileNumber":"9000000002","membershipDurationMonths":6,"openingBalanceInr":999}'::jsonb, 'reg_open_1');`),
    );
    assert.equal(conflict.sqlstate, '23505');

    // Full 8-input deterministic fingerprint verification:
    //  1) Whitespace/case-equivalent replay succeeds
    //  2) Replay still succeeds after later profile edits (immutable registration_fingerprint)
    //  3) Reusing key with ANY of the 8 normalized fields changed raises 23505
    const fullRegPayload = {
      fullName: '  Idem   Tester  ',
      mobileNumber: '+91 98111-22334',
      gamerTag: '@IdemAce',
      email: '  Idem.Ace@Example.COM ',
      membershipDurationMonths: 6,
      avatarSource: 'LIBRARY',
      avatarLibraryKey: 'ps5-legend.jpg',
      openingBalanceInr: 250,
      openingPaymentMethod: 'CASH',
    };
    const pFull = execJson(
      testDb,
      asStaff(`select public.rd_register_wallet_member('${JSON.stringify(fullRegPayload)}'::jsonb, 'reg_full_fp_1');`),
    );
    assert.equal(pFull.replayed, false);
    assert.equal(pFull.member.walletBalanceInr, 250);
    const fullMember = pFull.member;

    const storedFp = execSql(testDb, `select registration_fingerprint from public.wallet_members where id='${fullMember.id}';`);
    assert.match(storedFp, /^[0-9a-f]{64}$/);

    const normReplay = execJson(
      testDb,
      asStaff(
        `select public.rd_register_wallet_member('${JSON.stringify({
          fullName: 'idem tester',
          mobileNumber: '919811122334',
          gamerTag: 'idemace',
          email: 'idem.ace@example.com',
          membershipDurationMonths: 6,
          avatarSource: 'LIBRARY',
          avatarLibraryKey: 'ps5-legend.jpg',
          openingBalanceInr: 250,
          openingPaymentMethod: 'cash',
        })}'::jsonb, 'reg_full_fp_1');`,
      ),
    );
    assert.equal(normReplay.replayed, true);
    assert.equal(normReplay.member.id, fullMember.id);

    // Edit profile + avatar later, then replay original registration key -> MUST still replay cleanly
    execJson(
      testDb,
      asStaff(
        `select public.rd_update_wallet_member_profile('${fullMember.memberId}', '${JSON.stringify({
          fullName: 'Edited Name After Reg',
          phone: '9811199999',
          email: 'changed.later@example.com',
          gamerUsername: 'ChangedTag',
          avatarUrl: '/assets/avatars/xbox-striker.jpg',
        })}'::jsonb);`,
      ),
    );
    const postEditReplay = execJson(
      testDb,
      asStaff(`select public.rd_register_wallet_member('${JSON.stringify(fullRegPayload)}'::jsonb, 'reg_full_fp_1');`),
    );
    assert.equal(postEditReplay.replayed, true);
    assert.equal(postEditReplay.member.id, fullMember.id);

    // Every individual one of the 8 normalized fields differing must raise 23505
    const fieldMutations = [
      ['fullName', { ...fullRegPayload, fullName: 'Other Tester' }],
      ['mobileNumber', { ...fullRegPayload, mobileNumber: '9811122335' }],
      ['gamerTag', { ...fullRegPayload, gamerTag: '@OtherTag' }],
      ['email', { ...fullRegPayload, email: 'other@example.com' }],
      ['membershipDurationMonths', { ...fullRegPayload, membershipDurationMonths: 12 }],
      ['avatar', { ...fullRegPayload, avatarLibraryKey: 'xbox-striker.jpg' }],
      ['openingBalanceInr', { ...fullRegPayload, openingBalanceInr: 300 }],
      ['openingPaymentMethod', { ...fullRegPayload, openingPaymentMethod: 'UPI' }],
    ];
    for (const [label, mutatedPayload] of fieldMutations) {
      const mutRes = await execSqlAllowError(
        testDb,
        asStaff(`select public.rd_register_wallet_member('${JSON.stringify(mutatedPayload)}'::jsonb, 'reg_full_fp_1');`),
      );
      assert.equal(mutRes.sqlstate, '23505', `Expected 23505 conflict when reusing key with different ${label}`);
    }

    // Also validate avatarUrl-only registration fingerprint path
    const avatarUrlPayload = {
      fullName: 'Avatar Url Member',
      mobileNumber: '9811100099',
      membershipDurationMonths: 3,
      avatarUrl: '/assets/avatars/xbox-striker.jpg',
      openingBalanceInr: 0,
    };
    const pAvatarUrl = execJson(
      testDb,
      asStaff(`select public.rd_register_wallet_member('${JSON.stringify(avatarUrlPayload)}'::jsonb, 'reg_avatar_url_1');`),
    );
    assert.equal(pAvatarUrl.replayed, false);
    assert.equal(pAvatarUrl.member.avatarSource, 'LIBRARY');
    const pAvatarReplay = execJson(
      testDb,
      asStaff(`select public.rd_register_wallet_member('${JSON.stringify(avatarUrlPayload)}'::jsonb, 'reg_avatar_url_1');`),
    );
    assert.equal(pAvatarReplay.replayed, true);
    const pAvatarConflict = await execSqlAllowError(
      testDb,
      asStaff(
        `select public.rd_register_wallet_member('${JSON.stringify({
          ...avatarUrlPayload,
          avatarUrl: '/assets/avatars/ps5-legend.jpg',
        })}'::jsonb, 'reg_avatar_url_1');`,
      ),
    );
    assert.equal(pAvatarConflict.sqlstate, '23505');
  });

  // Test 4: Top-ups & live uq_wallet_manual_upi_reference index enforcement
  await check('top-ups use TOP_UP + MANUAL_TOP_UP, allow repeated NULL UPI refs, and reject duplicate UPI refs via DB unique index', async () => {
    const tNull1 = execJson(
      testDb,
      asStaff(`select public.rd_wallet_record_topup('${openMember.id}'::uuid, 300, 'UPI', null, 'top_null_1', 'UPI no ref 1');`),
    );
    assert.equal(tNull1.resultingBalanceInr, 800);
    assert.equal(tNull1.transactionType, 'TOP_UP');
    assert.equal(tNull1.sourceType, 'MANUAL_TOP_UP');

    const tNull2 = execJson(
      testDb,
      asStaff(`select public.rd_wallet_record_topup('${openMember.id}'::uuid, 200, 'UPI', null, 'top_null_2', 'UPI no ref 2');`),
    );
    assert.equal(tNull2.resultingBalanceInr, 1000);

    // Duplicate against historical 'HIST-UTR-001' (case-insensitive & whitespace trimmed) MUST fail 23505 without changing balance
    const dupHistUpi = await execSqlAllowError(
      testDb,
      asStaff(`select public.rd_wallet_record_topup('${openMember.id}'::uuid, 100, 'UPI', ' hist-utr-001 ', 'top_dup_hist_1', 'Duplicate UTR');`),
    );
    assert.equal(dupHistUpi.ok, false);
    assert.equal(dupHistUpi.sqlstate, '23505');
    assert.match(dupHistUpi.stderr, /UPI transaction reference has already been used/i);
    assert.equal(Number(execSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${openMember.id}';`)), 1000);

    // Replay same idempotency key + same payload returns replayed=true; mismatched payload returns 23505
    const tReplay = execJson(
      testDb,
      asStaff(`select public.rd_wallet_record_topup('${openMember.id}'::uuid, 300, 'UPI', null, 'top_null_1', 'UPI no ref 1');`),
    );
    assert.equal(tReplay.replayed, true);
    assert.equal(tReplay.balanceInr, 800);

    const tConflict = await execSqlAllowError(
      testDb,
      asStaff(`select public.rd_wallet_record_topup('${openMember.id}'::uuid, 999, 'CASH', null, 'top_null_1', 'Tamper');`),
    );
    assert.equal(tConflict.sqlstate, '23505');
  });

  // Test 5: Deductions across SESSION / POS_BILL / FOOD_ORDER + negative prevention
  await check('deductions record BILL_DEBIT across SESSION/POS_BILL/FOOD_ORDER and prevent negative balance', async () => {
    const dSess = execJson(
      testDb,
      asStaff(`select public.rd_deduct_wallet_member('${openMember.memberId}', 150, 'SESSION', 150, 'ded_s_1', 'PS5 1hr');`),
    );
    assert.equal(dSess.member.walletBalanceInr, 850);
    assert.equal(dSess.transaction.transactionType, 'BILL_DEBIT');
    assert.equal(dSess.transaction.txType, 'SESSION_OPEN_DEBIT');
    assert.equal(dSess.transaction.resultingBalanceInr, 850);

    const dFood = execJson(
      testDb,
      asStaff(`select public.rd_deduct_wallet_member('${openMember.memberId}', 200, 'FOOD_ORDER', 200, 'ded_f_1', 'Cafe order');`),
    );
    assert.equal(dFood.member.walletBalanceInr, 650);
    assert.equal(dFood.transaction.txType, 'POS_BILL_DEBIT');

    const dOver = await execSqlAllowError(
      testDb,
      asStaff(`select public.rd_deduct_wallet_member('${openMember.memberId}', 999, 'POS_BILL', 999, 'ded_over', null);`),
    );
    assert.equal(dOver.sqlstate, '22023');
    assert.equal(Number(execSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${openMember.id}';`)), 650);
  });

  // Test 6: Blocked-before-expiry vs Blocked-after-expiry loophole closed
  await check('blocked BEFORE expiry retains funds & restores cleanly; blocked AFTER expiry permanently locks funds while preserving BLOCKED hold', async () => {
    // Give zeroMember ₹400, block while still ACTIVE & unexpired -> balance retained & excluded from pool -> restore retains ₹400
    execSql(testDb, asStaff(`select public.rd_wallet_record_topup('${zeroMember.id}'::uuid, 400, 'CASH', null, 'zero_top_1', null);`));
    const blkActive = execJson(testDb, asStaff(`select public.rd_update_wallet_member_status('${zeroMember.memberId}', 'BLOCK', 'Dispute');`));
    assert.equal(blkActive.member.membershipStatus, 'BLOCKED');
    assert.equal(blkActive.member.walletBalanceInr, 400);
    assert.equal(blkActive.member.expiredLockedAmountInr, 0);

    const poolBefore = execJson(testDb, asStaff(`select public.rd_get_wallet_home_overview(20, 20, 7);`)).summary.walletPoolInr;
    // HIST_M_UUID (620) + openMember (650) + fullMember (250) = 1520; blocked zeroMember (400) excluded
    assert.equal(poolBefore, 1520);

    const rstBefore = execJson(testDb, asStaff(`select public.rd_update_wallet_member_status('${zeroMember.memberId}', 'RESTORE', 'Resolved early');`));
    assert.equal(rstBefore.member.membershipStatus, 'ACTIVE');
    assert.equal(rstBefore.member.walletBalanceInr, 400);

    // Now block again, and simulate time passing past expires_at
    execSql(testDb, asStaff(`select public.rd_update_wallet_member_status('${zeroMember.memberId}', 'BLOCK', 'Second hold');`));
    execSql(testDb, `update public.wallet_members set expires_at = now() - interval '3 days' where id = '${zeroMember.id}';`);

    // Even before worker sweep, serializer MUST show 0 spendable and 400 expiredLockedAmountInr while keeping BLOCKED status!
    const profBeforeWorker = execJson(testDb, asStaff(`select public.rd_get_wallet_member_profile('${zeroMember.memberId}');`));
    assert.equal(profBeforeWorker.member.membershipStatus, 'BLOCKED');
    assert.equal(profBeforeWorker.member.walletBalanceInr, 0);
    assert.equal(profBeforeWorker.member.expiredLockedAmountInr, 400);

    // Batch worker processes expired blocked member: posts EXPIRY_FORFEITURE (400 -> 0), keeps membership_status = 'BLOCKED'
    const batchRes = execJson(testDb, asServiceRole(`select public.rd_process_due_wallet_expiries(100);`));
    assert.equal(batchRes.processedCount, 1);
    assert.equal(batchRes.lockedCount, 1);
    assert.equal(batchRes.totalLockedAmountInr, 400);

    const blkAfterWorker = execSql(
      testDb,
      `select m.membership_status || '|' || w.balance_inr || '|' || w.expired_locked_amount_inr || '|' || (m.expired_at is not null) from public.wallet_members m join public.member_wallets w on w.member_uuid=m.id where m.id='${zeroMember.id}';`,
    );
    assert.equal(blkAfterWorker, 'BLOCKED|0|400|true');

    // Trying to renew directly while BLOCKED must fail 42501
    const renewBlocked = await execSqlAllowError(
      testDb,
      asStaff(`select public.rd_reactivate_wallet_member('${zeroMember.memberId}', 3, 'ren_blk_err', 'Try bypass block');`),
    );
    assert.equal(renewBlocked.sqlstate, '42501');

    // Restoring blocked-after-expiry moves to EXPIRED at ₹0 (never unlocks ₹400!)
    const rstAfter = execJson(testDb, asStaff(`select public.rd_update_wallet_member_status('${zeroMember.memberId}', 'RESTORE', 'Release block after expiry');`));
    assert.equal(rstAfter.expiredLocked, true);
    assert.equal(rstAfter.member.membershipStatus, 'EXPIRED');
    assert.equal(rstAfter.member.walletBalanceInr, 0);
    assert.equal(rstAfter.member.expiredLockedAmountInr, 400);
  });

  // Test 7: DB-enforced renewal idempotency & non-recovery of expired locked funds
  await check('rd_reactivate_wallet_member enforces DB-level idempotency (single extension & audit) and never restores expired funds', async () => {
    // Expire openMember (₹650 -> locked)
    const exp = execJson(testDb, asStaff(`select public.rd_update_wallet_member_status('${openMember.memberId}', 'EXPIRE', 'Test expire');`));
    assert.equal(exp.member.membershipStatus, 'EXPIRED');
    assert.equal(exp.member.walletBalanceInr, 0);
    assert.equal(exp.member.expiredLockedAmountInr, 650);

    // Missing idempotency key rejected
    const noIdem = await execSqlAllowError(testDb, asStaff(`select public.rd_reactivate_wallet_member('${openMember.memberId}', 3, null, null);`));
    assert.equal(noIdem.sqlstate, '22023');

    // First renewal extends by 3 months at ₹0 balance
    const ren1 = execJson(testDb, asStaff(`select public.rd_reactivate_wallet_member('${openMember.memberId}', 3, 'ren_db_idem_1', 'Customer renewed');`));
    assert.equal(ren1.replayed, false);
    assert.equal(ren1.member.membershipStatus, 'ACTIVE');
    assert.equal(ren1.member.walletBalanceInr, 0);
    assert.equal(ren1.member.expiredLockedAmountInr, 650);
    const expiresAfter1 = ren1.member.expiresAt;

    // Replay same key: MUST return replayed=true and NOT add another 3 months or audit row!
    const renReplay = execJson(testDb, asStaff(`select public.rd_reactivate_wallet_member('${openMember.memberId}', 3, 'ren_db_idem_1', 'Retry');`));
    assert.equal(renReplay.replayed, true);
    assert.equal(renReplay.member.expiresAt, expiresAfter1);
    assert.equal(
      Number(execSql(testDb, `select count(*) from public.wallet_member_audit where member_uuid='${openMember.id}' and event_type='MEMBER_REACTIVATED';`)),
      1,
    );

    // Reuse same key with different validityMonths -> 23505 conflict
    const renConflict = await execSqlAllowError(
      testDb,
      asStaff(`select public.rd_reactivate_wallet_member('${openMember.memberId}', 6, 'ren_db_idem_1', 'Tamper');`),
    );
    assert.equal(renConflict.sqlstate, '23505');
  });

  // Test 8: Bounded batch expiry processor across >batch_limit due members + ₹0 expiry + idempotency
  const batchIds = [];
  await check('rd_process_due_wallet_expiries(2) processes bounded batches with SKIP LOCKED, handles ₹0 expiry without forfeiture tx, and is idempotent', () => {
    for (let i = 1; i <= 5; i++) {
      const m = execJson(
        testDb,
        asStaff(`select public.rd_register_wallet_member('${JSON.stringify({
          fullName: `Batch Member ${i}`,
          mobileNumber: `955500000${i}`,
          membershipDurationMonths: 3,
          openingBalanceInr: i <= 3 ? i * 100 : 0, // #1=100, #2=200, #3=300, #4=0, #5=0
        })}'::jsonb, 'batch_reg_${i}');`),
      ).member;
      batchIds.push(m);
    }
    // Make #1..#4 overdue (ACTIVE, expires_at past), keep #5 unexpired control
    for (let i = 0; i < 4; i++) {
      execSql(testDb, `update public.wallet_members set expires_at = now() - interval '${4 - i} hours' where id = '${batchIds[i].id}';`);
    }

    const run1 = execJson(testDb, asServiceRole(`select public.rd_process_due_wallet_expiries(2);`));
    assert.equal(run1.processedCount, 2);
    assert.equal(run1.lockedCount, 2);
    assert.equal(run1.totalLockedAmountInr, 300); // 100 + 200

    const run2 = execJson(testDb, asServiceRole(`select public.rd_process_due_wallet_expiries(2);`));
    assert.equal(run2.processedCount, 2);
    assert.equal(run2.lockedCount, 1); // #3 had 300, #4 had 0
    assert.equal(run2.totalLockedAmountInr, 300);

    const run3 = execJson(testDb, asServiceRole(`select public.rd_process_due_wallet_expiries(2);`));
    assert.equal(run3.processedCount, 0);
    assert.equal(run3.totalLockedAmountInr, 0);

    // Control #5 untouched
    assert.equal(execSql(testDb, `select membership_status from public.wallet_members where id='${batchIds[4].id}';`), 'ACTIVE');
    // #4 expired at ₹0: EXPIRED, FROZEN, 0 EXPIRY_FORFEITURE rows
    assert.equal(execSql(testDb, `select membership_status from public.wallet_members where id='${batchIds[3].id}';`), 'EXPIRED');
    assert.equal(Number(execSql(testDb, `select count(*) from public.wallet_transactions where member_uuid='${batchIds[3].id}' and transaction_type='EXPIRY_FORFEITURE';`)), 0);
  });

  // Test 9: TRUE ASYNC MULTI-CONNECTION PG17.12 CONCURRENCY TESTS (5 independent race scenarios)
  await check('TRUE PARALLEL PG17 CONCURRENCY: debit race (no negative), topup+deduct conservation, duplicate UPI ref race, expiry-worker vs deduct race, parallel renewal replay', async () => {
    const raceMember = execJson(
      testDb,
      asStaff(`select public.rd_register_wallet_member('{"fullName":"Race Tester","mobileNumber":"9777777777","membershipDurationMonths":6,"openingBalanceInr":500,"openingPaymentMethod":"CASH"}'::jsonb, 'race_reg_1');`),
    ).member;

    const barrierKey = 77665544;
    const blocker = openPsqlSession(testDb);
    const s1 = openPsqlSession(testDb);
    const s2 = openPsqlSession(testDb);
    try {
      // Race 9a: Parallel ₹400 + ₹400 debits vs ₹500 balance -> 1 wins, 1 fails 22023, balance=₹100
      await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
      const p1 = s1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_deduct_wallet_member('${raceMember.memberId}', 400, 'SESSION', 400, 'race_deb_1', 'r1');`)}`);
      const p2 = s2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_deduct_wallet_member('${raceMember.memberId}', 400, 'POS_BILL', 400, 'race_deb_2', 'r2');`)}`);
      for (let i = 0; i < 40; i++) {
        const w = Number(execSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
        if (w >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
      const [dr1, dr2] = await Promise.all([p1, p2]);
      assert.equal([dr1, dr2].filter((r) => !r.sqlstate).length, 1);
      assert.equal([dr1, dr2].filter((r) => r.sqlstate === '22023').length, 1);
      assert.equal(Number(execSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${raceMember.id}';`)), 100);

      // Race 9b: Parallel top-up (+₹300) and deduction (-₹50) serialize cleanly without lost update -> ₹350
      await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
      const m1 = s1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_wallet_record_topup('${raceMember.id}'::uuid, 300, 'CASH', null, 'race_top_1', 't1');`)}`);
      const m2 = s2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_deduct_wallet_member('${raceMember.memberId}', 50, 'FOOD_ORDER', 50, 'race_deb_3', 'f1');`)}`);
      for (let i = 0; i < 40; i++) {
        const w = Number(execSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
        if (w >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
      const [mr1, mr2] = await Promise.all([m1, m2]);
      assert.equal(mr1.sqlstate, null, mr1.err);
      assert.equal(mr2.sqlstate, null, mr2.err);
      assert.equal(Number(execSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${raceMember.id}';`)), 350);

      // Race 9c: Concurrent duplicate UPI reference across distinct idempotency keys -> exactly 1 succeeds, 1 hits 23505
      await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
      const u1 = s1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_wallet_record_topup('${raceMember.id}'::uuid, 200, 'UPI', 'RACE-UTR-999', 'race_utr_k1', 'u1');`)}`);
      const u2 = s2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_wallet_record_topup('${raceMember.id}'::uuid, 200, 'UPI', 'race-utr-999', 'race_utr_k2', 'u2');`)}`);
      for (let i = 0; i < 40; i++) {
        const w = Number(execSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
        if (w >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
      const [ur1, ur2] = await Promise.all([u1, u2]);
      assert.equal([ur1, ur2].filter((r) => !r.sqlstate).length, 1);
      assert.equal([ur1, ur2].filter((r) => r.sqlstate === '23505').length, 1);
      assert.equal(Number(execSql(testDb, `select balance_inr from public.member_wallets where member_uuid='${raceMember.id}';`)), 550);

      // Race 9d: Concurrent batch expiry worker + simultaneous deduction against now-expired raceMember -> zero deadlocks, exact ₹550 locked
      execSql(testDb, `update public.wallet_members set expires_at = now() - interval '1 minute' where id = '${raceMember.id}';`);
      await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
      const e1 = s1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); begin; set local role service_role; select set_config('request.jwt.claims', '{"role":"service_role"}', false); SELECT public.rd_process_due_wallet_expiries(50); commit;`);
      const e2 = s2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_deduct_wallet_member('${raceMember.memberId}', 100, 'POS_BILL', 100, 'race_deb_exp', 'late');`)}`);
      for (let i = 0; i < 40; i++) {
        const w = Number(execSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
        if (w >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
      const [er1, er2] = await Promise.all([e1, e2]);
      assert.equal(er1.sqlstate, null, er1.err);
      assert.equal(er2.sqlstate, '42501', 'Overdue member deduction must fail 42501 cleanly even in race with batch expiry');

      // Either e1 acquired the row lock first (EXPIRED|0|550 immediately) OR e2 acquired FOR UPDATE first while rolling back
      // on 42501 so e1's FOR UPDATE ... SKIP LOCKED safely avoided blocking and the next sweep converges cleanly to EXPIRED|0|550.
      const midState = execSql(testDb, `select m.membership_status || '|' || w.balance_inr || '|' || w.expired_locked_amount_inr from public.wallet_members m join public.member_wallets w on w.member_uuid=m.id where m.id='${raceMember.id}';`);
      assert.ok(
        midState === 'EXPIRED|0|550' || midState === 'ACTIVE|550|0',
        `Unexpected concurrent state (no ₹100 deduction permitted): ${midState}`,
      );
      if (midState === 'ACTIVE|550|0') {
        execSql(testDb, asServiceRole(`select public.rd_process_due_wallet_expiries(50);`));
      }
      assert.equal(execSql(testDb, `select m.membership_status || '|' || w.balance_inr || '|' || w.expired_locked_amount_inr from public.wallet_members m join public.member_wallets w on w.member_uuid=m.id where m.id='${raceMember.id}';`), 'EXPIRED|0|550');

      // Race 9e: Concurrent duplicate renewal retries with SAME idempotency_key -> one replayed=false, one replayed=true, 1 audit row
      await blocker.query(`SELECT pg_advisory_lock(${barrierKey});`);
      const r1 = s1.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_reactivate_wallet_member('${raceMember.memberId}', 3, 'race_ren_1', 'r1');`)}`);
      const r2 = s2.query(`SELECT pg_advisory_lock_shared(${barrierKey}); SELECT pg_advisory_unlock_shared(${barrierKey}); ${asStaffTx(`SELECT public.rd_reactivate_wallet_member('${raceMember.memberId}', 3, 'race_ren_1', 'r2');`)}`);
      for (let i = 0; i < 40; i++) {
        const w = Number(execSql(testDb, `select count(*) from pg_locks where locktype='advisory' and objid=${barrierKey} and not granted;`));
        if (w >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await blocker.query(`SELECT pg_advisory_unlock(${barrierKey});`);
      const [rr1, rr2] = await Promise.all([r1, r2]);
      assert.equal(rr1.sqlstate, null, rr1.err);
      assert.equal(rr2.sqlstate, null, rr2.err);
      const replays = [JSON.parse(rr1.out.split('\n').pop()).replayed, JSON.parse(rr2.out.split('\n').pop()).replayed].sort();
      assert.deepEqual(replays, [false, true]);
      assert.equal(Number(execSql(testDb, `select count(*) from public.wallet_member_audit where member_uuid='${raceMember.id}' and event_type='MEMBER_REACTIVATED';`)), 1);
    } finally {
      blocker.close();
      s1.close();
      s2.close();
    }
  });

  // Test 10: Profile, Overview, List, Search, Expiry Queue, Phone Lookup
  await check('profile, overview, list, search, expiry queue, and phone lookup work accurately with canonical + historical data', () => {
    const histProf = execJson(testDb, asStaff(`select public.rd_get_wallet_member_profile('RD-000901');`));
    assert.equal(histProf.transactions.length, 6, 'All 6 historical transaction types returned cleanly');
    assert.ok(histProf.transactions.some((t) => t.transactionType === 'REVERSAL'));
    assert.ok(histProf.transactions.some((t) => t.transactionType === 'MANUAL_ADJUSTMENT'));
    assert.ok(histProf.transactions.some((t) => t.transactionType === 'REFUND'));

    // Live rd_search_wallet_members reads rd_wallet_member_to_json seamlessly
    const searchHist = execJson(testDb, asStaff(`select public.rd_search_wallet_members('RD-000901', 10, 0);`));
    assert.equal(searchHist.total, 1);
    assert.equal(searchHist.results[0].walletBalanceInr, 620);

    // Multi-card phone lookup
    const sibPayload = JSON.stringify({ fullName: 'Sibling Card', mobileNumber: '9000000002', membershipDurationMonths: 3 });
    execSql(testDb, asStaff(`select public.rd_register_wallet_member('${sibPayload}'::jsonb, 'sib_reg_1');`));
    const phoneMatch = execJson(testDb, asStaff(`select public.rd_lookup_wallet_phone_matches('9000000002');`));
    assert.equal(phoneMatch.matchingCardsCount, 2);

    // Archive + restore flow
    const arc = execJson(testDb, asStaff(`select public.rd_update_wallet_member_status('RD-000901', 'ARCHIVE', 'Arch test');`));
    assert.equal(arc.member.membershipStatus, 'ARCHIVED');
    assert.equal(arc.member.walletBalanceInr, 0); // Archived hides balance while preserving DB wallet row unless expired
    const rstArc = execJson(testDb, asStaff(`select public.rd_update_wallet_member_status('RD-000901', 'RESTORE', 'Unarchive');`));
    assert.equal(rstArc.member.membershipStatus, 'ACTIVE');
    assert.equal(rstArc.member.walletBalanceInr, 620);
  });

  // Test 11: Forward replay compatibility with reconciled 20261226162157..162252 migrations + linked POS bill probe in rd_get_wallet_member_profile
  await check('forward migrations 20261226162157..20261226162252 apply cleanly on top of 20261226161903 and POS split billing interoperates smoothly', () => {
    execFile(testDb, 'supabase/migrations/20261226162157_rd_persistent_device_sessions.sql');
    execFile(testDb, 'supabase/migrations/20261226162237_rd_pos_wallet_split_receivables.sql');
    execFile(testDb, 'supabase/migrations/20261226162252_rd_security_definer_search_path_hardening.sql');

    // Create a POS bill partially paid by HIST_M_UUID's wallet (620 -> 500)
    const bill = execJson(
      testDb,
      asStaff(`select public.rd_pos_create_bill_with_wallet('2026-12-25', 'Historical Member Active', '9800000901', 200, 0, 80, 0, 120, '${HIST_M_UUID}'::uuid, 'PARTIAL_WALLET', 'fwd_pos_1', false, 'Fwd compat test', 0);`),
    );
    assert.equal(bill.paymentStatus, 'PAID');
    assert.equal(bill.walletPaidInr, 120);

    // Now verify rd_get_wallet_member_profile dynamically detects wallet_member_uuid on pos_bills + sessions without crashing!
    const prof = execJson(testDb, asStaff(`select public.rd_get_wallet_member_profile('${HIST_M_UUID}');`));
    assert.equal(prof.member.walletBalanceInr, 500);
    assert.equal(prof.linkedActivity.posBillsCount, 1);
    assert.equal(prof.bills.length, 1);
    assert.equal(prof.transactions.length, 7);
    assert.equal(prof.transactions[0].transactionType, 'BILL_DEBIT');
    assert.equal(prof.transactions[0].sourceType, 'POS_BILL');
  });

  // Test 12: Simulated pg_cron schema deduplication, idempotent scheduling, and postgres worker execution
  await check('pg_cron schedules rd_wallet_expiry_sweep once without duplicates and executes as postgres scheduler with empty JWT', async () => {
    execSql(pgAdminDb, `create database ${cronTestDb};`);
    execSql(
      cronTestDb,
      `
      create publication supabase_realtime;
      create schema if not exists auth;
      create schema if not exists storage;
      create schema if not exists extensions;
      grant usage on schema auth to public, anon, authenticated, service_role;
      grant usage on schema public to anon, authenticated, service_role;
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
      create table if not exists storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[]);
      create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text not null, owner uuid, created_at timestamptz default now());
      alter table storage.objects enable row level security;

      create schema cron;
      create table cron.job (
        jobid bigserial primary key,
        schedule text not null,
        command text not null,
        nodename text not null default 'localhost',
        nodeport integer not null default 5432,
        database text not null default current_database(),
        username text not null default current_user,
        active boolean not null default true,
        jobname text
      );
      create or replace function cron.schedule(p_job_name text, p_schedule text, p_command text)
      returns bigint language plpgsql as $$
      declare v_id bigint;
      begin
        insert into cron.job (schedule, command, jobname) values (p_schedule, p_command, p_job_name)
        returning jobid into v_id;
        return v_id;
      end;
      $$;
      create or replace function cron.unschedule(p_job_id bigint)
      returns boolean language plpgsql as $$
      declare v_deleted integer;
      begin
        delete from cron.job where jobid = p_job_id;
        get diagnostics v_deleted = row_count;
        return v_deleted > 0;
      end;
      $$;
      -- Seed duplicate legacy jobs + unrelated job before migration runs
      insert into cron.job (schedule, command, jobname) values
        ('*/15 * * * *', 'SELECT 1;', 'rd_wallet_expiry_sweep'),
        ('0 * * * *', 'SELECT 2;', 'rd_wallet_expiry_sweep'),
        ('0 0 * * *', 'SELECT 3;', 'unrelated_nightly_job');
      `,
    );

    for (const mig of posBaseline) {
      execFile(cronTestDb, mig);
    }
    execSql(
      cronTestDb,
      `
      create sequence if not exists public.rd_wallet_member_id_seq start with 1 increment by 1 no cycle;
      create sequence if not exists public.rd_wallet_card_theme_seq start with 0 minvalue 0 increment by 1 no cycle;
      create table public.wallet_members (
        id uuid primary key default gen_random_uuid(),
        member_id text not null unique,
        full_name text not null,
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
        membership_status text not null default 'ACTIVE' check (membership_status in ('ACTIVE', 'BLOCKED', 'ARCHIVED')),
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
        wallet_status text not null default 'ACTIVE' check (wallet_status in ('ACTIVE', 'FROZEN', 'CLOSED')),
        currency text not null default 'INR',
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.wallet_transactions (
        id uuid primary key default gen_random_uuid(),
        wallet_id uuid not null references public.member_wallets(id) on delete restrict,
        member_uuid uuid not null references public.wallet_members(id) on delete restrict,
        transaction_type text not null check (transaction_type in ('OPENING_CREDIT', 'TOP_UP', 'BILL_DEBIT', 'REFUND', 'REVERSAL', 'MANUAL_ADJUSTMENT')),
        direction text not null check (direction in ('CREDIT', 'DEBIT')),
        amount_inr bigint not null check (amount_inr > 0),
        previous_balance_inr bigint not null check (previous_balance_inr >= 0),
        resulting_balance_inr bigint not null check (resulting_balance_inr >= 0),
        source_type text,
        source_id text,
        payment_method text,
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
      `,
    );
    for (const mig of rbacBaseline) {
      execFile(cronTestDb, mig);
    }

    // Apply migration twice to confirm idempotent scheduling & zero duplicate jobs
    execFile(cronTestDb, 'supabase/migrations/20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql');
    execFile(cronTestDb, 'supabase/migrations/20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql');

    const cronRows = execSql(
      cronTestDb,
      `select count(*)::text || '|' || coalesce(min(schedule), '') || '|' || coalesce(min(command), '') from cron.job where jobname = 'rd_wallet_expiry_sweep';`,
    );
    assert.equal(cronRows, '1|*/5 * * * *|SELECT public.rd_process_due_wallet_expiries(100);');
    assert.equal(Number(execSql(cronTestDb, `select count(*) from cron.job where jobname = 'unrelated_nightly_job';`)), 1);

    // Seed an overdue member and execute the exact scheduled cron command as postgres with empty JWT claims
    const dueCronMember = execJson(
      cronTestDb,
      asStaff(
        `select public.rd_register_wallet_member('{"fullName":"Cron Due","mobileNumber":"9444000111","membershipDurationMonths":3,"openingBalanceInr":250,"openingPaymentMethod":"CASH"}'::jsonb, 'cron_due_1');`,
      ),
    ).member;
    execSql(cronTestDb, `update public.wallet_members set expires_at = now() - interval '1 hour' where id = '${dueCronMember.id}';`);

    const scheduledCmd = execSql(cronTestDb, `select command from cron.job where jobname = 'rd_wallet_expiry_sweep';`);
    const workerOut = execJson(
      cronTestDb,
      `
      begin;
      select set_config('request.jwt.claims', '', true);
      ${scheduledCmd}
      commit;
      `,
    );
    assert.equal(workerOut.ok, true);
    assert.equal(workerOut.processedCount, 1);
    assert.equal(workerOut.lockedCount, 1);
    assert.equal(workerOut.totalLockedAmountInr, 250);

    const postCronState = execSql(
      cronTestDb,
      `select m.membership_status || '|' || w.balance_inr || '|' || w.expired_locked_amount_inr from public.wallet_members m join public.member_wallets w on w.member_uuid = m.id where m.id = '${dueCronMember.id}';`,
    );
    assert.equal(postCronState, 'EXPIRED|0|250');

    // Even as postgres, non-empty authenticated/anon JWT claims must fail 42501, and anon/authenticated roles are denied execute
    const authClaimErr = await execSqlAllowError(
      cronTestDb,
      `begin; select set_config('request.jwt.claims', '{"role":"authenticated"}', true); select public.rd_process_due_wallet_expiries(100); commit;`,
    );
    assert.equal(authClaimErr.sqlstate, '42501');

    const anonExecErr = await execSqlAllowError(cronTestDb, asAnon(`select public.rd_process_due_wallet_expiries(100);`));
    assert.equal(anonExecErr.sqlstate, '42501');
  });

  console.log(`\nALL ${passed}/${passed} FAITHFUL PRODUCTION-SCHEMA PG17.12 VALIDATION CHECKS PASSED`);
} finally {
  for (const dbName of [testDb, cronTestDb]) {
    try {
      execSql(pgAdminDb, `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${dbName}' and pid <> pg_backend_pid();`);
      execSql(pgAdminDb, `drop database if exists ${dbName};`);
    } catch {
      // Best-effort cleanup
    }
  }
}
