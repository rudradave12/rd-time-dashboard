-- ==============================================================================
-- Migration: 20261225052453_rd_wallet_staff_topup_atomic_ledger.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible clean-database migration defining the atomic staff-confirmed
-- manual wallet top-up RPC:
--   public.rd_wallet_record_topup(uuid, bigint, text, text, text, text)
--
-- Guarantees:
--   1. Enforces authenticated non-anonymous RD staff via rd_pos_require_staff().
--   2. Locks member wallet row (`FOR UPDATE`) to serialize concurrent credits.
--   3. Accepts CASH or UPI only; UPI requires non-empty payment_reference.
--   4. Prevents reuse of an idempotency key with conflicting payment details.
--   5. Prevents reuse of a UPI payment_reference across distinct manual top-ups.
--   6. Returns original committed transaction (`replayed: true`) without
--      crediting the wallet a second time on exact idempotent replay.
--   7. Inserts one append-only `wallet_transactions` row and one
--      `wallet_member_audit` row atomically.
-- ==============================================================================

begin;

alter table public.wallet_transactions
  add column if not exists request_fingerprint text;

create unique index if not exists wallet_transactions_unique_upi_topup_ref_idx
  on public.wallet_transactions (lower(btrim(payment_reference)))
  where tx_type = 'TOPUP_UPI'
    and status = 'COMPLETED'
    and payment_reference is not null
    and btrim(payment_reference) <> '';

create or replace function public.rd_wallet_record_topup(
  p_member_uuid uuid,
  p_amount_inr bigint,
  p_payment_method text,
  p_payment_reference text,
  p_idempotency_key text,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_method text := upper(btrim(coalesce(p_payment_method, '')));
  v_ref text := nullif(btrim(coalesce(p_payment_reference, '')), '');
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_fingerprint text;
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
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
  if v_method = 'UPI' and (v_ref is null or length(v_ref) < 4) then
    raise exception 'A valid UPI transaction reference is required for UPI top-ups.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  v_fingerprint := p_member_uuid::text || '|' || p_amount_inr::text || '|' || v_method || '|' || coalesce(lower(v_ref), '');

  -- 1. Check idempotency key first (replay vs conflicting payload)
  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if coalesce(v_existing.request_fingerprint, '') <> v_fingerprint then
      raise exception 'Idempotency key has already been used with different payment details.' using errcode = '23505';
    end if;

    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'transactionId', v_existing.id,
      'memberUuid', v_existing.member_uuid,
      'amountInr', v_existing.amount_inr,
      'previousBalanceInr', v_existing.previous_balance_inr,
      'balanceInr', v_existing.balance_after_inr,
      'paymentMethod', v_existing.payment_method,
      'paymentReference', v_existing.payment_reference,
      'createdAt', v_existing.created_at
    );
  end if;

  -- 2. Prevent duplicate manual UPI reference across distinct top-ups
  if v_method = 'UPI' then
    if exists (
      select 1
      from public.wallet_transactions
      where tx_type = 'TOPUP_UPI'
        and status = 'COMPLETED'
        and payment_reference is not null
        and lower(btrim(payment_reference)) = lower(v_ref)
    ) then
      raise exception 'This UPI transaction reference has already been used for another manual top-up.' using errcode = '23505';
    end if;
  end if;

  -- 3. Validate member & lock wallet row atomically
  select * into v_member
  from public.wallet_members
  where id = p_member_uuid;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot top up a blocked or archived member pass.' using errcode = '42501';
  end if;
  if v_member.membership_status = 'EXPIRED' or v_member.expires_at < now() then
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

  update public.member_wallets
  set balance_inr = v_new_balance,
      updated_at = now()
  where id = v_wallet.id;

  insert into public.wallet_transactions (
    wallet_id, member_uuid, direction, tx_type, status,
    amount_inr, previous_balance_inr, balance_after_inr,
    payment_method, payment_reference, idempotency_key,
    request_fingerprint, notes, actor_uid
  )
  values (
    v_wallet.id, p_member_uuid, 'CREDIT',
    case when v_method = 'UPI' then 'TOPUP_UPI' else 'TOPUP_CASH' end,
    'COMPLETED',
    p_amount_inr, v_prev_balance, v_new_balance,
    v_method, v_ref, v_idem,
    v_fingerprint, v_notes, v_actor
  )
  returning * into v_tx;

  insert into public.wallet_member_audit (
    member_uuid, action_type, reason, metadata, actor_uid
  )
  values (
    p_member_uuid, 'WALLET_TOPUP',
    coalesce(v_notes, 'Staff-confirmed ' || v_method || ' top-up'),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'amountInr', p_amount_inr,
      'paymentMethod', v_method,
      'paymentReference', v_ref,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance
    ),
    v_actor
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'transactionId', v_tx.id,
    'memberUuid', v_tx.member_uuid,
    'amountInr', v_tx.amount_inr,
    'previousBalanceInr', v_tx.previous_balance_inr,
    'balanceInr', v_tx.balance_after_inr,
    'paymentMethod', v_tx.payment_method,
    'paymentReference', v_tx.payment_reference,
    'createdAt', v_tx.created_at
  );
end;
$$;

revoke all on function public.rd_wallet_record_topup(uuid, bigint, text, text, text, text) from public, anon;
grant execute on function public.rd_wallet_record_topup(uuid, bigint, text, text, text, text) to authenticated, service_role;

commit;
