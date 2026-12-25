-- ==============================================================================
-- RD TIME DASHBOARD — FORWARD-ONLY POS WALLET SEARCH & PAYMENT HARDENING
-- ==============================================================================
-- Migration: 20261224140000_rd_pos_wallet_search_and_payment_hardening.sql
-- Purpose:
--   1. Case-insensitive, wildcard-escaped, @-normalized gamer-tag and
--      digit-normalized phone search across public.wallet_members.
--   2. Dedicated authenticated staff RPC public.rd_search_wallet_members(...)
--      plus hardened public.rd_list_wallet_members(...) preserving exact
--      multi-card-per-phone isolation (internal UUID remains primary key).
--   3. Additive expression indexes for fast case-insensitive member lookup.
--   4. Forward-only payment_status widening ('PAID', 'PARTIALLY_PAID', 'UNPAID')
--      and idempotent verification of wallet payment constraints on
--      public.pos_bills and public.pos_bill_payments.
--
-- IMPORTANT:
--   - Forward-only additive migration. Never resets data or drops POS tables.
--   - Preserves public.is_rd_firebase_staff() via public.rd_wallet_require_staff().
--   - Least-privilege grants: authenticated + service_role only (no anon/public).
-- ==============================================================================

begin;

-- ------------------------------------------------------------------------------
-- 1. Pure Search Normalization Helpers
-- ------------------------------------------------------------------------------

