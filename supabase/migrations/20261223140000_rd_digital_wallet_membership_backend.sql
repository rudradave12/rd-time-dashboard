-- ==============================================================================
-- Migration: 20261223140000_rd_digital_wallet_membership_backend.sql
-- RD TIME DASHBOARD — DIGITAL WALLET MEMBERSHIP, SEQUENCE, REGISTRATION & EXPIRY
--
-- Forward-only, idempotent additive migration.
-- Preserves 20261223100000 and 20261223120000 without altering prior files.
--
-- Adds & Hardens:
--   1. Authoritative PostgreSQL sequence public.wallet_member_code_seq and
--      collision-safe generator public.rd_wallet_allocate_member_code() producing
--      immutable RD-000001, RD-000002, ... Member IDs server-side only.
--   2. Additive wallet_members identity fields (email, gamer_username,
--      activated_at, idempotency_key, reactivated_at, reactivated_by) and
--      wallet_transactions ledger fields (previous_balance_inr, payment_method,
--      idempotency_key) with append-only immutability triggers.
--   3. wallet_member_audit immutable table for creation & reactivation logs.
--   4. Asia/Kolkata calendar-month expiry calculation and effective status
--      derivation (ACTIVE, EXPIRING_SOON, EXPIRED, BLOCKED).
--   5. Staff-gated SECURITY DEFINER RPCs:
--        - rd_get_wallet_home_overview(integer, integer, integer)
--        - rd_list_wallet_members(text, text, integer, integer)
--        - rd_get_wallet_expiry_queue(integer, integer)
--        - rd_register_wallet_member(jsonb)
--        - rd_reactivate_wallet_member(text, integer, text, text)
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Sequence & Member Code Allocation (RD-000001+)
-- ==============================================================================

create sequence if not exists public.wallet_member_code_seq
  as bigint
  increment by 1
  minvalue 1
  start with 1
  no cycle;

revoke all on sequence public.wallet_member_code_seq from public, anon, authenticated;
grant usage, select on sequence public.wallet_member_code_seq to service_role;

do $$
declare
  v_max_code bigint := 0;
begin
  select coalesce(
    max(
      case
        when wm.member_code ~ '^RD-[0-9]+$'
          then substring(wm.member_code from '^RD-([0-9]+)$')::bigint
        else 0
      end
    ),
    0
  )
  into v_max_code
  from public.wallet_members wm;

  if v_max_code > 0 then
    perform setval('public.wallet_member_code_seq', v_max_code, true);
  else
    perform setval('public.wallet_member_code_seq', 1, false);
  end if;
end $$;

create or replace function public.rd_wallet_allocate_member_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next bigint;
  v_code text;
begin
  loop
    v_next := nextval('public.wallet_member_code_seq');
    v_code := 'RD-' || lpad(v_next::text, 6, '0');
    exit when not exists (
      select 1 from public.wallet_members wm where wm.member_code = v_code
    );
  end loop;
  return v_code;
end;
$$;

revoke all on function public.rd_wallet_allocate_member_code() from public, anon, authenticated;
grant execute on function public.rd_wallet_allocate_member_code() to service_role;

-- ==============================================================================
-- 2. Additive Columns, Constraints & Append-Only Financial Ledger Guard
-- ==============================================================================

alter table public.wallet_members
  add column if not exists email text,
  add column if not exists gamer_username text,
  add column if not exists activated_at timestamptz not null default now(),
  add column if not exists idempotency_key text,
  add column if not exists reactivated_at timestamptz,
  add column if not exists reactivated_by text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallet_members'::regclass
      and conname = 'wallet_members_email_len_check'
  ) then
    alter table public.wallet_members
      add constraint wallet_members_email_len_check
      check (email is null or length(btrim(email)) between 3 and 160);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallet_members'::regclass
      and conname = 'wallet_members_gamer_username_len_check'
  ) then
    alter table public.wallet_members
      add constraint wallet_members_gamer_username_len_check
      check (gamer_username is null or length(btrim(gamer_username)) between 2 and 64);
  end if;
