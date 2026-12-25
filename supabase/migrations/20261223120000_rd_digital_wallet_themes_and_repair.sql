-- ==============================================================================
-- ⚠️ DO NOT APPLY BLINDLY — SUPERSEDED BY LIVE PRODUCTION MIGRATIONS ⚠️
-- Production project `rd-time-webapp` (dlswlqfmxmcbqtdzsfjf) already runs:
--   - 20261225050128_rd_digital_wallet_member_wallet_search_registration_core
--   - 20261225050219_rd_wallet_registration_null_duration_validation
-- Applying this older file would conflict with the live UUID-keyed schema,
-- `rd-member-avatars` private bucket, and live RPC signatures.
-- Reconcile manually against live PostgreSQL DDL before running anything.
-- ==============================================================================
-- Migration: 20261223120000_rd_digital_wallet_themes_and_repair.sql
-- RD TIME DASHBOARD — DIGITAL WALLET (HOME OVERVIEW REPAIR + 8-THEME PALETTE)
--
-- Forward-only, fully idempotent additive + repair migration.
-- Safe whether 20261223100000 was already applied, partially applied, or not yet
-- applied on the target Supabase database.
--
-- Upgrades & Repairs:
--   1. Idempotently ensures wallet_members, member_wallets, wallet_transactions,
--      wallet_settings, and wallet_settings_audit exist with strict constraints.
--   2. Safely upgrades wallet_members.card_theme to the approved 8-theme
--      coordinated matte/premium palette:
--        lavender, sage, soft_rose, powder_blue,
--        warm_pearl, muted_apricot, deep_plum, soft_mint
--      converting any existing legacy theme values cleanly before updating the
--      CHECK constraint and default ('lavender').
--   3. Adds deterministic server-side rd_wallet_pick_next_card_theme() helper
--      so future member registrations automatically avoid adjacent duplicates.
--   4. Re-applies strict RLS, FORCE RLS, zero anon/public grants, non-anonymous
--      Firebase staff policies, SECURITY DEFINER RPCs
--      (rd_get_wallet_home_overview, rd_update_wallet_settings), Realtime
--      publication registration, and PostgREST schema cache reload.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Idempotent Base Schema & Default Configuration
-- ==============================================================================

