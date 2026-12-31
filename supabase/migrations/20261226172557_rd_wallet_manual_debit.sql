-- ==============================================================================
-- MIGRATION: Forward-Only Standalone Manual Wallet Debit RPC
--   Phase E — Digital Members Final Integration & Acceptance
--
-- Purpose:
--   Introduces canonical `public.rd_wallet_manual_debit(...)` for standalone
--   counter manual balance deductions without misusing linked bill/session
--   sources (`SESSION`, `POS_BILL`, `FOOD_ORDER`).
--   Records immutable ledger entry:
--     transaction_type = 'MANUAL_ADJUSTMENT'
--     direction        = 'DEBIT'
--     payment_method   = 'ADJUSTMENT'
--     source_type      = 'MANUAL_ADJUSTMENT'
--     source_id        = null
-- ==============================================================================

begin;

create or replace function public.rd_wallet_manual_debit(
  p_member_id text,
  p_amount_inr bigint,
  p_reason text,
  p_idempotency_key text,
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
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_stored_note text;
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
    raise exception 'Manual debit amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 120 then
    raise exception 'Adjustment reason must be between 3 and 120 characters.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  if v_notes is not null and char_length(v_notes) > 200 then
    raise exception 'Adjustment notes must be 200 characters or fewer.' using errcode = '22023';
  end if;

  v_stored_note := case
    when v_notes is not null then v_reason || ' — ' || v_notes
    else v_reason
  end;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_idem:' || v_idem, 0));

  -- Strict lock order: wallet_members -> member_wallets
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
       or v_existing.transaction_type <> 'MANUAL_ADJUSTMENT'
       or v_existing.direction <> 'DEBIT'
       or coalesce(v_existing.payment_method, '') <> 'ADJUSTMENT'
       or v_existing.amount_inr <> p_amount_inr
       or coalesce(v_existing.notes, '') <> v_stored_note then
      raise exception 'Idempotency key has already been used with different manual adjustment details.' using errcode = '23505';
    end if;

    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;

    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'transaction', public.rd_wallet_tx_to_json(v_existing, v_member)
    );
  end if;

  if v_member.membership_status = 'EXPIRED'
     or (v_member.membership_status = 'ACTIVE' and v_member.expires_at <= v_now) then
    raise exception 'Cannot deduct from an expired membership pass. Expired wallet balance is permanently locked.' using errcode = '42501';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot deduct from a blocked or archived member pass.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;
  if v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is frozen or closed and cannot be debited.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  if p_amount_inr > v_prev_balance then
    raise exception 'Insufficient wallet balance for this manual adjustment.' using errcode = '22023';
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
    v_wallet.id, v_member.id, 'MANUAL_ADJUSTMENT', 'DEBIT',
    p_amount_inr, v_prev_balance, v_new_balance,
    'MANUAL_ADJUSTMENT', null,
    'ADJUSTMENT', null, v_idem,
    v_actor, v_stored_note
  )
  returning * into v_tx;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
  )
  values (
    v_member.id,
    'WALLET_DEDUCTION',
    v_actor,
    jsonb_build_object('balanceInr', v_prev_balance),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'transactionType', 'MANUAL_ADJUSTMENT',
      'direction', 'DEBIT',
      'paymentMethod', 'ADJUSTMENT',
      'sourceType', 'MANUAL_ADJUSTMENT',
      'amountInr', p_amount_inr,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance,
      'resultingBalanceInr', v_new_balance,
      'reason', v_reason
    ),
    'manual_debit:' || v_idem,
    v_stored_note
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'transaction', public.rd_wallet_tx_to_json(v_tx, v_member)
  );
end;
$$;

revoke all on function public.rd_wallet_manual_debit(text, bigint, text, text, text) from public, anon;
grant execute on function public.rd_wallet_manual_debit(text, bigint, text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