end $$;

create unique index if not exists idx_wallet_members_idempotency_key
  on public.wallet_members (idempotency_key)
  where idempotency_key is not null;

create index if not exists idx_wallet_members_expires_at
  on public.wallet_members (status, expires_at asc nulls last);

create index if not exists idx_wallet_members_gamer_username
  on public.wallet_members (lower(gamer_username))
  where gamer_username is not null;

alter table public.wallet_transactions
  add column if not exists previous_balance_inr integer,
  add column if not exists payment_method text,
  add column if not exists idempotency_key text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallet_transactions'::regclass
      and conname = 'wallet_transactions_prev_balance_check'
  ) then
    alter table public.wallet_transactions
      add constraint wallet_transactions_prev_balance_check
      check (previous_balance_inr is null or previous_balance_inr >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallet_transactions'::regclass
      and conname = 'wallet_transactions_payment_method_check'
  ) then
    alter table public.wallet_transactions
      add constraint wallet_transactions_payment_method_check
      check (
        payment_method is null
        or payment_method in ('CASH', 'UPI', 'WALLET', 'SYSTEM', 'ADJUSTMENT')
      );
  end if;
end $$;

create unique index if not exists idx_wallet_transactions_idempotency_key
  on public.wallet_transactions (idempotency_key)
  where idempotency_key is not null;

create or replace function public.rd_wallet_prevent_immutable_row_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Digital Wallet financial and audit records are append-only and immutable.'
    using errcode = '42501';
end;
$$;

revoke all on function public.rd_wallet_prevent_immutable_row_mutation() from public, anon, authenticated;
grant execute on function public.rd_wallet_prevent_immutable_row_mutation() to service_role;

drop trigger if exists wallet_transactions_immutable_guard on public.wallet_transactions;
create trigger wallet_transactions_immutable_guard
before update or delete on public.wallet_transactions
for each row execute function public.rd_wallet_prevent_immutable_row_mutation();

-- ==============================================================================
-- 3. Immutable Membership Lifecycle Audit Log
-- ==============================================================================

