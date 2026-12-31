-- ==============================================================================
-- Migration: 20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql
-- STATUS: RECONCILED AGAINST LIVE PRODUCTION SCHEMA — NOT YET APPLIED TO PROD.
--
-- Reconciles Digital Members & Wallet schema/RPCs cleanly against the verified
-- live production schema (`rd-time-webapp` / `dlswlqfmxmcbqtdzsfjf`, PG 17.6):
--   - `public.wallet_members`: `membership_status` currently CHECK-constrained
--     to ('ACTIVE', 'BLOCKED', 'ARCHIVED'); safely extended to also allow
--     'EXPIRED' after validating all existing rows.
--   - `public.member_wallets`: adds `expired_locked_amount_inr` and
--     `expired_locked_at` cleanly without altering existing balances.
--   - `public.wallet_transactions`: uses ONLY canonical live columns
--     (`id, wallet_id, member_uuid, transaction_type, direction, amount_inr,
--      previous_balance_inr, resulting_balance_inr, source_type, source_id,
--      payment_method, payment_reference, idempotency_key, actor_uid, notes,
--      created_at`) — zero references to nonexistent `tx_type`,
--     `balance_after_inr`, `status`, or `request_fingerprint` columns.
--     Safely preserves all existing `transaction_type` values and extends the
--     CHECK constraint to include `'EXPIRY_FORFEITURE'`.
--     Respects live partial unique index `uq_wallet_manual_upi_reference`.
--   - `public.wallet_member_audit`: uses ONLY canonical live columns
--     (`id, member_uuid, event_type, actor_uid, before_state, after_state,
--      reason, created_at`) plus additive nullable `idempotency_key` with a
--     partial unique index for database-enforced renewal idempotency.
--   - Fixes blocked-member expiry loophole: `BLOCKED` before `expires_at`
--     retains balance and hold; `BLOCKED` after `expires_at` permanently locks
--     remaining positive balance via `EXPIRY_FORFEITURE` while keeping status
--     separation until restored/renewed.
--   - Adds bounded batch expiry processor `public.rd_process_due_wallet_expiries`
--     (`FOR UPDATE OF m, w SKIP LOCKED`, `service_role`/scheduler-only).
--   - Enforces consistent canonical row-lock order (`wallet_members` FOR UPDATE
--     first -> `member_wallets` FOR UPDATE second) plus idempotency advisory
--     serialization across top-up, deduction, registration, expiry, and renewal.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Safe Forward-Only Schema & Constraint Reconciliation
-- ==============================================================================

alter table public.wallet_members
  add column if not exists expired_at timestamptz,
  add column if not exists registration_fingerprint text;

-- Validate and safely extend wallet_members.membership_status CHECK constraint
do $$
declare
  v_con record;
begin
  if exists (
    select 1
    from public.wallet_members
    where membership_status is null
       or membership_status not in ('ACTIVE', 'EXPIRED', 'BLOCKED', 'ARCHIVED')
  ) then
    raise exception 'Cannot alter wallet_members.membership_status constraint: unexpected existing status values present.';
  end if;

  for v_con in
    select c.conname
    from pg_catalog.pg_constraint c
    where c.conrelid = 'public.wallet_members'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) ~* '\ymembership_status\y'
  loop
    execute format('alter table public.wallet_members drop constraint %I', v_con.conname);
  end loop;

  alter table public.wallet_members
    add constraint wallet_members_membership_status_check
    check (membership_status in ('ACTIVE', 'EXPIRED', 'BLOCKED', 'ARCHIVED'));
end $$;

alter table public.member_wallets
  add column if not exists expired_locked_amount_inr bigint not null default 0,
  add column if not exists expired_locked_at timestamptz;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint c
    where c.conrelid = 'public.member_wallets'::regclass
      and c.contype = 'c'
      and c.conname = 'member_wallets_expired_locked_nonneg_chk'
  ) then
    alter table public.member_wallets
      add constraint member_wallets_expired_locked_nonneg_chk
      check (expired_locked_amount_inr >= 0);
  end if;
end $$;

-- Validate historical rows first and extend wallet_transactions.transaction_type
-- preserving all 6 existing live values + 'EXPIRY_FORFEITURE'.
do $$
declare
  v_con record;
begin
  if exists (
    select 1
    from public.wallet_transactions
    where transaction_type is null
       or transaction_type not in (
         'OPENING_CREDIT',
         'TOP_UP',
         'BILL_DEBIT',
         'REFUND',
         'REVERSAL',
         'MANUAL_ADJUSTMENT',
         'EXPIRY_FORFEITURE'
       )
  ) then
    raise exception 'Cannot alter wallet_transactions.transaction_type constraint: unexpected historical transaction_type present.';
  end if;

  for v_con in
    select c.conname
    from pg_catalog.pg_constraint c
    where c.conrelid = 'public.wallet_transactions'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) ~* '\ytransaction_type\y'
  loop
    execute format('alter table public.wallet_transactions drop constraint %I', v_con.conname);
  end loop;

  alter table public.wallet_transactions
    add constraint wallet_transactions_transaction_type_check
    check (transaction_type in (
      'OPENING_CREDIT',
      'TOP_UP',
      'BILL_DEBIT',
      'REFUND',
      'REVERSAL',
      'MANUAL_ADJUSTMENT',
      'EXPIRY_FORFEITURE'
    ));
end $$;

-- Ensure live UPI reference partial unique index exists (no-op if already in prod).
create unique index if not exists uq_wallet_manual_upi_reference
  on public.wallet_transactions (lower(btrim(payment_reference)))
  where payment_method = 'UPI'
    and source_type = 'MANUAL_TOP_UP'
    and payment_reference is not null
    and btrim(payment_reference) <> '';

-- Additive database-level renewal idempotency column & unique index on audit log.
alter table public.wallet_member_audit
  add column if not exists idempotency_key text;

create unique index if not exists wallet_member_audit_idempotency_key_idx
  on public.wallet_member_audit (idempotency_key)
  where idempotency_key is not null;

-- ==============================================================================
-- 2. Serializer & Transaction Formatting Helpers (Live Schema -> App JSON)
-- ==============================================================================

create or replace function public.rd_wallet_member_to_json(
  p_member public.wallet_members,
  p_wallet public.member_wallets,
  p_expiring_days integer default 7
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_member.id,
    'memberUuid', p_member.id,
    'memberId', p_member.member_id,
    'fullName', p_member.full_name,
    'gamerTag', p_member.gamer_tag,
    'mobileNumber', p_member.mobile_number,
    'email', p_member.email,
    'avatarSource', p_member.avatar_source,
    'avatarPath', p_member.avatar_storage_path,
    'avatarLibraryKey', p_member.avatar_library_key,
    'cardTheme', p_member.card_theme,
    'membershipStatus',
      case
        when p_member.membership_status in ('BLOCKED', 'ARCHIVED') then p_member.membership_status
        when p_member.membership_status = 'EXPIRED' or p_member.expires_at <= now() then 'EXPIRED'
        when p_member.expires_at <= now() + make_interval(days => greatest(1, least(60, coalesce(p_expiring_days, 7)))) then 'EXPIRING_SOON'
        else 'ACTIVE'
      end,
    'storedStatus', p_member.membership_status,
    'walletBalanceInr',
      case
        when p_member.membership_status in ('EXPIRED', 'ARCHIVED')
          or p_member.expires_at <= now()
          then 0
        else coalesce(p_wallet.balance_inr, 0)
      end,
    'expiredLockedAmountInr',
      coalesce(p_wallet.expired_locked_amount_inr, 0) +
      case
        when p_member.membership_status = 'EXPIRED'
          or p_member.expires_at <= now()
          then coalesce(p_wallet.balance_inr, 0)
        else 0
      end,
    'expiredAt', p_member.expired_at,
    'expiredLockedAt', p_wallet.expired_locked_at,
    'walletStatus', coalesce(p_wallet.wallet_status, 'ACTIVE'),
    'membershipStartAt', p_member.membership_start_at,
    'expiresAt', p_member.expires_at,
    'createdAt', p_member.created_at,
    'updatedAt', greatest(p_member.updated_at, coalesce(p_wallet.updated_at, p_member.updated_at))
  );
$$;

revoke all on function public.rd_wallet_member_to_json(public.wallet_members, public.member_wallets, integer) from public, anon, authenticated;