create or replace function public.rd_wallet_escape_like(p_input text)
returns text
language sql
immutable
set search_path = public
as $$
  select replace(
    replace(
      replace(coalesce(p_input, ''), '\', '\\'),
      '%',
      '\%'
    ),
    '_',
    '\_'
  );
$$;

create or replace function public.rd_wallet_normalize_phone_digits(p_input text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_digits text := regexp_replace(coalesce(p_input, ''), '[^0-9]', '', 'g');
begin
  if length(v_digits) = 12 and left(v_digits, 2) = '91' then
    return substring(v_digits from 3);
  end if;
  return v_digits;
end;
$$;

create or replace function public.rd_wallet_normalize_gamer_tag(p_input text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(ltrim(btrim(coalesce(p_input, '')), '@'));
$$;

revoke all on function public.rd_wallet_escape_like(text) from public, anon;
grant execute on function public.rd_wallet_escape_like(text) to authenticated, service_role;

revoke all on function public.rd_wallet_normalize_phone_digits(text) from public, anon;
grant execute on function public.rd_wallet_normalize_phone_digits(text) to authenticated, service_role;

revoke all on function public.rd_wallet_normalize_gamer_tag(text) from public, anon;
grant execute on function public.rd_wallet_normalize_gamer_tag(text) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Expression Indexes for Fast Case-Insensitive Member Search
-- ------------------------------------------------------------------------------

create index if not exists wallet_members_full_name_lower_idx
  on public.wallet_members (lower(full_name));

create index if not exists wallet_members_member_code_lower_idx
  on public.wallet_members (lower(member_code));

create index if not exists wallet_members_gamer_username_norm_idx
  on public.wallet_members (public.rd_wallet_normalize_gamer_tag(gamer_username));

create index if not exists wallet_members_phone_digits_idx
  on public.wallet_members (public.rd_wallet_normalize_phone_digits(phone));

create index if not exists pos_bill_payments_bill_method_idx
  on public.pos_bill_payments (bill_id, method, recorded_at asc);

-- ------------------------------------------------------------------------------
-- 3. Hardened Case-Insensitive Member Listing & Search RPCs
-- ------------------------------------------------------------------------------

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
  v_search_raw text := nullif(btrim(coalesce(p_search, '')), '');
  v_search_lower text := case when v_search_raw is null then null else lower(v_search_raw) end;
  v_search_like text := case
    when v_search_raw is null then null
    else '%' || public.rd_wallet_escape_like(v_search_lower) || '%'
  end;
  v_search_prefix_like text := case
    when v_search_raw is null then null
    else public.rd_wallet_escape_like(v_search_lower) || '%'
  end;
  v_gamer_norm text := case
    when v_search_raw is null then null
    else nullif(public.rd_wallet_normalize_gamer_tag(v_search_raw), '')
  end;
  v_gamer_like text := case
    when v_gamer_norm is null then null
    else '%' || public.rd_wallet_escape_like(v_gamer_norm) || '%'
  end;
  v_phone_digits text := case
    when v_search_raw is null then null
    else public.rd_wallet_normalize_phone_digits(v_search_raw)
  end;
  v_phone_like text := case
    when v_phone_digits is not null and length(v_phone_digits) >= 3
      then '%' || public.rd_wallet_escape_like(v_phone_digits) || '%'
    else null
  end;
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
  v_archived_count integer := 0;
  v_members jsonb := '[]'::jsonb;
begin
  perform public.rd_wallet_require_staff();

  if v_status not in ('ALL', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'BLOCKED', 'ARCHIVED') then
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
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (where eff_status = 'ARCHIVED')::integer
  into
    v_all_count,
    v_active_count,
    v_expiring_soon_count,
    v_expired_count,
    v_blocked_count,
    v_archived_count
  from enriched;

  with filtered as (
    select
      wm,
      mw,
      public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status,
      case
        when v_search_raw is null then 10
        when lower(wm.member_code) = v_search_lower then 0
        when v_gamer_norm is not null
          and wm.gamer_username is not null
          and public.rd_wallet_normalize_gamer_tag(wm.gamer_username) = v_gamer_norm then 1
        when v_phone_digits is not null
          and length(v_phone_digits) >= 7
          and public.rd_wallet_normalize_phone_digits(wm.phone) = v_phone_digits then 2
        when lower(wm.member_code) like v_search_prefix_like escape '\' then 3
        when lower(wm.full_name) like v_search_prefix_like escape '\' then 4
        when v_gamer_norm is not null
          and wm.gamer_username is not null
          and public.rd_wallet_normalize_gamer_tag(wm.gamer_username) like (public.rd_wallet_escape_like(v_gamer_norm) || '%') escape '\' then 5
        else 6
      end as match_rank
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    where (
      v_search_raw is null
      or lower(wm.full_name) like v_search_like escape '\'
      or lower(wm.member_code) like v_search_like escape '\'
      or (
        v_gamer_like is not null
        and wm.gamer_username is not null
        and public.rd_wallet_normalize_gamer_tag(wm.gamer_username) like v_gamer_like escape '\'
      )
      or (
        v_phone_like is not null
        and public.rd_wallet_normalize_phone_digits(wm.phone) like v_phone_like escape '\'
      )
      or lower(coalesce(wm.email, '')) like v_search_like escape '\'
    )
    and (
      v_status = 'ALL'
      or (v_status = 'ACTIVE' and public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) in ('ACTIVE', 'EXPIRING_SOON'))
      or public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = v_status
    )
  )
  select
    count(*)::integer,
    coalesce((
      select jsonb_agg(row_json order by match_rank asc, sort_status asc, updated_at desc, member_code asc)
      from (
        select
          f.match_rank,
          case f.eff_status
            when 'ACTIVE' then 1
            when 'EXPIRING_SOON' then 2
            when 'EXPIRED' then 3
            when 'BLOCKED' then 4
            else 5
          end as sort_status,
          (f.wm).updated_at as updated_at,
          (f.wm).member_code as member_code,
          public.rd_wallet_member_row_to_json(f.wm, f.mw, v_reminder_days) as row_json
        from filtered f
        order by
          f.match_rank asc,
          sort_status asc,
          (f.wm).updated_at desc,
          (f.wm).member_code asc
        limit v_limit
        offset v_offset
      ) paged
    ), '[]'::jsonb)
  into v_total_filtered, v_members
  from filtered;

  return jsonb_build_object(
    'members', v_members,
    'totalCount', v_total_filtered,
    'counts', jsonb_build_object(
      'all', v_all_count,
      'active', v_active_count,
      'expiringSoon', v_expiring_soon_count,
      'expired', v_expired_count,
      'blocked', v_blocked_count,
      'archived', v_archived_count
    )
  );
end;
$$;

revoke all on function public.rd_list_wallet_members(text, text, integer, integer) from public, anon;
grant execute on function public.rd_list_wallet_members(text, text, integer, integer) to authenticated, service_role;

create or replace function public.rd_search_wallet_members(
  p_search text default null,
  p_status text default 'ALL',
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.rd_list_wallet_members(p_search, p_status, p_limit, p_offset);
$$;

revoke all on function public.rd_search_wallet_members(text, text, integer, integer) from public, anon;
grant execute on function public.rd_search_wallet_members(text, text, integer, integer) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. Forward-Only POS Payment Schema Verification & Status Widening
-- ------------------------------------------------------------------------------

alter table public.pos_bills
  add column if not exists wallet_paid_total_inr integer not null default 0 check (wallet_paid_total_inr >= 0);

do $$
declare
  v_con record;
begin
  -- Widen narrow payment_status = 'PAID' check if still present from legacy schema
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.pos_bills'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%payment_status%'
      and pg_get_constraintdef(oid) not like '%PARTIALLY_PAID%'
  loop
    execute format('alter table public.pos_bills drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.pos_bills
  drop constraint if exists pos_bills_payment_status_wallet_check;
alter table public.pos_bills
  add constraint pos_bills_payment_status_wallet_check
  check (payment_status in ('PAID', 'PARTIALLY_PAID', 'UNPAID'));

alter table public.pos_bills
  drop constraint if exists pos_bills_payment_mode_wallet_check;
alter table public.pos_bills
  add constraint pos_bills_payment_mode_wallet_check
  check (payment_mode in ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI', 'FULL_WALLET', 'PARTIAL_WALLET'));

alter table public.pos_bills
  drop constraint if exists pos_bills_total_received_wallet_sum_check;
alter table public.pos_bills
  add constraint pos_bills_total_received_wallet_sum_check
  check (total_received_inr = cash_paid_total_inr + upi_paid_total_inr + wallet_paid_total_inr);

alter table public.pos_bill_payments
  drop constraint if exists pos_bill_payments_method_wallet_check;
alter table public.pos_bill_payments
  add constraint pos_bill_payments_method_wallet_check
  check (method in ('CASH', 'UPI', 'WALLET'));

commit;