create table if not exists public.wallet_member_audit (
  id uuid primary key default gen_random_uuid(),
  member_id text not null references public.wallet_members(id) on delete restrict,
  action_type text not null
    check (action_type in ('MEMBER_CREATED', 'MEMBER_REACTIVATED', 'MEMBER_STATUS_CHANGED', 'IDEMPOTENT_REPLAY')),
  actor_uid text not null,
  idempotency_key text,
  validity_months integer check (validity_months is null or validity_months in (1, 3, 6, 12)),
  previous_status text,
  new_status text,
  previous_expires_at timestamptz,
  new_expires_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_wallet_member_audit_member_created
  on public.wallet_member_audit (member_id, created_at desc);

create unique index if not exists idx_wallet_member_audit_reactivation_idem
  on public.wallet_member_audit (action_type, idempotency_key)
  where idempotency_key is not null and action_type = 'MEMBER_REACTIVATED';

alter table public.wallet_member_audit enable row level security;
alter table public.wallet_member_audit force row level security;

revoke all on table public.wallet_member_audit from public, anon, authenticated;
grant all on table public.wallet_member_audit to service_role;

drop policy if exists wallet_member_audit_deny_all on public.wallet_member_audit;
create policy wallet_member_audit_deny_all
  on public.wallet_member_audit
  for all
  to public
  using (false)
  with check (false);

drop trigger if exists wallet_member_audit_immutable_guard on public.wallet_member_audit;
create trigger wallet_member_audit_immutable_guard
before update or delete on public.wallet_member_audit
for each row execute function public.rd_wallet_prevent_immutable_row_mutation();

-- ==============================================================================
-- 4. Asia/Kolkata Calendar Expiry & Canonical Serialization Helpers
-- ==============================================================================

create or replace function public.rd_wallet_add_calendar_months_ist(
  p_from timestamptz,
  p_months integer
)
returns timestamptz
language plpgsql
immutable
set search_path = public
as $$
declare
  v_local_ts timestamp;
begin
  if p_months not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.'
      using errcode = '22023';
  end if;

  v_local_ts := (coalesce(p_from, now()) at time zone 'Asia/Kolkata') + make_interval(months => p_months);
  return v_local_ts at time zone 'Asia/Kolkata';
end;
$$;

revoke all on function public.rd_wallet_add_calendar_months_ist(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.rd_wallet_add_calendar_months_ist(timestamptz, integer) to service_role;

create or replace function public.rd_wallet_effective_status(
  p_status text,
  p_expires_at timestamptz,
  p_reminder_days integer default 7
)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when p_status = 'BLOCKED' then 'BLOCKED'
    when p_status = 'EXPIRED' then 'EXPIRED'
    when p_expires_at is not null and p_expires_at <= now() then 'EXPIRED'
    when p_expires_at is not null
      and p_expires_at <= now() + make_interval(days => greatest(1, least(coalesce(p_reminder_days, 7), 60)))
      then 'EXPIRING_SOON'
    else 'ACTIVE'
  end;
$$;

revoke all on function public.rd_wallet_effective_status(text, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.rd_wallet_effective_status(text, timestamptz, integer) to service_role;

create or replace function public.rd_wallet_member_row_to_json(
  p_wm public.wallet_members,
  p_mw public.member_wallets,
  p_reminder_days integer default 7
)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_wm.id,
    'memberCode', p_wm.member_code,
    'cardLast4', p_wm.card_last4,
    'fullName', p_wm.full_name,
    'phone', p_wm.phone,
    'email', p_wm.email,
    'gamerUsername', p_wm.gamer_username,
    'avatarUrl', p_wm.avatar_url,
    'cardTheme', case p_wm.card_theme
      when 'sunset' then 'muted_apricot'
      when 'obsidian' then 'deep_plum'
      when 'ivory' then 'warm_pearl'
      when 'mint' then 'soft_mint'
      else p_wm.card_theme
    end,
    'status', public.rd_wallet_effective_status(p_wm.status, p_wm.expires_at, p_reminder_days),
    'storedStatus', p_wm.status,
    'balanceInr', coalesce(p_mw.balance_inr, 0),
    'activatedAtIso', p_wm.activated_at,
    'expiresAtIso', p_wm.expires_at,
    'isActiveWallet', coalesce(p_mw.is_active, true),
    'updatedAtIso', greatest(p_wm.updated_at, coalesce(p_mw.updated_at, p_wm.updated_at))
  );
$$;

revoke all on function public.rd_wallet_member_row_to_json(public.wallet_members, public.member_wallets, integer) from public, anon, authenticated;
grant execute on function public.rd_wallet_member_row_to_json(public.wallet_members, public.member_wallets, integer) to service_role;

-- ==============================================================================
-- 5. Overview, Members List, Expiry Queue, Registration & Reactivation RPCs
-- ==============================================================================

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
  v_reminder_days integer := 7;
  v_pool_inr bigint := 0;
  v_eligible_wallet_count integer := 0;
  v_registered_count integer := 0;
  v_active_count integer := 0;
  v_expiring_soon_count integer := 0;
  v_expired_count integer := 0;
  v_blocked_count integer := 0;
  v_members jsonb := '[]'::jsonb;
  v_transactions jsonb := '[]'::jsonb;
  v_settings public.wallet_settings%rowtype;
begin
  perform public.rd_wallet_require_staff();

  select *
  into v_settings
  from public.wallet_settings
  where id = 'default'
  limit 1;

  v_reminder_days := greatest(1, least(coalesce(v_settings.expiry_reminder_days, 7), 60));

  select
    coalesce(sum(case when mw.is_active = true and wm.status in ('ACTIVE', 'EXPIRED') then mw.balance_inr else 0 end), 0)::bigint,
    count(*) filter (where mw.is_active = true and wm.status in ('ACTIVE', 'EXPIRED'))::integer,
    count(*)::integer,
    count(*) filter (
      where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) in ('ACTIVE', 'EXPIRING_SOON')
    )::integer,
    count(*) filter (
      where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'EXPIRING_SOON'
    )::integer,
    count(*) filter (
      where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'EXPIRED'
    )::integer,
    count(*) filter (
      where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'BLOCKED'
    )::integer
  into
    v_pool_inr,
    v_eligible_wallet_count,
    v_registered_count,
    v_active_count,
    v_expiring_soon_count,
    v_expired_count,
    v_blocked_count
  from public.wallet_members wm
  join public.member_wallets mw on mw.member_id = wm.id;

  select coalesce(jsonb_agg(row_json order by sort_status asc, updated_at desc, member_code asc), '[]'::jsonb)
  into v_members
  from (
    select
      case public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days)
        when 'ACTIVE' then 1
        when 'EXPIRING_SOON' then 2
        when 'EXPIRED' then 3
        else 4
      end as sort_status,
      wm.updated_at,
      wm.member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    order by
      case public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days)
        when 'ACTIVE' then 1
        when 'EXPIRING_SOON' then 2
        when 'EXPIRED' then 3
        else 4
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
        'previousBalanceInr', wt.previous_balance_inr,
        'balanceAfterInr', wt.balance_after_inr,
        'paymentMethod', wt.payment_method,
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

  return jsonb_build_object(
    'pool', jsonb_build_object(
      'totalWalletPoolInr', v_pool_inr,
      'currency', 'INR',
      'eligibleMemberWalletCount', v_eligible_wallet_count,
      'registeredMemberCount', v_registered_count,
      'activeMemberCount', v_active_count,
      'expiringSoonMemberCount', v_expiring_soon_count,
      'expiredMemberCount', v_expired_count,
      'blockedMemberCount', v_blocked_count
    ),
    'members', v_members,
    'totalMembersInFeed', v_registered_count,
    'recentTransactions', v_transactions,
    'settings', jsonb_build_object(
      'autoRenewalAlertsEnabled', coalesce(v_settings.auto_renewal_alerts_enabled, true),
      'expiryReminderDays', v_reminder_days,
      'defaultValidityMonths', coalesce(v_settings.default_validity_months, 12),
      'showTxSourceBadge', coalesce(v_settings.show_tx_source_badge, true),
      'topupBonusConfigured', false,
      'topupBonusPercent', 0,
      'topupBonusMinInr', null,
      'updatedAtIso', v_settings.updated_at
    ),
    'canEditSettings', false
  );