create or replace function public.rd_wallet_tx_to_json(
  p_tx public.wallet_transactions,
  p_member public.wallet_members
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_tx.id,
    'memberUuid', p_tx.member_uuid,
    'memberId', p_member.member_id,
    'memberCode', p_member.member_id,
    'memberName', p_member.full_name,
    'avatarSource', p_member.avatar_source,
    'avatarPath', p_member.avatar_storage_path,
    'avatarLibraryKey', p_member.avatar_library_key,
    'direction', p_tx.direction,
    'transactionType', p_tx.transaction_type,
    'txType',
      case
        when p_tx.transaction_type in ('OPENING_CREDIT', 'TOP_UP') then
          case when upper(coalesce(p_tx.payment_method, '')) = 'UPI' then 'TOPUP_UPI' else 'TOPUP_CASH' end
        when p_tx.transaction_type = 'BILL_DEBIT' then
          case
            when upper(coalesce(p_tx.source_type, '')) in ('SESSION', 'SESSION_OPEN', 'SESSION_FIXED') then 'SESSION_OPEN_DEBIT'
            when upper(coalesce(p_tx.source_type, '')) = 'BOOKING' then 'BOOKING_DEBIT'
            else 'POS_BILL_DEBIT'
          end
        when p_tx.transaction_type in ('REFUND', 'REVERSAL') then
          case when p_tx.direction = 'CREDIT' then 'REFUND_CREDIT' else 'ADJUSTMENT_DEBIT' end
        when p_tx.transaction_type = 'MANUAL_ADJUSTMENT' then
          case when p_tx.direction = 'CREDIT' then 'ADJUSTMENT_CREDIT' else 'ADJUSTMENT_DEBIT' end
        when p_tx.transaction_type = 'EXPIRY_FORFEITURE' then 'EXPIRY_FORFEITURE'
        else 'POS_BILL_DEBIT'
      end,
    'txLabel',
      case p_tx.transaction_type
        when 'OPENING_CREDIT' then 'Opening Balance'
        when 'TOP_UP' then 'Wallet Top-up'
        when 'BILL_DEBIT' then
          case
            when upper(coalesce(p_tx.source_type, '')) in ('SESSION', 'BOOKING', 'SESSION_OPEN', 'SESSION_FIXED') then 'Session Bill Payment'
            else 'POS Bill Payment'
          end
        when 'REFUND' then 'Refund'
        when 'REVERSAL' then 'Reversal'
        when 'MANUAL_ADJUSTMENT' then 'Manual Adjustment'
        when 'EXPIRY_FORFEITURE' then 'Expired Balance Locked'
        else 'Wallet Entry'
      end,
    'status', 'COMPLETED',
    'amountInr', p_tx.amount_inr,
    'previousBalanceInr', p_tx.previous_balance_inr,
    'resultingBalanceInr', p_tx.resulting_balance_inr,
    'balanceAfterInr', p_tx.resulting_balance_inr,
    'sourceType', p_tx.source_type,
    'sourceId', p_tx.source_id,
    'paymentMethod', p_tx.payment_method,
    'paymentReference', p_tx.payment_reference,
    'notes', p_tx.notes,
    'createdAt', p_tx.created_at
  );
$$;

revoke all on function public.rd_wallet_tx_to_json(public.wallet_transactions, public.wallet_members) from public, anon, authenticated;

-- ==============================================================================
-- 3. Authoritative Expiry Lock Helper & Bounded Batch Expiry Processor
-- ==============================================================================