create table if not exists public.wallet_members (
  id text primary key default ('wm_' || replace(gen_random_uuid()::text, '-', '')),
  member_code text not null unique check (length(btrim(member_code)) between 3 and 32),
  card_last4 text not null check (card_last4 ~ '^[0-9]{4}$'),
  full_name text not null check (length(btrim(full_name)) between 1 and 120),
  phone text check (phone is null or length(btrim(phone)) between 6 and 24),
  avatar_url text check (avatar_url is null or length(btrim(avatar_url)) <= 1024),
  card_theme text not null default 'lavender',
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE', 'EXPIRED', 'BLOCKED')),
  expires_at timestamptz,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Drop any legacy card_theme CHECK constraint (whether auto-named or explicit),
-- migrate any legacy theme rows without data loss, and enforce the 8 themes.
do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    join pg_attribute a on a.attrelid = t.oid and a.attnum = any(c.conkey)
    where n.nspname = 'public'
      and t.relname = 'wallet_members'
      and c.contype = 'c'
      and a.attname = 'card_theme'
  loop
    execute format('alter table public.wallet_members drop constraint if exists %I', v_con.conname);
  end loop;
end $$;

update public.wallet_members
set card_theme = case card_theme
  when 'sunset' then 'muted_apricot'
  when 'obsidian' then 'deep_plum'
  when 'ivory' then 'warm_pearl'
  when 'mint' then 'soft_mint'
  else 'lavender'
end
where card_theme not in (
  'lavender',
  'sage',
  'soft_rose',
  'powder_blue',
  'warm_pearl',
  'muted_apricot',
  'deep_plum',
  'soft_mint'
);

alter table public.wallet_members
  alter column card_theme set default 'lavender';

alter table public.wallet_members
  add constraint wallet_members_card_theme_check
  check (
    card_theme in (
      'lavender',
      'sage',
      'soft_rose',
      'powder_blue',
      'warm_pearl',
      'muted_apricot',
      'deep_plum',
      'soft_mint'
    )
  );

create table if not exists public.member_wallets (
  id text primary key default ('mw_' || replace(gen_random_uuid()::text, '-', '')),
  member_id text not null unique references public.wallet_members(id) on delete restrict,
  balance_inr integer not null default 0 check (balance_inr >= 0),
  currency text not null default 'INR' check (currency = 'INR'),
  is_active boolean not null default true,
  version bigint not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallet_transactions (
  id text primary key default ('wt_' || replace(gen_random_uuid()::text, '-', '')),
  member_id text not null references public.wallet_members(id) on delete restrict,
  wallet_id text not null references public.member_wallets(id) on delete restrict,
  direction text not null check (direction in ('CREDIT', 'DEBIT')),
  tx_type text not null check (tx_type in (
    'TOPUP_CASH',
    'TOPUP_UPI',
    'SESSION_FIXED_DEBIT',
    'SESSION_OPEN_DEBIT',
    'BOOKING_DEBIT',
    'POS_BILL_DEBIT',
    'REFUND_CREDIT',
    'ADJUSTMENT_CREDIT',
    'ADJUSTMENT_DEBIT'
  )),
  status text not null default 'COMPLETED'
    check (status in ('COMPLETED', 'PENDING', 'FAILED', 'REVERSED')),
  amount_inr integer not null check (amount_inr > 0),
  balance_after_inr integer check (balance_after_inr is null or balance_after_inr >= 0),
  reference_type text,
  reference_id text,
  reference_label text,
  staff_actor_uid text,
  notes text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.wallet_settings (
  id text primary key default 'default' check (id = 'default'),
  auto_renewal_alerts_enabled boolean not null default true,
  expiry_reminder_days integer not null default 7 check (expiry_reminder_days between 1 and 60),
  default_validity_months integer not null default 12 check (default_validity_months in (1, 3, 6, 12)),
  show_tx_source_badge boolean not null default true,
  topup_bonus_configured boolean not null default false check (topup_bonus_configured = false),
  topup_bonus_percent numeric(5, 2) not null default 0 check (topup_bonus_percent = 0),
  topup_bonus_min_inr integer check (topup_bonus_min_inr is null),
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallet_settings_audit (
  id uuid primary key default gen_random_uuid(),
  actor_uid text not null,
  before_state jsonb,
  after_state jsonb not null,
  created_at timestamptz not null default now()
);

insert into public.wallet_settings (
  id,
  auto_renewal_alerts_enabled,
  expiry_reminder_days,
  default_validity_months,
  show_tx_source_badge,
  topup_bonus_configured,
  topup_bonus_percent,
  topup_bonus_min_inr,
  updated_by
)
values ('default', true, 7, 12, true, false, 0, null, 'system_bootstrap')
on conflict (id) do nothing;

-- ==============================================================================
-- 2. Indexes & updated_at Triggers
-- ==============================================================================

create index if not exists idx_wallet_members_status_updated
  on public.wallet_members (status, updated_at desc, created_at desc);

create index if not exists idx_wallet_members_phone
  on public.wallet_members (phone)
  where phone is not null;

create index if not exists idx_member_wallets_active_member
  on public.member_wallets (is_active, member_id);

create index if not exists idx_wallet_transactions_feed
  on public.wallet_transactions (occurred_at desc, created_at desc);

create index if not exists idx_wallet_transactions_member_feed
  on public.wallet_transactions (member_id, occurred_at desc, created_at desc);

drop trigger if exists wallet_members_set_updated_at on public.wallet_members;
create trigger wallet_members_set_updated_at
before update on public.wallet_members
for each row execute function public.set_updated_at();

drop trigger if exists member_wallets_set_updated_at on public.member_wallets;
create trigger member_wallets_set_updated_at
before update on public.member_wallets
for each row execute function public.set_updated_at();

drop trigger if exists wallet_settings_set_updated_at on public.wallet_settings;
create trigger wallet_settings_set_updated_at
before update on public.wallet_settings
for each row execute function public.set_updated_at();

-- ==============================================================================
-- 3. Strict RLS & Privileges (Zero anon/public exposure; mutations via RPC)
-- ==============================================================================

alter table public.wallet_members enable row level security;
alter table public.wallet_members force row level security;

alter table public.member_wallets enable row level security;
alter table public.member_wallets force row level security;

alter table public.wallet_transactions enable row level security;
alter table public.wallet_transactions force row level security;

alter table public.wallet_settings enable row level security;
alter table public.wallet_settings force row level security;

alter table public.wallet_settings_audit enable row level security;
alter table public.wallet_settings_audit force row level security;

revoke all on table public.wallet_members from public, anon, authenticated;
revoke all on table public.member_wallets from public, anon, authenticated;
revoke all on table public.wallet_transactions from public, anon, authenticated;
revoke all on table public.wallet_settings from public, anon, authenticated;
revoke all on table public.wallet_settings_audit from public, anon, authenticated;

grant select on table public.wallet_members to authenticated;
grant select on table public.member_wallets to authenticated;
grant select on table public.wallet_transactions to authenticated;
grant select on table public.wallet_settings to authenticated;

grant all on table public.wallet_members to service_role;
grant all on table public.member_wallets to service_role;
grant all on table public.wallet_transactions to service_role;
grant all on table public.wallet_settings to service_role;
grant all on table public.wallet_settings_audit to service_role;

drop policy if exists wallet_members_staff_select on public.wallet_members;
create policy wallet_members_staff_select
  on public.wallet_members
  for select
  to authenticated
  using (
    public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
  );

drop policy if exists member_wallets_staff_select on public.member_wallets;
create policy member_wallets_staff_select
  on public.member_wallets
  for select
  to authenticated
  using (
    public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
  );

drop policy if exists wallet_transactions_staff_select on public.wallet_transactions;
create policy wallet_transactions_staff_select
  on public.wallet_transactions
  for select
  to authenticated
  using (
    public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
  );

drop policy if exists wallet_settings_staff_select on public.wallet_settings;
create policy wallet_settings_staff_select
  on public.wallet_settings
  for select
  to authenticated
  using (
    public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
  );

drop policy if exists wallet_settings_audit_deny_all on public.wallet_settings_audit;
create policy wallet_settings_audit_deny_all
  on public.wallet_settings_audit
  for all
  to public
  using (false)
  with check (false);

-- ==============================================================================
-- 4. Staff Guard, Theme Assignment Helper & RPC Functions
-- ==============================================================================

create or replace function public.rd_wallet_require_staff()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text;
  v_provider text;
begin
  if auth.role() = 'service_role' then
    return 'service_role';
  end if;

  if not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard staff sign-in is required for Digital Wallet.'
      using errcode = '42501';
  end if;

  v_provider := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  if v_provider = 'anonymous' then
    raise exception 'Anonymous accounts cannot access Digital Wallet records.'
      using errcode = '42501';
  end if;

  v_uid := nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '');
  if v_uid is null then
    raise exception 'Verified Firebase staff UID is required.'
      using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

revoke all on function public.rd_wallet_require_staff() from public, anon, authenticated, service_role;
grant execute on function public.rd_wallet_require_staff() to service_role;

create or replace function public.rd_wallet_tx_default_label(p_tx_type text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_tx_type
    when 'TOPUP_CASH' then 'Cash Top-Up'
    when 'TOPUP_UPI' then 'UPI Top-Up'
    when 'SESSION_FIXED_DEBIT' then 'Fixed Session'
    when 'SESSION_OPEN_DEBIT' then 'Open Timer'
    when 'BOOKING_DEBIT' then 'Advance Booking'
    when 'POS_BILL_DEBIT' then 'POS Counter'
    when 'REFUND_CREDIT' then 'Refund / Reversal'
    when 'ADJUSTMENT_CREDIT' then 'Wallet Credit Adjustment'
    when 'ADJUSTMENT_DEBIT' then 'Wallet Debit Adjustment'
    else 'Wallet Transaction'
  end;
$$;

revoke all on function public.rd_wallet_tx_default_label(text) from public, anon, authenticated, service_role;
grant execute on function public.rd_wallet_tx_default_label(text) to service_role;

create or replace function public.rd_wallet_pick_next_card_theme()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_last_theme text;
  v_first_theme text;
  v_chosen text;
begin
  select wm.card_theme
  into v_last_theme
  from public.wallet_members wm
  order by wm.updated_at desc, wm.created_at desc, wm.member_code asc
  limit 1;

  select wm.card_theme
  into v_first_theme
  from public.wallet_members wm
  order by wm.updated_at asc, wm.created_at asc, wm.member_code desc
  limit 1;

  with palette(theme, ord) as (
    values
      ('lavender', 1),
      ('sage', 2),
      ('soft_rose', 3),
      ('powder_blue', 4),
      ('warm_pearl', 5),
      ('muted_apricot', 6),
      ('deep_plum', 7),
      ('soft_mint', 8)
  ),
  counts as (
    select
      p.theme,
      p.ord,
      count(wm.id) as usage_count
    from palette p
    left join public.wallet_members wm on wm.card_theme = p.theme
    group by p.theme, p.ord
  )
  select c.theme
  into v_chosen
  from counts c
  order by
    c.usage_count asc,
    case when c.theme = coalesce(v_last_theme, '') then 1 else 0 end asc,
    case when c.theme = coalesce(v_first_theme, '') then 1 else 0 end asc,
    c.ord asc
  limit 1;

  return coalesce(v_chosen, 'lavender');
end;
$$;

revoke all on function public.rd_wallet_pick_next_card_theme() from public, anon, authenticated, service_role;
grant execute on function public.rd_wallet_pick_next_card_theme() to service_role;

create or replace function public.rd_get_wallet_home_overview(
  p_member_limit integer default 24,
  p_member_offset integer default 0,
  p_tx_limit integer default 8
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_member_limit integer := greatest(1, least(coalesce(p_member_limit, 24), 100));
  v_member_offset integer := greatest(0, coalesce(p_member_offset, 0));
  v_tx_limit integer := greatest(1, least(coalesce(p_tx_limit, 8), 20));
  v_pool_inr bigint := 0;
  v_eligible_wallet_count integer := 0;
  v_registered_count integer := 0;
  v_active_count integer := 0;
  v_expired_count integer := 0;
  v_blocked_count integer := 0;
  v_members jsonb := '[]'::jsonb;
  v_transactions jsonb := '[]'::jsonb;
  v_settings public.wallet_settings%rowtype;
begin
  perform public.rd_wallet_require_staff();

  select
    coalesce(sum(case when mw.is_active = true and wm.status in ('ACTIVE', 'EXPIRED') then mw.balance_inr else 0 end), 0)::bigint,
    count(*) filter (where mw.is_active = true and wm.status in ('ACTIVE', 'EXPIRED'))::integer,
    count(*)::integer,
    count(*) filter (where wm.status = 'ACTIVE')::integer,
    count(*) filter (where wm.status = 'EXPIRED')::integer,
    count(*) filter (where wm.status = 'BLOCKED')::integer
  into
    v_pool_inr,
    v_eligible_wallet_count,
    v_registered_count,
    v_active_count,
    v_expired_count,
    v_blocked_count
  from public.wallet_members wm
  join public.member_wallets mw on mw.member_id = wm.id;

  select coalesce(jsonb_agg(row_json order by sort_status, updated_at desc, member_code asc), '[]'::jsonb)
  into v_members
  from (
    select
      case wm.status
        when 'ACTIVE' then 1
        when 'EXPIRED' then 2
        else 3
      end as sort_status,
      wm.updated_at,
      wm.member_code,
      jsonb_build_object(
        'id', wm.id,
        'memberCode', wm.member_code,
        'cardLast4', wm.card_last4,
        'fullName', wm.full_name,
        'phone', wm.phone,
        'avatarUrl', wm.avatar_url,
        'cardTheme', case wm.card_theme
          when 'sunset' then 'muted_apricot'
          when 'obsidian' then 'deep_plum'
          when 'ivory' then 'warm_pearl'
          when 'mint' then 'soft_mint'
          else wm.card_theme
        end,
        'status', wm.status,
        'balanceInr', mw.balance_inr,
        'expiresAtIso', wm.expires_at,
        'isActiveWallet', mw.is_active,
        'updatedAtIso', greatest(wm.updated_at, mw.updated_at)
      ) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    order by
      case wm.status
        when 'ACTIVE' then 1
        when 'EXPIRED' then 2
        else 3
      end asc,
      wm.updated_at desc,
      wm.member_code asc
    limit v_member_limit
    offset v_member_offset
  ) ordered_members;

  select coalesce(jsonb_agg(tx_json order by occurred_at desc, created_at desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      wt.occurred_at,
      wt.created_at,
      jsonb_build_object(
        'id', wt.id,
        'memberId', wm.id,
        'memberName', wm.full_name,
        'memberCode', wm.member_code,
        'memberAvatarUrl', wm.avatar_url,
        'direction', wt.direction,
        'txType', wt.tx_type,
        'txLabel', coalesce(nullif(btrim(wt.reference_label), ''), public.rd_wallet_tx_default_label(wt.tx_type)),
        'status', wt.status,
        'amountInr', wt.amount_inr,
        'balanceAfterInr', wt.balance_after_inr,
        'referenceType', wt.reference_type,
        'referenceId', wt.reference_id,
        'referenceLabel', wt.reference_label,
        'occurredAtIso', wt.occurred_at
      ) as tx_json
    from public.wallet_transactions wt
    join public.wallet_members wm on wm.id = wt.member_id
    where wt.status <> 'FAILED'
    order by wt.occurred_at desc, wt.created_at desc
    limit v_tx_limit
  ) recent_tx;

  select *
  into v_settings
  from public.wallet_settings
  where id = 'default'
  limit 1;

  if not found then
    v_settings.auto_renewal_alerts_enabled := true;
    v_settings.expiry_reminder_days := 7;
    v_settings.default_validity_months := 12;
    v_settings.show_tx_source_badge := true;
    v_settings.topup_bonus_configured := false;
    v_settings.topup_bonus_percent := 0;
    v_settings.topup_bonus_min_inr := null;
    v_settings.updated_at := null;
  end if;

  return jsonb_build_object(
    'pool', jsonb_build_object(
      'totalWalletPoolInr', v_pool_inr,
      'currency', 'INR',
      'eligibleMemberWalletCount', v_eligible_wallet_count,
      'registeredMemberCount', v_registered_count,
      'activeMemberCount', v_active_count,
      'expiredMemberCount', v_expired_count,
      'blockedMemberCount', v_blocked_count
    ),
    'members', v_members,
    'totalMembersInFeed', v_registered_count,
    'recentTransactions', v_transactions,
    'settings', jsonb_build_object(
      'autoRenewalAlertsEnabled', v_settings.auto_renewal_alerts_enabled,
      'expiryReminderDays', v_settings.expiry_reminder_days,
      'defaultValidityMonths', v_settings.default_validity_months,
      'showTxSourceBadge', v_settings.show_tx_source_badge,
      'topupBonusConfigured', false,
      'topupBonusPercent', 0,
      'topupBonusMinInr', null,
      'updatedAtIso', v_settings.updated_at
    ),
    'canEditSettings', true
  );
end;
$$;

revoke all on function public.rd_get_wallet_home_overview(integer, integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_home_overview(integer, integer, integer) to authenticated, service_role;

create or replace function public.rd_update_wallet_settings(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_before public.wallet_settings%rowtype;
  v_after public.wallet_settings%rowtype;
  v_alerts boolean;
  v_reminder_days integer;
  v_validity_months integer;
  v_show_source boolean;
  v_requested_bonus boolean;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Settings payload object is required.' using errcode = '22023';
  end if;

  if p_payload ? 'topupBonusConfigured' or p_payload ? 'topupBonusEnabled' then
    v_requested_bonus := coalesce(
      (p_payload->>'topupBonusConfigured')::boolean,
      (p_payload->>'topupBonusEnabled')::boolean,
      false
    );
    if v_requested_bonus = true then
      raise exception 'Top-Up Bonus rules are awaiting business configuration and cannot be enabled yet.'
        using errcode = '22023';
    end if;
  end if;

  v_alerts := coalesce((p_payload->>'autoRenewalAlertsEnabled')::boolean, true);
  v_reminder_days := coalesce((p_payload->>'expiryReminderDays')::integer, 7);
  v_validity_months := coalesce((p_payload->>'defaultValidityMonths')::integer, 12);
  v_show_source := coalesce((p_payload->>'showTxSourceBadge')::boolean, true);

  if v_reminder_days < 1 or v_reminder_days > 60 then
    raise exception 'Expiry reminder window must be between 1 and 60 days.' using errcode = '22023';
  end if;

  if v_validity_months not in (1, 3, 6, 12) then
    raise exception 'Default pass validity must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  select *
  into v_before
  from public.wallet_settings
  where id = 'default'
  for update;

  insert into public.wallet_settings (
    id,
    auto_renewal_alerts_enabled,
    expiry_reminder_days,
    default_validity_months,
    show_tx_source_badge,
    topup_bonus_configured,
    topup_bonus_percent,
    topup_bonus_min_inr,
    updated_by
  )
  values (
    'default',
    v_alerts,
    v_reminder_days,
    v_validity_months,
    v_show_source,
    false,
    0,
    null,
    v_actor_uid
  )
  on conflict (id) do update
  set auto_renewal_alerts_enabled = excluded.auto_renewal_alerts_enabled,
      expiry_reminder_days = excluded.expiry_reminder_days,
      default_validity_months = excluded.default_validity_months,
      show_tx_source_badge = excluded.show_tx_source_badge,
      topup_bonus_configured = false,
      topup_bonus_percent = 0,
      topup_bonus_min_inr = null,
      updated_by = excluded.updated_by,
      updated_at = now()
  returning * into v_after;

  insert into public.wallet_settings_audit (
    actor_uid,
    before_state,
    after_state
  )
  values (
    v_actor_uid,
    case when v_before.id is not null then to_jsonb(v_before) else null end,
    to_jsonb(v_after)
  );

  return jsonb_build_object(
    'autoRenewalAlertsEnabled', v_after.auto_renewal_alerts_enabled,
    'expiryReminderDays', v_after.expiry_reminder_days,
    'defaultValidityMonths', v_after.default_validity_months,
    'showTxSourceBadge', v_after.show_tx_source_badge,
    'topupBonusConfigured', false,
    'topupBonusPercent', 0,
    'topupBonusMinInr', null,
    'updatedAtIso', v_after.updated_at
  );
end;
$$;

revoke all on function public.rd_update_wallet_settings(jsonb) from public, anon;
grant execute on function public.rd_update_wallet_settings(jsonb) to authenticated, service_role;

-- ==============================================================================
-- 5. Realtime Publication Registration & PostgREST Reload
-- ==============================================================================

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wallet_members'
    ) then
      alter publication supabase_realtime add table public.wallet_members;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'member_wallets'
    ) then
      alter publication supabase_realtime add table public.member_wallets;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wallet_transactions'
    ) then
      alter publication supabase_realtime add table public.wallet_transactions;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wallet_settings'
    ) then
      alter publication supabase_realtime add table public.wallet_settings;
    end if;
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