end;
$$;

revoke all on function public.rd_get_wallet_home_overview(integer, integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_home_overview(integer, integer, integer) to authenticated, service_role;

create or replace function public.rd_list_wallet_members(
  p_search text default null,
  p_status text default 'ALL',
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_status text := upper(btrim(coalesce(p_status, 'ALL')));
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_reminder_days integer := 7;
  v_total_filtered integer := 0;
  v_all_count integer := 0;
  v_active_count integer := 0;
  v_expiring_soon_count integer := 0;
  v_expired_count integer := 0;
  v_blocked_count integer := 0;
  v_members jsonb := '[]'::jsonb;
begin
  perform public.rd_wallet_require_staff();

  if v_status not in ('ALL', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'BLOCKED') then
    v_status := 'ALL';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  with enriched as (
    select
      wm,
      mw,
      public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
  )
  select
    count(*)::integer,
    count(*) filter (where eff_status in ('ACTIVE', 'EXPIRING_SOON'))::integer,
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer
  into
    v_all_count,
    v_active_count,
    v_expiring_soon_count,
    v_expired_count,
    v_blocked_count
  from enriched;

  with filtered as (
    select
      wm,
      mw,
      public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    where (
      v_search is null
      or wm.full_name ilike ('%' || v_search || '%')
      or wm.member_code ilike ('%' || v_search || '%')
      or coalesce(wm.phone, '') ilike ('%' || v_search || '%')
      or coalesce(wm.email, '') ilike ('%' || v_search || '%')
      or coalesce(wm.gamer_username, '') ilike ('%' || v_search || '%')
    )
    and (
      v_status = 'ALL'
      or (v_status = 'ACTIVE' and public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) in ('ACTIVE', 'EXPIRING_SOON'))
      or public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = v_status
    )
  )
  select count(*)::integer into v_total_filtered from filtered;

  select coalesce(jsonb_agg(row_json order by sort_status asc, updated_at desc, member_code asc), '[]'::jsonb)
  into v_members
  from (
    select
      case eff_status
        when 'ACTIVE' then 1
        when 'EXPIRING_SOON' then 2
        when 'EXPIRED' then 3
        else 4
      end as sort_status,
      (wm).updated_at as updated_at,
      (wm).member_code as member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from (
      select
        wm,
        mw,
        public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
      from public.wallet_members wm
      join public.member_wallets mw on mw.member_id = wm.id
      where (
        v_search is null
        or wm.full_name ilike ('%' || v_search || '%')
        or wm.member_code ilike ('%' || v_search || '%')
        or coalesce(wm.phone, '') ilike ('%' || v_search || '%')
        or coalesce(wm.email, '') ilike ('%' || v_search || '%')
        or coalesce(wm.gamer_username, '') ilike ('%' || v_search || '%')
      )
      and (
        v_status = 'ALL'
        or (v_status = 'ACTIVE' and public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) in ('ACTIVE', 'EXPIRING_SOON'))
        or public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = v_status
      )
    ) sub
    order by
      sort_status asc,
      (wm).updated_at desc,
      (wm).member_code asc
    limit v_limit
    offset v_offset
  ) paged;

  return jsonb_build_object(
    'members', v_members,
    'totalCount', v_total_filtered,
    'counts', jsonb_build_object(
      'all', v_all_count,
      'active', v_active_count,
      'expiringSoon', v_expiring_soon_count,
      'expired', v_expired_count,
      'blocked', v_blocked_count
    )
  );