create or replace function public.rd_wallet_apply_expiry_if_due(
  p_member_uuid uuid,
  p_actor_uid text,
  p_reason text default null,
  p_force_expire boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_now timestamptz := now();
  v_actor text := coalesce(nullif(btrim(p_actor_uid), ''), 'system');
  v_prev_status text;
  v_prev_expires_at timestamptz;
  v_prev_balance bigint := 0;
  v_prev_locked bigint := 0;
  v_locked_now bigint := 0;
  v_idem_key text;
  v_inserted_tx_id uuid;
  v_should_lock_expiry boolean := false;
begin
  -- Strict lock order: wallet_members -> member_wallets
  select * into v_member
  from public.wallet_members
  where id = p_member_uuid
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = p_member_uuid
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;

  v_prev_status := v_member.membership_status;
  v_prev_expires_at := v_member.expires_at;
  v_prev_balance := coalesce(v_wallet.balance_inr, 0);
  v_prev_locked := coalesce(v_wallet.expired_locked_amount_inr, 0);

  if p_force_expire then
    v_should_lock_expiry := true;
  elsif v_member.membership_status = 'EXPIRED' then
    v_should_lock_expiry := true;
  elsif v_member.membership_status = 'ACTIVE' and v_member.expires_at <= v_now then
    v_should_lock_expiry := true;
  elsif v_member.membership_status = 'BLOCKED' and v_member.expires_at <= v_now then
    -- Blocked-after-expiry loophole closed: actual expiry permanently locks
    -- remaining funds while preserving BLOCKED vs EXPIRED distinction unless forced.
    v_should_lock_expiry := true;
  elsif v_member.membership_status = 'ARCHIVED' and v_member.expires_at <= v_now and v_prev_balance > 0 then
    v_should_lock_expiry := true;
  end if;

  if not v_should_lock_expiry then
    return jsonb_build_object(
      'expired', false,
      'lockedAmountInr', 0,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
    );
  end if;

  -- Status updates:
  --  - ACTIVE past expiry (or explicit force_expire): transition to EXPIRED.
  --  - BLOCKED past expiry without force_expire: keep membership_status = 'BLOCKED', record expired_at.
  --  - ARCHIVED past expiry: keep membership_status = 'ARCHIVED', record expired_at.
  if p_force_expire
     or v_member.membership_status = 'ACTIVE'
     or v_member.expired_at is null then
    update public.wallet_members
    set
      membership_status = case
        when p_force_expire then 'EXPIRED'
        when membership_status = 'ACTIVE' then 'EXPIRED'
        else membership_status
      end,
      expires_at = case when p_force_expire then least(expires_at, v_now) else expires_at end,
      expired_at = coalesce(expired_at, v_now),
      updated_by = v_actor,
      updated_at = v_now
    where id = p_member_uuid
    returning * into v_member;
  end if;

  if v_prev_balance > 0 then
    v_idem_key := 'expiry_lock:' || v_member.id::text || ':' || to_char(coalesce(v_member.expires_at, v_now) at time zone 'UTC', 'YYYYMMDDHH24MISSUS');

    insert into public.wallet_transactions (
      wallet_id, member_uuid, transaction_type, direction,
      amount_inr, previous_balance_inr, resulting_balance_inr,
      source_type, source_id,
      payment_method, payment_reference, idempotency_key,
      actor_uid, notes
    )
    values (
      v_wallet.id, v_member.id, 'EXPIRY_FORFEITURE', 'DEBIT',
      v_prev_balance, v_prev_balance, 0,
      'MEMBERSHIP_EXPIRY', v_member.id::text,
      'ADJUSTMENT', null, v_idem_key,
      v_actor,
      coalesce(nullif(btrim(p_reason), ''), 'Membership expired; remaining wallet balance permanently locked and non-spendable.')
    )
    on conflict (idempotency_key) do nothing
    returning id into v_inserted_tx_id;

    if v_inserted_tx_id is not null then
      v_locked_now := v_prev_balance;

      update public.member_wallets
      set
        balance_inr = 0,
        expired_locked_amount_inr = expired_locked_amount_inr + v_prev_balance,
        expired_locked_at = coalesce(expired_locked_at, v_now),
        wallet_status = case when wallet_status = 'CLOSED' then 'CLOSED' else 'FROZEN' end,
        updated_at = v_now
      where id = v_wallet.id
      returning * into v_wallet;

      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, reason
      )
      values (
        v_member.id,
        'BALANCE_EXPIRED_LOCKED',
        v_actor,
        jsonb_build_object(
          'membershipStatus', v_prev_status,
          'balanceInr', v_prev_balance,
          'expiredLockedAmountInr', v_prev_locked,
          'expiresAt', v_prev_expires_at
        ),
        jsonb_build_object(
          'membershipStatus', v_member.membership_status,
          'balanceInr', 0,
          'expiredLockedAmountInr', v_wallet.expired_locked_amount_inr,
          'lockedAmountInr', v_prev_balance,
          'transactionId', v_inserted_tx_id,
          'expiredAt', v_member.expired_at,
          'nonRecoverable', true
        ),
        coalesce(nullif(btrim(p_reason), ''), 'Remaining wallet balance permanently locked on membership expiry.')
      );
    end if;
  elsif v_wallet.wallet_status = 'ACTIVE' and v_member.membership_status in ('EXPIRED', 'BLOCKED') then
    update public.member_wallets
    set wallet_status = 'FROZEN', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;
  end if;

  if v_prev_status <> v_member.membership_status then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBERSHIP_EXPIRED',
      v_actor,
      jsonb_build_object(
        'membershipStatus', v_prev_status,
        'expiresAt', v_prev_expires_at,
        'balanceInr', v_prev_balance
      ),
      jsonb_build_object(
        'membershipStatus', v_member.membership_status,
        'expiresAt', v_member.expires_at,
        'expiredAt', v_member.expired_at,
        'lockedAmountInr', v_locked_now,
        'balanceInr', v_wallet.balance_inr
      ),
      coalesce(nullif(btrim(p_reason), ''), 'Membership marked expired')
    );
  end if;

  return jsonb_build_object(
    'expired', true,
    'lockedAmountInr', v_locked_now,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$$;

revoke all on function public.rd_wallet_apply_expiry_if_due(uuid, text, text, boolean) from public, anon, authenticated;

-- Bounded batch processor for pg_cron or authorized service_role backend worker.
create or replace function public.rd_process_due_wallet_expiries(
  p_batch_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
  v_role text := coalesce(v_claims->>'role', '');
  v_limit integer := greatest(1, least(500, coalesce(p_batch_limit, 100)));
  v_now timestamptz := now();
  v_cand record;
  v_res jsonb;
  v_processed integer := 0;
  v_locked_count integer := 0;
  v_total_locked bigint := 0;
  v_locked_amt bigint := 0;
begin
  if not (
    v_role = 'service_role'
    or (
      coalesce(v_role, '') = ''
      and session_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
    )
  ) then
    raise exception 'Forbidden: service_role or database scheduler required.' using errcode = '42501';
  end if;

  for v_cand in
    select m.id
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where (
      (m.membership_status = 'ACTIVE' and m.expires_at <= v_now)
      or (m.membership_status = 'EXPIRED' and (w.balance_inr > 0 or w.wallet_status = 'ACTIVE' or m.expired_at is null))
      or (m.membership_status = 'BLOCKED' and m.expires_at <= v_now and (w.balance_inr > 0 or m.expired_at is null or w.wallet_status <> 'FROZEN'))
      or (m.membership_status = 'ARCHIVED' and m.expires_at <= v_now and w.balance_inr > 0)
    )
    order by m.expires_at asc, m.id asc
    limit v_limit
    for update of m, w skip locked
  loop
    v_res := public.rd_wallet_apply_expiry_if_due(
      v_cand.id,
      'system:expiry_batch',
      'Automated batch expiry processing; expired funds permanently locked.',
      false
    );
    v_processed := v_processed + 1;
    v_locked_amt := coalesce((v_res->>'lockedAmountInr')::bigint, 0);
    if v_locked_amt > 0 then
      v_locked_count := v_locked_count + 1;
      v_total_locked := v_total_locked + v_locked_amt;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'processedCount', v_processed,
    'lockedCount', v_locked_count,
    'totalLockedAmountInr', v_total_locked,
    'batchLimit', v_limit,
    'processedAt', v_now
  );
end;
$$;

revoke all on function public.rd_process_due_wallet_expiries(integer) from public, anon, authenticated;
grant execute on function public.rd_process_due_wallet_expiries(integer) to service_role;

-- Safe, idempotent pg_cron schedule ('rd_wallet_expiry_sweep', every 5 minutes,
-- bounded batch of 100) running under the privileged database scheduler identity.
-- Replaces any existing job with the same name to prevent duplicate scheduling.
do $$
declare
  v_job_id bigint;
  v_unscheduled_by_name boolean := false;
begin
  if to_regnamespace('cron') is null
     and exists (select 1 from pg_catalog.pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
    exception when others then
      raise notice 'pg_cron extension unavailable in this environment (%). Configure external service_role scheduler for public.rd_process_due_wallet_expiries(100).', sqlerrm;
    end;
  end if;

  if to_regprocedure('cron.schedule(text,text,text)') is not null
     and to_regclass('cron.job') is not null then
    for v_job_id in
      select j.jobid
      from cron.job j
      where j.jobname = 'rd_wallet_expiry_sweep'
    loop
      if to_regprocedure('cron.unschedule(bigint)') is not null then
        perform cron.unschedule(v_job_id);
      elsif not v_unscheduled_by_name and to_regprocedure('cron.unschedule(text)') is not null then
        perform cron.unschedule('rd_wallet_expiry_sweep');
        v_unscheduled_by_name := true;
      end if;
    end loop;

    perform cron.schedule(
      'rd_wallet_expiry_sweep',
      '*/5 * * * *',
      'SELECT public.rd_process_due_wallet_expiries(100);'
    );
  end if;
end $$;

-- ==============================================================================
-- 4. Update Overview Pool Calculation (Exclude Expired/Blocked/Archived Funds)
-- ==============================================================================

create or replace function public.rd_get_wallet_home_overview(
  p_member_limit integer default 8,
  p_transaction_limit integer default 8,
  p_expiring_days integer default 7
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member_limit integer := greatest(1, least(100, coalesce(p_member_limit, 8)));
  v_tx_limit integer := greatest(1, least(100, coalesce(p_transaction_limit, 8)));
  v_expiring_days integer := greatest(1, least(60, coalesce(p_expiring_days, 7)));
  v_summary jsonb;
  v_members jsonb;
  v_transactions jsonb;
begin
  perform public.rd_pos_require_staff();

  select jsonb_build_object(
    'walletPoolInr', coalesce(sum(w.balance_inr) filter (
      where w.wallet_status = 'ACTIVE'
        and m.membership_status = 'ACTIVE'
        and m.expires_at > now()
    ), 0),
    'registeredCount', count(*),
    'activeCount', count(*) filter (
      where m.membership_status = 'ACTIVE' and m.expires_at > now() + make_interval(days => v_expiring_days)
    ),
    'expiringSoonCount', count(*) filter (
      where m.membership_status = 'ACTIVE' and m.expires_at > now() and m.expires_at <= now() + make_interval(days => v_expiring_days)
    ),
    'expiredCount', count(*) filter (
      where m.membership_status = 'EXPIRED' or (m.membership_status = 'ACTIVE' and m.expires_at <= now())
    ),
    'archivedCount', count(*) filter (where m.membership_status = 'ARCHIVED'),
    'blockedCount', count(*) filter (where m.membership_status = 'BLOCKED')
  )
  into v_summary
  from public.wallet_members m
  join public.member_wallets w on w.member_uuid = m.id;

  select coalesce(jsonb_agg(card order by sort_ts desc), '[]'::jsonb)
  into v_members
  from (
    select
      public.rd_wallet_member_to_json(m, w, v_expiring_days) as card,
      m.created_at as sort_ts
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    order by m.created_at desc
    limit v_member_limit
  ) sub;

  select coalesce(jsonb_agg(tx_row order by tx_ts desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      public.rd_wallet_tx_to_json(t, m) as tx_row,
      t.created_at as tx_ts
    from public.wallet_transactions t
    join public.wallet_members m on m.id = t.member_uuid
    order by t.created_at desc
    limit v_tx_limit
  ) tx_sub;

  return jsonb_build_object(
    'ok', true,
    'summary', v_summary,
    'members', v_members,
    'transactions', v_transactions,
    'generatedAt', now()
  );
end;
$$;

-- ==============================================================================
-- 5. Registration RPC: Optional Atomic Opening Balance (`OPENING_CREDIT`)
-- ==============================================================================

create or replace function public.rd_register_wallet_member(
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_full_name text;
  v_mobile text;
  v_gamer_tag text;
  v_email text;
  v_duration_text text;
  v_duration integer;
  v_opening_text text;
  v_opening_inr bigint := 0;
  v_opening_method text;
  v_opening_method_norm text;
  v_avatar_source text;
  v_avatar_path text;
  v_avatar_lib_key text;
  v_fingerprint_payload jsonb;
  v_fingerprint text;
  v_themes text[] := array['lavender','sage','soft_rose','powder_blue','warm_pearl','muted_apricot','deep_plum','soft_mint'];
  v_theme text;
  v_member_code text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_existing_opening bigint := 0;
  v_existing_opening_method text := 'NONE';
begin
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload must be a JSON object.' using errcode = '22023';
  end if;

  v_full_name := btrim(regexp_replace(coalesce(p_payload->>'fullName', ''), '\s+', ' ', 'g'));
  v_mobile := regexp_replace(coalesce(p_payload->>'mobileNumber', ''), '[^0-9]', '', 'g');
  v_gamer_tag := nullif(btrim(regexp_replace(coalesce(p_payload->>'gamerTag', ''), '^@+', '')), '');
  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  v_duration_text := nullif(btrim(coalesce(p_payload->>'membershipDurationMonths', '')), '');
  v_opening_text := nullif(btrim(coalesce(p_payload->>'openingBalanceInr', '0')), '');
  v_opening_method := upper(coalesce(nullif(btrim(p_payload->>'openingPaymentMethod'), ''), 'CASH'));
  v_opening_method_norm := upper(coalesce(
    nullif(btrim(p_payload->>'openingPaymentMethod'), ''),
    case when coalesce(v_opening_text, '0') ~ '^[0-9]+$' and coalesce(v_opening_text, '0')::bigint > 0 then 'CASH' else 'NONE' end
  ));

  if (p_payload ? 'avatarUrl') and not (p_payload ? 'avatarSource') then
    select r.avatar_source, r.avatar_storage_path, r.avatar_library_key
    into v_avatar_source, v_avatar_path, v_avatar_lib_key
    from public.rd_wallet_resolve_avatar_ref(p_payload->>'avatarUrl') r;
  else
    v_avatar_source := upper(coalesce(nullif(btrim(p_payload->>'avatarSource'), ''), 'INITIALS'));
    v_avatar_path := case
      when v_avatar_source = 'UPLOAD' then nullif(btrim(coalesce(p_payload->>'avatarPath', '')), '')
      else null
    end;
    v_avatar_lib_key := case
      when v_avatar_source = 'LIBRARY' then nullif(btrim(coalesce(p_payload->>'avatarLibraryKey', '')), '')
      else null
    end;
  end if;

  if v_opening_text is not null then
    if v_opening_text !~ '^[0-9]+$' then
      raise exception 'Opening balance must be a whole rupee amount between 0 and 50000.' using errcode = '22023';
    end if;
    v_opening_inr := v_opening_text::bigint;
  end if;

  if v_duration_text is not null and v_duration_text ~ '^[0-9]+$' then
    v_duration := v_duration_text::integer;
  else
    v_duration := null;
  end if;

  v_fingerprint_payload := jsonb_build_object(
    'fullName', lower(v_full_name),
    'mobileNumber', v_mobile,
    'gamerTag', coalesce(lower(v_gamer_tag), ''),
    'email', coalesce(lower(v_email), ''),
    'membershipDurationMonths', coalesce(v_duration, -1),
    'avatarSource', v_avatar_source,
    'avatarPath', coalesce(v_avatar_path, ''),
    'avatarLibraryKey', coalesce(v_avatar_lib_key, ''),
    'openingBalanceInr', v_opening_inr,
    'openingPaymentMethod', v_opening_method_norm
  );
  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_fingerprint_payload::text, 'UTF8')),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_reg:' || v_idem, 0));

  select * into v_member
  from public.wallet_members
  where registration_idempotency_key = v_idem;

  if found then
    if v_member.registration_fingerprint is not null then
      if v_member.registration_fingerprint <> v_fingerprint then
        raise exception 'Idempotency key has already been used with different registration details.' using errcode = '23505';
      end if;
    else
      select
        coalesce(t.amount_inr, 0),
        coalesce(upper(nullif(btrim(t.payment_method), '')), 'NONE')
      into v_existing_opening, v_existing_opening_method
      from public.wallet_transactions t
      where t.member_uuid = v_member.id
        and t.transaction_type = 'OPENING_CREDIT'
      order by t.created_at asc
      limit 1;

      if not found then
        v_existing_opening := 0;
        v_existing_opening_method := 'NONE';
      end if;

      if v_member.normalized_full_name <> lower(v_full_name)
         or v_member.normalized_mobile_number <> v_mobile
         or coalesce(v_member.normalized_gamer_tag, '') <> coalesce(lower(v_gamer_tag), '')
         or coalesce(lower(btrim(v_member.email)), '') <> coalesce(lower(v_email), '')
         or v_member.avatar_source <> v_avatar_source
         or coalesce(v_member.avatar_storage_path, '') <> coalesce(v_avatar_path, '')
         or coalesce(v_member.avatar_library_key, '') <> coalesce(v_avatar_lib_key, '')
         or v_existing_opening <> v_opening_inr
         or (v_opening_inr > 0 and v_existing_opening_method <> v_opening_method) then
        raise exception 'Idempotency key has already been used with different registration details.' using errcode = '23505';
      end if;
    end if;

    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'walletId', v_wallet.id
    );
  end if;

  if length(v_full_name) < 2 then
    raise exception 'Full name must be at least 2 characters.' using errcode = '22023';
  end if;
  if length(v_mobile) < 10 or length(v_mobile) > 15 then
    raise exception 'A valid mobile number (10-15 digits) is required.' using errcode = '22023';
  end if;
  if v_duration is null or v_duration not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  if v_opening_inr < 0 or v_opening_inr > 50000 then
    raise exception 'Opening balance must be between 0 and 50000.' using errcode = '22023';
  end if;
  if v_opening_inr > 0 and v_opening_method not in ('CASH', 'UPI') then
    raise exception 'Opening payment method must be CASH or UPI.' using errcode = '22023';
  end if;

  if v_avatar_source not in ('UPLOAD', 'LIBRARY', 'INITIALS') then
    raise exception 'Invalid avatar source.' using errcode = '22023';
  end if;
  if v_avatar_path is not null and (v_avatar_path ~ '\.\.' or v_avatar_path ~ '^(blob|data|javascript|vbscript):') then
    raise exception 'Invalid avatar storage path.' using errcode = '22023';
  end if;

  v_member_code := 'RD-' || lpad(nextval('public.rd_wallet_member_id_seq')::text, 6, '0');
  v_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];

  insert into public.wallet_members (
    member_id, full_name, normalized_full_name,
    gamer_tag, normalized_gamer_tag,
    mobile_number, normalized_mobile_number,
    email, avatar_source, avatar_storage_path, avatar_library_key,
    card_theme, membership_status, membership_start_at, expires_at,
    registration_idempotency_key, registration_fingerprint, created_by, updated_by
  )
  values (
    v_member_code, v_full_name, lower(v_full_name),
    v_gamer_tag, case when v_gamer_tag is null then null else lower(v_gamer_tag) end,
    v_mobile, v_mobile,
    v_email, v_avatar_source,
    case when v_avatar_source = 'UPLOAD' then v_avatar_path else null end,
    case when v_avatar_source = 'LIBRARY' then v_avatar_lib_key else null end,
    v_theme, 'ACTIVE', now(), now() + make_interval(months => v_duration),
    v_idem, v_fingerprint, v_actor, v_actor
  )
  returning * into v_member;

  insert into public.member_wallets (member_uuid, balance_inr, wallet_status)
  values (v_member.id, v_opening_inr, 'ACTIVE')
  returning * into v_wallet;

  if v_opening_inr > 0 then
    insert into public.wallet_transactions (
      wallet_id, member_uuid, transaction_type, direction,
      amount_inr, previous_balance_inr, resulting_balance_inr,
      source_type, source_id,
      payment_method, payment_reference, idempotency_key,
      actor_uid, notes
    )
    values (
      v_wallet.id, v_member.id, 'OPENING_CREDIT', 'CREDIT',
      v_opening_inr, 0, v_opening_inr,
      'REGISTRATION', v_member.id::text,
      v_opening_method, null, 'reg_opening:' || v_idem,
      v_actor, 'Opening wallet balance at registration'
    );
  end if;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'MEMBER_CREATED',
    v_actor,
    '{}'::jsonb,
    jsonb_build_object(
      'membershipStatus', 'ACTIVE',
      'validityMonths', v_duration,
      'expiresAt', v_member.expires_at,
      'openingBalanceInr', v_opening_inr,
      'openingPaymentMethod', case when v_opening_inr > 0 then v_opening_method else null end,
      'registrationFingerprint', v_fingerprint
    ),
    case
      when v_opening_inr > 0 then 'Staff registration with ₹' || v_opening_inr::text || ' opening balance (' || v_opening_method || ')'
      else 'Staff registration (₹0 initial balance)'
    end
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'walletId', v_wallet.id
  );
