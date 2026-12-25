-- ==============================================================================
-- Migration: 20261224120000_rd_digital_wallet_pending_flows.sql
-- RD TIME DASHBOARD — DIGITAL WALLET DEDUCT, SPLIT TOP-UP, PROFILE EDIT,
-- 2-CALENDAR-MONTH IST GRACE & ARCHIVED LIFECYCLE, AND LINKED BILLS/TRANSACTIONS
--
-- Forward-only, idempotent additive migration preserving all prior migrations.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Expand Status, Transaction & Audit Check Constraints Safely
-- ==============================================================================

do $$
declare
  v_con record;
begin
  -- Expand wallet_members.status to support ACTIVE, EXPIRED, BLOCKED, ARCHIVED
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.wallet_members'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%ACTIVE%'
      and pg_get_constraintdef(oid) like '%BLOCKED%'
      and pg_get_constraintdef(oid) not like '%ARCHIVED%'
  loop
    execute format('alter table public.wallet_members drop constraint %I', v_con.conname);
  end loop;

  -- Expand wallet_transactions.tx_type to support TOPUP_SPLIT
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.wallet_transactions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%TOPUP_CASH%'
      and pg_get_constraintdef(oid) not like '%TOPUP_SPLIT%'
  loop
    execute format('alter table public.wallet_transactions drop constraint %I', v_con.conname);
  end loop;

  -- Expand wallet_transactions.payment_method to support SPLIT
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.wallet_transactions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%ADJUSTMENT%'
      and pg_get_constraintdef(oid) not like '%SPLIT%'
  loop
    execute format('alter table public.wallet_transactions drop constraint %I', v_con.conname);
  end loop;

  -- Expand wallet_member_audit.action_type to support MEMBER_PROFILE_UPDATED & CARD_REPLACED
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.wallet_member_audit'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%MEMBER_CREATED%'
      and pg_get_constraintdef(oid) not like '%CARD_REPLACED%'
  loop
    execute format('alter table public.wallet_member_audit drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.wallet_members
  drop constraint if exists wallet_members_status_lifecycle_check;
alter table public.wallet_members
  add constraint wallet_members_status_lifecycle_check
  check (status in ('ACTIVE', 'EXPIRED', 'BLOCKED', 'ARCHIVED'));

alter table public.wallet_transactions
  drop constraint if exists wallet_transactions_tx_type_extended_check;
alter table public.wallet_transactions
  add constraint wallet_transactions_tx_type_extended_check
  check (
    tx_type in (
      'TOPUP_CASH',
      'TOPUP_UPI',
      'TOPUP_SPLIT',
      'SESSION_FIXED_DEBIT',
      'SESSION_OPEN_DEBIT',
      'BOOKING_DEBIT',
      'POS_BILL_DEBIT',
      'REFUND_CREDIT',
      'ADJUSTMENT_CREDIT',
      'ADJUSTMENT_DEBIT'
    )
  );

alter table public.wallet_transactions
  drop constraint if exists wallet_transactions_payment_method_extended_check;
alter table public.wallet_transactions
  add constraint wallet_transactions_payment_method_extended_check
  check (
    payment_method is null
    or payment_method in ('CASH', 'UPI', 'SPLIT', 'WALLET', 'SYSTEM', 'ADJUSTMENT')
  );

alter table public.wallet_member_audit
  drop constraint if exists wallet_member_audit_action_type_extended_check;
alter table public.wallet_member_audit
  add constraint wallet_member_audit_action_type_extended_check
  check (
    action_type in (
      'MEMBER_CREATED',
      'MEMBER_REACTIVATED',
      'MEMBER_STATUS_CHANGED',
      'MEMBER_AVATAR_UPDATED',
      'MEMBER_PROFILE_UPDATED',
      'CARD_REPLACED',
      'IDEMPOTENT_REPLAY'
    )
  );

-- ==============================================================================
-- 2. Labels, 2-Calendar-Month IST Grace Window & Canonical Member JSON
-- ==============================================================================

create or replace function public.rd_wallet_tx_default_label(p_tx_type text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_tx_type
    when 'TOPUP_CASH' then 'Cash Top-Up'
    when 'TOPUP_UPI' then 'UPI Top-Up'
    when 'TOPUP_SPLIT' then 'Cash + UPI Top-Up'
    when 'SESSION_FIXED_DEBIT' then 'Fixed Session'
    when 'SESSION_OPEN_DEBIT' then 'Open Timer'
    when 'BOOKING_DEBIT' then 'Advance Booking'
    when 'POS_BILL_DEBIT' then 'POS Counter'
    when 'REFUND_CREDIT' then 'Refund / Reversal'
    when 'ADJUSTMENT_CREDIT' then 'Wallet Adjustment'
    when 'ADJUSTMENT_DEBIT' then 'Wallet Adjustment'
    else 'Wallet Entry'
  end;
$$;

revoke all on function public.rd_wallet_tx_default_label(text) from public, anon, authenticated;
grant execute on function public.rd_wallet_tx_default_label(text) to service_role;

create or replace function public.rd_wallet_grace_ends_at_ist(p_expires_at timestamptz)
returns timestamptz
language sql
immutable
set search_path = public
as $$
  select case
    when p_expires_at is null then null
    else ((p_expires_at at time zone 'Asia/Kolkata') + interval '2 months') at time zone 'Asia/Kolkata'
  end;
$$;

revoke all on function public.rd_wallet_grace_ends_at_ist(timestamptz) from public, anon, authenticated;
grant execute on function public.rd_wallet_grace_ends_at_ist(timestamptz) to service_role;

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
    when p_status = 'ARCHIVED' then 'ARCHIVED'
    when p_expires_at is not null and now() > public.rd_wallet_grace_ends_at_ist(p_expires_at) then 'ARCHIVED'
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
language plpgsql
stable
set search_path = public
as $$
declare
  v_eff_status text := public.rd_wallet_effective_status(p_wm.status, p_wm.expires_at, p_reminder_days);
  v_grace_end timestamptz := public.rd_wallet_grace_ends_at_ist(p_wm.expires_at);
  v_in_grace boolean := (v_eff_status = 'EXPIRED' and v_grace_end is not null and now() <= v_grace_end);
begin
  return jsonb_build_object(
    'id', p_wm.id,
    'customerId', p_wm.customer_id::text,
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
    'status', v_eff_status,
    'storedStatus', p_wm.status,
    'balanceInr', coalesce(p_mw.balance_inr, 0),
    'activatedAtIso', p_wm.activated_at,
    'expiresAtIso', p_wm.expires_at,
    'graceEndsAtIso', v_grace_end,
    'inGracePeriod', v_in_grace,
    'isArchived', (v_eff_status = 'ARCHIVED'),
    'isActiveWallet', coalesce(p_mw.is_active, true),
    'sharedPhoneCardCount', coalesce((
      select count(*)::integer
      from public.wallet_members sibling
      where nullif(regexp_replace(coalesce(p_wm.phone, ''), '[^0-9]', '', 'g'), '') is not null
        and regexp_replace(coalesce(sibling.phone, ''), '[^0-9]', '', 'g')
          = regexp_replace(coalesce(p_wm.phone, ''), '[^0-9]', '', 'g')
    ), 1),
    'updatedAtIso', greatest(p_wm.updated_at, coalesce(p_mw.updated_at, p_wm.updated_at))
  );
end;
$$;

revoke all on function public.rd_wallet_member_row_to_json(public.wallet_members, public.member_wallets, integer) from public, anon, authenticated;
grant execute on function public.rd_wallet_member_row_to_json(public.wallet_members, public.member_wallets, integer) to service_role;

-- ==============================================================================
-- 3. Updated Overview, Directory List & Expiry Queue With Archived Lifecycle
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
  v_archived_count integer := 0;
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
    coalesce(sum(case when mw.is_active = true and wm.status in ('ACTIVE', 'EXPIRED') and public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) <> 'ARCHIVED' then mw.balance_inr else 0 end), 0)::bigint,
    count(*) filter (where mw.is_active = true and wm.status in ('ACTIVE', 'EXPIRED') and public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) <> 'ARCHIVED')::integer,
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
    )::integer,
    count(*) filter (
      where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'ARCHIVED'
    )::integer
  into
    v_pool_inr,
    v_eligible_wallet_count,
    v_registered_count,
    v_active_count,
    v_expiring_soon_count,
    v_expired_count,
    v_blocked_count,
    v_archived_count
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
        when 'BLOCKED' then 4
        else 5
      end as sort_status,
      wm.updated_at,
      wm.member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    order by
      sort_status asc,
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
      'blockedMemberCount', v_blocked_count,
      'archivedMemberCount', v_archived_count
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
        when 'BLOCKED' then 4
        else 5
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
      'blocked', v_blocked_count,
      'archived', v_archived_count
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
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_expiring_soon_count integer := 0;
  v_expired_count integer := 0;
  v_today_count integer := 0;
  v_next7d_count integer := 0;
  v_blocked_count integer := 0;
  v_archived_count integer := 0;
  v_renewed_count integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_archived_items jsonb := '[]'::jsonb;
  v_renewed_items jsonb := '[]'::jsonb;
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
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (
      where eff_status in ('ACTIVE', 'EXPIRING_SOON', 'EXPIRED')
        and (expires_at at time zone 'Asia/Kolkata')::date = v_today_ist
    )::integer,
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (where eff_status = 'ARCHIVED')::integer,
    count(*) filter (
      where eff_status = 'ACTIVE'
        and reactivated_at is not null
        and reactivated_at >= now() - interval '30 days'
    )::integer
  into
    v_expiring_soon_count,
    v_expired_count,
    v_today_count,
    v_next7d_count,
    v_blocked_count,
    v_archived_count,
    v_renewed_count
  from (
    select
      wm.expires_at,
      wm.reactivated_at,
      public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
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

  select coalesce(jsonb_agg(row_json order by expires_at desc nulls last, member_code asc), '[]'::jsonb)
  into v_archived_items
  from (
    select
      (wm).expires_at as expires_at,
      (wm).member_code as member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'ARCHIVED'
    order by wm.expires_at desc nulls last, wm.member_code asc
    limit 50
  ) arch_q;

  select coalesce(jsonb_agg(row_json order by reactivated_at desc nulls last, member_code asc), '[]'::jsonb)
  into v_renewed_items
  from (
    select
      (wm).reactivated_at as reactivated_at,
      (wm).member_code as member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'ACTIVE'
      and wm.reactivated_at is not null
      and wm.reactivated_at >= now() - interval '30 days'
    order by wm.reactivated_at desc nulls last, wm.member_code asc
    limit 20
  ) renewed_q;

  return jsonb_build_object(
    'items', v_items,
    'renewedItems', v_renewed_items,
    'archivedItems', v_archived_items,
    'totalCount', v_expiring_soon_count + v_expired_count,
    'expiringSoonCount', v_expiring_soon_count,
    'expiredCount', v_expired_count,
    'todayCount', v_today_count,
    'next7dCount', v_next7d_count,
    'blockedCount', v_blocked_count,
    'archivedCount', v_archived_count,
    'renewedCount', v_renewed_count
  );
end;
$$;

revoke all on function public.rd_get_wallet_expiry_queue(integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_expiry_queue(integer, integer) to authenticated, service_role;

-- ==============================================================================
-- 4. Atomic Split Cash + UPI Top-Up, Wallet Deduct, Profile Edit & Status RPCs
-- ==============================================================================

create or replace function public.rd_topup_wallet_member_split(
  p_member_id text,
  p_amount_inr integer,
  p_payment_method text,
  p_cash_amount_inr integer default null,
  p_upi_amount_inr integer default null,
  p_idempotency_key text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_member_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_method text := upper(btrim(coalesce(p_payment_method, 'CASH')));
  v_cash integer := coalesce(p_cash_amount_inr, 0);
  v_upi integer := coalesce(p_upi_amount_inr, 0);
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_existing_tx public.wallet_transactions%rowtype;
  v_inserted_tx public.wallet_transactions%rowtype;
  v_new_balance integer;
  v_tx_type text;
  v_eff_status text;
  v_label text;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if v_member_lookup is null then
    raise exception 'Member ID is required for wallet top-up.' using errcode = '22023';
  end if;

  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Top-up amount must be a whole INR amount between ₹1 and ₹50,000.' using errcode = '22023';
  end if;

  if v_method not in ('CASH', 'UPI', 'SPLIT') then
    raise exception 'Wallet top-up payment method must be CASH, UPI, or SPLIT.' using errcode = '22023';
  end if;

  if v_method = 'SPLIT' then
    if v_cash <= 0 or v_upi <= 0 or (v_cash + v_upi) <> p_amount_inr then
      raise exception 'Split top-up requires positive Cash and UPI amounts summing to the top-up total.' using errcode = '22023';
    end if;
    v_tx_type := 'TOPUP_SPLIT';
    v_label := coalesce(v_notes, format('Cash ₹%s + UPI ₹%s Top-Up', v_cash, v_upi));
  elsif v_method = 'UPI' then
    v_cash := 0;
    v_upi := p_amount_inr;
    v_tx_type := 'TOPUP_UPI';
    v_label := coalesce(v_notes, 'UPI Wallet Top-Up');
  else
    v_cash := p_amount_inr;
    v_upi := 0;
    v_tx_type := 'TOPUP_CASH';
    v_label := coalesce(v_notes, 'Cash Wallet Top-Up');
  end if;

  if v_idem is not null and length(v_idem) > 128 then
    raise exception 'Invalid idempotency key length.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idem is not null then
    select * into v_existing_tx
    from public.wallet_transactions wt
    where wt.idempotency_key = v_idem
    limit 1;

    if found then
      select * into v_member from public.wallet_members where id = v_existing_tx.member_id;
      select * into v_wallet from public.member_wallets where id = v_existing_tx.wallet_id;

      return jsonb_build_object(
        'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
        'transaction', jsonb_build_object(
          'id', v_existing_tx.id,
          'memberId', v_member.id,
          'memberName', v_member.full_name,
          'memberCode', v_member.member_code,
          'memberAvatarUrl', v_member.avatar_url,
          'direction', v_existing_tx.direction,
          'txType', v_existing_tx.tx_type,
          'txLabel', coalesce(nullif(btrim(v_existing_tx.reference_label), ''), public.rd_wallet_tx_default_label(v_existing_tx.tx_type)),
          'status', v_existing_tx.status,
          'amountInr', v_existing_tx.amount_inr,
          'previousBalanceInr', v_existing_tx.previous_balance_inr,
          'balanceAfterInr', v_existing_tx.balance_after_inr,
          'paymentMethod', v_existing_tx.payment_method,
          'referenceType', v_existing_tx.reference_type,
          'referenceId', v_existing_tx.reference_id,
          'referenceLabel', v_existing_tx.reference_label,
          'occurredAtIso', v_existing_tx.occurred_at
        ),
        'idempotentReplay', true
      );
    end if;
  end if;

  select * into v_member
  from public.wallet_members wm
  where wm.id = v_member_lookup
     or upper(wm.member_code) = upper(v_member_lookup)
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  v_eff_status := public.rd_wallet_effective_status(v_member.status, v_member.expires_at, v_reminder_days);
  if v_eff_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Blocked or archived member wallets cannot accept top-ups.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  for update;

  if not found or not v_wallet.is_active then
    raise exception 'Member wallet account is inactive or unavailable.' using errcode = 'P0002';
  end if;

  v_new_balance := v_wallet.balance_inr + p_amount_inr;

  update public.member_wallets
  set balance_inr = v_new_balance,
      version = version + 1,
      updated_at = now()
  where id = v_wallet.id
  returning * into v_wallet;

  update public.wallet_members
  set updated_by = v_actor_uid,
      updated_at = now()
  where id = v_member.id
  returning * into v_member;

  insert into public.wallet_transactions (
    member_id, wallet_id, direction, tx_type, status,
    amount_inr, previous_balance_inr, balance_after_inr,
    payment_method, reference_type, reference_id, reference_label,
    staff_actor_uid, notes, idempotency_key, occurred_at
  ) values (
    v_member.id,
    v_wallet.id,
    'CREDIT',
    v_tx_type,
    'COMPLETED',
    p_amount_inr,
    v_wallet.balance_inr - p_amount_inr,
    v_new_balance,
    v_method,
    'WALLET_TOPUP',
    v_member.id,
    v_label,
    v_actor_uid,
    coalesce(v_notes, format('Counter recharge Cash ₹%s + UPI ₹%s', v_cash, v_upi)),
    v_idem,
    now()
  )
  returning * into v_inserted_tx;

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
    'transaction', jsonb_build_object(
      'id', v_inserted_tx.id,
      'memberId', v_member.id,
      'memberName', v_member.full_name,
      'memberCode', v_member.member_code,
      'memberAvatarUrl', v_member.avatar_url,
      'direction', v_inserted_tx.direction,
      'txType', v_inserted_tx.tx_type,
      'txLabel', coalesce(nullif(btrim(v_inserted_tx.reference_label), ''), public.rd_wallet_tx_default_label(v_inserted_tx.tx_type)),
      'status', v_inserted_tx.status,
      'amountInr', v_inserted_tx.amount_inr,
      'previousBalanceInr', v_inserted_tx.previous_balance_inr,
      'balanceAfterInr', v_inserted_tx.balance_after_inr,
      'paymentMethod', v_inserted_tx.payment_method,
      'referenceType', v_inserted_tx.reference_type,
      'referenceId', v_inserted_tx.reference_id,
      'referenceLabel', v_inserted_tx.reference_label,
      'occurredAtIso', v_inserted_tx.occurred_at
    ),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_topup_wallet_member_split(text, integer, text, integer, integer, text, text) from public, anon;
grant execute on function public.rd_topup_wallet_member_split(text, integer, text, integer, integer, text, text) to authenticated, service_role;

create or replace function public.rd_deduct_wallet_member(
  p_member_id text,
  p_amount_inr integer,
  p_reason text default 'POS_BILL',
  p_bill_total_inr integer default null,
  p_idempotency_key text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_member_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_reason text := upper(btrim(coalesce(p_reason, 'POS_BILL')));
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_existing_tx public.wallet_transactions%rowtype;
  v_inserted_tx public.wallet_transactions%rowtype;
  v_new_balance integer;
  v_tx_type text;
  v_ref_type text;
  v_eff_status text;
  v_label text;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if v_member_lookup is null then
    raise exception 'Member ID is required for wallet deduction.' using errcode = '22023';
  end if;

  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Deduction amount must be a whole INR amount between ₹1 and ₹50,000.' using errcode = '22023';
  end if;

  if v_reason not in ('SESSION', 'POS_BILL', 'FOOD_ORDER') then
    raise exception 'Deduction reason must be SESSION, POS_BILL, or FOOD_ORDER.' using errcode = '22023';
  end if;

  if p_bill_total_inr is not null and p_bill_total_inr < p_amount_inr then
    raise exception 'Wallet deduction cannot exceed total charge.' using errcode = '22023';
  end if;

  if v_idem is not null and length(v_idem) > 128 then
    raise exception 'Invalid idempotency key length.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idem is not null then
    select * into v_existing_tx
    from public.wallet_transactions wt
    where wt.idempotency_key = v_idem
    limit 1;

    if found then
      select * into v_member from public.wallet_members where id = v_existing_tx.member_id;
      select * into v_wallet from public.member_wallets where id = v_existing_tx.wallet_id;

      return jsonb_build_object(
        'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
        'transaction', jsonb_build_object(
          'id', v_existing_tx.id,
          'memberId', v_member.id,
          'memberName', v_member.full_name,
          'memberCode', v_member.member_code,
          'memberAvatarUrl', v_member.avatar_url,
          'direction', v_existing_tx.direction,
          'txType', v_existing_tx.tx_type,
          'txLabel', coalesce(nullif(btrim(v_existing_tx.reference_label), ''), public.rd_wallet_tx_default_label(v_existing_tx.tx_type)),
          'status', v_existing_tx.status,
          'amountInr', v_existing_tx.amount_inr,
          'previousBalanceInr', v_existing_tx.previous_balance_inr,
          'balanceAfterInr', v_existing_tx.balance_after_inr,
          'paymentMethod', v_existing_tx.payment_method,
          'referenceType', v_existing_tx.reference_type,
          'referenceId', v_existing_tx.reference_id,
          'referenceLabel', v_existing_tx.reference_label,
          'occurredAtIso', v_existing_tx.occurred_at
        ),
        'idempotentReplay', true
      );
    end if;
  end if;

  select * into v_member
  from public.wallet_members wm
  where wm.id = v_member_lookup
     or upper(wm.member_code) = upper(v_member_lookup)
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  v_eff_status := public.rd_wallet_effective_status(v_member.status, v_member.expires_at, v_reminder_days);
  if v_eff_status in ('BLOCKED', 'EXPIRED', 'ARCHIVED') then
    raise exception 'Inactive, expired, blocked, or archived member passes cannot deduct wallet funds.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  for update;

  if not found or not v_wallet.is_active then
    raise exception 'Member wallet account is inactive or unavailable.' using errcode = 'P0002';
  end if;

  if v_wallet.balance_inr < p_amount_inr then
    raise exception 'Insufficient wallet balance (available ₹%, requested ₹%). Wallet balance cannot go negative.',
      v_wallet.balance_inr, p_amount_inr using errcode = '22023';
  end if;

  v_new_balance := v_wallet.balance_inr - p_amount_inr;
  v_tx_type := case v_reason
    when 'SESSION' then 'SESSION_FIXED_DEBIT'
    else 'POS_BILL_DEBIT'
  end;
  v_ref_type := case v_reason
    when 'SESSION' then 'SESSION'
    when 'FOOD_ORDER' then 'FOOD_ORDER'
    else 'POS_BILL'
  end;
  v_label := coalesce(v_notes, case v_reason
    when 'SESSION' then 'Gaming Session Charge'
    when 'FOOD_ORDER' then 'Food & Drinks Order'
    else 'POS Counter Charge'
  end);

  update public.member_wallets
  set balance_inr = v_new_balance,
      version = version + 1,
      updated_at = now()
  where id = v_wallet.id
  returning * into v_wallet;

  update public.wallet_members
  set updated_by = v_actor_uid,
      updated_at = now()
  where id = v_member.id
  returning * into v_member;

  insert into public.wallet_transactions (
    member_id, wallet_id, direction, tx_type, status,
    amount_inr, previous_balance_inr, balance_after_inr,
    payment_method, reference_type, reference_id, reference_label,
    staff_actor_uid, notes, idempotency_key, occurred_at
  ) values (
    v_member.id,
    v_wallet.id,
    'DEBIT',
    v_tx_type,
    'COMPLETED',
    p_amount_inr,
    v_wallet.balance_inr + p_amount_inr,
    v_new_balance,
    'WALLET',
    v_ref_type,
    v_member.id,
    v_label,
    v_actor_uid,
    v_label,
    v_idem,
    now()
  )
  returning * into v_inserted_tx;

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
    'transaction', jsonb_build_object(
      'id', v_inserted_tx.id,
      'memberId', v_member.id,
      'memberName', v_member.full_name,
      'memberCode', v_member.member_code,
      'memberAvatarUrl', v_member.avatar_url,
      'direction', v_inserted_tx.direction,
      'txType', v_inserted_tx.tx_type,
      'txLabel', coalesce(nullif(btrim(v_inserted_tx.reference_label), ''), public.rd_wallet_tx_default_label(v_inserted_tx.tx_type)),
      'status', v_inserted_tx.status,
      'amountInr', v_inserted_tx.amount_inr,
      'previousBalanceInr', v_inserted_tx.previous_balance_inr,
      'balanceAfterInr', v_inserted_tx.balance_after_inr,
      'paymentMethod', v_inserted_tx.payment_method,
      'referenceType', v_inserted_tx.reference_type,
      'referenceId', v_inserted_tx.reference_id,
      'referenceLabel', v_inserted_tx.reference_label,
      'occurredAtIso', v_inserted_tx.occurred_at
    ),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_deduct_wallet_member(text, integer, text, integer, text, text) from public, anon;
grant execute on function public.rd_deduct_wallet_member(text, integer, text, integer, text, text) to authenticated, service_role;

create or replace function public.rd_update_wallet_member_profile(
  p_member_id text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_member_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_full_name text;
  v_phone text;
  v_phone_digits text;
  v_email text;
  v_gamer_username text;
  v_avatar_url text;
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_updated public.wallet_members%rowtype;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if v_member_lookup is null then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Profile update payload object is required.' using errcode = '22023';
  end if;

  v_full_name := btrim(coalesce(p_payload->>'fullName', ''));
  if length(v_full_name) < 2 or length(v_full_name) > 120 then
    raise exception 'Full name must be between 2 and 120 characters.' using errcode = '22023';
  end if;

  v_phone := btrim(coalesce(p_payload->>'phone', ''));
  v_phone_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');
  if length(v_phone_digits) < 10 or length(v_phone_digits) > 15 then
    raise exception 'A valid mobile number (10 to 15 digits) is required.' using errcode = '22023';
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
  if v_avatar_url is not null and not public.rd_wallet_is_valid_avatar_ref(v_avatar_url) then
    raise exception 'Invalid avatar image reference.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members wm
  where wm.id = v_member_lookup
     or upper(wm.member_code) = upper(v_member_lookup)
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  limit 1;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  update public.wallet_members
  set full_name = v_full_name,
      phone = v_phone_digits,
      email = v_email,
      gamer_username = v_gamer_username,
      avatar_url = case when p_payload ? 'avatarUrl' then v_avatar_url else avatar_url end,
      updated_by = v_actor_uid,
      updated_at = now()
  where id = v_member.id
  returning * into v_updated;

  insert into public.wallet_member_audit (
    member_id, action_type, actor_uid, previous_status, new_status, metadata
  ) values (
    v_updated.id,
    'MEMBER_PROFILE_UPDATED',
    v_actor_uid,
    v_member.status,
    v_updated.status,
    jsonb_build_object('reason', 'Staff edited member details')
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_updated, v_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_update_wallet_member_profile(text, jsonb) from public, anon;
grant execute on function public.rd_update_wallet_member_profile(text, jsonb) to authenticated, service_role;

create or replace function public.rd_update_wallet_member_status(
  p_member_id text,
  p_action text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_member_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_action text := upper(btrim(coalesce(p_action, '')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_updated public.wallet_members%rowtype;
  v_next_status text;
  v_next_last4 text;
  v_audit_action text := 'MEMBER_STATUS_CHANGED';
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if v_member_lookup is null then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  if v_action not in ('BLOCK', 'RESTORE', 'DEACTIVATE', 'ARCHIVE', 'REPLACE_CARD') then
    raise exception 'Unsupported status action.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members wm
  where wm.id = v_member_lookup
     or upper(wm.member_code) = upper(v_member_lookup)
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  limit 1;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_action = 'BLOCK' then
    v_next_status := 'BLOCKED';
    update public.wallet_members
    set status = v_next_status,
        updated_by = v_actor_uid,
        updated_at = now()
    where id = v_member.id
    returning * into v_updated;
  elsif v_action = 'RESTORE' then
    v_next_status := case
      when v_member.expires_at is not null and v_member.expires_at <= now() then 'EXPIRED'
      else 'ACTIVE'
    end;
    update public.wallet_members
    set status = v_next_status,
        updated_by = v_actor_uid,
        updated_at = now()
    where id = v_member.id
    returning * into v_updated;
  elsif v_action = 'DEACTIVATE' then
    v_next_status := 'EXPIRED';
    update public.wallet_members
    set status = v_next_status,
        expires_at = least(coalesce(expires_at, now()), now()),
        updated_by = v_actor_uid,
        updated_at = now()
    where id = v_member.id
    returning * into v_updated;
  elsif v_action = 'ARCHIVE' then
    v_next_status := 'ARCHIVED';
    update public.wallet_members
    set status = v_next_status,
        updated_by = v_actor_uid,
        updated_at = now()
    where id = v_member.id
    returning * into v_updated;
  else
    -- REPLACE_CARD rotates physical card last4 digits while preserving member_code and INR balance
    v_audit_action := 'CARD_REPLACED';
    v_next_last4 := lpad((floor(random() * 9000 + 1000))::integer::text, 4, '0');
    update public.wallet_members
    set card_last4 = v_next_last4,
        updated_by = v_actor_uid,
        updated_at = now()
    where id = v_member.id
    returning * into v_updated;
  end if;

  insert into public.wallet_member_audit (
    member_id, action_type, actor_uid, previous_status, new_status, metadata
  ) values (
    v_updated.id,
    v_audit_action,
    v_actor_uid,
    v_member.status,
    v_updated.status,
    jsonb_build_object('reason', coalesce(v_reason, 'Staff action: ' || v_action))
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_updated, v_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_update_wallet_member_status(text, text, text) from public, anon;
grant execute on function public.rd_update_wallet_member_status(text, text, text) to authenticated, service_role;

-- ==============================================================================
-- 5. Enrich Member Profile With Linked POS Bills & Game/Food Summary
-- ==============================================================================

create or replace function public.rd_get_wallet_member_profile(p_member_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_transactions jsonb := '[]'::jsonb;
  v_audits jsonb := '[]'::jsonb;
  v_bills jsonb := '[]'::jsonb;
  v_pos_bills_count integer := 0;
  v_sessions_count integer := 0;
  v_bookings_count integer := 0;
  v_game_minutes_total integer := 0;
  v_today_game_minutes integer := 0;
  v_last_station_label text := null;
  v_food_orders_count integer := 0;
  v_food_spent_inr integer := 0;
begin
  perform public.rd_wallet_require_staff();

  if v_lookup is null then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select *
  into v_member
  from public.wallet_members wm
  where wm.id = v_lookup
     or upper(wm.member_code) = upper(v_lookup)
  limit 1;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  select *
  into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  limit 1;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  select coalesce(jsonb_agg(tx_json order by occurred_at desc, created_at desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      wt.occurred_at,
      wt.created_at,
      jsonb_build_object(
        'id', wt.id,
        'memberId', v_member.id,
        'memberName', v_member.full_name,
        'memberCode', v_member.member_code,
        'memberAvatarUrl', v_member.avatar_url,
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
    where wt.member_id = v_member.id
    order by wt.occurred_at desc, wt.created_at desc
    limit 100
  ) member_tx;

  select coalesce(jsonb_agg(audit_json order by created_at desc), '[]'::jsonb)
  into v_audits
  from (
    select
      wma.created_at,
      jsonb_build_object(
        'id', wma.id::text,
        'actionType', wma.action_type,
        'validityMonths', wma.validity_months,
        'previousStatus', wma.previous_status,
        'newStatus', wma.new_status,
        'previousExpiresAtIso', wma.previous_expires_at,
        'newExpiresAtIso', wma.new_expires_at,
        'reason', nullif(btrim(coalesce(wma.metadata->>'reason', '')), ''),
        'createdAtIso', wma.created_at
      ) as audit_json
    from public.wallet_member_audit wma
    where wma.member_id = v_member.id
    order by wma.created_at desc
    limit 25
  ) member_audits;

  select coalesce(jsonb_agg(public.rd_pos_bill_json(b.id) order by b.created_at desc), '[]'::jsonb)
  into v_bills
  from (
    select id, created_at
    from public.pos_bills
    where member_id = v_member.id
    order by created_at desc
    limit 50
  ) b;

  select count(*)::integer into v_pos_bills_count
  from public.pos_bills b
  where b.member_id = v_member.id;

  select
    count(*)::integer,
    coalesce(sum(greatest(0, coalesce(s.planned_duration_minutes, 0))), 0)::integer,
    coalesce(sum(case when s.business_date = (now() at time zone 'Asia/Kolkata')::date then greatest(0, coalesce(s.planned_duration_minutes, 0)) else 0 end), 0)::integer
  into v_sessions_count, v_game_minutes_total, v_today_game_minutes
  from public.sessions s
  where s.member_id = v_member.id;

  select st.label
  into v_last_station_label
  from public.sessions s
  left join public.stations st on st.id = s.station_id
  where s.member_id = v_member.id
  order by s.start_time desc
  limit 1;

  select
    coalesce(count(distinct b.id), 0)::integer,
    coalesce(sum(b.food_subtotal_inr), 0)::integer
  into v_food_orders_count, v_food_spent_inr
  from public.pos_bills b
  where b.member_id = v_member.id
    and coalesce(b.food_subtotal_inr, 0) > 0;

  select count(*)::integer into v_bookings_count
  from public.bookings bk
  where bk.member_id = v_member.id;

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
    'transactions', v_transactions,
    'audits', v_audits,
    'bills', v_bills,
    'linkedActivity', jsonb_build_object(
      'posBillsCount', v_pos_bills_count,
      'sessionsCount', v_sessions_count,
      'bookingsCount', v_bookings_count,
      'gameMinutesTotal', v_game_minutes_total,
      'todayGameMinutes', v_today_game_minutes,
      'lastStationLabel', v_last_station_label,
      'foodOrdersCount', v_food_orders_count,
      'foodSpentInr', v_food_spent_inr
    )
  );
end;
$$;

revoke all on function public.rd_get_wallet_member_profile(text) from public, anon;
grant execute on function public.rd_get_wallet_member_profile(text) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