end;
$$;

revoke all on function public.rd_list_wallet_members(text, text, integer, integer) from public, anon;
grant execute on function public.rd_list_wallet_members(text, text, integer, integer) to authenticated, service_role;

create or replace function public.rd_get_wallet_expiry_queue(
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_reminder_days integer := 7;
  v_expiring_soon_count integer := 0;
  v_expired_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.rd_wallet_require_staff();

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  select
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer
  into
    v_expiring_soon_count,
    v_expired_count
  from (
    select public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
  ) counts_q;

  select coalesce(jsonb_agg(row_json order by urgency asc, expires_at asc nulls last, member_code asc), '[]'::jsonb)
  into v_items
  from (
    select
      case eff_status when 'EXPIRED' then 1 else 2 end as urgency,
      (wm).expires_at as expires_at,
      (wm).member_code as member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from (
      select
        wm,
        mw,
        public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
      from public.wallet_members wm
      join public.member_wallets mw on mw.member_id = wm.id
    ) sub
    where eff_status in ('EXPIRING_SOON', 'EXPIRED')
    order by
      urgency asc,
      (wm).expires_at asc nulls last,
      (wm).member_code asc
    limit v_limit
    offset v_offset
  ) ordered_q;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_expiring_soon_count + v_expired_count,
    'expiringSoonCount', v_expiring_soon_count,
    'expiredCount', v_expired_count
  );
end;
$$;