end;
$$;

-- ==============================================================================
-- 6. RPC: rd_update_wallet_member_status(p_member_id, p_action, p_reason)
-- ==============================================================================

create or replace function public.rd_update_wallet_member_status(
  p_member_id text,
  p_action text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_action text := upper(btrim(coalesce(p_action, '')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_now timestamptz := now();
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_status text;
  v_prev_balance bigint;
  v_themes text[] := array['lavender','sage','soft_rose','powder_blue','warm_pearl','muted_apricot','deep_plum','soft_mint'];
  v_next_theme text;
  v_expiry_result jsonb;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if v_action not in ('BLOCK', 'RESTORE', 'DEACTIVATE', 'EXPIRE', 'ARCHIVE', 'REPLACE_CARD') then
    raise exception 'Invalid membership status action.' using errcode = '22023';
  end if;

  -- Strict canonical lock order: wallet_members -> member_wallets
  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;

  v_prev_status := v_member.membership_status;
  v_prev_balance := v_wallet.balance_inr;

  if v_action = 'BLOCK' then
    if v_member.expires_at <= v_now then
      -- If already past expiry, lock remaining balance permanently before/while applying BLOCKED hold.
      perform public.rd_wallet_apply_expiry_if_due(
        v_member.id,
        v_actor,
        coalesce(v_reason, 'Expired balance permanently locked when blocked past expiry.'),
        false
      );
      select * into v_member from public.wallet_members where id = v_member.id for update;
      select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;
    end if;

    update public.wallet_members
    set membership_status = 'BLOCKED', updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    update public.member_wallets
    set wallet_status = 'FROZEN', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBER_STATUS_CHANGED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status, 'balanceInr', v_prev_balance),
      jsonb_build_object('membershipStatus', 'BLOCKED', 'preservedBalanceInr', v_wallet.balance_inr),
      coalesce(v_reason, 'Member card blocked by staff')
    );

  elsif v_action = 'RESTORE' then
    if v_member.expires_at <= v_now then
      v_expiry_result := public.rd_wallet_apply_expiry_if_due(
        v_member.id,
        v_actor,
        coalesce(v_reason, 'Membership expired while blocked or archived; remaining balance permanently locked.'),
        true
      );
      return jsonb_build_object(
        'ok', true,
        'replayed', false,
        'member', v_expiry_result->'member',
        'expiredLocked', true
      );
    end if;

    update public.wallet_members
    set membership_status = 'ACTIVE', updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    update public.member_wallets
    set wallet_status = 'ACTIVE', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBER_STATUS_CHANGED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status, 'balanceInr', v_prev_balance),
      jsonb_build_object('membershipStatus', 'ACTIVE', 'balanceInr', v_wallet.balance_inr),
      coalesce(v_reason, 'Member card restored to active by staff')
    );

  elsif v_action in ('DEACTIVATE', 'EXPIRE') then
    v_expiry_result := public.rd_wallet_apply_expiry_if_due(
      v_member.id,
      v_actor,
      coalesce(v_reason, 'Membership expired by staff; remaining wallet balance permanently locked.'),
      true
    );
    return jsonb_build_object(
      'ok', true,
      'replayed', false,
      'member', v_expiry_result->'member',
      'lockedAmountInr', v_expiry_result->'lockedAmountInr'
    );

  elsif v_action = 'ARCHIVE' then
    if v_member.expires_at <= v_now and v_wallet.balance_inr > 0 then
      perform public.rd_wallet_apply_expiry_if_due(
        v_member.id,
        v_actor,
        'Expired balance permanently locked prior to archival.',
        false
      );
      select * into v_member from public.wallet_members where id = v_member.id for update;
      select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;
    end if;

    update public.wallet_members
    set membership_status = 'ARCHIVED', updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    update public.member_wallets
    set wallet_status = 'CLOSED', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBER_STATUS_CHANGED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status, 'balanceInr', v_prev_balance),
      jsonb_build_object('membershipStatus', 'ARCHIVED', 'balanceInr', v_wallet.balance_inr),
      coalesce(v_reason, 'Member card archived by staff')
    );

  elsif v_action = 'REPLACE_CARD' then
    v_next_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];
    if v_next_theme = v_member.card_theme then
      v_next_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];
    end if;

    update public.wallet_members
    set card_theme = v_next_theme, updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'CARD_REPLACED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status),
      jsonb_build_object('membershipStatus', v_member.membership_status, 'newCardTheme', v_next_theme),
      coalesce(v_reason, 'Card theme replaced by staff')
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$$;