revoke all on function public.rd_get_wallet_expiry_queue(integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_expiry_queue(integer, integer) to authenticated, service_role;

create or replace function public.rd_register_wallet_member(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_full_name text;
  v_phone text;
  v_phone_digits text;
  v_email text;
  v_gamer_username text;
  v_avatar_url text;
  v_validity_months integer;
  v_idempotency_key text;
  v_reminder_days integer := 7;
  v_existing_member public.wallet_members%rowtype;
  v_existing_wallet public.member_wallets%rowtype;
  v_member_code text;
  v_card_last4 text;
  v_card_theme text;
  v_activated_at timestamptz;
  v_expires_at timestamptz;
  v_inserted_member public.wallet_members%rowtype;
  v_inserted_wallet public.member_wallets%rowtype;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload object is required.' using errcode = '22023';
  end if;

  v_idempotency_key := nullif(btrim(coalesce(p_payload->>'idempotencyKey', '')), '');
  if v_idempotency_key is not null and length(v_idempotency_key) > 128 then
    raise exception 'Invalid idempotencyKey length.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idempotency_key is not null then
    select *
    into v_existing_member
    from public.wallet_members wm
    where wm.idempotency_key = v_idempotency_key
    limit 1;

    if found then
      select *
      into v_existing_wallet
      from public.member_wallets mw
      where mw.member_id = v_existing_member.id
      limit 1;

      insert into public.wallet_member_audit (
        member_id,
        action_type,
        actor_uid,
        idempotency_key,
        metadata
      )
      values (
        v_existing_member.id,
        'IDEMPOTENT_REPLAY',
        v_actor_uid,
        v_idempotency_key,
        jsonb_build_object('operation', 'REGISTER')
      );

      return jsonb_build_object(
        'member', public.rd_wallet_member_row_to_json(v_existing_member, v_existing_wallet, v_reminder_days),
        'idempotentReplay', true
      );
    end if;
  end if;

  v_full_name := btrim(coalesce(p_payload->>'fullName', ''));
  if length(v_full_name) < 2 or length(v_full_name) > 120 then
    raise exception 'Full name must be between 2 and 120 characters.' using errcode = '22023';
  end if;

  v_phone := btrim(coalesce(p_payload->>'phone', ''));
  v_phone_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');
  if length(v_phone_digits) < 6 or length(v_phone_digits) > 15 then
    raise exception 'A valid mobile number (6 to 15 digits) is required.' using errcode = '22023';
  end if;

  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Please enter a valid email address or leave it blank.' using errcode = '22023';
  end if;

  v_gamer_username := nullif(btrim(coalesce(p_payload->>'gamerUsername', '')), '');
  if v_gamer_username is not null and (length(v_gamer_username) < 2 or length(v_gamer_username) > 64) then
    raise exception 'Gamer username must be between 2 and 64 characters.' using errcode = '22023';
  end if;

  v_avatar_url := nullif(btrim(coalesce(p_payload->>'avatarUrl', '')), '');
  if v_avatar_url is not null then
    if length(v_avatar_url) > 1024 or not (
      (v_avatar_url like '/%' and v_avatar_url not like '//%')
      or v_avatar_url ~* '^https?://'
    ) then
      raise exception 'Invalid avatar image URL.' using errcode = '22023';
    end if;
  end if;

  v_validity_months := coalesce((p_payload->>'validityMonths')::integer, 12);
  if v_validity_months not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  -- Authoritative server-generated Member ID (never uses client input)
  v_member_code := public.rd_wallet_allocate_member_code();
  v_card_last4 := lpad(right(regexp_replace(v_member_code, '[^0-9]', '', 'g'), 4), 4, '0');
  v_card_theme := public.rd_wallet_pick_next_card_theme();
  v_activated_at := now();
  v_expires_at := public.rd_wallet_add_calendar_months_ist(v_activated_at, v_validity_months);

  insert into public.wallet_members (
    member_code,
    card_last4,
    full_name,
    phone,
    email,
    gamer_username,
    avatar_url,
    card_theme,
    status,
    activated_at,
    expires_at,
    idempotency_key,
    created_by,
    updated_by
  )
  values (
    v_member_code,
    v_card_last4,
    v_full_name,
    v_phone_digits,
    v_email,
    v_gamer_username,
    v_avatar_url,
    v_card_theme,
    'ACTIVE',
    v_activated_at,
    v_expires_at,
    v_idempotency_key,
    v_actor_uid,
    v_actor_uid
  )
  returning * into v_inserted_member;

  insert into public.member_wallets (
    member_id,
    balance_inr,
    currency,
    is_active
  )
  values (
    v_inserted_member.id,
    0,
    'INR',
    true
  )
  returning * into v_inserted_wallet;

  insert into public.wallet_member_audit (
    member_id,
    action_type,
    actor_uid,
    idempotency_key,
    validity_months,
    previous_status,
    new_status,
    previous_expires_at,
    new_expires_at,
    metadata
  )
  values (
    v_inserted_member.id,
    'MEMBER_CREATED',
    v_actor_uid,
    v_idempotency_key,
    v_validity_months,
    null,
    'ACTIVE',
    null,
    v_expires_at,
    jsonb_build_object(
      'memberCode', v_member_code,
      'cardTheme', v_card_theme,
      'timezone', 'Asia/Kolkata'
    )
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_inserted_member, v_inserted_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_register_wallet_member(jsonb) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb) to authenticated, service_role;

create or replace function public.rd_reactivate_wallet_member(
  p_member_id text,
  p_validity_months integer,
  p_idempotency_key text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_member_id text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_idempotency_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_updated_member public.wallet_members%rowtype;
  v_anchor timestamptz;
  v_new_expires_at timestamptz;
  v_prev_effective text;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if v_member_id is null then
    raise exception 'Member ID is required for reactivation.' using errcode = '22023';
  end if;

  if p_validity_months not in (1, 3, 6, 12) then
    raise exception 'Reactivation duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idempotency_key is not null then
    if exists (
      select 1
      from public.wallet_member_audit wma
      where wma.action_type = 'MEMBER_REACTIVATED'
        and wma.idempotency_key = v_idempotency_key
    ) then
      select * into v_member from public.wallet_members where id = v_member_id limit 1;
      select * into v_wallet from public.member_wallets where member_id = v_member_id limit 1;
      if v_member.id is not null and v_wallet.id is not null then
        return jsonb_build_object(
          'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
          'idempotentReplay', true
        );
      end if;
    end if;
  end if;

  select *
  into v_member
  from public.wallet_members wm
  where wm.id = v_member_id
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  select *
  into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  for update;

  if v_member.status = 'BLOCKED' then
    raise exception 'Blocked member accounts cannot be reactivated from the expiry queue.'
      using errcode = '42501';
  end if;

  v_prev_effective := public.rd_wallet_effective_status(v_member.status, v_member.expires_at, v_reminder_days);

  v_anchor := case
    when v_member.status = 'ACTIVE' and v_member.expires_at is not null and v_member.expires_at > now()
      then v_member.expires_at
    else now()
  end;
  v_new_expires_at := public.rd_wallet_add_calendar_months_ist(v_anchor, p_validity_months);

  update public.wallet_members
  set status = 'ACTIVE',
      expires_at = v_new_expires_at,
      reactivated_at = now(),
      reactivated_by = v_actor_uid,
      updated_by = v_actor_uid,
      updated_at = now()
  where id = v_member.id
  returning * into v_updated_member;

  insert into public.wallet_member_audit (
    member_id,
    action_type,
    actor_uid,
    idempotency_key,
    validity_months,
    previous_status,
    new_status,
    previous_expires_at,
    new_expires_at,
    metadata
  )
  values (
    v_updated_member.id,
    'MEMBER_REACTIVATED',
    v_actor_uid,
    v_idempotency_key,
    p_validity_months,
    v_prev_effective,
    'ACTIVE',
    v_member.expires_at,
    v_new_expires_at,
    jsonb_build_object(
      'memberCode', v_updated_member.member_code,
      'reason', coalesce(v_reason, 'Staff membership reactivation'),
      'preservedBalanceInr', coalesce(v_wallet.balance_inr, 0),
      'timezone', 'Asia/Kolkata'
    )
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_updated_member, v_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_reactivate_wallet_member(text, integer, text, text) from public, anon;
grant execute on function public.rd_reactivate_wallet_member(text, integer, text, text) to authenticated, service_role;

-- ==============================================================================
-- 6. PostgREST Schema Cache Reload
-- ==============================================================================

notify pgrst, 'reload schema';

commit;