-- ==============================================================================
-- 7. RPC: rd_deduct_wallet_member(...)
-- ==============================================================================

create or replace function public.rd_deduct_wallet_member(
  p_member_id text,
  p_amount_inr bigint,
  p_reason text,
  p_bill_total_inr bigint default null,
  p_idempotency_key text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_reason text := upper(btrim(coalesce(p_reason, '')));
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_now timestamptz := now();
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Deduction amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if v_reason not in ('SESSION', 'POS_BILL', 'FOOD_ORDER') then
    raise exception 'Deduction reason must be SESSION, POS_BILL, or FOOD_ORDER.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_idem:' || v_idem, 0));

  -- Lock order: wallet_members FOR UPDATE first, then inspect idempotency, then member_wallets FOR UPDATE.
  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if v_existing.member_uuid <> v_member.id
       or v_existing.transaction_type <> 'BILL_DEBIT'
       or v_existing.amount_inr <> p_amount_inr
       or coalesce(v_existing.source_type, '') <> v_reason then
      raise exception 'Idempotency key has already been used with different deduction details.' using errcode = '23505';
    end if;
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'transaction', public.rd_wallet_tx_to_json(v_existing, v_member)
    );
  end if;

  if v_member.membership_status = 'EXPIRED' or (v_member.membership_status = 'ACTIVE' and v_member.expires_at <= v_now) then
    raise exception 'Cannot deduct from an expired membership pass. Expired wallet balance is permanently locked.' using errcode = '42501';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot deduct from a blocked or archived member pass.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  for update;

  if not found or v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is not active.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  if p_amount_inr > v_prev_balance then
    raise exception 'Insufficient wallet balance for this deduction.' using errcode = '22023';
  end if;

  v_new_balance := v_prev_balance - p_amount_inr;

  update public.member_wallets
  set balance_inr = v_new_balance, updated_at = v_now
  where id = v_wallet.id
  returning * into v_wallet;

  insert into public.wallet_transactions (
    wallet_id, member_uuid, transaction_type, direction,
    amount_inr, previous_balance_inr, resulting_balance_inr,
    source_type, source_id,
    payment_method, payment_reference, idempotency_key,
    actor_uid, notes
  )
  values (
    v_wallet.id, v_member.id, 'BILL_DEBIT', 'DEBIT',
    p_amount_inr, v_prev_balance, v_new_balance,
    v_reason, null,
    'WALLET', null, v_idem,
    v_actor, coalesce(v_notes, v_reason || ' deduction by staff')
  )
  returning * into v_tx;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'WALLET_DEDUCTION',
    v_actor,
    jsonb_build_object('balanceInr', v_prev_balance),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'transactionType', 'BILL_DEBIT',
      'sourceType', v_reason,
      'amountInr', p_amount_inr,
      'billTotalInr', p_bill_total_inr,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance,
      'resultingBalanceInr', v_new_balance
    ),
    coalesce(v_notes, 'Staff wallet deduction (' || v_reason || ')')
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'transaction', public.rd_wallet_tx_to_json(v_tx, v_member)
  );
end;
$$;

-- ==============================================================================
-- 8. RPC: rd_wallet_record_topup (Strict Lock Order & DB UPI Uniqueness)
-- ==============================================================================

create or replace function public.rd_wallet_record_topup(
  p_member_uuid uuid,
  p_amount_inr bigint,
  p_payment_method text,
  p_payment_reference text default null,
  p_idempotency_key text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_method text := upper(btrim(coalesce(p_payment_method, '')));
  v_ref text := nullif(btrim(coalesce(p_payment_reference, '')), '');
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_now timestamptz := now();
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
  v_constraint text;
begin
  if p_member_uuid is null then
    raise exception 'Member UUID is required.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Top-up amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if v_method not in ('CASH', 'UPI') then
    raise exception 'Top-up payment method must be CASH or UPI.' using errcode = '22023';
  end if;
  if v_ref is not null and (length(v_ref) < 4 or length(v_ref) > 100) then
    raise exception 'When provided, UPI reference must be between 4 and 100 characters.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_idem:' || v_idem, 0));

  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if v_existing.member_uuid <> p_member_uuid
       or v_existing.transaction_type <> 'TOP_UP'
       or coalesce(v_existing.source_type, '') <> 'MANUAL_TOP_UP'
       or v_existing.amount_inr <> p_amount_inr
       or coalesce(v_existing.payment_method, '') <> v_method
       or lower(btrim(coalesce(v_existing.payment_reference, ''))) <> coalesce(lower(v_ref), '') then
      raise exception 'Idempotency key has already been used with different payment details.' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'transactionId', v_existing.id,
      'memberUuid', v_existing.member_uuid,
      'transactionType', v_existing.transaction_type,
      'sourceType', v_existing.source_type,
      'amountInr', v_existing.amount_inr,
      'previousBalanceInr', v_existing.previous_balance_inr,
      'resultingBalanceInr', v_existing.resulting_balance_inr,
      'balanceInr', v_existing.resulting_balance_inr,
      'paymentMethod', v_existing.payment_method,
      'paymentReference', v_existing.payment_reference,
      'createdAt', v_existing.created_at
    );
  end if;

  -- Strict lock order: lock wallet_members FOR UPDATE first, then member_wallets FOR UPDATE.
  select * into v_member
  from public.wallet_members
  where id = p_member_uuid
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot top up a blocked or archived member pass.' using errcode = '42501';
  end if;
  if v_member.membership_status = 'EXPIRED' or v_member.expires_at <= v_now then
    raise exception 'Cannot top up an expired membership pass. Renew it first.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = p_member_uuid
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;
  if v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is not active.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  v_new_balance := v_prev_balance + p_amount_inr;

  begin
    update public.member_wallets
    set balance_inr = v_new_balance, updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      wallet_id, member_uuid, transaction_type, direction,
      amount_inr, previous_balance_inr, resulting_balance_inr,
      source_type, source_id,
      payment_method, payment_reference, idempotency_key,
      actor_uid, notes
    )
    values (
      v_wallet.id, p_member_uuid, 'TOP_UP', 'CREDIT',
      p_amount_inr, v_prev_balance, v_new_balance,
      'MANUAL_TOP_UP', null,
      v_method, v_ref, v_idem,
      v_actor, v_notes
    )
    returning * into v_tx;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_wallet_manual_upi_reference' or v_constraint like '%upi%ref%' then
      raise exception 'This UPI transaction reference has already been used for another top-up.' using errcode = '23505';
    end if;
    raise exception 'Idempotency key has already been used for another wallet transaction.' using errcode = '23505';
  end;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    p_member_uuid,
    'WALLET_TOPUP',
    v_actor,
    jsonb_build_object('balanceInr', v_prev_balance),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'transactionType', 'TOP_UP',
      'sourceType', 'MANUAL_TOP_UP',
      'amountInr', p_amount_inr,
      'paymentMethod', v_method,
      'paymentReference', v_ref,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance,
      'resultingBalanceInr', v_new_balance
    ),
    coalesce(v_notes, 'Staff-confirmed ' || v_method || ' top-up')
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'transactionId', v_tx.id,
    'memberUuid', v_tx.member_uuid,
    'transactionType', v_tx.transaction_type,
    'sourceType', v_tx.source_type,
    'amountInr', v_tx.amount_inr,
    'previousBalanceInr', v_tx.previous_balance_inr,
    'resultingBalanceInr', v_tx.resulting_balance_inr,
    'balanceInr', v_tx.resulting_balance_inr,
    'paymentMethod', v_tx.payment_method,
    'paymentReference', v_tx.payment_reference,
    'createdAt', v_tx.created_at
  );
end;
$$;

-- ==============================================================================
-- 9. RPC: rd_reactivate_wallet_member(...)
--    DB-Enforced Idempotency; Locks Expired Funds & Never Restores Them
-- ==============================================================================

create or replace function public.rd_reactivate_wallet_member(
  p_member_id text,
  p_validity_months integer,
  p_idempotency_key text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_months integer := coalesce(p_validity_months, 0);
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_now timestamptz := now();
  v_existing_audit public.wallet_member_audit;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_status text;
  v_prev_expires_at timestamptz;
  v_prev_balance bigint;
  v_new_expiry timestamptz;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if v_months not in (1, 3, 6, 12) then
    raise exception 'Validity months must be 1, 3, 6, or 12.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_renew:' || v_idem, 0));

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_existing_audit
  from public.wallet_member_audit
  where idempotency_key = v_idem;

  if found then
    if v_existing_audit.event_type <> 'MEMBER_REACTIVATED'
       or v_existing_audit.member_uuid <> v_member.id
       or coalesce(nullif(v_existing_audit.after_state->>'validityMonths', ''), '-1')::integer <> v_months then
      raise exception 'Renewal idempotency key has already been used with different renewal details.' using errcode = '23505';
    end if;
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
    );
  end if;

  if v_member.membership_status = 'BLOCKED' then
    raise exception 'Cannot renew a blocked membership pass. Restore it first.' using errcode = '42501';
  end if;

  v_prev_status := v_member.membership_status;
  v_prev_expires_at := v_member.expires_at;

  -- Lock any remaining expired balance permanently BEFORE extending validity.
  perform public.rd_wallet_apply_expiry_if_due(
    v_member.id,
    v_actor,
    'Expired balance permanently locked before renewal.',
    false
  );

  select * into v_member from public.wallet_members where id = v_member.id for update;
  select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;

  v_prev_balance := v_wallet.balance_inr;
  v_new_expiry := greatest(v_now, v_member.expires_at) + make_interval(months => v_months);

  update public.wallet_members
  set
    membership_status = 'ACTIVE',
    expires_at = v_new_expiry,
    updated_by = v_actor,
    updated_at = v_now
  where id = v_member.id
  returning * into v_member;

  -- Renewed wallet is activated at its current spendable balance (0 if it had expired).
  -- expired_locked_amount_inr is intentionally NEVER restored.
  update public.member_wallets
  set wallet_status = 'ACTIVE', updated_at = v_now
  where id = v_wallet.id
  returning * into v_wallet;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
  )
  values (
    v_member.id,
    'MEMBER_REACTIVATED',
    v_actor,
    jsonb_build_object(
      'membershipStatus', v_prev_status,
      'expiresAt', v_prev_expires_at,
      'balanceInr', v_prev_balance,
      'expiredLockedAmountInr', v_wallet.expired_locked_amount_inr
    ),
    jsonb_build_object(
      'membershipStatus', 'ACTIVE',
      'validityMonths', v_months,
      'previousExpiresAt', v_prev_expires_at,
      'newExpiresAt', v_new_expiry,
      'spendableBalanceInr', v_wallet.balance_inr,
      'expiredLockedAmountInr', v_wallet.expired_locked_amount_inr
    ),
    v_idem,
    coalesce(v_reason, 'Staff membership renewal (expired balance not restored)')
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$$;

-- ==============================================================================
-- 10. Helper: Resolve Avatar Reference Into Live Storage/Library/Initials Columns
-- ==============================================================================

create or replace function public.rd_wallet_resolve_avatar_ref(
  p_avatar_ref text
)
returns table (
  avatar_source text,
  avatar_storage_path text,
  avatar_library_key text
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_trim text := nullif(btrim(coalesce(p_avatar_ref, '')), '');
begin
  if v_trim is null then
    return query select 'INITIALS'::text, null::text, null::text;
    return;
  end if;

  if length(v_trim) > 1024 then
    raise exception 'Invalid avatar image reference.' using errcode = '22023';
  end if;
  if v_trim ~ '\.\.' or v_trim ~* '^(data:|blob:|javascript:|vbscript:)' then
    raise exception 'Invalid avatar image reference.' using errcode = '22023';
  end if;

  if v_trim ~ '^storage:(rd-member-avatars|wallet-member-avatars)/(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$' then
    return query select
      'UPLOAD'::text,
      regexp_replace(v_trim, '^storage:(rd-member-avatars|wallet-member-avatars)/', ''),
      null::text;
    return;
  end if;

  if v_trim ~ '^(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$' then
    return query select 'UPLOAD'::text, v_trim, null::text;
    return;
  end if;

  if v_trim ~ '^/assets/' and v_trim !~ '^//' then
    return query select
      'LIBRARY'::text,
      null::text,
      regexp_replace(regexp_replace(v_trim, '^/assets/', ''), '[^A-Za-z0-9_.-]', '_', 'g');
    return;
  end if;

  if v_trim ~ '^/' and v_trim !~ '^//' then
    return query select 'LIBRARY'::text, null::text, regexp_replace(ltrim(v_trim, '/'), '[^A-Za-z0-9_.-]', '_', 'g');
    return;
  end if;

  if v_trim ~* '^https?://' then
    return query select 'UPLOAD'::text, v_trim, null::text;
    return;
  end if;

  raise exception 'Invalid avatar image reference.' using errcode = '22023';
end;
$$;

revoke all on function public.rd_wallet_resolve_avatar_ref(text) from public, anon, authenticated;

-- ==============================================================================
-- 11. RPC: rd_get_wallet_member_profile(p_member_id)
-- ==============================================================================

create or replace function public.rd_get_wallet_member_profile(
  p_member_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_shared_count integer := 1;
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
  v_bill_col text := null;
  v_has_food_col boolean := false;
  v_sess_col text := null;
  v_book_col text := null;
begin
  perform public.rd_pos_require_staff();

  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  limit 1;

  select greatest(1, count(*)::integer)
  into v_shared_count
  from public.wallet_members sib
  where sib.normalized_mobile_number = v_member.normalized_mobile_number;

  select coalesce(jsonb_agg(tx_row order by tx_ts desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      t.created_at as tx_ts,
      public.rd_wallet_tx_to_json(t, v_member) as tx_row
    from public.wallet_transactions t
    where t.member_uuid = v_member.id
    order by t.created_at desc
    limit 100
  ) sub;

  select coalesce(jsonb_agg(audit_row order by aud_ts desc), '[]'::jsonb)
  into v_audits
  from (
    select
      a.created_at as aud_ts,
      jsonb_build_object(
        'id', a.id::text,
        'eventType', a.event_type,
        'actionType', a.event_type,
        'beforeState', a.before_state,
        'afterState', a.after_state,
        'validityMonths', case
          when (a.after_state->>'validityMonths') ~ '^[0-9]+$' then (a.after_state->>'validityMonths')::integer
          else null
        end,
        'previousStatus', nullif(a.before_state->>'membershipStatus', ''),
        'newStatus', nullif(a.after_state->>'membershipStatus', ''),
        'previousExpiresAtIso', nullif(a.before_state->>'expiresAt', ''),
        'newExpiresAtIso', coalesce(nullif(a.after_state->>'newExpiresAt', ''), nullif(a.after_state->>'expiresAt', '')),
        'reason', coalesce(nullif(btrim(a.reason), ''), nullif(btrim(a.after_state->>'reason'), '')),
        'createdAtIso', a.created_at
      ) as audit_row
    from public.wallet_member_audit a
    where a.member_uuid = v_member.id
    order by a.created_at desc
    limit 30
  ) aud_sub;

  -- Safely probe optional linked tables/columns without hard-failing when absent
  if to_regclass('public.pos_bills') is not null then
    select c.column_name
    into v_bill_col
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'pos_bills'
      and c.column_name in ('wallet_member_uuid', 'member_id')
    order by case c.column_name when 'wallet_member_uuid' then 1 else 2 end
    limit 1;

    if v_bill_col is not null then
      execute format('select count(*)::integer from public.pos_bills b where b.%I::text = $1', v_bill_col)
      into v_pos_bills_count
      using v_member.id::text;

      select exists (
        select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'pos_bills' and c.column_name = 'food_subtotal_inr'
      ) into v_has_food_col;

      if v_has_food_col then
        execute format(
          'select coalesce(count(distinct b.id), 0)::integer, coalesce(sum(b.food_subtotal_inr), 0)::integer from public.pos_bills b where b.%I::text = $1 and coalesce(b.food_subtotal_inr, 0) > 0',
          v_bill_col
        )
        into v_food_orders_count, v_food_spent_inr
        using v_member.id::text;
      end if;

      if to_regprocedure('public.rd_pos_bill_json(uuid)') is not null then
        execute format(
          'select coalesce(jsonb_agg(public.rd_pos_bill_json(b.id) order by b.created_at desc), ''[]''::jsonb) from (select id, created_at from public.pos_bills where %I::text = $1 order by created_at desc limit 50) b',
          v_bill_col
        )
        into v_bills
        using v_member.id::text;
      end if;
    end if;
  end if;

  if to_regclass('public.sessions') is not null then
    select c.column_name
    into v_sess_col
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'sessions'
      and c.column_name in ('wallet_member_uuid', 'member_id')
    order by case c.column_name when 'wallet_member_uuid' then 1 else 2 end
    limit 1;

    if v_sess_col is not null then
      execute format(
        'select count(*)::integer, coalesce(sum(greatest(0, coalesce(s.planned_duration_minutes, 0))), 0)::integer, coalesce(sum(case when (coalesce(s.actual_start_time, s.start_time) at time zone ''Asia/Kolkata'')::date = (now() at time zone ''Asia/Kolkata'')::date then greatest(0, coalesce(s.planned_duration_minutes, 0)) else 0 end), 0)::integer from public.sessions s where s.%I::text = $1',
        v_sess_col
      )
      into v_sessions_count, v_game_minutes_total, v_today_game_minutes
      using v_member.id::text;

      if to_regclass('public.stations') is not null then
        execute format(
          'select st.label from public.sessions s left join public.stations st on st.id = s.station_id where s.%I::text = $1 order by s.start_time desc limit 1',
          v_sess_col
        )
        into v_last_station_label
        using v_member.id::text;
      end if;
    end if;
  end if;

  if to_regclass('public.bookings') is not null then
    select c.column_name
    into v_book_col
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'bookings'
      and c.column_name in ('wallet_member_uuid', 'member_id')
    order by case c.column_name when 'wallet_member_uuid' then 1 else 2 end
    limit 1;

    if v_book_col is not null then
      execute format('select count(*)::integer from public.bookings bk where bk.%I::text = $1', v_book_col)
      into v_bookings_count
      using v_member.id::text;
    end if;
  end if;

  return jsonb_build_object(
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7) || jsonb_build_object('sharedPhoneCardCount', v_shared_count),
    'transactions', v_transactions,
    'audits', v_audits,
    'bills', v_bills,
    'linkedActivity', jsonb_build_object(
      'posBillsCount', coalesce(v_pos_bills_count, 0),
      'sessionsCount', coalesce(v_sessions_count, 0),
      'bookingsCount', coalesce(v_bookings_count, 0),
      'gameMinutesTotal', coalesce(v_game_minutes_total, 0),
      'todayGameMinutes', coalesce(v_today_game_minutes, 0),
      'lastStationLabel', v_last_station_label,
      'foodOrdersCount', coalesce(v_food_orders_count, 0),
      'foodSpentInr', coalesce(v_food_spent_inr, 0)
    )
  );
end;
$$;

-- ==============================================================================
-- 12. RPC: rd_update_wallet_member_profile(p_member_id, p_payload)
-- ==============================================================================

create or replace function public.rd_update_wallet_member_profile(
  p_member_id text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_full_name text;
  v_phone text;
  v_email text;
  v_gamer_tag text;
  v_has_avatar boolean;
  v_avatar_src text;
  v_avatar_path text;
  v_avatar_lib text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_name text;
  v_prev_phone text;
  v_shared_count integer := 1;
begin
  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Profile update payload object is required.' using errcode = '22023';
  end if;

  v_full_name := btrim(regexp_replace(coalesce(p_payload->>'fullName', ''), '\s+', ' ', 'g'));
  if length(v_full_name) < 2 or length(v_full_name) > 120 then
    raise exception 'Full name must be between 2 and 120 characters.' using errcode = '22023';
  end if;

  v_phone := regexp_replace(coalesce(p_payload->>'phone', p_payload->>'mobileNumber', ''), '[^0-9]', '', 'g');
  if length(v_phone) < 10 or length(v_phone) > 15 then
    raise exception 'A valid mobile number (10 to 15 digits) is required.' using errcode = '22023';
  end if;

  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Please enter a valid email address or leave it blank.' using errcode = '22023';
  end if;

  v_gamer_tag := nullif(btrim(regexp_replace(coalesce(p_payload->>'gamerUsername', p_payload->>'gamerTag', ''), '^@+', '')), '');
  if v_gamer_tag is not null and (length(v_gamer_tag) < 2 or length(v_gamer_tag) > 64) then
    raise exception 'Gamer username must be between 2 and 64 characters.' using errcode = '22023';
  end if;

  v_has_avatar := (p_payload ? 'avatarUrl');
  if v_has_avatar then
    select r.avatar_source, r.avatar_storage_path, r.avatar_library_key
    into v_avatar_src, v_avatar_path, v_avatar_lib
    from public.rd_wallet_resolve_avatar_ref(p_payload->>'avatarUrl') r;
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  v_prev_name := v_member.full_name;
  v_prev_phone := v_member.mobile_number;

  update public.wallet_members
  set
    full_name = v_full_name,
    normalized_full_name = lower(v_full_name),
    mobile_number = v_phone,
    normalized_mobile_number = v_phone,
    email = v_email,
    gamer_tag = v_gamer_tag,
    normalized_gamer_tag = case when v_gamer_tag is null then null else lower(v_gamer_tag) end,
    avatar_source = case when v_has_avatar then v_avatar_src else avatar_source end,
    avatar_storage_path = case when v_has_avatar then v_avatar_path else avatar_storage_path end,
    avatar_library_key = case when v_has_avatar then v_avatar_lib else avatar_library_key end,
    updated_by = v_actor,
    updated_at = now()
  where id = v_member.id
  returning * into v_member;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id;

  select greatest(1, count(*)::integer)
  into v_shared_count
  from public.wallet_members sib
  where sib.normalized_mobile_number = v_member.normalized_mobile_number;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'MEMBER_PROFILE_UPDATED',
    v_actor,
    jsonb_build_object(
      'membershipStatus', v_member.membership_status,
      'fullName', v_prev_name,
      'mobileNumber', v_prev_phone
    ),
    jsonb_build_object(
      'membershipStatus', v_member.membership_status,
      'fullName', v_member.full_name,
      'mobileNumber', v_member.mobile_number
    ),
    'Staff edited member details'
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7) || jsonb_build_object('sharedPhoneCardCount', v_shared_count)
  );
end;
$$;

-- ==============================================================================
-- 13. RPC: rd_update_wallet_member_avatar(p_member_id, p_avatar_url)
-- ==============================================================================

create or replace function public.rd_update_wallet_member_avatar(
  p_member_id text,
  p_avatar_url text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_avatar_src text;
  v_avatar_path text;
  v_avatar_lib text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_source text;
begin
  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select r.avatar_source, r.avatar_storage_path, r.avatar_library_key
  into v_avatar_src, v_avatar_path, v_avatar_lib
  from public.rd_wallet_resolve_avatar_ref(p_avatar_url) r;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  v_prev_source := v_member.avatar_source;

  update public.wallet_members
  set
    avatar_source = v_avatar_src,
    avatar_storage_path = v_avatar_path,
    avatar_library_key = v_avatar_lib,
    updated_by = v_actor,
    updated_at = now()
  where id = v_member.id
  returning * into v_member;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'MEMBER_AVATAR_UPDATED',
    v_actor,
    jsonb_build_object('membershipStatus', v_member.membership_status, 'avatarSource', v_prev_source),
    jsonb_build_object('membershipStatus', v_member.membership_status, 'avatarSource', v_avatar_src),
    'Profile avatar updated by staff'
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$$;

-- ==============================================================================
-- 14. RPC: rd_lookup_wallet_phone_matches(p_phone)
-- ==============================================================================

create or replace function public.rd_lookup_wallet_phone_matches(
  p_phone text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_cards jsonb := '[]'::jsonb;
  v_customers jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  perform public.rd_pos_require_staff();

  if length(v_digits) < 6 then
    return jsonb_build_object(
      'phone', v_digits,
      'matchingCardsCount', 0,
      'customers', '[]'::jsonb,
      'cards', '[]'::jsonb
    );
  end if;

  with matches as (
    select m, w
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where m.normalized_mobile_number = v_digits
       or (length(v_digits) >= 10 and right(m.normalized_mobile_number, 10) = right(v_digits, 10))
  ),
  counted as (
    select m, w, count(*) over ()::integer as total_cnt
    from matches
  )
  select
    coalesce(max(total_cnt), 0)::integer,
    coalesce(
      jsonb_agg(
        (public.rd_wallet_member_to_json(m, w, 7) || jsonb_build_object('sharedPhoneCardCount', total_cnt))
        order by (m).created_at desc, (m).member_id asc
      ),
      '[]'::jsonb
    )
  into v_count, v_cards
  from counted;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'customerId', rep_id,
        'fullName', rep_name,
        'phone', v_digits,
        'email', rep_email,
        'cardCount', grp_count
      )
      order by grp_count desc, rep_name asc
    ),
    '[]'::jsonb
  )
  into v_customers
  from (
    select
      min(m.id::text) as rep_id,
      min(m.full_name) as rep_name,
      max(m.email) as rep_email,
      count(*)::integer as grp_count
    from public.wallet_members m
    where m.normalized_mobile_number = v_digits
       or (length(v_digits) >= 10 and right(m.normalized_mobile_number, 10) = right(v_digits, 10))
    group by m.normalized_full_name
  ) cust_q;

  return jsonb_build_object(
    'phone', v_digits,
    'matchingCardsCount', coalesce(v_count, 0),
    'customers', v_customers,
    'cards', v_cards
  );
end;
$$;

-- ==============================================================================
-- 15. RPC: rd_list_wallet_members(p_search, p_status, p_limit, p_offset)
-- ==============================================================================

create or replace function public.rd_list_wallet_members(
  p_search text default '',
  p_status text default 'ALL',
  p_limit integer default 24,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_raw text := btrim(coalesce(p_search, ''));
  v_norm_text text := lower(regexp_replace(v_raw, '^@+', ''));
  v_norm_digits text := regexp_replace(v_raw, '[^0-9]', '', 'g');
  v_status text := upper(btrim(coalesce(p_status, 'ALL')));
  v_limit integer := greatest(1, least(200, coalesce(p_limit, 24)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_all integer := 0;
  v_active integer := 0;
  v_expiring_soon integer := 0;
  v_expired integer := 0;
  v_blocked integer := 0;
  v_archived integer := 0;
  v_total_filtered integer := 0;
  v_members jsonb := '[]'::jsonb;
begin
  perform public.rd_pos_require_staff();

  if v_status not in ('ALL', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'BLOCKED', 'ARCHIVED') then
    v_status := 'ALL';
  end if;

  with base as (
    select
      m,
      w,
      case
        when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
        when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end as eff_status
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
  )
  select
    count(*)::integer,
    count(*) filter (where eff_status in ('ACTIVE', 'EXPIRING_SOON'))::integer,
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (where eff_status = 'ARCHIVED')::integer
  into v_all, v_active, v_expiring_soon, v_expired, v_blocked, v_archived
  from base;

  with base as (
    select
      m,
      w,
      case
        when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
        when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end as eff_status
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where (
      v_norm_text = ''
      or m.normalized_full_name like '%' || v_norm_text || '%'
      or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
      or lower(m.member_id) like '%' || v_norm_text || '%'
      or lower(coalesce(m.email, '')) like '%' || v_norm_text || '%'
      or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
    )
  ),
  filtered as (
    select *
    from base
    where v_status = 'ALL'
       or (v_status = 'ACTIVE' and eff_status in ('ACTIVE', 'EXPIRING_SOON'))
       or eff_status = v_status
  )
  select count(*)::integer into v_total_filtered from filtered;

  select coalesce(
    jsonb_agg(row_json order by sort_status asc, updated_ts desc, code_text asc),
    '[]'::jsonb
  )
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
      (m).updated_at as updated_ts,
      (m).member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from (
      select
        m,
        w,
        case
          when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
          when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
          when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
          else 'ACTIVE'
        end as eff_status
      from public.wallet_members m
      join public.member_wallets w on w.member_uuid = m.id
      where (
        v_norm_text = ''
        or m.normalized_full_name like '%' || v_norm_text || '%'
        or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
        or lower(m.member_id) like '%' || v_norm_text || '%'
        or lower(coalesce(m.email, '')) like '%' || v_norm_text || '%'
        or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
      )
    ) sub
    where v_status = 'ALL'
       or (v_status = 'ACTIVE' and eff_status in ('ACTIVE', 'EXPIRING_SOON'))
       or eff_status = v_status
    order by sort_status asc, (m).updated_at desc, (m).member_id asc
    limit v_limit
    offset v_offset
  ) paged;

  return jsonb_build_object(
    'members', v_members,
    'totalCount', coalesce(v_total_filtered, 0),
    'counts', jsonb_build_object(
      'all', coalesce(v_all, 0),
      'active', coalesce(v_active, 0),
      'expiringSoon', coalesce(v_expiring_soon, 0),
      'expired', coalesce(v_expired, 0),
      'blocked', coalesce(v_blocked, 0),
      'archived', coalesce(v_archived, 0)
    )
  );
end;
$$;

-- ==============================================================================
-- 16. RPC: rd_get_wallet_expiry_queue(p_limit, p_offset)
-- ==============================================================================

create or replace function public.rd_get_wallet_expiry_queue(
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(200, coalesce(p_limit, 50)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_expiring_soon integer := 0;
  v_expired integer := 0;
  v_today integer := 0;
  v_blocked integer := 0;
  v_archived integer := 0;
  v_renewed integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_archived_items jsonb := '[]'::jsonb;
  v_renewed_items jsonb := '[]'::jsonb;
begin
  perform public.rd_pos_require_staff();

  with base as (
    select
      m,
      w,
      case
        when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
        when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end as eff_status
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
  )
  select
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (
      where eff_status in ('ACTIVE', 'EXPIRING_SOON', 'EXPIRED')
        and ((m).expires_at at time zone 'Asia/Kolkata')::date = v_today_ist
    )::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (where eff_status = 'ARCHIVED')::integer
  into v_expiring_soon, v_expired, v_today, v_blocked, v_archived
  from base;

  select coalesce(
    jsonb_agg(row_json order by urgency asc, exp_ts asc, code_text asc),
    '[]'::jsonb
  )
  into v_items
  from (
    select
      case eff_status when 'EXPIRED' then 1 else 2 end as urgency,
      (m).expires_at as exp_ts,
      (m).member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from (
      select
        m,
        w,
        case
          when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
          when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
          when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
          else 'ACTIVE'
        end as eff_status
      from public.wallet_members m
      join public.member_wallets w on w.member_uuid = m.id
    ) sub
    where eff_status in ('EXPIRING_SOON', 'EXPIRED')
    order by urgency asc, (m).expires_at asc, (m).member_id asc
    limit v_limit
    offset v_offset
  ) ordered_q;

  select coalesce(
    jsonb_agg(row_json order by exp_ts desc, code_text asc),
    '[]'::jsonb
  )
  into v_archived_items
  from (
    select
      m.expires_at as exp_ts,
      m.member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where m.membership_status = 'ARCHIVED'
    order by m.expires_at desc, m.member_id asc
    limit 50
  ) arch_q;

  select
    count(*)::integer,
    coalesce(jsonb_agg(row_json order by ren_ts desc, code_text asc), '[]'::jsonb)
  into v_renewed, v_renewed_items
  from (
    select
      r.last_ren_at as ren_ts,
      m.member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    join (
      select member_uuid, max(created_at) as last_ren_at
      from public.wallet_member_audit
      where event_type = 'MEMBER_REACTIVATED'
        and created_at >= now() - interval '30 days'
      group by member_uuid
    ) r on r.member_uuid = m.id
    where m.membership_status = 'ACTIVE'
      and m.expires_at > now() + interval '7 days'
    order by r.last_ren_at desc, m.member_id asc
    limit 20
  ) ren_q;

  return jsonb_build_object(
    'items', v_items,
    'renewedItems', v_renewed_items,
    'archivedItems', v_archived_items,
    'totalCount', coalesce(v_expiring_soon, 0) + coalesce(v_expired, 0),
    'expiringSoonCount', coalesce(v_expiring_soon, 0),
    'expiredCount', coalesce(v_expired, 0),
    'todayCount', coalesce(v_today, 0),
    'next7dCount', coalesce(v_expiring_soon, 0),
    'blockedCount', coalesce(v_blocked, 0),
    'archivedCount', coalesce(v_archived, 0),
    'renewedCount', coalesce(v_renewed, 0)
  );
end;
$$;

-- ==============================================================================
-- 17. Least-Privilege Grants & PostgREST Schema Reload
-- ==============================================================================

revoke all on function public.rd_get_wallet_home_overview(integer, integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_home_overview(integer, integer, integer) to authenticated, service_role;

revoke all on function public.rd_register_wallet_member(jsonb, text) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb, text) to authenticated, service_role;

revoke all on function public.rd_update_wallet_member_status(text, text, text) from public, anon;
grant execute on function public.rd_update_wallet_member_status(text, text, text) to authenticated, service_role;

revoke all on function public.rd_deduct_wallet_member(text, bigint, text, bigint, text, text) from public, anon;
grant execute on function public.rd_deduct_wallet_member(text, bigint, text, bigint, text, text) to authenticated, service_role;

revoke all on function public.rd_wallet_record_topup(uuid, bigint, text, text, text, text) from public, anon;
grant execute on function public.rd_wallet_record_topup(uuid, bigint, text, text, text, text) to authenticated, service_role;

revoke all on function public.rd_reactivate_wallet_member(text, integer, text, text) from public, anon;
grant execute on function public.rd_reactivate_wallet_member(text, integer, text, text) to authenticated, service_role;

revoke all on function public.rd_get_wallet_member_profile(text) from public, anon;
grant execute on function public.rd_get_wallet_member_profile(text) to authenticated, service_role;

revoke all on function public.rd_update_wallet_member_profile(text, jsonb) from public, anon;
grant execute on function public.rd_update_wallet_member_profile(text, jsonb) to authenticated, service_role;

revoke all on function public.rd_update_wallet_member_avatar(text, text) from public, anon;
grant execute on function public.rd_update_wallet_member_avatar(text, text) to authenticated, service_role;

revoke all on function public.rd_lookup_wallet_phone_matches(text) from public, anon;
grant execute on function public.rd_lookup_wallet_phone_matches(text) to authenticated, service_role;

revoke all on function public.rd_list_wallet_members(text, text, integer, integer) from public, anon;
grant execute on function public.rd_list_wallet_members(text, text, integer, integer) to authenticated, service_role;

revoke all on function public.rd_get_wallet_expiry_queue(integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_expiry_queue(integer, integer) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
